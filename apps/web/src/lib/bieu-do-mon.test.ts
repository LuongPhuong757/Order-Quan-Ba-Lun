import { describe, expect, it } from 'vitest';
import { dungBieuDo, kyMsCua, type DiemGio } from './bieu-do-mon.ts';
import { vnDayEndMs, vnDayStartMs } from './date-range.ts';

/** Mốc giờ VN viết cho dễ đọc: vn('2026-12-02 01') = 01:00 ngày 02/12 giờ VN. */
const vn = (s: string) => Date.parse(`${s.replace(' ', 'T')}:00:00+07:00`);
const p = (s: string, qty: number): DiemGio => ({ h_ms: vn(s), qty });

// 21:30 tối thứ Ba 08/12/2026, giờ VN.
const NOW = Date.parse('2026-12-08T21:30:00+07:00');

describe('dungBieuDo — 7 ngày chia theo CA', () => {
  const ky = { fromMs: vnDayStartMs('2026-12-02'), toMs: vnDayEndMs('2026-12-08') };
  const diem = [
    p('2026-12-02 01', 3), // sau 0h của đêm 01/12 → thuộc CA 01/12, không phải ngày 02/12
    p('2026-12-02 20', 5),
    p('2026-12-03 02', 6), // vẫn là ca 02/12
    p('2026-12-05 21', 22),
    p('2026-12-08 19', 4), // ca đang chạy
  ];
  const r = dungBieuDo(diem, ky, NOW);

  it('một đêm bán vắt qua 0h là MỘT cột', () => {
    expect(r.donVi).toBe('ca');
    expect(r.cot.map((c) => c.l2)).toEqual(['01/12', '02', '03', '04', '05', '06', '07', '08']);
    expect(r.cot[1].qty).toBe(11); // 20h ngày 02 + 2h sáng ngày 03
  });

  it('tổng các cột bằng tổng số phần của kỳ — cột dở đầu/cuối vẫn được tính', () => {
    expect(r.tong).toBe(40);
    expect(r.cot[0]).toMatchObject({ qty: 3, chuaTron: true, l3: 'chưa trọn' });
    expect(r.cot[7]).toMatchObject({ qty: 4, chuaTron: true, l3: 'đang chạy' });
    expect(r.cot.slice(1, 7).every((c) => !c.chuaTron)).toBe(true);
  });

  it('nhãn thứ đọc theo giờ VN', () => {
    expect(r.cot[7].l1).toBe('T3');
    expect(r.cot[5].l1).toBe('CN');
  });

  it('so tăng/giảm chỉ trên cột trọn', () => {
    // 6 ca trọn: 02..07 → nửa đầu 02,03,04 = 11; nửa sau 05,06,07 = 22.
    expect(r.tomTat).toMatchObject({ n: 3, dau: 11, sau: 22, pct: 100 });
    expect(r.tomTat?.cao.ngay).toBe('05/12');
  });
});

describe('dungBieuDo — kỳ ngắn chia theo GIỜ', () => {
  it('"Ca này" từ 12h trưa tới giờ hiện tại, giờ cuối đang chạy', () => {
    const r = dungBieuDo([p('2026-12-08 19', 9), p('2026-12-08 21', 2)], { fromMs: vn('2026-12-08 12'), toMs: null }, NOW);
    expect(r.donVi).toBe('gio');
    expect(r.cot.map((c) => c.l1)).toEqual(['12h', '13h', '14h', '15h', '16h', '17h', '18h', '19h', '20h', '21h']);
    expect(r.cot[9]).toMatchObject({ qty: 2, chuaTron: true, l3: 'đang chạy' });
    expect(r.tong).toBe(11);
  });

  it('không vẽ những giờ chưa tới', () => {
    const r = dungBieuDo([], { fromMs: vnDayStartMs('2026-12-08'), toMs: vnDayEndMs('2026-12-08') }, NOW);
    expect(r.cot).toHaveLength(22); // 0h..21h
  });
});

describe('dungBieuDo — kỳ dài chia theo TUẦN', () => {
  it('"Toàn bộ" bắt đầu từ giờ đầu tiên có bán, tuần mở từ ca thứ Hai', () => {
    const r = dungBieuDo([p('2026-07-07 20', 5), p('2026-12-08 20', 3)], { fromMs: null, toMs: null }, NOW);
    expect(r.donVi).toBe('tuan');
    expect(r.cot[0]).toMatchObject({ l1: 'Tuần', l2: '06/07', qty: 5, chuaTron: true });
    expect(r.cot.at(-1)).toMatchObject({ l2: '07', ngay: '07/12', qty: 3, l3: 'đang chạy' });
    expect(r.tong).toBe(8);
  });

  it('30 ngày vẫn theo ca; nhãn chỉ ghi tháng ở cột đầu và cột mùng 1', () => {
    const r = dungBieuDo([], { fromMs: vnDayStartMs('2026-11-09'), toMs: vnDayEndMs('2026-12-08') }, NOW);
    expect(r.donVi).toBe('ca');
    expect(r.cot[0].l2).toBe('08/11');
    expect(r.cot[1].l2).toBe('09');
    expect(r.cot.find((c) => c.ngay === '01/12')?.l2).toBe('01/12');
  });
});

describe('kyMsCua', () => {
  it('khoảng ngày → 0h ngày đầu tới hết ngày cuối, giờ VN', () => {
    expect(kyMsCua({ from: '2026-12-02', to: '2026-12-08' }, NOW)).toEqual({
      fromMs: vnDayStartMs('2026-12-02'),
      toMs: vnDayEndMs('2026-12-08'),
    });
  });

  it('"Toàn bộ" → không giới hạn hai đầu', () => {
    expect(kyMsCua({ from: '', to: '' }, NOW)).toEqual({ fromMs: null, toMs: null });
  });

  it('"Ca này" mở từ 12h trưa, chưa có mốc cuối', () => {
    expect(kyMsCua({ from: '', to: '', shift: 'current' }, NOW)).toEqual({ fromMs: vn('2026-12-08 12'), toMs: null });
  });
});

describe('dungBieuDo — trường hợp rìa', () => {
  it('"Toàn bộ" mà chưa bán phần nào thì không có cột', () => {
    expect(dungBieuDo([], { fromMs: null, toMs: null }, NOW).cot).toEqual([]);
  });

  it('nửa đầu bằng 0 thì không tính %, tránh chia cho 0', () => {
    const r = dungBieuDo([p('2026-12-06 20', 5)], { fromMs: vnDayStartMs('2026-12-02'), toMs: vnDayEndMs('2026-12-08') }, NOW);
    expect(r.tomTat).toMatchObject({ dau: 0, sau: 5, pct: null });
  });
});
