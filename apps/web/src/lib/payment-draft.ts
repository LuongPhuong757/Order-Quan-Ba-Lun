// Ai được làm gì với MỘT lần trả tiền NCC — sau khi role Báo cáo được ghi lần trả NHÁP
// (chủ quán chốt 2026-12-21). Anh em của `delivery-draft.ts`.
//
// Chỉ để ẩn/hiện nút. Hàng rào thật nằm ở BE (`assertNhapTraCuaMinh` trong `payment-draft.ts`).
import type { AuthUser } from './auth-context.tsx';

/** Trạng thái lần trả — cùng định nghĩa với `PaymentStatus` ở BE. Thiếu = API cũ = đã vào sổ. */
export type TrangThaiTra = 'CONFIRMED' | 'PENDING_REVIEW';

/** Lần trả còn là NHÁP — chưa trừ vào công nợ. */
export const traChoDuyet = (p: { status?: TrangThaiTra }): boolean => p.status === 'PENDING_REVIEW';

/** Chỉ những lần trả đã vào sổ — đầu vào DUY NHẤT được phép cho mọi phép cộng "đã trả" / "dư" ở
 *  màn hình. Đưa nháp vào sổ cái là cột Dư trừ trước tiền chưa ai duyệt. */
export const daVaoSo = <P extends { status?: TrangThaiTra }>(ds: readonly P[]): P[] =>
  ds.filter((p) => !traChoDuyet(p));

export type QuyenTra = { sua: boolean; xoa: boolean; duyet: boolean };

export function quyenTra(
  user: Pick<AuthUser, 'sub' | 'role'> | null,
  p: { status?: TrangThaiTra; created_by_user_id?: string | null },
): QuyenTra {
  const cho = traChoDuyet(p);
  if (user?.role === 'admin') return { sua: true, xoa: true, duyet: cho };
  if (user?.role === 'report') {
    // Người lập nháp: chỉ nháp CỦA MÌNH, không bao giờ được duyệt.
    const cuaMinh = cho && !!p.created_by_user_id && p.created_by_user_id === user.sub;
    return { sua: cuaMinh, xoa: cuaMinh, duyet: false };
  }
  return { sua: false, xoa: false, duyet: false };
}
