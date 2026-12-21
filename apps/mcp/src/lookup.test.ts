import { describe, expect, it } from 'vitest';
import { extractItems, findByName } from './lookup.js';

const BAN = [
  { id: 't1', name: 'Bàn 05', code: 'ban-05' },
  { id: 't2', name: 'Bàn 15', code: 'ban-15' },
  { id: 't3', name: 'Mang về 01', code: 'mang-ve-01' },
];

describe('findByName', () => {
  it('"bàn 5" khớp đúng "Bàn 05", không lẫn "Bàn 15"', () => {
    expect(findByName(BAN, 'bàn 5', 'bàn').id).toBe('t1');
  });

  it('bỏ dấu, không phân biệt hoa thường', () => {
    expect(findByName(BAN, 'MANG VE 1', 'bàn').id).toBe('t3');
  });

  it('khớp nhiều thì báo lựa chọn, không tự chọn đại', () => {
    const ncc = [
      { id: 's1', name: 'Tôm Thảo' },
      { id: 's2', name: 'Tôm Hùng' },
    ];
    expect(() => findByName(ncc, 'tôm', 'nhà cung cấp')).toThrow(/Tôm Thảo, Tôm Hùng/);
  });

  it('không thấy thì liệt kê tên đang có để Claude hỏi lại', () => {
    expect(() => findByName(BAN, 'bàn 99', 'bàn')).toThrow(/Không thấy bàn "bàn 99".*Bàn 05/);
  });
});

describe('extractItems', () => {
  it('đọc được cả {items} lẫn mảng trần, bỏ phần tử thiếu id/name', () => {
    expect(extractItems({ items: [{ id: 'a', name: 'A' }, { id: 1 }] })).toEqual([{ id: 'a', name: 'A' }]);
    expect(extractItems([{ id: 'b', name: 'B' }])).toEqual([{ id: 'b', name: 'B' }]);
    expect(extractItems(null)).toEqual([]);
  });
});
