import { describe, expect, it } from 'vitest';
import { autoEggGroupCodes, autoEggTargetQty, pickAutoEggItem } from '@order/schemas';

/** Tên THẬT trên prod, đọc DB 2026-12-21 (chỉ đọc). */
const nhomThat = [
  { code: 'set-lau', name: 'Set Lẩu' },
  { code: 'do-nhung-lau', name: 'Đồ Nhúng Lẩu' },
  { code: 'cuoc-tien-mang-v', name: 'Cược Tiền Mang Về' },
  { code: 'trung-ga-trung-c', name: 'Trứng Gà- Trứng Cút Lộn' },
];
const menuThat = [
  { id: 'sp0770', name: 'Trứng Vịt Lộn' },
  { id: 'sp0848', name: 'Cút Lộn Luộc 20 Quả' },
  { id: 'sp0771', name: 'Trứng Gà' },
];

describe('autoEggGroupCodes', () => {
  it('chỉ nhóm "Set Lẩu" — không ăn nhầm "Đồ Nhúng Lẩu" hay "Cược Tiền Mang Về"', () => {
    expect(autoEggGroupCodes(nhomThat)).toEqual(['set-lau']);
  });
  it('dò theo TÊN không dấu, mã nhóm khác vẫn nhận ra', () => {
    expect(autoEggGroupCodes([{ code: 'g7', name: 'SET LẨU ' }])).toEqual(['g7']);
  });
});

describe('pickAutoEggItem', () => {
  it('chọn đúng "Trứng Vịt Lộn", không lấy cút lộn hay trứng gà', () => {
    expect(pickAutoEggItem(menuThat)?.id).toBe('sp0770');
  });
  it('nhiều món khớp → lấy tên ngắn nhất (món đơn lẻ, không phải gói)', () => {
    const m = [{ id: 'goi', name: 'Trứng Vịt Lộn 10 Quả' }, { id: 'le', name: 'Trứng vịt lộn' }];
    expect(pickAutoEggItem(m)?.id).toBe('le');
  });
  it('bảng giá không có trứng → null', () => {
    expect(pickAutoEggItem([{ id: 'x', name: 'Trứng Gà' }])).toBeNull();
  });
});

describe('autoEggTargetQty', () => {
  it('5 quả mỗi nồi: 1 nồi → 5, 2 nồi → 10, 0 nồi → 0 (bỏ dòng trứng)', () => {
    expect(autoEggTargetQty('auto', 1, 5)).toBe(5);
    expect(autoEggTargetQty('auto', 2, 5)).toBe(10);
    expect(autoEggTargetQty('auto', 0, 5)).toBe(0);
  });
  it('nhân viên đã tự sửa → null (máy không đụng nữa)', () => {
    expect(autoEggTargetQty('manual', 3, 5)).toBeNull();
  });
  it('không vượt trần 99 phần một dòng của giỏ', () => {
    expect(autoEggTargetQty('auto', 30, 5)).toBe(99);
  });
});
