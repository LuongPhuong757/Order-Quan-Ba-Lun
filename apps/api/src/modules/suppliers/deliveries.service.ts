// Phiếu nhập hàng từ NCC + cảnh báo đổi giá (2026-09-05) — trọng tâm của Milestone 3.
//
// Luồng tạo phiếu cố ý đi hai nhịp (M3.D-21): nhịp một trả về danh sách dòng lệch giá và KHÔNG
// ghi gì; người dùng xem popup rồi bấm đồng ý; nhịp hai gửi lại kèm danh sách đã duyệt thì mới
// ghi. Server TÍNH LẠI TOÀN BỘ ở cả hai nhịp — không tin con số nào từ client, kể cả những con
// số chính nó vừa trả về ở nhịp một.
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';
import { Supplier } from './entities/supplier.entity.js';
import { SupplierItem } from './entities/supplier-item.entity.js';
import { SupplierDelivery } from './entities/supplier-delivery.entity.js';
import type { DeliverySource } from './entities/supplier-delivery.entity.js';
import { SupplierDeliveryLine } from './entities/supplier-delivery-line.entity.js';
import { SupplierDeliveryPhoto } from './entities/supplier-delivery-photo.entity.js';
import { SupplierPayment } from './entities/supplier-payment.entity.js';
import { Ingredient } from '../ingredients/entities/ingredient.entity.js';
import { kindOf, kindPatch, requestedKind, type IngredientKind } from '../ingredients/ingredient-kind.js';
import { IngredientsService } from '../ingredients/ingredients.service.js';
import { baseUnitsPerUnit } from '../ingredients/ingredient-units.js';
import { toDateString } from './suppliers.service.js';
import type { AlertLevel } from './purchase-units.js';
import { replayPrices } from './price-replay.js';
import { assertNotFutureDate, todayVn } from './future-date.js';
import type { ReplayDelivery, ReplayPriceChange } from './price-replay.js';
import {
  alertLevel,
  computeLineAmounts,
  packSizeChanged,
  priceChangePct,
} from './purchase-units.js';

/** `role` chỉ cần ở những đường mà role Báo cáo cũng đi qua (tạo/sửa/huỷ phiếu nháp, ảnh). Bỏ
 * trống = coi như admin — đúng với mọi caller cũ, vốn đều đã qua `AdminGuard`. */
export type Actor = { id: string; full_name: string; role?: string | null };

/** Role chỉ được lập PHIẾU NHÁP (chủ quán chốt 2026-10-23) — xem `DRAFT_WRITE_PATTERNS` ở
 * `read-only-role.ts`. Phiếu của role này luôn dừng ở chờ duyệt, admin duyệt mới vào sổ. */
export function chiLapNhap(actor: Actor): boolean {
  return actor.role === 'report';
}

/** Phiếu còn đang chờ duyệt — chưa vào kho, chưa vào công nợ. */
export function dangChoDuyet(d: Pick<SupplierDelivery, 'status'>): boolean {
  return d.status === 'PENDING_REVIEW' || d.status === 'PENDING_PRICE';
}

/** Người lập nháp chỉ được đụng vào phiếu NHÁP của CHÍNH MÌNH.
 *
 * Hai điều kiện, thiếu cái nào cũng thủng:
 * - "của mình": hai người cùng role Báo cáo không sửa/huỷ phiếu của nhau (chủ quán chốt).
 * - "còn chờ duyệt": phiếu đã duyệt đã nằm trong kho và công nợ — từ đó chỉ admin sửa được,
 *   như mọi phiếu khác. Không chặn ở đây thì người lập nháp sửa ngược được số đã vào sổ.
 *
 * Mã lỗi cố ý nằm NGOÀI `FRIENDLY_VN` để câu giải thích tới được người dùng nguyên văn. */
export function assertNhapCuaMinh(
  d: Pick<SupplierDelivery, 'status' | 'created_by_user_id'>,
  actor: Actor,
): void {
  if (!chiLapNhap(actor)) return;
  if (d.created_by_user_id !== actor.id) {
    throw new ForbiddenException({
      code: 'DRAFT_NOT_OWNER',
      message: 'Phiếu này do người khác lập — bạn chỉ sửa được phiếu nháp của chính mình.',
    });
  }
  if (!dangChoDuyet(d)) {
    throw new ForbiddenException({
      code: 'DRAFT_LOCKED',
      message:
        d.status === 'CANCELLED'
          ? 'Phiếu này đã huỷ.'
          : 'Phiếu đã được duyệt vào sổ — muốn sửa thì nhờ admin.',
    });
  }
}

/** Người lập nháp không được tạo mặt hàng mới (chủ quán chốt 2026-10-23): danh mục nguyên liệu
 * là bảng DÙNG CHUNG cho công thức, giá vốn, tồn kho — gõ lệch một chữ là đẻ ra nguyên liệu trùng.
 * Hàng lạ thì ghi vào ghi chú, admin thêm vào danh mục lúc duyệt. */
export function assertKhongHangMoi(lines: DeliveryLineInput[], actor: Actor): void {
  if (!chiLapNhap(actor)) return;
  const moi = lines.filter((l) => !l.ingredient_id).map((l) => (l.ingredient_name ?? '').trim());
  if (moi.length === 0) return;
  const ten = moi.filter(Boolean).join('", "');
  throw new BadRequestException({
    code: 'DRAFT_NEW_ITEM',
    message: `${ten ? `"${ten}"` : 'Mặt hàng mới'} chưa có trong danh mục — chọn hàng có sẵn, hàng lạ thì ghi vào ô Ghi chú để admin thêm.`,
  });
}

/** Một dòng người dùng gõ vào màn nhập.
 *
 * `ingredient_id` rỗng nghĩa là mặt hàng chưa có trong danh mục — dùng `ingredient_name` +
 * `base_unit` để tạo tại chỗ (M3.D-13). Đây là đường đi bình thường, không phải trường hợp lỗi.
 */
export type DeliveryLineInput = {
  ingredient_id?: string | null;
  ingredient_name?: string | null;
  base_unit?: string | null;
  purchase_unit: string;
  qty_base_per_unit: number;
  qty_purchase: number;
  unit_price: number;
  /** Ô tick "Phụ" ở màn nhập phiếu (2026-10-22). Thiếu = không đụng tới nhóm của nguyên liệu. */
  is_secondary?: boolean;
  /** Ô chọn "Nhóm" (2026-10-28) — Chính / Phụ / Bán nguyên. Có thì thắng `is_secondary`. */
  kind?: IngredientKind;
};

/** Một dòng lệch giá, đúng những gì popup cần hiện (M3.D-21). */
export type PriceChange = {
  ingredient_id: string;
  ingredient_name: string;
  base_unit: string;
  purchase_unit: string;
  prev_unit_price: number;
  unit_price: number;
  prev_unit_price_base: string;
  unit_price_base: string;
  price_change_pct: string;
  level: AlertLevel;
  /** Giá thùng không đổi mà giá thật vẫn tăng — popup phải nói rõ nguyên nhân là đổi cỡ đóng
   * gói, nếu không người xem sẽ tưởng hệ thống tính sai (M3.D-37). */
  pack_size_changed: boolean;
  prev_qty_base_per_unit: string | null;
  qty_base_per_unit: string;
};

/** Phiếu cùng NCC cùng ngày đã tồn tại (M3.D-11). */
export type DuplicateHint = {
  id: string;
  delivery_date: string;
  total_amount: number;
  created_by_name: string;
};

export type CreateResult =
  | { created: false; price_changes: PriceChange[]; duplicate: DuplicateHint | null }
  | { created: true; delivery: SupplierDelivery; lines: SupplierDeliveryLine[] };

/** Duyệt phiếu CHỜ DUYỆT (2026-10-26) — hai nhịp y như `CreateResult`: nhịp một trả các dòng
 * lệch giá chưa được đồng ý và KHÔNG ghi gì, nhịp hai gửi kèm những mặt hàng đã bấm đồng ý. */
export type ConfirmResult =
  | { confirmed: false; price_changes: PriceChange[] }
  | { confirmed: true; delivery: SupplierDelivery };

/** Dòng phiếu đã lưu → đầu vào của `prepareLines`, để so lại với bảng giá HIỆN TẠI.
 *
 * Phiếu nháp lập sáng, chiều có phiếu khác của cùng NCC được duyệt thì `prev_*` lưu lúc lập đã
 * cũ: so theo nó là báo "tăng 12%" trong khi so với lần nhập gần nhất thật ra không đổi đồng
 * nào (chủ quán chốt 2026-10-26: tính lại lúc duyệt). */
export function dongThanhInput(
  l: Pick<
    SupplierDeliveryLine,
    'ingredient_id' | 'purchase_unit_snapshot' | 'qty_base_per_unit_snapshot' | 'qty_purchase' | 'unit_price'
  >,
): DeliveryLineInput {
  return {
    ingredient_id: l.ingredient_id,
    purchase_unit: l.purchase_unit_snapshot,
    qty_base_per_unit: Number(l.qty_base_per_unit_snapshot),
    qty_purchase: Number(l.qty_purchase),
    unit_price: l.unit_price,
  };
}

/** Dòng vượt ngưỡng mà người duyệt CHƯA bấm đồng ý — cùng luật với `create()`: so từng mặt
 * hàng, không tin một cờ "đã xác nhận". */
export function chuaDongYGia(changes: PriceChange[], approved_ingredient_ids: string[] = []): PriceChange[] {
  const approved = new Set(approved_ingredient_ids);
  return changes.filter((c) => c.level !== 'none' && !approved.has(c.ingredient_id));
}

/** Ảnh phiếu TRƯỚC khi sửa, gói vào response để nhật ký giữ được cả hai bản.
 *
 * `audit.interceptor` chỉ lưu `after_json` = response body; nó không có móc nào để chụp trạng
 * thái trước. Nhét bản gốc vào response là cách duy nhất để /admin/audit trả lời được câu
 * "phiếu này bị sửa gì" mà không phải thêm bảng lịch sử riêng. */
export type DeliverySnapshot = {
  delivery_date: string;
  note: string | null;
  total_amount: number;
  lines: {
    ingredient_name: string;
    purchase_unit: string;
    qty_purchase: string;
    unit_price: number;
    amount: number;
  }[];
};

export type UpdateResult =
  | { updated: false; price_changes: ReplayPriceChange[] }
  | {
      updated: true;
      delivery: SupplierDelivery;
      lines: SupplierDeliveryLine[];
      /** Bản trước khi sửa — xem `DeliverySnapshot`. */
      replaced: DeliverySnapshot;
    };

/** Ném ra để cuộn ngược transaction khi bản sửa có dòng lệch giá chưa được duyệt.
 *
 * Vì sao dùng transaction + rollback thay vì "thử tính trước rồi mới ghi": biến động giá của
 * phiếu đang sửa chỉ tính đúng SAU khi phát lại cả chuỗi (giá tham chiếu hiện tại đang chứa
 * đóng góp của chính phiếu này — so với nó là so với chính mình). Ghi rồi phát lại rồi soát,
 * cuộn ngược nếu chưa duyệt, là cách duy nhất để nhịp "hỏi trước" dùng ĐÚNG con số của nhịp ghi. */
class UnapprovedPriceChanges extends Error {
  constructor(readonly changes: ReplayPriceChange[]) {
    super('unapproved price changes');
  }
}

@Injectable()
export class DeliveriesService {
  constructor(
    @InjectRepository(Supplier) private readonly supplierRepo: Repository<Supplier>,
    @InjectRepository(SupplierItem) private readonly itemRepo: Repository<SupplierItem>,
    @InjectRepository(SupplierDelivery) private readonly deliveryRepo: Repository<SupplierDelivery>,
    @InjectRepository(SupplierDeliveryLine) private readonly lineRepo: Repository<SupplierDeliveryLine>,
    @InjectRepository(SupplierDeliveryPhoto)
    private readonly photoRepo: Repository<SupplierDeliveryPhoto>,
    @InjectRepository(Ingredient) private readonly ingredientRepo: Repository<Ingredient>,
    private readonly ingredients: IngredientsService,
    private readonly ds: DataSource,
  ) {}

  /** Hôm nay theo giờ Việt Nam, 'YYYY-MM-DD'.
   *
   * Không dùng ngày của máy chủ: VPS chạy UTC nên từ 0h đến 7h sáng giờ VN nó vẫn coi là "hôm
   * qua" — phiếu nhập rau lúc 5h sáng sẽ rơi nhầm sang ngày trước và báo cáo kỳ lệch. */
  static today(): string {
    return todayVn();
  }

  /** Danh sách phiếu nhập, kèm tên các mặt hàng của từng phiếu.
   *
   * `items` sinh ra cho ô tìm kiếm ở tab "Phiếu nhập": gõ "cá" phải ra mọi phiếu CÓ CHỨA cá.
   * Không có sẵn tên món ở đây thì màn hình buộc phải gọi `/supplier-deliveries/:id` cho từng
   * phiếu — hàng trăm lượt gọi cho một lần gõ phím.
   */
  async list(opts: {
    supplier_id?: string;
    from?: string;
    to?: string;
    limit?: number;
  } = {}): Promise<Array<SupplierDelivery & { supplier_name: string; items: string[] }>> {
    const qb = this.deliveryRepo.createQueryBuilder('d');
    if (opts.supplier_id) qb.andWhere('d.supplier_id = :sid', { sid: opts.supplier_id });
    if (opts.from) qb.andWhere('d.delivery_date >= :from', { from: opts.from });
    if (opts.to) qb.andWhere('d.delivery_date <= :to', { to: opts.to });
    const rows = await qb
      // Cùng ngày thì phiếu nhập sau nằm trên — nhân viên vừa nhập xong muốn thấy nó ngay đầu
      // danh sách để đối chiếu, không phải cuộn tìm.
      .orderBy('d.delivery_date', 'DESC')
      .addOrderBy('d.created_at', 'DESC')
      .limit(opts.limit ?? 200)
      .getMany();
    if (rows.length === 0) return [];

    const [suppliers, itemsOf] = await Promise.all([
      this.supplierRepo.find({
        where: { id: In([...new Set(rows.map((r) => r.supplier_id))]) },
      }),
      this.itemNamesOf(rows.map((r) => r.id)),
    ]);
    const names = new Map(suppliers.map((s) => [s.id, s.name]));
    return rows.map((r) => ({
      ...r,
      delivery_date: toDateString(r.delivery_date) ?? '',
      supplier_name: names.get(r.supplier_id) ?? '(đã xoá)',
      items: itemsOf.get(r.id) ?? [],
    }));
  }

  /** Số phiếu đang chờ duyệt — con số đỏ trên mục NCC ở nav admin (2026-10-23).
   *
   * Một câu COUNT chứ không bắt màn hình kéo cả danh sách phiếu: badge sống ở mọi trang và poll
   * đều đặn, cùng lý do với `/orders/open-count`. */
  async pendingCount(): Promise<number> {
    return this.deliveryRepo.count({
      where: { status: In(['PENDING_REVIEW', 'PENDING_PRICE']) },
    });
  }

  /** Tên mặt hàng của một loạt phiếu, gom theo `delivery_id`.
   *
   * Đọc `ingredient_name_snapshot` chứ không join sang `ingredients`: tìm kiếm phải khớp đúng
   * cái tên đã ghi trên phiếu, kể cả khi mặt hàng sau đó đổi tên hoặc bị xoá.
   *
   * Cắt id thành từng mẻ: danh sách có thể lên tới cả nghìn phiếu, dán ngần ấy id vào MỘT câu
   * `IN (...)` là tự tạo truy vấn dài vài chục nghìn ký tự.
   */
  private async itemNamesOf(deliveryIds: string[]): Promise<Map<string, string[]>> {
    const byDelivery = new Map<string, string[]>();
    const CO_ME = 300;
    for (let i = 0; i < deliveryIds.length; i += CO_ME) {
      const lines = await this.lineRepo.find({
        where: { delivery_id: In(deliveryIds.slice(i, i + CO_ME)) },
        select: { delivery_id: true, ingredient_name_snapshot: true },
      });
      for (const l of lines) {
        const arr = byDelivery.get(l.delivery_id);
        if (arr) arr.push(l.ingredient_name_snapshot);
        else byDelivery.set(l.delivery_id, [l.ingredient_name_snapshot]);
      }
    }
    return byDelivery;
  }

  async get(id: string): Promise<{
    delivery: SupplierDelivery & { supplier_name: string };
    lines: SupplierDeliveryLine[];
    photos: SupplierDeliveryPhoto[];
  }> {
    const d = await this.deliveryRepo.findOne({ where: { id } });
    if (!d) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
    const [supplier, lines, photos] = await Promise.all([
      this.supplierRepo.findOne({ where: { id: d.supplier_id } }),
      this.lineRepo.find({ where: { delivery_id: id }, order: { created_at: 'ASC' } }),
      this.photoRepo.find({ where: { delivery_id: id }, order: { created_at: 'ASC' } }),
    ]);
    return {
      delivery: {
        ...d,
        delivery_date: toDateString(d.delivery_date) ?? '',
        supplier_name: supplier?.name ?? '(đã xoá)',
      },
      lines: dangChoDuyet(d) ? await this.soGiaHienTai(d.supplier_id, lines) : lines,
      photos,
    };
  }

  /** Phiếu CHỜ DUYỆT: thay `prev_*` / `price_change_pct` lưu lúc lập bằng số so với bảng giá
   * hiện tại — đúng con số mà `confirm()` sẽ hỏi. Màn chi tiết hiện một đằng, bấm Duyệt hỏi
   * một nẻo thì người duyệt hết tin cả hai. Không ghi gì xuống DB.
   *
   * Tính lại hỏng (mặt hàng đã bị xoá…) thì trả số đã lưu: màn chi tiết là màn ĐỌC, không được
   * vì một dòng mà mở không lên. */
  private async soGiaHienTai(
    supplier_id: string,
    lines: SupplierDeliveryLine[],
  ): Promise<SupplierDeliveryLine[]> {
    try {
      const prepared = await this.prepareLines(supplier_id, lines.map(dongThanhInput));
      return lines.map((l, i) => ({ ...l, ...giaSoSanh(prepared[i]) }));
    } catch {
      return lines;
    }
  }

  /** Gắn ảnh vào phiếu. Ảnh đã được resize/nén và ghi đĩa trước khi vào đây — tham số là URL
   * công khai, không phải bytes.
   *
   * Gắn được vào phiếu Ở BẤT KỲ trạng thái nào, kể cả CONFIRMED: ảnh là bằng chứng chứ không
   * phải số liệu, thêm ảnh không đụng tới kho hay công nợ. Chặn ở đây chỉ tạo ra tình huống
   * "quên chụp hoá đơn, phiếu đã duyệt, thôi khỏi lưu". */
  async addPhotos(deliveryId: string, urls: string[]): Promise<SupplierDeliveryPhoto[]> {
    const d = await this.deliveryRepo.findOne({ where: { id: deliveryId } });
    if (!d) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
    const rows = urls.map((url) => this.photoRepo.create({ delivery_id: deliveryId, url }));
    return this.photoRepo.save(rows);
  }

  /** Soát quyền của người lập nháp với một phiếu. Controller gọi TRƯỚC khi ghi ảnh ra đĩa: soát
   * sau thì ảnh của một request bị từ chối vẫn nằm lại trên đĩa mà không phiếu nào trỏ tới. */
  async assertDuocSua(deliveryId: string, actor: Actor): Promise<void> {
    const d = await this.deliveryRepo.findOne({ where: { id: deliveryId } });
    if (!d) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
    assertNhapCuaMinh(d, actor);
  }

  async listPhotos(deliveryId: string): Promise<SupplierDeliveryPhoto[]> {
    return this.photoRepo.find({ where: { delivery_id: deliveryId }, order: { created_at: 'ASC' } });
  }

  /** Xoá một ảnh khỏi phiếu.
   *
   * CHỈ xoá dòng trong DB, KHÔNG xoá file trên đĩa. Cố ý: một tấm ảnh vài chục KB không đáng để
   * đánh đổi lấy rủi ro xoá nhầm file mà một phiếu khác đang trỏ tới, và ảnh mồ côi thì dọn được
   * bằng tay bất cứ lúc nào — ngược lại thì không. */
  async deletePhoto(photoId: string, actor: Actor): Promise<{ deleted: true }> {
    const ph = await this.photoRepo.findOne({ where: { id: photoId } });
    if (!ph) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ảnh không tồn tại' });
    await this.assertDuocSua(ph.delivery_id, actor);
    await this.photoRepo.delete({ id: photoId });
    return { deleted: true };
  }

  /** Tạo phiếu nhập. Xem docblock đầu file về luồng hai nhịp.
   *
   * `approved_ingredient_ids` là danh sách mặt hàng người dùng đã bấm đồng ý ở popup. Server đối
   * chiếu lại: dòng nào cần duyệt mà KHÔNG có trong danh sách thì quay về nhịp một. Không dùng
   * một cờ boolean "đã xác nhận" — cờ đó chỉ chứng minh người dùng đã bấm một cái nút nào đó,
   * không chứng minh họ nhìn thấy đúng những dòng này.
   */
  async create(
    input: {
      supplier_id: string;
      delivery_date?: string;
      note?: string | null;
      lines: DeliveryLineInput[];
      approved_ingredient_ids?: string[];
      allow_duplicate?: boolean;
    },
    actor: Actor,
  ): Promise<CreateResult> {
    const supplier = await this.supplierRepo.findOne({ where: { id: input.supplier_id } });
    if (!supplier || !supplier.is_active) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Nhà cung cấp không tồn tại' });
    }
    if (!input.lines?.length) {
      throw new BadRequestException({ code: 'BAD_INPUT', message: 'Phiếu chưa có mặt hàng nào' });
    }
    const delivery_date = input.delivery_date || DeliveriesService.today();
    // Chặn NGAY, trước mọi lượt đọc DB: phiếu ghi nhầm sang năm sau nằm ngoài mọi kỳ báo cáo
    // trong khi công nợ đã cộng tiền của nó. Xem `delivery-date.ts`.
    assertNotFutureDate(delivery_date, DeliveriesService.today(), {
      code: 'DELIVERY_DATE_FUTURE',
      nhan: 'Ngày giao',
      viSao: 'Phiếu nhập chỉ ghi hàng ĐÃ về.',
    });

    if (chiLapNhap(actor)) return this.createDraft({ ...input, delivery_date }, actor);

    const prepared = await this.prepareLines(input.supplier_id, input.lines);

    // Dòng cần duyệt = vượt ngưỡng. Đối chiếu với danh sách người dùng đã bấm đồng ý.
    const approved = new Set(input.approved_ingredient_ids ?? []);
    const unapproved = prepared.filter((p) => p.level !== 'none' && !approved.has(p.ingredient.id));

    const duplicate = input.allow_duplicate ? null : await this.findDuplicate(input.supplier_id, delivery_date);

    if (unapproved.length > 0 || duplicate) {
      return {
        created: false,
        price_changes: unapproved.map((p) => p.change),
        duplicate,
      };
    }

    return this.ds.transaction(async (mgr) => {
      const deliveries = mgr.getRepository(SupplierDelivery);
      const lines = mgr.getRepository(SupplierDeliveryLine);
      const items = mgr.getRepository(SupplierItem);

      await this.applyKindFlags(mgr, input.lines, prepared);
      const total_amount = prepared.reduce((sum, p) => sum + p.amounts.amount, 0);
      const delivery = await deliveries.save(
        deliveries.create({
          supplier_id: input.supplier_id,
          delivery_date,
          // Nhân viên nhập hộ thì chính họ đang cầm hàng và đếm — không còn ai để "kiểm" nữa
          // (M3.D-07). Phiếu do NCC tự gửi ở bước 3 sẽ vào `PENDING_REVIEW`.
          status: 'CONFIRMED',
          source: 'STAFF',
          created_by_user_id: actor.id,
          created_by_name: actor.full_name,
          note: input.note?.trim() || null,
          total_amount,
        }),
      );

      const saved: SupplierDeliveryLine[] = [];
      for (const p of prepared) {
        saved.push(
          await lines.save(
            lines.create({
              delivery_id: delivery.id,
              ingredient_id: p.ingredient.id,
              ingredient_name_snapshot: p.ingredient.name,
              unit_snapshot: p.ingredient.unit,
              purchase_unit_snapshot: p.purchase_unit,
              qty_base_per_unit_snapshot: String(p.qty_base_per_unit),
              qty_purchase: String(p.qty_purchase),
              unit_price: p.unit_price,
              amount: p.amounts.amount,
              qty_base: String(p.amounts.qty_base),
              unit_price_base: String(p.amounts.unit_price_base),
              prev_unit_price_base: p.prev?.last_unit_price_base ?? null,
              price_change_pct: p.pct === null ? null : String(p.pct),
              prev_qty_base_per_unit: p.prev?.qty_base_per_unit ?? null,
              // Chỉ ghi người duyệt lên dòng THẬT SỰ phải duyệt. Ghi lên mọi dòng thì cột này mất
              // nghĩa: sáu tháng sau không phân biệt được "ai đó đã cân nhắc mức giá này" với
              // "dòng này vốn chẳng có gì để cân nhắc".
              price_approved_by_user_id: p.level === 'none' ? null : actor.id,
            }),
          ),
        );

      }

      // Giá tham chiếu chỉ dịch theo phiếu ĐÃ DUYỆT — xem `applyItemReferences`.
      await applyItemReferences(items, input.supplier_id, delivery_date, saved);

      // Đóng dấu công nợ SAU phiếu này. Phải ở đây, sau khi phiếu đã `save`: `balanceNow` cộng
      // cả phiếu vừa ghi, đúng con số màn hình sẽ báo ngay khi nhân viên bấm lưu xong.
      delivery.balance_after_snapshot = await this.balanceNow(mgr, input.supplier_id);
      await deliveries.update(delivery.id, {
        balance_after_snapshot: delivery.balance_after_snapshot,
      });

      return { created: true, delivery, lines: saved };
    });
  }

  /** Phiếu NHÁP của role Báo cáo (chủ quán chốt 2026-10-23) — vào `PENDING_*`, admin duyệt mới
   * vào kho và công nợ.
   *
   * Khác đường admin ở hai chỗ:
   * 1. Không có popup duyệt giá: người lập nháp không được tự quyết giá mới, cùng lý lẽ với NCC
   *    tự gửi (M3.D-26). Lệch giá thì phiếu dừng ở `PENDING_PRICE`, admin xem lúc duyệt.
   * 2. Không tạo được mặt hàng mới — xem `assertKhongHangMoi`.
   *
   * Vẫn GIỮ cảnh báo trùng phiếu (M3.D-11): người lập nháp cũng có thể nhập đôi, và báo ngay lúc
   * nhập rẻ hơn hẳn để admin tự phát hiện lúc duyệt.
   *
   * Ngày giao chọn được (khác NCC tự gửi): người nhận hàng hay tối mới ngồi nhập phiếu của sáng. */
  private async createDraft(
    input: {
      supplier_id: string;
      delivery_date: string;
      note?: string | null;
      lines: DeliveryLineInput[];
      allow_duplicate?: boolean;
    },
    actor: Actor,
  ): Promise<CreateResult> {
    assertKhongHangMoi(input.lines, actor);
    const duplicate = input.allow_duplicate
      ? null
      : await this.findDuplicate(input.supplier_id, input.delivery_date);
    if (duplicate) return { created: false, price_changes: [], duplicate };

    const { delivery, lines } = await this.insertPending(
      input.supplier_id,
      input.delivery_date,
      input,
      { source: 'STAFF', actor },
    );
    return { created: true, delivery, lines };
  }

  /** NCC tự gửi phiếu (bước 4). KHÔNG vào kho ngay — nó là ĐỀ NGHỊ (M3.D-08).
   *
   * Khác đường nhân viên nhập hộ ở ba chỗ, và cả ba đều cố ý:
   * 1. Không có popup duyệt giá. NCC không được tự quyết giá mới (M3.D-26) — lệch giá thì phiếu
   *    dừng ở `PENDING_PRICE` cho quán xử lý, chứ không phải hỏi chính người đang bán.
   * 2. Ngày giao luôn là hôm nay: NCC không sửa được ngày, tránh phiếu lùi ngày vào kỳ đã chốt.
   * 3. Không cập nhật `supplier_items` — mốc giá chỉ dịch khi quán duyệt.
   */
  async submitBySupplier(
    supplier_id: string,
    input: { note?: string | null; lines: DeliveryLineInput[] },
  ): Promise<{ delivery: SupplierDelivery; lines: SupplierDeliveryLine[] }> {
    return this.insertPending(supplier_id, DeliveriesService.today(), input, {
      source: 'SUPPLIER',
      actor: null,
    });
  }

  /** Ghi một phiếu CHỜ DUYỆT — chung cho NCC tự gửi và phiếu nháp của role Báo cáo.
   *
   * Hai đường đó giống nhau ở đúng những chỗ quan trọng: không popup duyệt giá (lệch giá thì dừng
   * ở `PENDING_PRICE` cho admin xử lý), không dịch `supplier_items`, không đóng dấu công nợ. Một
   * chỗ ghi duy nhất thì không có đường cho hai luồng "chờ duyệt" lệch nhau.
   *
   * Vẫn lưu `prev_*` / `price_change_pct` lúc ghi: admin mở phiếu ra duyệt cần thấy dòng nào lệch
   * bao nhiêu so với lần trước — đó chính là lý do có bước duyệt. */
  private async insertPending(
    supplier_id: string,
    delivery_date: string,
    input: { note?: string | null; lines: DeliveryLineInput[] },
    nguon: { source: DeliverySource; actor: Actor | null },
  ): Promise<{ delivery: SupplierDelivery; lines: SupplierDeliveryLine[] }> {
    if (!input.lines?.length) {
      throw new BadRequestException({ code: 'BAD_INPUT', message: 'Phiếu chưa có mặt hàng nào' });
    }
    const prepared = await this.prepareLines(supplier_id, input.lines);
    const flagged = prepared.some((p) => p.level !== 'none');

    return this.ds.transaction(async (mgr) => {
      const deliveries = mgr.getRepository(SupplierDelivery);
      const lines = mgr.getRepository(SupplierDeliveryLine);

      const delivery = await deliveries.save(
        deliveries.create({
          supplier_id,
          delivery_date,
          status: flagged ? 'PENDING_PRICE' : 'PENDING_REVIEW',
          source: nguon.source,
          created_by_user_id: nguon.actor?.id ?? null,
          created_by_name: nguon.actor?.full_name ?? '',
          note: input.note?.trim() || null,
          total_amount: prepared.reduce((sum, p) => sum + p.amounts.amount, 0),
        }),
      );

      return { delivery, lines: await this.savePendingLines(lines, delivery.id, prepared) };
    });
  }

  /** Ghi dòng của một phiếu CHỜ DUYỆT. `price_approved_by_user_id` để trống — người duyệt được
   * đóng dấu ở `confirm()`, không phải lúc ghi. */
  private async savePendingLines(
    lines: Repository<SupplierDeliveryLine>,
    delivery_id: string,
    prepared: Awaited<ReturnType<DeliveriesService['prepareLines']>>,
  ): Promise<SupplierDeliveryLine[]> {
    const saved: SupplierDeliveryLine[] = [];
    for (const p of prepared) {
      saved.push(
        await lines.save(
          lines.create({
            delivery_id,
            ingredient_id: p.ingredient.id,
            ingredient_name_snapshot: p.ingredient.name,
            unit_snapshot: p.ingredient.unit,
            purchase_unit_snapshot: p.purchase_unit,
            qty_base_per_unit_snapshot: String(p.qty_base_per_unit),
            qty_purchase: String(p.qty_purchase),
            unit_price: p.unit_price,
            amount: p.amounts.amount,
            qty_base: String(p.amounts.qty_base),
            unit_price_base: String(p.amounts.unit_price_base),
            prev_unit_price_base: p.prev?.last_unit_price_base ?? null,
            price_change_pct: p.pct === null ? null : String(p.pct),
            prev_qty_base_per_unit: p.prev?.qty_base_per_unit ?? null,
            price_approved_by_user_id: null,
          }),
        ),
      );
    }
    return saved;
  }

  /** Sửa một phiếu CÒN CHỜ DUYỆT (2026-10-23) — người lập nháp sửa phiếu của mình, hoặc admin
   * chỉnh số trước khi bấm Duyệt.
   *
   * Khác hẳn `update()` của phiếu đã vào sổ: phiếu chờ duyệt không nằm trong chuỗi giá (chuỗi chỉ
   * gồm phiếu `CONFIRMED`), nên không phát lại gì và không có nhịp hỏi giá — so với lần trước
   * bằng bảng giá hiện tại là đúng, y như lúc nó được tạo. Trạng thái tính lại theo bản mới:
   * sửa hết dòng lệch giá thì phiếu về `PENDING_REVIEW`, thêm dòng lệch thì sang `PENDING_PRICE`. */
  private async updatePending(
    existing: SupplierDelivery,
    input: { delivery_date: string; note?: string | null; lines: DeliveryLineInput[] },
  ): Promise<UpdateResult> {
    const replaced = await this.snapshot(existing);
    const prepared = await this.prepareLines(existing.supplier_id, input.lines);
    const flagged = prepared.some((p) => p.level !== 'none');

    return this.ds.transaction(async (mgr) => {
      const deliveries = mgr.getRepository(SupplierDelivery);
      const lineRepo = mgr.getRepository(SupplierDeliveryLine);

      await lineRepo.delete({ delivery_id: existing.id });
      await deliveries.update(existing.id, {
        delivery_date: input.delivery_date,
        note: input.note?.trim() || null,
        total_amount: prepared.reduce((sum, p) => sum + p.amounts.amount, 0),
        status: flagged ? 'PENDING_PRICE' : 'PENDING_REVIEW',
      });
      const lines = await this.savePendingLines(lineRepo, existing.id, prepared);
      const delivery = (await deliveries.findOne({ where: { id: existing.id } }))!;
      return { updated: true as const, delivery, lines, replaced };
    });
  }


  /** Công nợ NCC tại đúng thời điểm này, đọc trong CÙNG transaction đang ghi phiếu.
   *
   * Lặp lại đẳng thức của `balance.ts` (nợ cũ + Σ phiếu đã duyệt − Σ đã trả) chứ không gọi
   * `PaymentsService`: hàm kia đọc ngoài transaction nên sẽ KHÔNG thấy phiếu vừa `save` mấy dòng
   * trước, và snapshot sẽ thiếu đúng cái phiếu đang tạo. Chạy bằng SUM dưới SQL vì ở đây chỉ cần
   * một con số, không cần từng dòng.
   */
  private async balanceNow(mgr: EntityManager, supplier_id: string): Promise<number> {
    const sumOf = async (
      repo: Repository<SupplierDelivery> | Repository<SupplierPayment>,
      alias: string,
      col: string,
      extra?: string,
    ) => {
      const qb = repo
        .createQueryBuilder(alias)
        .select(`SUM(${alias}.${col})`, 'total')
        .where(`${alias}.supplier_id = :supplier_id`, { supplier_id });
      if (extra) qb.andWhere(extra);
      const row = await qb.getRawOne<{ total: string | null }>();
      return Number(row?.total ?? 0);
    };

    const supplier = await mgr.getRepository(Supplier).findOne({ where: { id: supplier_id } });
    const [purchased, paid] = await Promise.all([
      // Chỉ phiếu ĐÃ DUYỆT vào công nợ — cùng điều kiện với `PaymentsService.balances()`.
      sumOf(mgr.getRepository(SupplierDelivery), 'd', 'total_amount', "d.status = 'CONFIRMED'"),
      // Chỉ lần trả ĐÃ DUYỆT — nháp của role Báo cáo chưa trừ nợ (2026-12-21).
      sumOf(mgr.getRepository(SupplierPayment), 'p', 'amount', "p.status = 'CONFIRMED'"),
    ]);
    return Number(supplier?.opening_balance ?? 0) + purchased - paid;
  }

  /** Quán duyệt một phiếu NCC gửi → vào kho và vào công nợ (M3.D-08, 41).
   *
   * Đây là chỗ `supplier_items` mới được dịch mốc giá, và cũng là chỗ đóng dấu ai chịu trách
   * nhiệm cho mức giá lệch.
   */
  /** Duyệt phiếu chờ → vào kho và công nợ.
   *
   * Trước 2026-10-26 nút Duyệt duyệt thẳng, không nói gì về giá: phiếu nháp của role Báo cáo và
   * phiếu NCC tự gửi đều KHÔNG có popup đổi giá lúc lập (người lập không được tự quyết giá), nên
   * giá tăng/giảm lọt vào sổ mà không ai nhìn thấy. Giờ đi hai nhịp y như `create()`, và so với
   * bảng giá LÚC DUYỆT chứ không phải lúc lập — xem `dongThanhInput`. */
  async confirm(id: string, actor: Actor, approved_ingredient_ids: string[] = []): Promise<ConfirmResult> {
    const existing = await this.deliveryRepo.findOne({ where: { id } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
    if (existing.status === 'CONFIRMED') return { confirmed: true, delivery: existing };
    if (existing.status === 'CANCELLED') {
      throw new BadRequestException({ code: 'BAD_STATE', message: 'Phiếu đã huỷ, không duyệt được' });
    }

    const stored = await this.lineRepo.find({ where: { delivery_id: id } });
    const prepared = await this.prepareLines(existing.supplier_id, stored.map(dongThanhInput));
    const unapproved = chuaDongYGia(prepared.map((p) => p.change), approved_ingredient_ids);
    if (unapproved.length > 0) return { confirmed: false, price_changes: unapproved };

    return this.ds.transaction(async (mgr) => {
      const deliveries = mgr.getRepository(SupplierDelivery);
      const lineRepo = mgr.getRepository(SupplierDeliveryLine);
      const items = mgr.getRepository(SupplierItem);

      const d = await deliveries.findOne({ where: { id } });
      if (!d) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
      if (d.status === 'CONFIRMED') return { confirmed: true as const, delivery: d };
      if (d.status === 'CANCELLED') {
        throw new BadRequestException({ code: 'BAD_STATE', message: 'Phiếu đã huỷ, không duyệt được' });
      }

      const lines = await lineRepo.find({ where: { delivery_id: id } });
      // Khớp theo mặt hàng chứ không theo thứ tự: dòng lưu cùng một giây thì `created_at` hoà
      // nhau và hai lượt đọc có thể ra hai thứ tự khác. Một mặt hàng chỉ có một dòng/phiếu.
      const theoHang = new Map(prepared.map((p) => [p.ingredient.id, p]));
      // Ghi lại mốc so sánh LÚC DUYỆT (thay số lưu lúc lập), và đóng dấu người duyệt lên đúng
      // những dòng vượt ngưỡng — cùng lý lẽ với `create()`.
      for (const l of lines) {
        const p = theoHang.get(l.ingredient_id);
        if (!p) continue;
        await lineRepo.update(l.id, {
          ...giaSoSanh(p),
          price_approved_by_user_id: p.level === 'none' ? null : actor.id,
        });
      }

      d.status = 'CONFIRMED';
      await deliveries.save(d);
      await applyItemReferences(items, d.supplier_id, toDateString(d.delivery_date) ?? '', lines);

      // Phiếu NCC gửi chỉ vào công nợ ở ĐÂY, nên đây mới là "lúc đó" của nó. Chỉ đóng dấu khi
      // cột còn trống: phiếu bị huỷ rồi duyệt lại vẫn phải giữ dấu vết của lần đầu.
      if (d.balance_after_snapshot === null) {
        d.balance_after_snapshot = await this.balanceNow(mgr, d.supplier_id);
        await deliveries.update(d.id, { balance_after_snapshot: d.balance_after_snapshot });
      }
      return { confirmed: true as const, delivery: d };
    });
  }

  /** Sửa một phiếu ĐÃ NHẬP (chủ quán yêu cầu 2026-09-07). Admin-only qua guard ở controller.
   *
   * Trước đây phiếu vào là vĩnh viễn: `cancel` chặn phiếu `CONFIRMED` vì "nó đã vào kho và công
   * nợ". Nhưng phiếu nhập sai đơn vị hoặc sai số vẫn là chuyện có thật, và cách duy nhất còn lại
   * là sửa thẳng DB — tệ hơn hẳn một đường sửa có nhật ký.
   *
   * Ba việc, đúng thứ tự này:
   * 1. Thay TOÀN BỘ dòng của phiếu (không sửa từng dòng): `prepareLines` tính lại mọi đẳng thức
   *    — kể cả hệ số quy đổi đơn vị, nên phiếu cũ nhập sai KG/g sửa lại là đúng luôn.
   * 2. `replayPriceHistory` phát lại cả chuỗi giá của NCC đó theo NGÀY GIAO.
   * 3. Soát dòng lệch giá của phiếu vừa sửa; chưa được duyệt thì cuộn ngược cả transaction.
   *
   * Trạng thái phiếu KHÔNG đổi: phiếu `CONFIRMED` sửa xong vẫn `CONFIRMED`. Đưa nó về chờ duyệt
   * lại là làm công nợ tụt xuống một cách vô hình cho tới khi có ai bấm duyệt.
   *
   * Phiếu CÒN CHỜ DUYỆT thì không đi ba bước trên mà rẽ sang `updatePending` (2026-10-23).
   */
  async update(
    id: string,
    input: {
      delivery_date?: string;
      note?: string | null;
      lines: DeliveryLineInput[];
      approved_ingredient_ids?: string[];
    },
    actor: Actor,
  ): Promise<UpdateResult> {
    const existing = await this.deliveryRepo.findOne({ where: { id } });
    if (!existing) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
    }
    if (existing.status === 'CANCELLED') {
      throw new BadRequestException({
        code: 'BAD_STATE',
        message: 'Phiếu đã huỷ — sửa nó là làm sống lại một phiếu ai đó đã bỏ. Nhập phiếu mới.',
      });
    }
    if (!input.lines?.length) {
      throw new BadRequestException({ code: 'BAD_INPUT', message: 'Phiếu chưa có mặt hàng nào' });
    }
    assertNhapCuaMinh(existing, actor);
    assertKhongHangMoi(input.lines, actor);
    // NCC KHÔNG đổi được: chuyển phiếu sang NCC khác là viết lại công nợ của hai bên cùng lúc,
    // và mọi giá tham chiếu của cả hai. Muốn vậy thì huỷ phiếu rồi nhập lại ở NCC đúng.
    const supplier_id = existing.supplier_id;
    const delivery_date = input.delivery_date || toDateString(existing.delivery_date) || DeliveriesService.today();
    // Cùng luật với lúc tạo. Thiếu dòng này thì tạo bị chặn mà sửa lại lọt — và sửa phiếu còn
    // kéo theo `replayPrices()` phát lại cả chuỗi giá của NCC theo một mốc ngày sai.
    assertNotFutureDate(delivery_date, DeliveriesService.today(), {
      code: 'DELIVERY_DATE_FUTURE',
      nhan: 'Ngày giao',
      viSao: 'Phiếu nhập chỉ ghi hàng ĐÃ về.',
    });

    if (dangChoDuyet(existing)) {
      return this.updatePending(existing, { ...input, delivery_date });
    }

    const replaced = await this.snapshot(existing);
    const approved = new Set(input.approved_ingredient_ids ?? []);

    try {
      return await this.ds.transaction(async (mgr) => {
        const deliveries = mgr.getRepository(SupplierDelivery);
        const lineRepo = mgr.getRepository(SupplierDeliveryLine);
        // Không lấy repo `SupplierItem` ở đây: bảng giá do `replayPriceHistory` dựng lại từ
        // trạng thái cuối chuỗi, ghi thêm ở đây là hai chỗ cùng viết một bảng.

        const prepared = await this.prepareLines(supplier_id, input.lines);
        await this.applyKindFlags(mgr, input.lines, prepared);

        // Xoá hết dòng cũ rồi ghi lại: dòng bị bỏ khỏi phiếu phải biến mất khỏi tồn kho, mà
        // so từng dòng để biết cái nào bị bỏ thì phức tạp hơn mà không được gì.
        await lineRepo.delete({ delivery_id: id });

        const total_amount = prepared.reduce((sum, p) => sum + p.amounts.amount, 0);
        await deliveries.update(id, {
          delivery_date,
          note: input.note?.trim() || null,
          total_amount,
        });

        const saved: SupplierDeliveryLine[] = [];
        for (const p of prepared) {
          saved.push(
            await lineRepo.save(
              lineRepo.create({
                delivery_id: id,
                ingredient_id: p.ingredient.id,
                ingredient_name_snapshot: p.ingredient.name,
                unit_snapshot: p.ingredient.unit,
                purchase_unit_snapshot: p.purchase_unit,
                qty_base_per_unit_snapshot: String(p.qty_base_per_unit),
                qty_purchase: String(p.qty_purchase),
                unit_price: p.unit_price,
                amount: p.amounts.amount,
                qty_base: String(p.amounts.qty_base),
                unit_price_base: String(p.amounts.unit_price_base),
                // Bốn cột dưới đây do `replayPriceHistory` ghi đè ngay sau: giá trị ở đây tính
                // theo bảng giá HIỆN TẠI, mà bảng giá đó đang chứa đóng góp của chính phiếu này.
                prev_unit_price_base: null,
                price_change_pct: null,
                prev_qty_base_per_unit: null,
                price_approved_by_user_id: null,
              }),
            ),
          );
        }

        // Phát lại cả chuỗi, rồi mới biết phiếu này thật sự lệch giá bao nhiêu.
        const changes = await this.replayPriceHistory(mgr, supplier_id, actor);
        const mine = (changes.get(id) ?? []).filter((c) => !approved.has(c.ingredient_id));
        if (mine.length > 0) throw new UnapprovedPriceChanges(mine);

        const delivery = (await deliveries.findOne({ where: { id } }))!;
        const lines = await lineRepo.find({ where: { delivery_id: id }, order: { created_at: 'ASC' } });
        return { updated: true as const, delivery, lines, replaced };
      });
    } catch (err) {
      if (err instanceof UnapprovedPriceChanges) {
        return { updated: false, price_changes: err.changes };
      }
      throw err;
    }
  }

  /** Ảnh phiếu trước khi sửa, để nhét vào response cho nhật ký. Xem `DeliverySnapshot`. */
  private async snapshot(d: SupplierDelivery): Promise<DeliverySnapshot> {
    const lines = await this.lineRepo.find({ where: { delivery_id: d.id }, order: { created_at: 'ASC' } });
    return {
      delivery_date: toDateString(d.delivery_date) ?? '',
      note: d.note,
      total_amount: d.total_amount,
      lines: lines.map((l) => ({
        ingredient_name: l.ingredient_name_snapshot,
        purchase_unit: l.purchase_unit_snapshot,
        qty_purchase: l.qty_purchase,
        unit_price: l.unit_price,
        amount: l.amount,
      })),
    };
  }

  /** Phát lại chuỗi giá của một NCC rồi ghi kết quả xuống DB. Phép tính nằm ở `replayPrices`
   * (thuần, không DB) — ở đây chỉ đọc rows, gọi nó, ghi lại.
   *
   * Chỉ phiếu ĐÃ DUYỆT tham gia, cùng lý lẽ với `applyItemReferences`: phiếu NCC tự gửi mà chưa
   * ai kiểm thì không được dịch mốc giá.
   *
   * Trả về: id phiếu → dòng lệch giá quá ngưỡng, để caller soát nhịp duyệt.
   */
  private async replayPriceHistory(
    mgr: EntityManager,
    supplier_id: string,
    actor: Actor,
  ): Promise<Map<string, ReplayPriceChange[]>> {
    const deliveries = mgr.getRepository(SupplierDelivery);
    const lineRepo = mgr.getRepository(SupplierDeliveryLine);
    const items = mgr.getRepository(SupplierItem);

    // Sắp theo NGÀY GIAO rồi mới `created_at`: nhập bù phiếu hôm qua thì nó phải nằm đúng chỗ
    // của hôm qua trong chuỗi, không phải cuối chuỗi vì mới được nhập.
    const chainRows = await deliveries.find({
      where: { supplier_id, status: 'CONFIRMED' },
      order: { delivery_date: 'ASC', created_at: 'ASC' },
    });

    const chain: ReplayDelivery[] = [];
    const ingredientIds = new Set<string>();
    for (const d of chainRows) {
      const lines = await lineRepo.find({ where: { delivery_id: d.id }, order: { created_at: 'ASC' } });
      for (const l of lines) ingredientIds.add(l.ingredient_id);
      chain.push({
        id: d.id,
        delivery_date: toDateString(d.delivery_date) ?? '',
        lines: lines.map((l) => ({
          id: l.id,
          ingredient_id: l.ingredient_id,
          ingredient_name: l.ingredient_name_snapshot,
          base_unit: l.unit_snapshot,
          purchase_unit: l.purchase_unit_snapshot,
          qty_base_per_unit: l.qty_base_per_unit_snapshot,
          unit_price: l.unit_price,
          unit_price_base: l.unit_price_base,
          price_approved_by_user_id: l.price_approved_by_user_id,
        })),
      });
    }

    // Ngưỡng riêng của từng nguyên liệu (M3.D-23) — nạp một lần, không phải mỗi dòng một query.
    const thresholds = new Map<string, number | null>();
    if (ingredientIds.size > 0) {
      const ings = await mgr.getRepository(Ingredient).find({ where: { id: In([...ingredientIds]) } });
      for (const ing of ings) {
        thresholds.set(
          ing.id,
          ing.price_alert_threshold_pct === null ? null : Number(ing.price_alert_threshold_pct),
        );
      }
    }

    const { line_patches, refs, flagged } = replayPrices(chain, thresholds, actor.id);

    for (const [line_id, patch] of line_patches) {
      await lineRepo.update(line_id, patch);
    }

    // Dựng lại bảng giá từ trạng thái cuối chuỗi.
    const current = await items.find({ where: { supplier_id } });
    for (const row of current) {
      if (!refs.has(row.ingredient_id)) await items.delete(row.id);
    }
    for (const [ingredient_id, r] of refs) {
      const row = current.find((c) => c.ingredient_id === ingredient_id);
      if (row) await items.update(row.id, r);
      else await items.save(items.create({ supplier_id, ingredient_id, ...r }));
    }

    return flagged;
  }

  /** Huỷ phiếu. Giữ lại để truy vết chứ không xoá — phiếu biến mất là câu hỏi không ai trả lời
   * được ở lần đối chiếu sau. */
  async cancel(id: string, actor: Actor): Promise<SupplierDelivery> {
    const d = await this.deliveryRepo.findOne({ where: { id } });
    if (!d) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Phiếu nhập không tồn tại' });
    assertNhapCuaMinh(d, actor);
    if (d.status === 'CONFIRMED') {
      throw new BadRequestException({
        code: 'BAD_STATE',
        message: 'Phiếu đã duyệt rồi — không huỷ được, nó đã vào kho và công nợ',
      });
    }
    d.status = 'CANCELLED';
    return this.deliveryRepo.save(d);
  }

  /** Tính lại toàn bộ một phiếu: quy đổi, so với lần trước, xếp mức cảnh báo.
   *
   * Tách riêng vì chạy ở CẢ HAI nhịp của luồng tạo phiếu — nhịp một để dựng popup, nhịp hai để
   * ghi. Một chỗ tính duy nhất thì không có đường cho hai nhịp lệch nhau.
   */
  /** Ghi ô tick "Phụ" của từng dòng vào nguyên liệu (2026-10-22, chủ quán chốt "lưu khi bấm GỬI").
   *
   * Gọi TRONG transaction lưu phiếu, không phải ở `prepareLines`: lượt đầu của `create` chỉ dò
   * lệch giá rồi trả popup về, người dùng bấm Huỷ ở popup thì nhóm nguyên liệu không được đổi.
   * Với `update`, phiếu bị cuộn ngược vì lệch giá thì cờ này cuộn ngược theo.
   *
   * `prepared[i]` ứng đúng `inputs[i]` — `prepareLines` ném lỗi chứ không bỏ dòng nào.
   * Chỉ hai đường của AdminGuard (tạo + sửa phiếu) gọi hàm này; cổng NCC tự nhập không đi qua đây
   * nên NCC không đổi được nhóm nguyên liệu của quán. */
  private async applyKindFlags(
    mgr: EntityManager,
    inputs: DeliveryLineInput[],
    prepared: Array<{ ingredient: Ingredient }>,
  ): Promise<void> {
    const repo = mgr.getRepository(Ingredient);
    for (let i = 0; i < inputs.length; i++) {
      const ing = prepared[i]?.ingredient;
      if (!ing) continue;
      const now = kindOf(ing);
      const want = requestedKind(now, inputs[i]);
      if (!want || want === now) continue;
      const patch = kindPatch(want);
      await repo.update(ing.id, patch);
      Object.assign(ing, patch);
    }
  }

  private async prepareLines(supplier_id: string, inputs: DeliveryLineInput[]) {
    const prepared = [];
    // Mặt hàng trùng trong cùng một phiếu: hai dòng "rau muống" thì dòng sau ghi đè bảng giá của
    // dòng trước và tồn kho cộng hai lần. Chặn ngay, người nhập đang định sửa số lượng chứ không
    // phải thêm dòng — giống hệt lý do `recipe_lines` UNIQUE (món, nguyên liệu).
    const seen = new Set<string>();

    for (const raw of inputs) {
      const qty_purchase = Number(raw.qty_purchase);
      const unit_price = Number(raw.unit_price);
      const claimed_base_per_unit = Number(raw.qty_base_per_unit);
      const purchase_unit = (raw.purchase_unit ?? '').trim();

      if (!purchase_unit) {
        throw new BadRequestException({ code: 'BAD_INPUT', message: 'Thiếu đơn vị mua' });
      }
      if (!(qty_purchase > 0)) {
        throw new BadRequestException({ code: 'BAD_INPUT', message: 'Số lượng phải lớn hơn 0' });
      }
      if (!(unit_price >= 0)) {
        throw new BadRequestException({ code: 'BAD_INPUT', message: 'Đơn giá không hợp lệ' });
      }
      if (!(claimed_base_per_unit > 0)) {
        throw new BadRequestException({
          code: 'BAD_INPUT',
          message: `"${purchase_unit}" quy ra bao nhiêu đơn vị gốc? Hệ số phải lớn hơn 0`,
        });
      }

      const ingredient = await this.resolveIngredient(raw);
      if (seen.has(ingredient.id)) {
        throw new BadRequestException({
          code: 'DUPLICATE_LINE',
          message: `"${ingredient.name}" xuất hiện hai lần trong phiếu — gộp lại thành một dòng`,
        });
      }
      seen.add(ingredient.id);

      // Hệ số quy đổi TỰ TÍNH ở server, không tin số client gửi — cùng lý lẽ với `qty_base` và
      // `unit_price_base` (xem docblock `LineAmounts`). Bug production 2026-09-07: màn Nhập hàng
      // ghim cứng hệ số = 1 cho MỌI đơn vị, nên khai mặt hàng mới theo "KG" (đơn vị gốc lưu
      // xuống DB là 'g') làm tồn kho và giá gốc lệch đúng 1000 lần mà phiếu vẫn hiện đúng.
      //
      // Suy ra được thì hệ số của server THẮNG: client không có bảng đơn vị nên không có cách
      // nào biết 'KG' → 1000. Không suy ra được (đơn vị lạ kiểu "thùng", "mẹt" — cổng NCC tự gửi
      // vẫn khai được) thì mới dùng số người dùng khai.
      const derived_base_per_unit = baseUnitsPerUnit(purchase_unit, ingredient.unit);
      const qty_base_per_unit = derived_base_per_unit ?? claimed_base_per_unit;

      const amounts = computeLineAmounts({ qty_purchase, unit_price, qty_base_per_unit });
      const prev = await this.itemRepo.findOne({
        where: { supplier_id, ingredient_id: ingredient.id },
      });
      const prev_base = prev ? Number(prev.last_unit_price_base) : null;
      const pct = priceChangePct(prev_base, amounts.unit_price_base);
      // decimal về từ mysql2 là chuỗi — ép số ở đây, đúng một chỗ.
      const threshold =
        ingredient.price_alert_threshold_pct === null
          ? null
          : Number(ingredient.price_alert_threshold_pct);
      const level = alertLevel(pct, threshold);

      prepared.push({
        ingredient,
        purchase_unit,
        qty_base_per_unit,
        qty_purchase,
        unit_price,
        amounts,
        prev,
        pct,
        level,
        change: {
          ingredient_id: ingredient.id,
          ingredient_name: ingredient.name,
          base_unit: ingredient.unit,
          purchase_unit,
          prev_unit_price: prev?.last_unit_price ?? 0,
          unit_price,
          prev_unit_price_base: prev?.last_unit_price_base ?? '0',
          unit_price_base: String(amounts.unit_price_base),
          price_change_pct: String(pct ?? 0),
          level,
          pack_size_changed: packSizeChanged(
            prev ? Number(prev.qty_base_per_unit) : null,
            qty_base_per_unit,
          ),
          prev_qty_base_per_unit: prev?.qty_base_per_unit ?? null,
          qty_base_per_unit: String(qty_base_per_unit),
        } satisfies PriceChange,
      });
    }
    return prepared;
  }

  /** Mặt hàng có sẵn thì lấy ra, chưa có thì tạo tại chỗ (M3.D-13).
   *
   * Tạo mới BẮT BUỘC có đơn vị gốc (M3.D-16) — `IngredientsService` đã chặn đơn vị lạ, ở đây chỉ
   * cần chặn trường hợp bỏ trống để thông báo lỗi nói đúng chuyện đang xảy ra.
   */
  private async resolveIngredient(raw: DeliveryLineInput): Promise<Ingredient> {
    if (raw.ingredient_id) {
      const ing = await this.ingredientRepo.findOne({ where: { id: raw.ingredient_id } });
      if (!ing) {
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Mặt hàng không tồn tại' });
      }
      return ing;
    }
    const name = (raw.ingredient_name ?? '').trim();
    const unit = (raw.base_unit ?? '').trim();
    if (!name) {
      throw new BadRequestException({ code: 'BAD_INPUT', message: 'Thiếu tên mặt hàng' });
    }
    if (!unit) {
      throw new BadRequestException({
        code: 'BAD_INPUT',
        message: `"${name}" là mặt hàng mới — phải khai đơn vị tính (kg, lít, bó...)`,
      });
    }
    const { ingredient } = await this.ingredients.findOrCreate(name, unit);
    return ingredient;
  }

  /** Phiếu cùng NCC cùng ngày (M3.D-11) — không có cái này thì sinh phiếu đôi và tồn kho phồng
   * lên mà không ai biết. Chỉ gợi ý, không chặn: NCC giao hai chuyến trong ngày là chuyện có
   * thật, nên quyết định cuối cùng thuộc về người nhập. */
  private async findDuplicate(supplier_id: string, delivery_date: string): Promise<DuplicateHint | null> {
    const d = await this.deliveryRepo.findOne({
      where: { supplier_id, delivery_date },
      order: { created_at: 'DESC' },
    });
    if (!d) return null;
    return {
      id: d.id,
      delivery_date: toDateString(d.delivery_date) ?? delivery_date,
      total_amount: d.total_amount,
      created_by_name: d.created_by_name,
    };
  }
}

/** Ba cột "so với lần trước" của một dòng, tính từ kết quả `prepareLines`. */
function giaSoSanh(p: {
  prev: SupplierItem | null;
  pct: number | null;
}): Pick<SupplierDeliveryLine, 'prev_unit_price_base' | 'price_change_pct' | 'prev_qty_base_per_unit'> {
  return {
    prev_unit_price_base: p.prev?.last_unit_price_base ?? null,
    price_change_pct: p.pct === null ? null : String(p.pct),
    prev_qty_base_per_unit: p.prev?.qty_base_per_unit ?? null,
  };
}

/** Cập nhật bảng giá tham chiếu `supplier_items` từ các dòng của một phiếu (M3.D-18, 20).
 *
 * CHỈ gọi khi phiếu ở trạng thái đã duyệt. Phiếu NCC tự gửi mà chưa ai kiểm thì không được phép
 * dịch mốc giá: cho dịch thì NCC gửi một phiếu giá cao, lần sau hệ thống so với chính con số họ
 * vừa khai, và cảnh báo đổi giá im lặng — đúng cái nó sinh ra để chặn (M3.D-08, 26).
 */
async function applyItemReferences(
  items: Repository<SupplierItem>,
  supplier_id: string,
  delivery_date: string,
  lines: SupplierDeliveryLine[],
): Promise<void> {
  for (const l of lines) {
    const prev = await items.findOne({ where: { supplier_id, ingredient_id: l.ingredient_id } });
    const patch = {
      purchase_unit: l.purchase_unit_snapshot,
      qty_base_per_unit: l.qty_base_per_unit_snapshot,
      last_unit_price: l.unit_price,
      last_unit_price_base: l.unit_price_base,
      last_delivery_date: delivery_date,
    };
    if (prev) {
      // Nhập bù phiếu ngày cũ KHÔNG được ghi đè giá của lần giao mới hơn: mốc tham chiếu phải
      // luôn là lần giao gần nhất theo NGÀY GIAO, không phải theo thứ tự ai ngồi nhập trước.
      const prevDate = toDateString(prev.last_delivery_date) ?? '';
      if (prevDate > delivery_date) continue;
      await items.update(prev.id, patch);
    } else {
      await items.save(items.create({ supplier_id, ingredient_id: l.ingredient_id, ...patch }));
    }
  }
}
