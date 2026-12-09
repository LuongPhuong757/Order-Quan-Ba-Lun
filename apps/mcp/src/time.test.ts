import { describe, expect, it } from 'vitest';
import { resolveRange, shiftStartMs, vnDayStartMs } from './time.js';

const H = 3600_000;
// 2026-12-08 21:00 giờ VN = 14:00 UTC
const TOI_8_12 = Date.parse('2026-12-08T14:00:00Z');
// 2026-12-09 02:00 giờ VN (sau nửa đêm, vẫn thuộc ca tối 8/12)
const KHUYA_9_12 = Date.parse('2026-12-08T19:00:00Z');

describe('shiftStartMs — ca bắt đầu 12h trưa giờ VN', () => {
  it('21h tối → ca bắt đầu 12h trưa cùng ngày', () => {
    expect(shiftStartMs(TOI_8_12)).toBe(vnDayStartMs('2026-12-08') + 12 * H);
  });

  it('2h sáng → vẫn là ca bắt đầu từ trưa HÔM TRƯỚC (quán bán đêm qua 0h)', () => {
    expect(shiftStartMs(KHUYA_9_12)).toBe(vnDayStartMs('2026-12-08') + 12 * H);
  });
});

describe('resolveRange', () => {
  it('mặc định ca_nay: từ 12h trưa tới bây giờ', () => {
    const r = resolveRange({}, TOI_8_12);
    expect(r.start_ms).toBe(vnDayStartMs('2026-12-08') + 12 * H);
    expect(r.end_ms).toBe(TOI_8_12);
    expect(r.nhan).toContain('Ca này');
  });

  it('ca_truoc nối liền ca_nay, dài đúng 24 giờ', () => {
    const truoc = resolveRange({ ky: 'ca_truoc' }, TOI_8_12);
    const nay = resolveRange({ ky: 'ca_nay' }, TOI_8_12);
    expect(truoc.end_ms + 1).toBe(nay.start_ms);
    expect(truoc.end_ms - truoc.start_ms + 1).toBe(24 * H);
  });

  it('hom_qua lúc 2h sáng 9/12 là ngày 8/12 theo giờ VN (không phải theo UTC)', () => {
    const r = resolveRange({ ky: 'hom_qua' }, KHUYA_9_12);
    expect(r.from).toBe('2026-12-08');
    expect(r.to).toBe('2026-12-08');
  });

  it('7_ngay tính cả hôm nay', () => {
    const r = resolveRange({ ky: '7_ngay' }, TOI_8_12);
    expect(r.from).toBe('2026-12-02');
    expect(r.to).toBe('2026-12-08');
  });

  it('thang_truoc của tháng 1 lùi về tháng 12 năm trước', () => {
    const r = resolveRange({ ky: 'thang_truoc' }, Date.parse('2027-01-15T05:00:00Z'));
    expect(r.from).toBe('2026-12-01');
    expect(r.to).toBe('2026-12-31');
  });

  it('tu_ngay/den_ngay thắng ky, và chỉ có tu_ngay thì là đúng 1 ngày', () => {
    const r = resolveRange({ ky: 'ca_nay', tu_ngay: '2026-11-03' }, TOI_8_12);
    expect(r.start_ms).toBe(vnDayStartMs('2026-11-03'));
    expect(r.end_ms).toBe(vnDayStartMs('2026-11-04') - 1);
  });

  it('báo lỗi tiếng Việt khi ngày sai dạng, đảo ngược, hoặc quá 366 ngày', () => {
    expect(() => resolveRange({ tu_ngay: '3/11/2026' }, TOI_8_12)).toThrow(/YYYY-MM-DD/);
    expect(() => resolveRange({ tu_ngay: '2026-12-05', den_ngay: '2026-12-01' }, TOI_8_12)).toThrow(/sau den_ngay/);
    expect(() => resolveRange({ tu_ngay: '2025-01-01', den_ngay: '2026-12-01' }, TOI_8_12)).toThrow(/tối đa 366/);
  });
});
