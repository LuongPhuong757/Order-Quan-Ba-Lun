// Thanh toán cho NCC + công nợ (M3.D-39→41, bước 3 của Milestone 3).
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Supplier } from './entities/supplier.entity.js';
import { SupplierPayment, type PaymentMethod } from './entities/supplier-payment.entity.js';
import { SupplierDelivery } from './entities/supplier-delivery.entity.js';
import { toDateString } from './suppliers.service.js';
import { computeBalance, type SupplierBalance } from './balance.js';
import { assertNotFutureDate } from './future-date.js';
import { PaymentQrAccount } from '../settings/entities/payment-qr-account.entity.js';
import { resolvePaidFrom } from './paid-from.js';
import {
  assertKhongTrung,
  assertNhapTraCuaMinh,
  laNguoiGhiNhap,
  timTrung,
  trangThaiKhiGhi,
  TRUNG_LECH_NGAY,
  type PaymentLite,
} from './payment-draft.js';

/** `role` (2026-12-21): role Báo cáo ghi lần trả NHÁP — xem `payment-draft.ts`. */
export type Actor = { id: string; full_name: string; is_owner?: boolean; role?: string | null };

export type BalanceRow = SupplierBalance & { supplier_id: string };

/** Công nợ một NCC kèm những dòng đã cấu thành nên nó — để màn hình trả lời được câu "con số này
 * ở đâu ra". */
export type SupplierBalanceDetail = SupplierBalance & {
  opening_balance_note: string | null;
  /** `balance_after_snapshot`: công nợ đã đóng dấu lúc phiếu vào sổ, NULL với phiếu có trước
   *  2026-09-09. Xem docblock của cột trong `supplier-delivery.entity.ts`. */
  counted_deliveries: Array<{
    id: string;
    date: string;
    amount: number;
    source: string;
    balance_after_snapshot: number | null;
    /** Giờ phiếu vào máy (ms). Sổ dùng để xếp phiếu và lần trả CÙNG NGÀY theo thứ tự nhập. */
    created_at: number;
  }>;
  counted_payments: Array<{ id: string; date: string; amount: number; method: string }>;
  /** Tổng các lần trả NHÁP đang chờ duyệt (2026-12-21) — KHÔNG nằm trong `paid`/`balance`. Màn
   *  hình hiện dòng "Có Xđ đang chờ duyệt" để người đối chiếu không tưởng tiền đã trả bị mất. */
  pending_paid: number;
  pending_count: number;
};

@Injectable()
export class PaymentsService {
  constructor(
    @InjectRepository(Supplier) private readonly supplierRepo: Repository<Supplier>,
    @InjectRepository(SupplierPayment) private readonly paymentRepo: Repository<SupplierPayment>,
    @InjectRepository(SupplierDelivery) private readonly deliveryRepo: Repository<SupplierDelivery>,
    @InjectRepository(PaymentQrAccount) private readonly qrRepo: Repository<PaymentQrAccount>,
  ) {}

  /** Đọc mã QR theo id rồi để `resolvePaidFrom` quyết. Không có id thì khỏi gọi DB. */
  private async findQr(id: string | null | undefined): Promise<PaymentQrAccount | null> {
    if (!id) return null;
    return this.qrRepo.findOne({ where: { id } });
  }

  /** Công nợ của MỌI nhà cung cấp đang hoạt động.
   *
   * Hai câu GROUP BY cho toàn bộ danh sách, không phải hai câu cho mỗi NCC. Mốc số dư đầu kỳ
   * khác nhau theo từng NCC nên điều kiện cắt nằm ngay trong JOIN — cách duy nhất để giữ nó ở
   * một câu mà vẫn đúng cho từng người.
   */
  async balances(): Promise<Map<string, BalanceRow>> {
    const suppliers = await this.supplierRepo.find({ where: { is_active: true } });
    const out = new Map<string, BalanceRow>();
    if (suppliers.length === 0) return out;

    const purchased = await this.deliveryRepo
      .createQueryBuilder('d')
      .select('d.supplier_id', 'supplier_id')
      .addSelect('SUM(d.total_amount)', 'total')
      // Chỉ phiếu ĐÃ DUYỆT vào công nợ (M3.D-41): số NCC tự khai mà quán chưa kiểm không được
      // tự động thành nợ của quán.
      .where("d.status = 'CONFIRMED'")
      // KHÔNG lọc theo `opening_balance_date` nữa (2026-09-07) — số dư đầu kỳ là nợ cũ ngoài hệ
      // thống, mọi phiếu trong hệ thống đều là phát sinh. Xem docblock đầu `balance.ts`.
      .groupBy('d.supplier_id')
      .getRawMany<{ supplier_id: string; total: string | null }>();

    const paid = await this.paymentRepo
      .createQueryBuilder('p')
      .select('p.supplier_id', 'supplier_id')
      .addSelect('SUM(p.amount)', 'total')
      // Cùng lý lẽ với phiếu: MỌI lần trả đều trừ vào nợ, kể cả lần trả trước mốc số dư đầu kỳ.
      // Nhưng chỉ lần trả ĐÃ DUYỆT — nháp của role Báo cáo chưa trừ đồng nào (2026-12-21).
      .where("p.status = 'CONFIRMED'")
      .groupBy('p.supplier_id')
      .getRawMany<{ supplier_id: string; total: string | null }>();

    const pMap = new Map(purchased.map((r) => [r.supplier_id, Number(r.total ?? 0)]));
    const qMap = new Map(paid.map((r) => [r.supplier_id, Number(r.total ?? 0)]));

    for (const s of suppliers) {
      const opening_balance = Number(s.opening_balance ?? 0);
      const purchasedAmt = pMap.get(s.id) ?? 0;
      const paidAmt = qMap.get(s.id) ?? 0;
      out.set(s.id, {
        supplier_id: s.id,
        opening_balance,
        purchased: purchasedAmt,
        paid: paidAmt,
        balance: opening_balance + purchasedAmt - paidAmt,
        opening_balance_date: toDateString(s.opening_balance_date),
      });
    }
    return out;
  }

  /** Công nợ một NCC, KÈM danh sách đã cấu thành nên nó.
   *
   * Trả cả chi tiết chứ không chỉ con số tổng: "còn phải trả 4.250.000đ" mà không nói được gồm
   * phiếu nào, đã trả những lần nào thì đến lúc ngồi đối chiếu với NCC là bó tay — và người ta
   * sẽ quay về dùng sổ tay, tức là tính năng thất bại.
   *
   * Dùng `computeBalance` trên dữ liệu thô thay vì SUM dưới SQL: số dòng của một NCC là vài chục
   * tới vài trăm, và đi qua đúng hàm đã có test là cách chắc chắn nhất để con số ở màn chi tiết
   * không lệch với con số ngoài danh sách.
   */
  async balanceOf(supplier_id: string): Promise<SupplierBalanceDetail> {
    const s = await this.supplierRepo.findOne({ where: { id: supplier_id } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Nhà cung cấp không tồn tại' });

    const [deliveries, allPayments] = await Promise.all([
      this.deliveryRepo.find({ where: { supplier_id, status: 'CONFIRMED' } }),
      this.paymentRepo.find({ where: { supplier_id } }),
    ]);
    // Một lượt đọc, tách hai phần ở đây: nháp đứng NGOÀI công thức công nợ (2026-12-21).
    const payments = allPayments.filter((p) => p.status === 'CONFIRMED');
    const pending = allPayments.filter((p) => p.status === 'PENDING_REVIEW');

    const base = computeBalance({
      opening_balance: Number(s.opening_balance ?? 0),
      opening_balance_date: toDateString(s.opening_balance_date),
      deliveries: deliveries.map((d) => ({
        date: toDateString(d.delivery_date) ?? '',
        amount: d.total_amount,
      })),
      payments: payments.map((p) => ({
        date: toDateString(p.paid_on) ?? '',
        amount: p.amount,
      })),
    });

    // Liệt kê TẤT CẢ, vì từ 2026-09-07 tất cả đều được cộng/trừ. Danh sách này phải khớp đúng
    // với con số tổng ở trên nó — lệch một dòng là người đối chiếu kết luận hệ thống tính sai.
    const counted = <T extends { date: string }>(rows: T[]) =>
      [...rows].sort((a, b) => b.date.localeCompare(a.date));

    return {
      ...base,
      opening_balance_note: s.opening_balance_note,
      counted_deliveries: counted(
        deliveries.map((d) => ({
          id: d.id,
          date: toDateString(d.delivery_date) ?? '',
          amount: d.total_amount,
          source: d.source,
          balance_after_snapshot: d.balance_after_snapshot,
          created_at: d.created_at,
        })),
      ),
      counted_payments: counted(
        payments.map((p) => ({
          id: p.id,
          date: toDateString(p.paid_on) ?? '',
          amount: p.amount,
          method: p.method,
        })),
      ),
      pending_paid: pending.reduce((sum, p) => sum + p.amount, 0),
      pending_count: pending.length,
    };
  }

  /** Tài khoản của quán để chọn "tiền đi từ đâu" trong hộp ghi trả tiền (2026-12-21).
   *
   *  Vì sao không dùng `/admin/payment-qr`: endpoint đó là màn CÀI ĐẶT (AdminGuard), mà từ nay role
   *  Báo cáo cũng ghi lần trả nháp. Ở đây chỉ trả đúng mấy trường hộp thoại cần — không có ảnh QR,
   *  tiền tố nội dung CK hay người sửa. Đủ MỌI mã, kể cả mã "ngừng dùng": xem `useQrNguon` ở web. */
  async paidFromAccounts() {
    const rows = await this.qrRepo.find({ order: { sort_order: 'ASC', created_at: 'ASC' } });
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      bank_name: r.bank_name,
      account_no: r.account_no,
      is_hkd: r.is_hkd,
      is_active: r.is_active,
    }));
  }

  /** Số lần trả NHÁP đang chờ admin duyệt — cộng vào badge đỏ trên mục NCC (2026-12-21). */
  async pendingCount(): Promise<number> {
    return this.paymentRepo.count({ where: { status: 'PENDING_REVIEW' } });
  }

  /** Các lần trả của CÙNG NCC quanh ngày đó — đầu vào cho `timTrung`. Một câu nhỏ: một NCC chỉ có
   *  vài lần trả trong 3 ngày. */
  private async nearby(supplier_id: string, paid_on: string): Promise<PaymentLite[]> {
    const shift = (d: number) =>
      new Date(Date.parse(`${paid_on}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
    const rows = await this.paymentRepo
      .createQueryBuilder('p')
      .where('p.supplier_id = :supplier_id', { supplier_id })
      .andWhere('p.paid_on BETWEEN :from AND :to', {
        from: shift(-TRUNG_LECH_NGAY),
        to: shift(TRUNG_LECH_NGAY),
      })
      .getMany();
    return rows.map((p) => ({
      id: p.id,
      supplier_id: p.supplier_id,
      paid_on: toDateString(p.paid_on) ?? '',
      amount: p.amount,
      status: p.status,
      created_by_name: p.created_by_name,
    }));
  }

  /** Cảnh báo trùng CHỈ cho admin (chủ quán chốt 2026-12-21): admin là người cuối cùng đẩy số vào
   *  sổ. Người lập nháp không bị hỏi — nháp của họ đằng nào cũng qua tay admin duyệt. */
  private async checkTrung(
    target: { id?: string; supplier_id: string; paid_on: string; amount: number },
    actor: Actor,
    allowDuplicate: boolean | undefined,
  ): Promise<void> {
    if (laNguoiGhiNhap(actor) || allowDuplicate) return;
    assertKhongTrung(timTrung(target, await this.nearby(target.supplier_id, target.paid_on)), false);
  }

  /** Admin DUYỆT một lần trả nháp → vào sổ, trừ vào công nợ từ giờ (2026-12-21).
   *
   *  `paid_on` giữ nguyên ngày người lập nháp ghi: đó là ngày tiền thật sự rời quán, không phải
   *  ngày admin rảnh tay bấm duyệt. Admin muốn sửa thì sửa trước rồi duyệt. */
  async approve(id: string, actor: Actor, opts: { allow_duplicate?: boolean } = {}): Promise<SupplierPayment> {
    const p = await this.paymentRepo.findOne({ where: { id } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Không tìm thấy lần thanh toán' });
    if (p.status !== 'PENDING_REVIEW') {
      throw new ConflictException({
        code: 'PAYMENT_NOT_PENDING',
        message: 'Lần trả này đã được duyệt rồi — tải lại trang để xem.',
      });
    }
    const paid_on = toDateString(p.paid_on) ?? '';
    await this.checkTrung({ id: p.id, supplier_id: p.supplier_id, paid_on, amount: p.amount }, actor, opts.allow_duplicate);
    const saved = await this.paymentRepo.save({
      ...p,
      status: 'CONFIRMED' as const,
      approved_by_name: actor.full_name,
      approved_at: Date.now(),
    });
    return { ...saved, paid_on };
  }

  async list(supplier_id: string): Promise<SupplierPayment[]> {
    const rows = await this.paymentRepo.find({
      where: { supplier_id },
      order: { paid_on: 'DESC', created_at: 'DESC' },
    });
    return rows.map((p) => ({ ...p, paid_on: toDateString(p.paid_on) ?? '' }));
  }

  async create(
    input: {
      supplier_id: string;
      paid_on?: string;
      amount: number;
      method?: PaymentMethod;
      /** Bắt buộc khi `method = 'TRANSFER'` — xem `paid-from.ts`. */
      paid_from_account_id?: string | null;
      note?: string | null;
      /** Admin đã thấy cảnh báo trùng và bấm "Vẫn ghi". */
      allow_duplicate?: boolean;
    },
    actor: Actor,
    today: string,
  ): Promise<SupplierPayment> {
    const s = await this.supplierRepo.findOne({ where: { id: input.supplier_id } });
    if (!s || !s.is_active) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Nhà cung cấp không tồn tại' });
    }
    if (!(input.amount > 0)) {
      throw new BadRequestException({ code: 'BAD_INPUT', message: 'Số tiền phải lớn hơn 0' });
    }
    // NGÀY TƯƠNG LAI (2026-10-02): cùng luật với ngày giao của phiếu nhập — cả hai ghi lại việc
    // ĐÃ xảy ra. Một lần trả ghi sang tuần sau sẽ kéo tụt đường công nợ ở màn Thống kê vào một
    // ngày chưa tới, mà nhìn vào bảng thì con số vẫn hợp lý. Xem `future-date.ts`.
    assertNotFutureDate(input.paid_on, today, {
      code: 'PAYMENT_DATE_FUTURE',
      nhan: 'Ngày trả',
      viSao: 'Chỉ ghi được khoản tiền ĐÃ đưa cho nhà cung cấp.',
    });
    // Bỏ trống `method` vẫn là TIỀN MẶT ở phía server — giữ cho mọi màn/script cũ không đột nhiên
    // bị đòi tài khoản. Mặc định "Chuyển khoản" (2026-10-15) là việc của Ô NHẬP trên màn hình.
    const method = input.method ?? 'CASH';
    const paidFrom = resolvePaidFrom(
      method,
      input.paid_from_account_id,
      await this.findQr(method === 'TRANSFER' ? input.paid_from_account_id : null),
    );
    const paid_on = input.paid_on || today;
    const amount = Math.round(input.amount);
    await this.checkTrung({ supplier_id: input.supplier_id, paid_on, amount }, actor, input.allow_duplicate);
    return this.paymentRepo.save(
      this.paymentRepo.create({
        supplier_id: input.supplier_id,
        paid_on,
        amount,
        method,
        ...paidFrom,
        note: input.note?.trim() || null,
        // Role Báo cáo → NHÁP chờ duyệt; admin → vào sổ ngay như trước 2026-12-21.
        status: trangThaiKhiGhi(actor),
        created_by_user_id: actor.id,
        created_by_name: actor.full_name,
      }),
    );
  }

  /** SỬA một lần trả (2026-10-15, chủ quán yêu cầu — trước đó chỉ có xoá rồi ghi lại).
   *
   * Sửa được cả NCC, ngày, số tiền, hình thức, tài khoản, ghi chú. Công nợ không lưu ở đâu cả
   * (luôn cộng lại từ bảng này) nên sửa xong là mọi con số tự đúng, không có gì phải "tính lại".
   * Dấu vết ai sửa nằm ở nhật ký audit (`supplier.payment_updated`), giống xoá.
   *
   * `created_by_*` GIỮ NGUYÊN: đó là người đã đưa tiền/ghi sổ, không phải người sửa chính tả.
   */
  async update(
    id: string,
    input: {
      supplier_id: string;
      paid_on: string;
      amount: number;
      method: PaymentMethod;
      paid_from_account_id?: string | null;
      note?: string | null;
    },
    actor: Actor,
    today: string,
  ): Promise<SupplierPayment> {
    const p = await this.paymentRepo.findOne({ where: { id } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Không tìm thấy lần thanh toán' });
    // Người lập nháp: chỉ nháp CỦA MÌNH, còn chờ duyệt. Sửa xong vẫn là nháp (status giữ nguyên).
    assertNhapTraCuaMinh(p, actor);

    if (input.supplier_id !== p.supplier_id) {
      // Chuyển sang NCC khác thì NCC đó phải còn hoạt động — cùng luật với ghi mới. Giữ NCC cũ
      // (kể cả NCC đã ngừng) thì cho sửa: ghi chú sai một dòng cũ không nên bị chặn.
      const s = await this.supplierRepo.findOne({ where: { id: input.supplier_id } });
      if (!s || !s.is_active) {
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Nhà cung cấp không tồn tại' });
      }
    }
    if (!(input.amount > 0)) {
      throw new BadRequestException({ code: 'BAD_INPUT', message: 'Số tiền phải lớn hơn 0' });
    }
    assertNotFutureDate(input.paid_on, today, {
      code: 'PAYMENT_DATE_FUTURE',
      nhan: 'Ngày trả',
      viSao: 'Chỉ ghi được khoản tiền ĐÃ đưa cho nhà cung cấp.',
    });
    const paidFrom = resolvePaidFrom(
      input.method,
      input.paid_from_account_id,
      await this.findQr(input.method === 'TRANSFER' ? input.paid_from_account_id : null),
      { paid_from_account_id: p.paid_from_account_id, paid_from_label: p.paid_from_label },
    );

    const saved = await this.paymentRepo.save({
      ...p,
      supplier_id: input.supplier_id,
      paid_on: input.paid_on,
      amount: Math.round(input.amount),
      method: input.method,
      ...paidFrom,
      note: input.note?.trim() || null,
    });
    return { ...saved, paid_on: toDateString(saved.paid_on) ?? '' };
  }

  /** Xoá một lần trả tiền ghi nhầm. Xoá hẳn chứ không xoá mềm: dòng tiền ghi nhầm để lại trong
   * sổ chỉ làm người đối chiếu bối rối, và audit log đã giữ vết ai xoá lúc nào. */
  async remove(id: string, actor: Actor): Promise<void> {
    const p = await this.paymentRepo.findOne({ where: { id } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Không tìm thấy lần thanh toán' });
    // Huỷ nháp = xoá (2026-12-21). Khoản ngân hàng đã khớp với nháp tự rơi về "Chưa rõ" — SQL
    // phân loại ở sổ webhook kiểm lần trả còn tồn tại (`NCC_SQL`), không cần gỡ khớp riêng.
    assertNhapTraCuaMinh(p, actor);
    await this.paymentRepo.delete(id);
  }

  /** Đặt số dư đầu kỳ (M3.D-40). Sửa lại bao nhiêu lần cũng được — đối chiếu sổ với NCC là việc
   * làm nhiều nhịp, chốt cứng một lần thì sai một chữ số là phải sửa thẳng vào DB.
   *
   * Chủ quán chốt 2026-09-07: MỌI admin đặt được, không chỉ owner. Chốt cũ (`!actor.is_owner` →
   * 403) đã bỏ cùng `OwnerGuard` ở controller. Vẫn là con số duy nhất hệ thống không tự kiểm
   * chứng được và mọi báo cáo công nợ đứng trên nó, nên thứ thay thế lớp chặn đó là NHẬT KÝ:
   * `audit.interceptor` ghi `supplier.opening_balance_set` kèm tên người sửa. Đừng bỏ nốt nó.
   */
  async setOpeningBalance(
    supplier_id: string,
    input: {
      opening_balance: number;
      opening_balance_date: string | null;
      opening_balance_note?: string | null;
    },
    actor: Actor,
  ): Promise<Supplier> {
    const s = await this.supplierRepo.findOne({ where: { id: supplier_id } });
    if (!s) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Nhà cung cấp không tồn tại' });

    s.opening_balance = Math.round(input.opening_balance);
    s.opening_balance_date = input.opening_balance_date || null;
    if (input.opening_balance_note !== undefined) {
      s.opening_balance_note = input.opening_balance_note?.trim() || null;
    }
    return this.supplierRepo.save(s);
  }
}
