import { describe, expect, it } from 'vitest';
import { daVaoSo, quyenTra, traChoDuyet } from './payment-draft.ts';

const ADMIN = { sub: 'u-ad', role: 'admin' as const };
const BAO_CAO = { sub: 'u-bc', role: 'report' as const };

describe('daVaoSo — chỉ lần trả đã duyệt mới vào sổ cộng dồn', () => {
  it('bỏ nháp, giữ lần trả đã duyệt và lần trả API cũ (không có status)', () => {
    const ds = [
      { id: 'a', status: 'CONFIRMED' as const },
      { id: 'b', status: 'PENDING_REVIEW' as const },
      { id: 'c' },
    ];
    expect(daVaoSo(ds).map((p) => p.id)).toEqual(['a', 'c']);
    expect(traChoDuyet(ds[1])).toBe(true);
  });
});

describe('quyenTra', () => {
  it('admin: sửa/xoá mọi lần trả, duyệt chỉ khi còn nháp', () => {
    expect(quyenTra(ADMIN, { status: 'PENDING_REVIEW' })).toEqual({ sua: true, xoa: true, duyet: true });
    expect(quyenTra(ADMIN, { status: 'CONFIRMED' })).toEqual({ sua: true, xoa: true, duyet: false });
  });

  it('report: chỉ nháp của mình, không bao giờ duyệt', () => {
    expect(quyenTra(BAO_CAO, { status: 'PENDING_REVIEW', created_by_user_id: 'u-bc' })).toEqual({
      sua: true,
      xoa: true,
      duyet: false,
    });
    const khong = { sua: false, xoa: false, duyet: false };
    expect(quyenTra(BAO_CAO, { status: 'PENDING_REVIEW', created_by_user_id: 'u-khac' })).toEqual(khong);
    expect(quyenTra(BAO_CAO, { status: 'CONFIRMED', created_by_user_id: 'u-bc' })).toEqual(khong);
  });

  it('role khác / chưa đăng nhập: không làm gì', () => {
    expect(quyenTra(null, { status: 'PENDING_REVIEW' }).sua).toBe(false);
    expect(quyenTra({ sub: 'x', role: 'order' }, { status: 'PENDING_REVIEW', created_by_user_id: 'x' }).sua).toBe(false);
  });
});
