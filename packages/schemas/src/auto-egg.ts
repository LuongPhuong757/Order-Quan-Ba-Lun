/* Trứng vịt lộn TỰ THÊM theo nồi lẩu (2026-12-21, chủ quán).
 *
 * Luật đã chốt:
 *  - CHỈ màn gọi món của nhân viên, CHỈ bàn ăn tại chỗ. Khách quét QR, mang về, đặt online đều
 *    KHÔNG thêm (chủ quán chọn — QR mặc định tắt nên ít gặp; nhân viên tự thêm tay nếu cần).
 *  - Món kích hoạt: MỌI món trong nhóm "Set Lẩu" (kể cả Set Nước Lẩu). Dò nhóm theo TÊN không
 *    dấu chứ không theo mã: mã nhóm do máy sinh lúc nhập bảng giá, server dev và prod có thể khác.
 *  - Mỗi nồi `perPot` quả (mặc định 5, chủ quán đổi ở Cài đặt), TÍNH TIỀN theo giá món.
 *  - Số trứng trong giỏ đi theo tổng số nồi (2 nồi → 10, xoá hết lẩu → mất dòng trứng) CHO TỚI
 *    KHI nhân viên tự đụng vào dòng trứng — từ lúc đó giữ đúng số họ đặt, máy thôi tính.
 *  - Giỏ đã có trứng do nhân viên tự chọn TRƯỚC khi gọi lẩu → không đụng (cùng tinh thần khăn
 *    lạnh: "không đè lên thứ người ta đã tự chọn").
 *
 * Nằm ở `@order/schemas` cạnh `auto-items.ts` để dùng lại `khongDau` và giữ hai luật "món quán tự
 * thêm" ở cùng một chỗ. Hiện chỉ apps/web dùng; nếu sau này mở cho QR thì server import luôn.
 */
import { khongDau } from './auto-items.js';

/** Tên nhóm kích hoạt, dạng KHÔNG DẤU. */
export const AUTO_EGG_GROUP_NAME_KEYS = ['set lau'];

/** Tên món được thêm, dạng KHÔNG DẤU. Prod 2026-12-21 có đúng một món khớp: "Trứng Vịt Lộn"
 *  (SP000770, 10.000đ) — "Cút Lộn …" không khớp vì phải có cả chữ "trung vit lon". */
export const AUTO_EGG_ITEM_NAME_KEYS = ['trung vit lon'];

/** Kiểu bàn được thêm trứng. */
export const AUTO_EGG_TABLE_KINDS = ['dine-in'];

/** Giỏ chặn mỗi dòng ở 99 phần — dòng trứng tự thêm cũng không được vượt. */
export const AUTO_EGG_MAX_QTY = 99;

/** Mã các nhóm kích hoạt, dò từ danh sách nhóm theo tên. */
export function autoEggGroupCodes(groups: readonly { code: string; name: string }[]): string[] {
  return groups
    .filter((g) => AUTO_EGG_GROUP_NAME_KEYS.includes(khongDau(g.name)))
    .map((g) => g.code);
}

/** Chọn món trứng trong menu. Nhiều món khớp thì lấy TÊN NGẮN NHẤT (món đơn lẻ, không phải gói
 *  nhiều quả — cùng lý do với khăn lạnh). Trả cả món đang hết: chỗ gọi cần biết "có món nhưng
 *  hết" để báo nhân viên, khác với "quán không bán món này". */
export function pickAutoEggItem<T extends { name: string }>(menu: readonly T[]): T | null {
  for (const key of AUTO_EGG_ITEM_NAME_KEYS) {
    const hits = menu
      .filter((m) => khongDau(m.name).includes(key))
      .sort((a, b) => a.name.length - b.name.length);
    if (hits.length > 0) return hits[0]!;
  }
  return null;
}

/** 'auto' = máy đang giữ số trứng theo số nồi · 'manual' = nhân viên đã tự đụng, máy thôi tính. */
export type AutoEggControl = 'auto' | 'manual';

/**
 * Số trứng dòng tự thêm NÊN có. Trả `null` = đừng đụng vào dòng trứng (nhân viên đang tự quản).
 * `0` = bỏ dòng trứng khỏi giỏ.
 */
export function autoEggTargetQty(control: AutoEggControl, potQty: number, perPot: number): number | null {
  if (control === 'manual') return null;
  const n = Math.max(0, Math.floor(potQty)) * Math.max(0, Math.floor(perPot));
  return Math.min(AUTO_EGG_MAX_QTY, n);
}
