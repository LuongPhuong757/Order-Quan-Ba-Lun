// Luật lần trả tiền NCC NHÁP (2026-12-21). Đây là hàng rào thật sau cổng `read-only-role.ts` —
// sai một điều kiện là người lập nháp sửa ngược được số đã trừ vào công nợ.
import { describe, expect, it } from 'vitest';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  assertKhongTrung,
  assertNhapTraCuaMinh,
  laNguoiGhiNhap,
  timTrung,
  trangThaiKhiGhi,
  type PaymentLite,
} from './payment-draft.js';

const BAO_CAO = { id: 'u-bc', full_name: 'Lan', role: 'report' };
const ADMIN = { id: 'u-ad', full_name: 'Chủ quán', role: 'admin' };

describe('trangThaiKhiGhi', () => {
  it('role Báo cáo ghi ra NHÁP, admin ghi vào sổ ngay', () => {
    expect(trangThaiKhiGhi(BAO_CAO)).toBe('PENDING_REVIEW');
    expect(trangThaiKhiGhi(ADMIN)).toBe('CONFIRMED');
    expect(laNguoiGhiNhap(ADMIN)).toBe(false);
  });
});

describe('assertNhapTraCuaMinh', () => {
  it('người lập nháp sửa được nháp của chính mình', () => {
    expect(() =>
      assertNhapTraCuaMinh({ status: 'PENDING_REVIEW', created_by_user_id: 'u-bc' }, BAO_CAO),
    ).not.toThrow();
  });

  it('không đụng được nháp của người khác', () => {
    expect(() =>
      assertNhapTraCuaMinh({ status: 'PENDING_REVIEW', created_by_user_id: 'u-khac' }, BAO_CAO),
    ).toThrow(ForbiddenException);
    expect(() => assertNhapTraCuaMinh({ status: 'PENDING_REVIEW', created_by_user_id: null }, BAO_CAO)).toThrow(
      ForbiddenException,
    );
  });

  it('không sửa được lần trả đã duyệt, kể cả do chính mình ghi', () => {
    expect(() =>
      assertNhapTraCuaMinh({ status: 'CONFIRMED', created_by_user_id: 'u-bc' }, BAO_CAO),
    ).toThrow(/đã được duyệt/);
  });

  it('admin sửa được mọi lần trả', () => {
    expect(() => assertNhapTraCuaMinh({ status: 'CONFIRMED', created_by_user_id: 'x' }, ADMIN)).not.toThrow();
    expect(() => assertNhapTraCuaMinh({ status: 'PENDING_REVIEW', created_by_user_id: 'u-bc' }, ADMIN)).not.toThrow();
  });
});

describe('timTrung — cảnh báo ghi trùng', () => {
  const nhap: PaymentLite = {
    id: 'p1',
    supplier_id: 's1',
    paid_on: '2026-12-20',
    amount: 1_500_000,
    status: 'PENDING_REVIEW',
    created_by_name: 'Lan',
  };

  it('bắt được: cùng NCC, cùng tiền, lệch 1 ngày', () => {
    expect(timTrung({ supplier_id: 's1', paid_on: '2026-12-21', amount: 1_500_000 }, [nhap])).toHaveLength(1);
    expect(timTrung({ supplier_id: 's1', paid_on: '2026-12-19', amount: 1_500_000 }, [nhap])).toHaveLength(1);
  });

  it('bỏ qua: lệch 2 ngày, khác tiền, khác NCC, hoặc chính nó', () => {
    expect(timTrung({ supplier_id: 's1', paid_on: '2026-12-22', amount: 1_500_000 }, [nhap])).toHaveLength(0);
    expect(timTrung({ supplier_id: 's1', paid_on: '2026-12-20', amount: 1_400_000 }, [nhap])).toHaveLength(0);
    expect(timTrung({ supplier_id: 's2', paid_on: '2026-12-20', amount: 1_500_000 }, [nhap])).toHaveLength(0);
    expect(timTrung({ id: 'p1', supplier_id: 's1', paid_on: '2026-12-20', amount: 1_500_000 }, [nhap])).toHaveLength(0);
  });

  it('qua được sang tháng mới', () => {
    const cuoiThang = { ...nhap, paid_on: '2026-11-30' };
    expect(timTrung({ supplier_id: 's1', paid_on: '2026-12-01', amount: 1_500_000 }, [cuoiThang])).toHaveLength(1);
  });

  it('409 PAYMENT_DUPLICATE nêu rõ dòng trùng, trừ khi đã bấm "Vẫn ghi"', () => {
    try {
      assertKhongTrung([nhap], false);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConflictException);
      const body = (e as ConflictException).getResponse() as { code: string; message: string };
      expect(body.code).toBe('PAYMENT_DUPLICATE');
      expect(body.message).toContain('20/12');
      expect(body.message).toContain('nháp chờ duyệt');
    }
    expect(() => assertKhongTrung([nhap], true)).not.toThrow();
    expect(() => assertKhongTrung([], false)).not.toThrow();
  });
});
