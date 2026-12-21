// Luật của lần trả tiền NCC NHÁP (chủ quán chốt 2026-12-21).
//
// Role Báo cáo đi trả tiền NCC nhưng không được tự đẩy con số vào công nợ — giống hệt phiếu nhập
// nháp (`chiLapNhap` / `assertNhapCuaMinh` ở `deliveries.service.ts`). Lần trả role này ghi luôn
// nằm ở CHỜ DUYỆT, chưa trừ nợ, cho tới khi admin bấm Duyệt.
//
// Tách thành hàm thuần ở file riêng để test được không cần DB: đây là hàng rào THẬT (cổng
// `DRAFT_WRITE_PATTERNS` ở `read-only-role.ts` chỉ cho request đi qua), sai một điều kiện là
// người lập nháp sửa ngược được số đã vào sổ.
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { PaymentStatus } from './entities/supplier-payment.entity.js';

export type PaymentActor = { id: string; full_name: string; role?: string | null };

/** Role chỉ được ghi lần trả NHÁP. */
export function laNguoiGhiNhap(actor: Pick<PaymentActor, 'role'>): boolean {
  return actor.role === 'report';
}

/** Trạng thái của lần trả MỚI ghi: người lập nháp → chờ duyệt, admin → vào sổ ngay như cũ. */
export function trangThaiKhiGhi(actor: Pick<PaymentActor, 'role'>): PaymentStatus {
  return laNguoiGhiNhap(actor) ? 'PENDING_REVIEW' : 'CONFIRMED';
}

/** Người lập nháp chỉ được sửa/huỷ lần trả NHÁP của CHÍNH MÌNH.
 *
 * Hai điều kiện, thiếu cái nào cũng thủng:
 * - "của mình": hai người cùng role Báo cáo không đụng nháp của nhau.
 * - "còn chờ duyệt": lần trả đã duyệt đã trừ vào công nợ — từ đó chỉ admin sửa được.
 *
 * Mã lỗi cố ý nằm NGOÀI `FRIENDLY_VN` để câu giải thích tới được người dùng nguyên văn. */
export function assertNhapTraCuaMinh(
  p: { status: PaymentStatus; created_by_user_id: string | null },
  actor: PaymentActor,
): void {
  if (!laNguoiGhiNhap(actor)) return;
  if (p.created_by_user_id !== actor.id) {
    throw new ForbiddenException({
      code: 'DRAFT_NOT_OWNER',
      message: 'Lần trả này do người khác ghi — bạn chỉ sửa được lần trả nháp của chính mình.',
    });
  }
  if (p.status !== 'PENDING_REVIEW') {
    throw new ForbiddenException({
      code: 'DRAFT_LOCKED',
      message: 'Lần trả đã được duyệt vào sổ — muốn sửa thì nhờ admin.',
    });
  }
}

/** Một lần trả để so trùng — đủ trường để báo cho người dùng biết trùng với dòng nào. */
export type PaymentLite = {
  id: string;
  supplier_id: string;
  paid_on: string;
  amount: number;
  status: PaymentStatus;
  created_by_name: string;
};

/** Lệch tối đa bao nhiêu ngày thì coi là "cùng lần trả". Ghi bù hôm sau là chuyện thường. */
export const TRUNG_LECH_NGAY = 1;

const DAY_MS = 86_400_000;
const ngayCach = (a: string, b: string) =>
  Math.round(Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);

/** Lần trả có vẻ TRÙNG với lần đang ghi/duyệt: cùng NCC, cùng số tiền, lệch ≤ 1 ngày.
 *
 * Ca thật cần bắt: report đã ghi nháp, admin không để ý lại tự ghi cùng khoản đó → duyệt nốt nháp
 * là trừ nợ hai lần. Chỉ CẢNH BÁO (người dùng bấm "Vẫn ghi" được), vì trả NCC hai lần cùng số
 * tiền trong hai ngày liền là có thật (hàng giao 2 chuyến giá như nhau). */
export function timTrung(
  target: { id?: string; supplier_id: string; paid_on: string; amount: number },
  others: readonly PaymentLite[],
): PaymentLite[] {
  return others.filter(
    (o) =>
      o.id !== target.id &&
      o.supplier_id === target.supplier_id &&
      o.amount === target.amount &&
      ngayCach(o.paid_on, target.paid_on) <= TRUNG_LECH_NGAY,
  );
}

/** '2026-12-20' → '20/12'. */
const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;

/** Ném 409 khi có lần trả trùng và người dùng CHƯA bấm "Vẫn ghi".
 *
 * Mã `PAYMENT_DUPLICATE` nằm ngoài `FRIENDLY_VN` (message có số liệu động). Web bắt đúng mã này
 * để hỏi lại rồi gửi kèm `allow_duplicate: true`. */
export function assertKhongTrung(trung: readonly PaymentLite[], allowDuplicate: boolean | undefined): void {
  if (allowDuplicate || trung.length === 0) return;
  const ds = trung
    .map(
      (t) =>
        `${ddmm(t.paid_on)} — ${t.amount.toLocaleString('vi-VN')}đ` +
        `${t.status === 'PENDING_REVIEW' ? ' (nháp chờ duyệt' : ' (đã vào sổ'}` +
        `${t.created_by_name ? `, ${t.created_by_name} ghi)` : ')'}`,
    )
    .join('; ');
  throw new ConflictException({
    code: 'PAYMENT_DUPLICATE',
    message: `Nhà cung cấp này đã có lần trả cùng số tiền gần ngày đó: ${ds}. Có chắc đây là lần trả KHÁC không?`,
  });
}
