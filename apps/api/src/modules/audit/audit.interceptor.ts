// P01.D-25 — Async audit interceptor (EventEmitter, non-blocking)
// Captures POST/PUT/PATCH/DELETE 2xx mutations + view events on /admin/audit
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Observable, tap } from 'rxjs';
import type { Request } from 'express';
import { AuditService } from './audit.service.js';
import type { AuditEvent } from './audit.service.js';

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Ping thống kê truy cập (2026-08-05) — mutation DUY NHẤT trong repo bị gọi nhiều lần mỗi phiên
// khách (đổi trang + nhịp tim 60s). Nó KHÔNG phải hành động nghiệp vụ của ai, không có gì để
// truy trách nhiệm; log nó vào audit_log thì bảng audit phình nhanh hơn cả bảng thống kê mà nó
// đang phục vụ, và trang /admin/audit bị chìm trong rác. Xem `analytics/public-track.controller.ts`.
const TRACK_PATH = '/api/public/track';

// Nhật ký chẩn đoán Geolocation (2026-08-16) — cùng bản chất với ping thống kê: telemetry
// nhiều lần mỗi phiên, không phải hành động nghiệp vụ của ai. Xem `public/public-geo-log.controller.ts`.
const GEO_LOG_PATH = '/api/public/geo-log';

// Cầu in hỏi việc (2026-10-01) — cùng bản chất với hai đường trên, chỉ khác là nó không nằm ở
// `/api/public` nên lần trước bị bỏ sót. `PrintBridgePage` gọi POST /print/next mỗi 2 giây suốt
// ca để hỏi "có hoá đơn nào cần in không"; đó là nhịp tim của một cái máy, không phải hành động
// của ai, không có gì để truy trách nhiệm. Đo trên production 2026-10-01: nó chiếm 275.774 trên
// 308.211 dòng audit_log (89%) và 75MB `after_json` lặp đi lặp lại đúng một cục config không
// đổi — tức là vết thật của con người bị chôn dưới 9 lớp tiếng ồn ở trang /admin/audit, và
// binlog phình to hơn cả database. Nhịp 2 giây nằm ở `POLL_MS` trong `web/src/pages/PrintBridgePage.tsx`.
// ⚠ CHỈ loại trừ `/print/next`. Các route in còn lại (`/print/jobs/:id/fail`, `/ack`) vẫn phải
// ghi: chúng là KẾT QUẢ của một hoá đơn cụ thể, không phải tiếng ồn thăm dò.
const PRINT_NEXT_PATH = '/print/next';

// Action-kind resolver — derives audit action from HTTP method + path
// Override in controller via @AuditAction decorator if needed (future).
function deriveActionKind(method: string, path: string): string {
  // Auth
  if (path === '/auth/login' && method === 'POST') return 'auth.login_success';
  if (path === '/auth/logout' && method === 'POST') return 'auth.logout';
  if (path === '/auth/change-password' && method === 'POST') return 'auth.password_changed';
  if (path === '/setup' && method === 'POST') return 'setup.completed';

  // Admin / users
  if (path === '/admin/users' && method === 'POST') return 'admin.user_created';
  if (path.match(/^\/admin\/users\/[^/]+\/reset-password$/)) return 'admin.password_reset';
  if (path.match(/^\/admin\/users\/[^/]+\/disable$/)) return 'admin.user_disabled';
  if (path.match(/^\/admin\/users\/[^/]+$/) && method === 'PATCH') return 'admin.user_updated';
  if (path.match(/^\/admin\/users\/[^/]+$/) && method === 'DELETE') return 'admin.user_deleted';

  // Orders — quan trọng cho truy cứu trách nhiệm
  if (path === '/orders' && method === 'POST') return 'order.created';
  if (path.match(/^\/orders\/[^/]+\/checkout$/) && method === 'POST') return 'order.checkout';
  // Ảnh bill chuyển khoản (2026-09-14) — bằng chứng của một khoản tiền, thêm hay xoá đều phải
  // truy được ai làm.
  if (path.match(/^\/orders\/[^/]+\/payment-photos$/) && method === 'POST') return 'order.payment_photo_added';
  if (path.match(/^\/orders\/payment-photos\/[^/]+$/) && method === 'DELETE') return 'order.payment_photo_removed';
  if (path.match(/^\/orders\/[^/]+\/transfer$/) && method === 'POST') return 'order.table_transfer';
  if (path.match(/^\/orders\/[^/]+\/items-bulk$/) && method === 'POST') return 'order.items_added_bulk';
  if (path.match(/^\/orders\/[^/]+\/items$/) && method === 'POST') return 'order.item_added';
  if (path.match(/^\/orders\/[^/]+\/send-to-kitchen$/) && method === 'POST') return 'order.sent_to_kitchen';
  if (path.match(/^\/orders\/[^/]+\/customer-info$/) && method === 'PATCH') return 'order.customer_info_updated';
  if (path.match(/^\/orders\/items\/[^/]+\/state$/) && method === 'PATCH') return 'order.item_state_change';
  if (path.match(/^\/orders\/by-table\/[^/]+$/) && method === 'GET') return 'order.opened_drawer';

  // Menu
  // Upload ảnh qua link bí mật (2026-08-16) — `path` ở đây là route PATTERN (`:token`), không
  // phải giá trị thật, nên token KHÔNG lọt vào audit_log; đặt tên action rõ để soi được
  // "ảnh món bị đổi từ link, lúc nào".
  if (path.match(/^\/api\/public\/menu-photos\/[^/]+\/[^/]+$/) && method === 'POST') return 'menu.image_updated_via_link';
  if (path === '/menu' && method === 'POST') return 'menu.item_created';
  if (path === '/menu/bulk-import' && method === 'POST') return 'menu.bulk_imported';
  if (path === '/menu/upload-image' && method === 'POST') return 'menu.image_uploaded';
  if (path.match(/^\/menu\/[^/]+\/toggle-stock$/) && method === 'POST') return 'menu.toggle_stock';
  if (path.match(/^\/menu\/[^/]+$/) && method === 'PATCH') return 'menu.item_updated';
  if (path.match(/^\/menu\/[^/]+$/) && method === 'DELETE') return 'menu.item_deleted';

  // Menu groups
  if (path === '/menu-groups' && method === 'POST') return 'menu_group.created';
  if (path.match(/^\/menu-groups\/[^/]+$/) && method === 'PATCH') return 'menu_group.updated';
  if (path.match(/^\/menu-groups\/[^/]+$/) && method === 'DELETE') return 'menu_group.deleted';

  // Combo gợi ý món (2026-10-03)
  if (path === '/menu-combos' && method === 'POST') return 'menu_combo.created';
  if (path === '/menu-combos/featured' && method === 'PUT') return 'menu_combo.featured_updated';
  if (path.match(/^\/menu-combos\/[^/]+$/) && method === 'PATCH') return 'menu_combo.updated';
  if (path.match(/^\/menu-combos\/[^/]+$/) && method === 'DELETE') return 'menu_combo.deleted';

  // Nhà cung cấp & nhập hàng (2026-09-05, Milestone 3). Đây là các hành động ĐỘNG TỚI TIỀN, nên
  // đặt tên tường minh thay vì để fallback ở cuối hàm sinh chuỗi rác kiểu
  // `put._suppliers__id_opening_balance` — trang /admin/audit lọc theo action_kind, tên rác thì
  // coi như không tra cứu được.
  if (path === '/suppliers' && method === 'POST') return 'supplier.created';
  if (path.match(/^\/suppliers\/[^/]+\/opening-balance$/) && method === 'PUT') {
    // M3.D-40 — số dư đầu kỳ là con số DUY NHẤT không kiểm chứng được từ dữ liệu, và mọi báo cáo
    // công nợ đứng trên nó. Vết ở đây là lớp kiểm soát bù trừ duy nhất cho việc sửa nó.
    return 'supplier.opening_balance_set';
  }
  if (path.match(/^\/suppliers\/[^/]+\/payments$/) && method === 'POST') return 'supplier.payment_recorded';
  if (path.match(/^\/suppliers\/payments\/[^/]+$/) && method === 'DELETE') return 'supplier.payment_deleted';
  // Sửa lần trả (2026-10-15): đổi số tiền/NCC là đổi thẳng công nợ, nên phải có vết như xoá.
  if (path.match(/^\/suppliers\/payments\/[^/]+$/) && method === 'PUT') return 'supplier.payment_updated';
  // Duyệt lần trả nháp (2026-12-21): đây là lúc tiền mới trừ vào công nợ — phải biết ai duyệt.
  if (path.match(/^\/suppliers\/payments\/[^/]+\/approve$/) && method === 'POST') return 'supplier.payment_approved';
  // Cấp / đặt lại PIN cho NCC (M3.D-03). Người cầm PIN gửi được phiếu nhập vào hệ thống, nên
  // "ai phát mã cho ai, lúc nào" phải có vết. `after_json` bị `sanitize` cắt trường nhạy cảm —
  // xem hàm đó — nên PIN không nằm lại trong audit log.
  if (path.match(/^\/suppliers\/[^/]+\/account$/) && method === 'PUT') return 'supplier.account_issued';
  if (path.match(/^\/suppliers\/[^/]+\/account$/) && method === 'DELETE') return 'supplier.account_disabled';
  if (path.match(/^\/supplier-deliveries\/[^/]+\/confirm$/) && method === 'POST') return 'supplier.delivery_confirmed';
  if (path.match(/^\/supplier-deliveries\/[^/]+\/cancel$/) && method === 'POST') return 'supplier.delivery_cancelled';
  // Sửa phiếu đã nhập (2026-09-07). Đây là hành động ĐỘNG TỚI TIỀN đã ghi nhận — tồn kho, công
  // nợ và cả bảng giá tham chiếu đều dịch theo. `after_json` giữ cả bản trước khi sửa (trường
  // `replaced`, xem `DeliverySnapshot`) nên vết ở đây trả lời được "phiếu này bị sửa gì".
  if (path.match(/^\/supplier-deliveries\/[^/]+$/) && method === 'PUT') return 'supplier.delivery_updated';
  // NCC tự gửi phiếu qua cổng riêng — không có `actor_id` vì họ không phải nhân viên; cột
  // `target_id` giữ id phiếu để lần ra ai gửi.
  if (path === '/supplier-portal/deliveries' && method === 'POST') return 'supplier.portal_delivery_submitted';
  if (path === '/supplier-portal/login' && method === 'POST') return 'supplier.portal_login';
  if (path.match(/^\/suppliers\/[^/]+$/) && method === 'PATCH') return 'supplier.updated';
  if (path.match(/^\/suppliers\/[^/]+$/) && method === 'DELETE') return 'supplier.deleted';
  // `submitted` chứ không phải `created`: endpoint này đi HAI NHỊP (xem `DeliveriesService
  // .create`), nhịp một trả `created:false` kèm danh sách dòng lệch giá mà không ghi gì. Cả hai
  // nhịp đều để lại vết ở đây, và đó là CỐ Ý — cặp bản ghi "gửi lần 1 thấy cảnh báo giá / gửi
  // lần 2 đã duyệt" chính là bằng chứng người nhập đã được cho xem cảnh báo trước khi xác nhận
  // (M3.D-21). `after_json` giữ nguyên `created` nên phân biệt được hai nhịp.
  if (path === '/supplier-deliveries' && method === 'POST') return 'supplier.delivery_submitted';

  // Gán / gỡ tay tiền lạ vào đơn ở sổ webhook (2026-10-15). Làm một đơn thành ✓ "ngân hàng đã xác
  // nhận" — ĐỘNG TỚI TIỀN, nên phải truy được ai gán khoản nào vào đơn nào. `after_json` giữ
  // `bank_txn_id` + `order_id`; với gỡ gán thì đó là dấu vết duy nhất còn lại.
  if (path.match(/^\/payments\/transactions\/[^/]+\/assign$/) && method === 'POST') return 'bank_txn.assigned';
  if (path.match(/^\/payments\/transactions\/[^/]+\/assign$/) && method === 'DELETE') return 'bank_txn.unassigned';
  // Phân loại tiền ở sổ webhook (2026-11-18): khớp tiền ra với lần trả NCC, đánh dấu ngoài quán.
  // Đổi số "tiền của quán" trên đầu màn nên phải truy được ai bấm.
  if (path.match(/^\/payments\/transactions\/[^/]+\/ncc$/) && method === 'POST') return 'bank_txn.ncc_assigned';
  if (path.match(/^\/payments\/transactions\/[^/]+\/ncc$/) && method === 'DELETE') return 'bank_txn.ncc_cleared';
  if (path.match(/^\/payments\/transactions\/[^/]+\/outside$/) && method === 'POST') return 'bank_txn.outside_marked';
  if (path.match(/^\/payments\/transactions\/[^/]+\/outside$/) && method === 'DELETE') return 'bank_txn.outside_unmarked';

  // Tables
  if (path === '/tables' && method === 'POST') return 'table.created';
  if (path === '/tables/bulk' && method === 'POST') return 'table.bulk_created';
  if (path.match(/^\/tables\/[^/]+$/) && method === 'PATCH') return 'table.updated';
  if (path.match(/^\/tables\/[^/]+$/) && method === 'DELETE') return 'table.deleted';

  // Duyệt đơn online (plan 09-07) — 2 nhánh này LÀ kiểm soát bù trừ của D-02: vì cả 3 role
  // admin/order/kitchen đều duyệt được (ghi đè M2.D-33), thứ duy nhất còn truy được "ai duyệt
  // đơn nào" là audit log. Thiếu 2 nhánh này thì fallback ở cuối hàm sinh chuỗi rác kiểu
  // `post._admin_online_orders__id_confirm`, và trang /admin/audit không lọc được theo hành
  // động — tức là kiểm soát bù trừ tồn tại trên giấy mà không tra cứu được.
  if (path.match(/^\/admin\/online-orders\/[^/]+\/confirm$/) && method === 'POST') return 'online_order.confirmed';
  if (path.match(/^\/admin\/online-orders\/[^/]+\/reject$/) && method === 'POST') return 'online_order.rejected';
  // 2 chặng giao hàng (2026-08-04). Cùng lý lẽ với 2 nhánh trên: cả 3 role bấm được, nên "ai
  // bấm đã đi ship / ai bấm khách đã nhận" chỉ còn truy được qua audit log. Với COD thì
  // "khách đã nhận" là mốc tiền trao tay — càng phải có vết.
  if (path.match(/^\/admin\/online-orders\/[^/]+\/ship$/) && method === 'POST') return 'online_order.shipped';
  if (path.match(/^\/admin\/online-orders\/[^/]+\/receive$/) && method === 'POST') return 'online_order.received';
  // Cặp route drawer màn bàn gọi theo order_id — CÙNG action_kind với cặp theo request id:
  // với người soi audit "ai bấm ship" thì bấm từ màn nào không phải là câu hỏi.
  if (path.match(/^\/admin\/online-orders\/by-order\/[^/]+\/ship$/) && method === 'POST') return 'online_order.shipped';
  if (path.match(/^\/admin\/online-orders\/by-order\/[^/]+\/receive$/) && method === 'POST') return 'online_order.received';
  // Sửa món lúc chờ duyệt (2026-08-04) — response chứa danh sách món MỚI + subtotal, nên
  // audit log tự có "bản sau khi sửa" trong `after_json`, khỏi chụp thêm before/after.
  if (path.match(/^\/admin\/online-orders\/[^/]+\/items$/) && method === 'PATCH') return 'online_order.items_edited';
  // Huỷ đơn ĐÃ xác nhận (2026-08-04) — action riêng, KHÔNG dùng chung 'online_order.rejected':
  // từ chối lúc chờ và huỷ giữa chừng là 2 mức nghiêm trọng khác nhau khi soi log.
  if (path.match(/^\/admin\/online-orders\/[^/]+\/cancel$/) && method === 'POST') return 'online_order.cancelled_by_staff';
  // Đổi hình thức nhận hàng ship ⇄ tự tới lấy (2026-08-06). Đây là hành động ĐỔI TIỀN KHÁCH PHẢI
  // TRẢ (phí ship về 0) và ĐỔI BÀN của một đơn đang sống — cả 3 role bấm được, nên nó phải để
  // lại vết như confirm/cancel. `after_json` lấy từ response nên tự có cả `from_fulfillment_type`
  // lẫn bàn cũ/bàn mới, khỏi chụp before/after riêng.
  if (path.match(/^\/admin\/online-orders\/[^/]+\/fulfillment$/) && method === 'POST') return 'online_order.fulfillment_switched';

  // Settings + phone blacklist (plan 08-05, M2.D-25)
  if (path === '/admin/settings' && method === 'PUT') return 'settings.updated';
  if (path === '/admin/phone-blacklist' && method === 'POST') return 'phone_blacklist.added';
  if (path.match(/^\/admin\/phone-blacklist\/[^/]+$/) && method === 'DELETE') return 'phone_blacklist.removed';

  // Mã QR nhận tiền (2026-09-14). Sửa được bảng này là chuyển hướng được toàn bộ tiền chuyển
  // khoản của quán, nên mọi mutation PHẢI để lại dấu vết — kể cả khi quyền có được nới ra sau này.
  // `upload-image` xếp TRƯỚC nhánh POST gốc vì nó cũng là POST /admin/payment-qr/...
  if (path === '/admin/payment-qr/upload-image' && method === 'POST') return 'payment_qr.image_uploaded';
  if (path === '/admin/payment-qr' && method === 'POST') return 'payment_qr.created';
  if (path.match(/^\/admin\/payment-qr\/[^/]+$/) && method === 'PATCH') return 'payment_qr.updated';
  if (path.match(/^\/admin\/payment-qr\/[^/]+$/) && method === 'DELETE') return 'payment_qr.deactivated';

  return `${method.toLowerCase()}.${path.replace(/[^a-z0-9]/gi, '_')}`;
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly emitter: EventEmitter2) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const method = req.method;
    const path = req.route?.path || req.path;

    if (path === TRACK_PATH || path === GEO_LOG_PATH || path === PRINT_NEXT_PATH) {
      return next.handle();
    }

    return next.handle().pipe(
      tap((responseBody) => {
        // P01.D-07 / D-28: meta-audit for /admin/audit GET endpoints
        const isAdminAuditView =
          method === 'GET' &&
          (path === '/admin/audit' || path === '/admin/audit/export.csv');

        if (!MUTATION_METHODS.has(method) && !isAdminAuditView) return;

        const action_kind = isAdminAuditView
          ? path.includes('export.csv') ? 'audit.exported' : 'audit.viewed'
          : deriveActionKind(method, path);

        const user = (req as Request & { user?: { sub: string; name: string } }).user;
        const ev: AuditEvent = {
          actor_id: user?.sub ?? null,
          actor_name: user?.name ?? null,
          ip: req.ip || 'unknown',
          ts_ms: Date.now(),
          action_kind,
          target_kind: extractTargetKind(path),
          target_id: extractTargetId(req),
          before_json: isAdminAuditView ? { filter: req.query, page: req.query.page } : null,
          after_json: isAdminAuditView ? null : sanitize(responseBody),
          request_id: req.request_id ?? null,
        };
        // Non-blocking emit
        this.emitter.emit('audit.write', ev);
      }),
    );
  }
}

@Injectable()
export class AuditEventHandler {
  constructor(private readonly svc: AuditService) {}

  @OnEvent('audit.write', { async: true })
  async handle(ev: AuditEvent): Promise<void> {
    try {
      await this.svc.write(ev);
    } catch (err) {
      // Audit write failure must not crash app — log but swallow
      // eslint-disable-next-line no-console
      console.error('audit.write failed', err);
    }
  }
}

function extractTargetKind(path: string): string | null {
  if (path.startsWith('/auth/')) return 'auth';
  if (path.startsWith('/admin/users')) return 'user';
  if (path.startsWith('/admin/audit')) return 'audit';
  if (path.startsWith('/setup')) return 'setup';
  if (path.startsWith('/admin/settings')) return 'settings';
  if (path.startsWith('/admin/phone-blacklist')) return 'phone_blacklist';
  if (path.startsWith('/admin/payment-qr')) return 'payment_qr';
  // Khớp `target_kind` mà emit thủ công của AdminOnlineOrdersService đang dùng, để 2 nguồn ghi
  // audit của cùng 1 nghiệp vụ lọc ra cùng một chỗ (plan 09-07).
  if (path.startsWith('/admin/online-orders')) return 'online_order_request';
  return null;
}

function extractTargetId(req: Request): string | null {
  return (req.params?.id as string) || null;
}

// Strip sensitive fields from response before storing in audit_log
function sanitize(body: unknown): unknown {
  if (!body || typeof body !== 'object') return body;
  const out = JSON.parse(JSON.stringify(body));
  // `pin` / `pin_hash` / `session_token` (2026-09-05, bước 4): endpoint cấp PIN cho NCC trả mã
  // dạng CHỮ trong response, và `after_json` lưu nguyên response. Thiếu ba khoá này thì mọi mã
  // PIN đã phát nằm vĩnh viễn trong `audit_log` — ai đọc được nhật ký là đăng nhập được thay
  // mọi nhà cung cấp.
  redactKeys(out, [
    'password',
    'password_hash',
    'recovery_code',
    'temp_password',
    'jwt',
    'token',
    'pin',
    'pin_hash',
    'session_token',
  ]);
  return out;
}

function redactKeys(obj: unknown, keys: string[]): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((it) => redactKeys(it, keys));
    return;
  }
  const o = obj as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (keys.includes(k)) {
      o[k] = '[REDACTED]';
    } else if (typeof o[k] === 'object') {
      redactKeys(o[k], keys);
    }
  }
}
