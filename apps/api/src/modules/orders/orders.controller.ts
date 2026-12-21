import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { OrdersService, type CheckoutTransfer, type PaymentKindFilter } from './orders.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { assertCanCollectTransfer } from '../auth/guards/transfer-permission.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { PrintingService } from '../printing/printing.service.js';
import { EInvoiceService } from './einvoice/einvoice.service.js';
import type { Order } from './entities/order.entity.js';
import { ReportGuard } from '../auth/guards/report.guard.js';
import { RequireRoles } from '../auth/guards/roles.guard.js';
import { SettingsService } from '../settings/settings.service.js';

class AddItemDto {
  @IsUUID() menu_item_id!: string;
  @IsInt() @Min(1) @Max(99) qty!: number;
  @IsOptional() @IsString() @MaxLength(255) note?: string | null;
}

class BulkAddItemsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AddItemDto)
  items!: AddItemDto[];

  @IsOptional() @IsBoolean() send_to_kitchen?: boolean;
}

class ChangeStateDto {
  @IsIn(['PENDING', 'KITCHEN', 'COOKING', 'READY', 'SERVED', 'CANCELLED']) to!: string;
  @IsOptional() @IsString() @MaxLength(255) reason?: string;
}

class SetPriorityDto {
  @IsBoolean() priority!: boolean;
}

/** Thanh toán. Body OPTIONAL toàn phần — client cũ post rỗng vẫn chạy như trước. */
class CheckoutDto {
  /** Thu ngân tick "đã gõ sang MISA" ngay trong hộp thoại thu tiền (2026-09-05). */
  @IsOptional() @IsBoolean() misa_copied?: boolean;

  /* ── Thu bằng chuyển khoản (2026-09-14) ──
   * Bỏ trống cả cụm = thu tiền mặt, tức đúng hành vi trước khi có tính năng này. FE cũ (nếu còn
   * tab nào chưa tải lại) vẫn gọi checkout được y như trước — cố ý, vì đây là đường thu tiền
   * duy nhất của quán và không được gãy giữa một lần deploy. */
  @IsOptional() @IsInt() @Min(0) transfer_amount?: number;
  @IsOptional() @IsUUID() paid_to_account_id?: string;
  @IsOptional() @IsString() @MaxLength(128) payment_qr_label?: string;
  @IsOptional() @IsString() @MaxLength(64) transfer_note?: string;

  /* ── Không chụp được bill (2026-10-02) ──
   * Ảnh bill là BẮT BUỘC với đơn chuyển khoản, nhưng camera hỏng / mạng yếu thì vẫn phải thu
   * được tiền — người thu bấm "Không chụp được" và gõ lý do, lý do đi qua đây. Chỉ có nghĩa khi
   * `transfer_amount > 0`; gửi kèm cho đơn tiền mặt thì service bỏ qua. */
  @IsOptional() @IsString() @MaxLength(255) payment_photo_skip_reason?: string;

  /* ── Ghi nợ (2026-09-25, `docs/GHI-NO-KHACH-SPEC.md`) ──
   * `debt = true` → khách không trả, bàn vẫn trả; cụm `transfer_*` bị bỏ qua. `debt_note` (tên
   * khách) BẮT BUỘC khi ghi nợ — kiểm ở handler vì class-validator không có điều kiện chéo gọn. */
  @IsOptional() @IsBoolean() debt?: boolean;
  @IsOptional() @IsString() @MaxLength(255) debt_note?: string;
}

/** Admin chuyển đơn ĐÃ THU thành đang nợ (bấm nhầm). */
class MarkDebtDto {
  @IsString() @MinLength(1) @MaxLength(255) debt_note!: string;
}

/** Đánh dấu / bỏ đánh dấu đã sao chép sang AMIS MISA. */
class SetMisaDto {
  @IsBoolean() copied!: boolean;
  /** Số chứng từ MISA, tuỳ chọn. Cùng độ dài với cột `orders.misa_ref`. */
  @IsOptional() @IsString() @MaxLength(64) misa_ref?: string | null;
}

/** Ghi chú cho bếp. `text` giới hạn 128 ký tự vì lưu vào cột menu_item_name
 * varchar(128) — ghi chú dùng chung dòng item với món thật. */
class AddNoteDto {
  @IsString() @MinLength(1) @MaxLength(128) text!: string;
  @IsOptional() @IsBoolean() send_to_kitchen?: boolean;
}

/** Bớt số lượng món — nhiều phần 1 lần. `reason` optional cho món PENDING/SERVED
 * (BE tự ghi lý do mặc định) để không phải gõ lặp lại từng phần; BẮT BUỘC với món
 * đã vào bếp (KITCHEN/COOKING/READY). */
class RemoveItemUnitsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  item_ids!: string[];

  /** Số PHẦN cần bớt trong nhóm. Bỏ trống = huỷ trọn các dòng được chọn. Có giá trị
   * khi bớt lẻ (bớt 2 trong dòng qty=5) — BE tách dòng CANCELLED cho phần bị bớt. */
  @IsOptional() @IsInt() @Min(1) @Max(9999) units?: number;

  @IsOptional() @IsString() @MaxLength(255) reason?: string;
}

/** Huỷ cả bàn — lý do optional (BE tự ghi "Huỷ cả bàn — khách không dùng nữa"). */
class CancelOrderDto {
  @IsOptional() @IsString() @MaxLength(255) reason?: string;
}

class TransferTableDto {
  @IsUUID() dest_table_id!: string;
}

/** Cả 3 field đều optional — bàn ship KHÔNG bắt buộc có thông tin khách mới nhận
 * order được. Chỉ ràng buộc định dạng SĐT khi có gửi lên (chuỗi rỗng = xoá). */
class UpdateCustomerInfoDto {
  @IsOptional() @IsString() @MaxLength(128) name?: string;
  @IsOptional() @IsString() @MaxLength(255) address?: string;
  @IsOptional() @IsString() @Matches(/^(0\d{9})?$/, { message: 'Số điện thoại phải có 10 số, bắt đầu bằng 0' }) phone?: string;
}

/** Cửa sổ thời gian nhân viên (không phải admin) được soi lịch sử/nhật ký bàn. */
const STAFF_HISTORY_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Trả về giới hạn tuổi đơn cho user hiện tại: `undefined` = không giới hạn (admin + report),
 * số ms = chỉ xem được trong khoảng đó (order + bếp).
 *
 * `report` xem đầy đủ như admin (chốt 2026-09-09): role đó sinh ra để ĐỌC báo cáo, mà báo cáo
 * doanh thu theo tháng đứng cạnh một nhật ký bàn cụt 48h thì không đối chiếu được số nào.
 * Cắt 48h là để nhân viên ca trực không soi lại quá khứ — `report` không phải ca trực.
 *
 * Đặt ở controller vì đây là quyết định QUYỀN, không phải nghiệp vụ đơn hàng —
 * service chỉ nhận số và thực thi. */
function staffHistoryWindowMs(req: Request): number | undefined {
  const role = req.user!.role ?? (req.user!.is_owner ? 'admin' : null);
  return role === 'admin' || role === 'report' ? undefined : STAFF_HISTORY_WINDOW_MS;
}

/** Order + bếp chỉ thấy đơn đã thanh toán do CHÍNH MÌNH thu (2026-10-20 ẩn hết, 2026-10-22 nới
 *  cho đơn của mình) — cùng tập người với giới hạn 48h ở trên. Trả id người cần lọc, `undefined`
 *  = không lọc (admin + report). Xem `paid_only_by_user_id` ở `listHistory`. */
function staffPaidOnlyByUserId(req: Request): string | undefined {
  return staffHistoryWindowMs(req) !== undefined ? req.user!.sub : undefined;
}

@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly svc: OrdersService,
    private readonly printing: PrintingService,
    private readonly einvoice: EInvoiceService,
    private readonly settings: SettingsService,
  ) {}

  /** GET /orders — all open orders (one per active table) */
  @Get()
  async listOpen() {
    const orders = await this.svc.listOpenOrders();
    return { data: { items: orders } };
  }

  /** GET /orders/open-count — chỉ số bàn đang mở, cho badge nav dưới.
   *
   * PHẢI khai TRƯỚC các route có tham số động để Nest không hiểu 'open-count' là id.
   * Mọi role đăng nhập đều gọi được: cả 3 role đều có nút "Order" ở nav dưới. */
  @Get('open-count')
  async openCount() {
    return { data: { count: await this.svc.countOpenOrders() } };
  }

  /** GET /orders/open-table-ids — bàn nào còn đơn CHƯA THANH TOÁN, cho màn Chuyển bàn.
   *
   * Cũng phải khai TRƯỚC route có tham số động, cùng lý do với 'open-count'.
   * Rộng hơn `GET /orders` một chút — kể cả đơn rỗng, đúng ranh giới `transferTable` đang chặn. */
  @Get('open-table-ids')
  async openTableIds() {
    return { data: { items: await this.svc.listOpenOrderTableIds() } };
  }

  /** GET /orders/stale-unpaid — bàn ngồi quá lâu chưa thanh toán, cho dải đỏ trên đầu mọi màn.
   *
   * Cũng phải khai TRƯỚC route có tham số động, cùng lý do với 'open-count'.
   * MỌI role đăng nhập đều gọi được, kể cả `report`/`print` — chủ quán chốt "tất cả tài khoản
   * đều thấy". Chỉ lộ tên bàn + giờ mở, không có tiền hay món, nên không cần gác thêm.
   * Trả kèm `threshold_min` để dải đỏ ghi đúng "quá 3 tiếng" theo số chủ quán đang đặt. */
  @Get('stale-unpaid')
  async staleUnpaid() {
    const { stale_unpaid_alert_min } = await this.settings.readAll();
    const items = await this.svc.listStaleUnpaid(stale_unpaid_alert_min, Date.now());
    return { data: { threshold_min: stale_unpaid_alert_min, items } };
  }

  /** GET /orders/auto-egg-config — công tắc "trứng vịt lộn tự thêm theo nồi lẩu" (2026-12-21).
   *
   * Cũng phải khai TRƯỚC route có tham số động, cùng lý do với 'open-count'.
   * Màn gọi món của MỌI nhân viên phải đọc được, mà `/admin/settings` bị AdminGuard chặn — nên
   * lộ đúng 2 giá trị cần dùng ở đây, không lộ cả bảng cài đặt. */
  @Get('auto-egg-config')
  async autoEggConfig() {
    const { auto_egg_enabled, auto_egg_per_pot } = await this.settings.readAll();
    return { data: { enabled: auto_egg_enabled, per_pot: auto_egg_per_pot } };
  }

  /** GET /orders/kitchen-count — số món đang chờ bếp làm (cột "Đã order"), cho badge nav dưới.
   *
   * Cũng phải khai TRƯỚC route có tham số động, cùng lý do với 'open-count'.
   * Mọi role đăng nhập đều gọi được: nút "Bếp" có ở nav của admin lẫn role kitchen, và FE tự
   * quyết định bật badge cho role nào. */
  @Get('kitchen-count')
  async kitchenCount() {
    return { data: { count: await this.svc.countKitchenPendingItems() } };
  }

  /** GET /orders/by-table/:tableId — get or create the open order for a table */
  @Get('by-table/:tableId')
  async byTable(@Param('tableId') tableId: string, @Req() req: Request) {
    const order = await this.svc.getOrCreateOpenOrder(tableId, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    const full = await this.svc.getOrderWithItems(order.id);
    return { data: full };
  }

  /** POST /orders/:id/items — add menu item to order */
  @Post(':id/items')
  @HttpCode(201)
  async addItem(@Param('id') id: string, @Body() dto: AddItemDto, @Req() req: Request) {
    const item = await this.svc.addItem(id, dto.menu_item_id, dto.qty, dto.note ?? null, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    return { data: item };
  }

  /** POST /orders/:id/items-bulk — add nhiều items 1 lần, option auto-báo-bếp */
  @Post(':id/items-bulk')
  @HttpCode(201)
  async addItemsBulk(@Param('id') id: string, @Body() dto: BulkAddItemsDto, @Req() req: Request) {
    const result = await this.svc.addItemsBulk(
      id,
      dto.items.map((i) => ({ menu_item_id: i.menu_item_id, qty: i.qty, note: i.note })),
      dto.send_to_kitchen ?? false,
      { id: req.user!.sub, full_name: req.user!.full_name },
    );
    return { data: result };
  }

  /** POST /orders/:id/notes — thêm ghi chú cho bếp ("lấy bát cho khách", "nước
   * mắm"...). Lưu như 1 dòng item giá 0 nên bếp thấy trên KDS và tick được như món
   * thường. Mọi nhân viên đều thêm được. */
  @Post(':id/notes')
  @HttpCode(201)
  async addNote(@Param('id') id: string, @Body() dto: AddNoteDto, @Req() req: Request) {
    const item = await this.svc.addServiceNote(id, dto.text, dto.send_to_kitchen ?? true, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    return { data: item };
  }

  /** POST /orders/:id/send-to-kitchen — bulk transition PENDING → KITCHEN */
  @Post(':id/send-to-kitchen')
  async sendToKitchen(@Param('id') id: string) {
    const result = await this.svc.sendPendingToKitchen(id);
    return { data: result };
  }

  /** PATCH /orders/items/:itemId/state — single item state transition */
  @Patch('items/:itemId/state')
  async changeItemState(@Param('itemId') itemId: string, @Body() dto: ChangeStateDto, @Req() req: Request) {
    const item = await this.svc.changeItemState(itemId, dto.to, dto.reason, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    return { data: item };
  }

  /** POST /orders/items/remove — bớt N phần của 1 món khỏi đơn. Dùng cho MỌI
   * trạng thái trước khi thanh toán (kể cả món đã giao — khách không dùng hết).
   * Nhận nhiều item_ids → 1 dòng nhật ký duy nhất.
   * Mọi nhân viên đều được dùng; truy vết qua nhật ký bàn (ai + lý do). */
  @Post('items/remove')
  async removeItemUnits(@Body() dto: RemoveItemUnitsDto, @Req() req: Request) {
    const result = await this.svc.removeItemUnits(
      dto.item_ids,
      dto.reason,
      { id: req.user!.sub, full_name: req.user!.full_name },
      dto.units,
    );
    return { data: result };
  }

  /** PATCH /orders/items/:itemId/priority — MỌI role đều set/unset được cờ ưu tiên.
   *
   * Bỏ chặn "chỉ Order/Admin" ngày 2026-09-08 (chủ quán: "bếp cũng có thể đi order mà"). Ở quán
   * này không có ranh giới người-bếp / người-order như giả định ban đầu: cùng một nhân viên lúc
   * đứng bếp, lúc chạy bàn ghi món, và tài khoản thì chỉ có một. Chặn theo role vì thế không bảo
   * vệ được gì mà chỉ làm nút biến mất đúng lúc người ta cần bấm.
   *
   * Chặn theo TRẠNG THÁI thì GIỮ (`PRIORITY_INVALID_STATE` ở service): ưu tiên chỉ có nghĩa với
   * món bếp chưa làm xong — đó là giới hạn về ý nghĩa, không phải về quyền.
   * Kitchen tự auto-clear cờ khi state → COOKING. */
  @Patch('items/:itemId/priority')
  async setItemPriority(@Param('itemId') itemId: string, @Body() dto: SetPriorityDto) {
    const item = await this.svc.setItemPriority(itemId, dto.priority);
    return { data: item };
  }

  /** POST /orders/:id/cancel-all — HUỶ CẢ BÀN. Khách vào gọi đồ rồi không dùng
   * nữa: huỷ sạch mọi món (kể cả đã giao), bàn về trống, tiền bàn = 0.
   * Ghi 1 dòng nhật ký `order_cancelled`. Lý do optional. */
  @Post(':id/cancel-all')
  async cancelAll(@Param('id') id: string, @Body() dto: CancelOrderDto, @Req() req: Request) {
    const result = await this.svc.cancelWholeOrder(id, dto?.reason, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    return { data: result };
  }

  /** POST /orders/:id/checkout — thanh toán + đóng order */
  @Post(':id/checkout')
  async checkout(@Param('id') id: string, @Body() body: CheckoutDto, @Req() req: Request) {
    // Chỉ chặn khi đơn THỰC SỰ có tiền chuyển khoản: thu tiền mặt là việc ai cũng làm được, và
    // công tắc này nói về chuyển khoản chứ không phải về quyền thu tiền nói chung.
    // Ghi nợ thì không có tiền chuyển khoản nào để mà xin quyền — chỉ kiểm khi KHÔNG ghi nợ.
    if (!body?.debt && body?.transfer_amount) assertCanCollectTransfer(req);
    const result = await this.svc.checkout(
      id,
      { id: req.user!.sub, full_name: req.user!.full_name },
      body?.misa_copied,
      transferFromBody(body),
      body?.debt ? { note: requireDebtNote(body.debt_note) } : undefined,
    );
    return { data: result };
  }

  /** POST /orders/:id/settle-debt — THU NỢ cho đơn đã ghi nợ (2026-09-25).
   *
   * Body y hệt checkout (phần CK, mã QR, MISA) vì FE dùng lại đúng hộp thoại thu tiền. Cùng
   * quyền với checkout (mọi người đăng nhập thu được tiền mặt); phần CK vẫn qua công tắc Thu CK. */
  @Post(':id/settle-debt')
  async settleDebt(@Param('id') id: string, @Body() body: CheckoutDto, @Req() req: Request) {
    if (body?.transfer_amount) assertCanCollectTransfer(req);
    const result = await this.svc.settleDebt(
      id,
      { id: req.user!.sub, full_name: req.user!.full_name },
      body?.misa_copied,
      transferFromBody(body),
    );
    return { data: result };
  }

  /** PATCH /orders/:id/debt — admin chuyển đơn ĐÃ THU thành đang nợ (thu ngân bấm nhầm).
   *
   * AdminGuard vì đây là thao tác RÚT một khoản ra khỏi doanh thu đã chốt — khác hẳn cờ MISA.
   * Nhật ký bàn ghi ai làm và bỏ bao nhiêu tiền CK đã ghi. */
  @Patch(':id/debt')
  @UseGuards(AdminGuard)
  async markDebt(@Param('id') id: string, @Body() body: MarkDebtDto, @Req() req: Request) {
    const order = await this.svc.markAsDebt(id, body.debt_note, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    return { data: { id: order.id, debt_at: order.debt_at, debt_note: order.debt_note, is_paid: order.is_paid } };
  }

  /**
   * POST /orders/:id/print — IN LẠI hoá đơn của một đơn đã thanh toán.
   *
   * Cùng quyền với `/orders/history` (admin + order), không cần AdminGuard: người đứng quầy là
   * người phát hiện tờ hoá đơn bị kẹt giấy, và bắt họ đi tìm admin để in lại một tờ giấy là
   * cách chắc chắn nhất khiến tính năng này không được dùng.
   *
   * Tờ in ra mang dấu "BẢN IN LẠI" kèm giờ — xem `buildReceipt`. Bếp thêm vào 2026-10-22: bếp
   * cầm máy lúc đông khách vẫn thu tiền được, và nhật ký giờ cho bếp thấy đơn mình thu kèm nút
   * in lại (xem `staffPaidOnlyByUserId`).
   */
  @Post(':id/print')
  @UseGuards(RequireRoles('admin', 'order', 'kitchen'))
  async reprint(@Param('id') id: string, @Req() req: Request) {
    const job = await this.printing.enqueue(id, 'REPRINT', { full_name: req.user!.full_name });
    // `queued: false` = công tắc in đang TẮT hoặc chưa cấu hình máy in. Trả 200 kèm cờ thay vì
    // ném lỗi: đây là chuyện cấu hình của quán, không phải lỗi của thao tác vừa bấm.
    return { data: { queued: job !== null, job_id: job?.id ?? null } };
  }

  /**
   * POST /orders/:id/print-tam-tinh — in PHIẾU TẠM TÍNH cho đơn chưa thanh toán (2026-10-17).
   *
   * Cùng quyền với in lại hoá đơn (admin + order): người giữ quán lúc chủ vắng dùng tài khoản
   * gọi món. Không đổi gì trên đơn — bàn vẫn mở, gọi thêm được, in bao nhiêu lần cũng được
   * (reason REPRINT → khoá chống trùng có mốc thời gian, lần bấm nào cũng ra giấy).
   */
  @Post(':id/print-tam-tinh')
  @UseGuards(RequireRoles('admin', 'order'))
  async printTamTinh(@Param('id') id: string, @Req() req: Request) {
    const job = await this.printing.enqueue(id, 'REPRINT', { full_name: req.user!.full_name }, 'TAM_TINH');
    return { data: { queued: job !== null, job_id: job?.id ?? null } };
  }

  /** PATCH /orders/:id/misa — đánh dấu bù "đã sao chép sang MISA" sau khi đã thu tiền.
   *
   * Cùng quyền với /orders/history: ai đối soát được cuối ca thì tick được. Đây là cờ ghi
   * chép nội bộ, không đụng tiền hay trạng thái đơn nên không cần AdminGuard. */
  @Patch(':id/misa')
  @UseGuards(RequireRoles('admin', 'order'))
  async setMisa(@Param('id') id: string, @Body() body: SetMisaDto, @Req() req: Request) {
    const order = await this.svc.setMisaCopied(id, body.copied, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    }, body.misa_ref);
    return { data: misaView(order) };
  }

  /** POST /orders/:id/einvoice/retry — nút "Phát hành lại" cho đơn xuất hoá đơn LỖI.
   *
   * Cùng quyền với ô tick Misa (admin + order): người đứng quầy thấy lỗi thì bấm lại được ngay.
   * An toàn: chỉ chạy khi đơn đang `FAILED`, và MISA chặn trùng theo RefID = id đơn. */
  @Post(':id/einvoice/retry')
  @UseGuards(RequireRoles('admin', 'order'))
  async retryEInvoice(@Param('id') id: string, @Req() req: Request) {
    const order = await this.einvoice.retry(id, { id: req.user!.sub, full_name: req.user!.full_name });
    return { data: misaView(order) };
  }

  /** POST /orders/:id/einvoice/issue-now — hộp thanh toán gọi ngay sau khi thu tiền vào mã HKD để
   *  người thu thấy kết quả tại chỗ (2026-11-09). Chỉ xử lý đơn đang PENDING (xem
   *  `EInvoiceService.issueNow`). Cùng quyền với nút thu tiền. */
  // Bếp cũng thu tiền được (cùng lý do route in lại mở cho `kitchen`) — thiếu quyền ở đây thì bếp
  // thu vào mã HKD sẽ kẹt ở màn "Đang xuất hoá đơn…" vì 403 bị nuốt (review 2026-11-09). An toàn:
  // route chỉ xử lý đơn đang PENDING, không phát hành được đơn nào khác.
  @Post(':id/einvoice/issue-now')
  @UseGuards(RequireRoles('admin', 'order', 'kitchen'))
  async issueEInvoiceNow(@Param('id') id: string) {
    return { data: misaView(await this.einvoice.issueNow(id)) };
  }

  /** GET /orders/:id/einvoice — trạng thái hoá đơn của một đơn; hộp thanh toán hỏi lại khi lần
   *  khác đang giữ đơn (issue-now trả PENDING). */
  @Get(':id/einvoice')
  @UseGuards(RequireRoles('admin', 'order', 'kitchen'))
  async getEInvoice(@Param('id') id: string) {
    return { data: misaView(await this.einvoice.status(id)) };
  }

  /** GET /orders/history — lịch sử order, filter table/date/cashier/status.
   *
   * Admin + report: đầy đủ, không giới hạn thời gian.
   * Order + bếp: 48h gần nhất (xem staffHistoryWindowMs), và đơn đã thanh toán chỉ có đơn
   *   chính họ thu (staffPaidOnlyByUserId, 2026-10-22). Số tiền của những đơn còn lại vẫn có
   *   trong JSON — FE tự che (chủ quán chọn che giao diện là đủ, xem `canSeeMoney` ở HistoryPage). */
  @Get('history')
  @UseGuards(RequireRoles('admin', 'order', 'kitchen', 'report'))
  async history(@Query() q: Record<string, string>, @Req() req: Request) {
    const status = parseStatus(q.status);
    const misa = q.misa === 'pending' || q.misa === 'copied' ? q.misa : undefined;
    const payment = parsePaymentFilter(q.payment);
    // Giá trị lạ → bỏ qua bộ lọc, không ném 400: gõ sai query string chỉ nên mất bộ lọc, không
    // nên làm cả màn Lịch sử trắng xoá.
    const verified = q.verified === 'yes' || q.verified === 'no' ? q.verified : undefined;
    const photo = q.photo === 'has' || q.photo === 'missing' ? q.photo : undefined;
    // Giá trị lạ → về mặc định 'opened', không báo lỗi: sort chỉ đổi THỨ TỰ hiển thị, không
    // đổi tập đơn trả về, nên gõ sai query string không đáng ném 400 vào mặt người dùng.
    const sort = q.sort === 'paid' ? 'paid' : 'opened';
    const result = await this.svc.listHistory({
      table_id: q.table_id || undefined,
      start_ms: q.start_ms ? Number(q.start_ms) : undefined,
      end_ms: q.end_ms ? Number(q.end_ms) : undefined,
      cashier_user_id: q.cashier_user_id || undefined,
      verified,
      photo,
      status,
      misa,
      payment,
      qr_account_id: parseQrAccountId(q.qr_account_id),
      sort,
      page: q.page ? Number(q.page) : 1,
      page_size: q.page_size ? Number(q.page_size) : 20,
      max_age_ms: staffHistoryWindowMs(req),
      paid_only_by_user_id: staffPaidOnlyByUserId(req),
    });
    return { data: result };
  }

  /** GET /orders/payment-summary — đối soát cuối ca: két bao nhiêu, ngân hàng bao nhiêu,
   *  tách theo từng mã QR.
   *
   * Cùng quyền với `/orders/history` trừ `kitchen`: đối soát tiền không phải việc của bếp, mà
   * con số ở đây là toàn bộ doanh thu một ca — rộng hơn hẳn cái bếp cần biết. */
  @Get('payment-summary')
  // CHỈ admin (chủ quán chốt 2026-09-14). Đây là doanh thu TOÀN QUÁN trong ca, không phải phần
  // của riêng người đang xem — nhân viên chạy bàn không có lý do biết tối nay nhà chủ thu bao
  // nhiêu và tiền về tài khoản nào. Role `report` cũng không thấy: nó là quyền xem báo cáo bán
  // hàng, không phải quyền xem tiền vào tài khoản cá nhân của chủ.
  @UseGuards(AdminGuard)
  async paymentSummary(@Query() q: Record<string, string>) {
    const data = await this.svc.paymentSummary({
      start_ms: q.start_ms ? Number(q.start_ms) : undefined,
      end_ms: q.end_ms ? Number(q.end_ms) : undefined,
      cashier_user_id: q.cashier_user_id || undefined,
      payment: parsePaymentFilter(q.payment),
      qr_account_id: parseQrAccountId(q.qr_account_id),
    });
    return { data };
  }

  /** GET /orders/stats — số liệu tổng hợp cho biểu đồ (admin + report).
   *
   * CÙNG bộ filter với history, kể cả `status`/`misa` (2026-09-05) và `payment`/`verified`
   * (2026-09-28): tab hay ô lọc ở màn Lịch sử đổi thì cả bảng số bên dưới đổi theo, không chỉ
   * danh sách đơn. Web dựng MỘT query string (`historyQuery`) cho cả hai endpoint, nên tham số
   * nào history đọc mà stats bỏ qua là hai nửa màn hình nói về hai tập đơn khác nhau. */
  @Get('stats')
  @UseGuards(ReportGuard)
  async stats(@Query() q: Record<string, string>) {
    const data = await this.svc.stats({
      table_id: q.table_id || undefined,
      cashier_user_id: q.cashier_user_id || undefined,
      start_ms: q.start_ms ? Number(q.start_ms) : undefined,
      end_ms: q.end_ms ? Number(q.end_ms) : undefined,
      status: parseStatus(q.status),
      misa: q.misa === 'pending' || q.misa === 'copied' ? q.misa : undefined,
      qr_account_id: parseQrAccountId(q.qr_account_id),
      payment: parsePaymentFilter(q.payment),
      verified: q.verified === 'yes' || q.verified === 'no' ? q.verified : undefined,
      photo: q.photo === 'has' || q.photo === 'missing' ? q.photo : undefined,
    });
    return { data };
  }

  /** GET /orders/cashiers — DISTINCT cashier list cho filter dropdown.
   * Chỉ màn Lịch sử/Nhật ký dùng → cùng quyền với /orders/history. */
  @Get('cashiers')
  @UseGuards(RequireRoles('admin', 'order', 'kitchen', 'report'))
  async cashiers() {
    const items = await this.svc.listCashiers();
    return { data: { items } };
  }

  /** GET /orders/:id/activity — nhật ký hoạt động của 1 đơn.
   *
   * Admin + report: xem mọi đơn, không giới hạn thời gian.
   * Order: xem được nhật ký bàn nhưng CHỈ trong 48h gần nhất — đủ để tự đối chiếu
   *   ca làm của mình, không thành công cụ soi lại toàn bộ quá khứ.
   * Bếp: giống nhân viên order — cũng 48h, cũng thấy đủ (kể cả câu log có số tiền). */
  @Get(':id/activity')
  @UseGuards(RequireRoles('admin', 'order', 'kitchen', 'report'))
  async activity(@Param('id') id: string, @Req() req: Request) {
    const items = await this.svc.listOrderActivity(id, staffHistoryWindowMs(req));
    return { data: { items } };
  }

  /** POST /orders/:id/transfer — chuyển bàn (REQ-B) */
  @Post(':id/transfer')
  async transfer(@Param('id') id: string, @Body() dto: TransferTableDto, @Req() req: Request) {
    const dest = await this.svc.transferTable(id, dto.dest_table_id, {
      id: req.user!.sub,
      full_name: req.user!.full_name,
    });
    return { data: dest };
  }

  /** PATCH /orders/:id/customer-info — cập nhật tên/địa chỉ/SĐT khách (chỉ dùng bàn ship) */
  @Patch(':id/customer-info')
  async updateCustomerInfo(@Param('id') id: string, @Body() dto: UpdateCustomerInfoDto) {
    const order = await this.svc.updateCustomerInfo(id, dto);
    return { data: order };
  }
}

/** Giá trị lạ → không lọc, KHÔNG ném 400: cùng lệ với `sort` ở màn Lịch sử — gõ sai query string
 *  chỉ nên làm bộ lọc rộng ra, không nên ném lỗi vào mặt người đang tra cứu. */
function parsePaymentFilter(v: string | undefined): PaymentKindFilter | undefined {
  return v === 'cash' || v === 'transfer' || v === 'mixed' ? v : undefined;
}

/** Tab trạng thái ở màn Lịch sử — dùng chung cho `/history` và `/stats` để hai đầu không lệch
 *  nhau khi thêm tab (2026-09-25 thêm `debt`). Giá trị lạ → 'all', không ném 400. */
function parseStatus(v: string | undefined): 'all' | 'paid' | 'unpaid' | 'cancelled' | 'debt' {
  return v === 'paid' || v === 'unpaid' || v === 'cancelled' || v === 'debt' ? v : 'all';
}

/** Cụm chuyển khoản từ body — dùng chung cho checkout và thu nợ. Bỏ trống = tiền mặt toàn bộ. */
function transferFromBody(body: CheckoutDto | undefined): CheckoutTransfer | undefined {
  if (!body?.transfer_amount) return undefined;
  return {
    amount: body.transfer_amount,
    account_id: body.paid_to_account_id ?? null,
    qr_label: body.payment_qr_label ?? null,
    note: body.transfer_note ?? null,
    photo_skip_reason: body.payment_photo_skip_reason ?? null,
  };
}

/** Ghi nợ mà không ghi ai nợ thì không đòi được — chặn ở đây, không để cột NULL im lặng. */
/** Phần "đã lên MISA / hoá đơn" của một đơn — dùng chung cho ô tick tay, phát hành ngay và phát
 *  hành lại, để màn Lịch sử / hộp thanh toán cập nhật bằng đúng một hình dạng dữ liệu. */
function misaView(order: Order) {
  return {
    id: order.id,
    misa_copied_at: order.misa_copied_at,
    misa_copied_by_full_name: order.misa_copied_by_full_name,
    misa_ref: order.misa_ref,
    einvoice_status: order.einvoice_status,
    einvoice_error: order.einvoice_error,
  };
}

function requireDebtNote(note: string | undefined): string {
  const v = (note ?? '').trim();
  if (!v) {
    throw new BadRequestException({ code: 'DEBT_NOTE_REQUIRED', message: 'Nhập tên khách nợ' });
  }
  return v;
}

/** Id tài khoản nhận tiền (2026-09-15). Cắt ở 36 ký tự = đúng độ dài cột `paid_to_account_id`:
 *  chuỗi dài hơn không thể khớp hàng nào, nên chặn sớm thay vì ném cả đoạn vào so sánh chuỗi.
 *  Id lạ vẫn đi tiếp và cho ra danh sách RỖNG — cùng lệ với `sort`/`payment`: gõ sai query string
 *  không đáng ném 400 vào mặt người đang tra cứu. */
function parseQrAccountId(v: string | undefined): string | undefined {
  return v && v.length <= 36 ? v : undefined;
}
