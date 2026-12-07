import { describe, it, expect } from 'vitest';
import { boQuaHopDangNhapLai } from './api.ts';

// Sự cố 2026-12-07: /auth/me bị đem đi chờ hộp "Đăng nhập lại" → kẹt "Đang xác thực..." mãi.
describe('boQuaHopDangNhapLai', () => {
  it('bỏ qua /auth/me và /auth/login (kể cả có baseURL, query, gạch chéo cuối)', () => {
    expect(boQuaHopDangNhapLai('/auth/me')).toBe(true);
    expect(boQuaHopDangNhapLai('/auth/login')).toBe(true);
    expect(boQuaHopDangNhapLai('https://admin.quanbalun.site/auth/me?x=1')).toBe(true);
    expect(boQuaHopDangNhapLai('/auth/me/')).toBe(true);
  });

  it('các lệnh nghiệp vụ vẫn được chờ đăng nhập lại để giữ nguyên màn đang làm', () => {
    expect(boQuaHopDangNhapLai('/orders')).toBe(false);
    expect(boQuaHopDangNhapLai('/auth/logout')).toBe(false);
    expect(boQuaHopDangNhapLai('/auth/mega')).toBe(false);
    expect(boQuaHopDangNhapLai(undefined)).toBe(false);
  });
});
