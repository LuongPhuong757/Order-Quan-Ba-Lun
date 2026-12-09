import { describe, expect, it } from 'vitest';
import { maskAddress, maskPhone, sanitize } from './mask.js';

describe('sanitize — lọc trước khi đưa cho Claude', () => {
  it('bỏ hẳn order_token, mật khẩu và toạ độ', () => {
    const out = sanitize({ id: 'o1', order_token: 'bí-mật', password_hash: 'x', lat: 21.0, lng: 105.8 });
    expect(out).toEqual({ id: 'o1' });
  });

  it('giữ số lượt truy cập `sessions`, chỉ bỏ mã phiên', () => {
    expect(sanitize({ sessions: 120, session_id: 'abc' })).toEqual({ sessions: 120 });
  });

  it('che SĐT và địa chỉ ở mọi tầng lồng nhau, không đụng field khác', () => {
    const out = sanitize({
      items: [
        {
          customer_name: 'Chị Lan',
          customer_phone: '0901 234 567',
          delivery_address: '12 Lê Lợi, Phường Hàng Bạc, Hà Nội',
          total: 250000,
        },
      ],
    });
    expect(out).toEqual({
      items: [
        {
          customer_name: 'Chị Lan',
          customer_phone: '090****567',
          delivery_address: 'Phường Hàng Bạc, Hà Nội',
          total: 250000,
        },
      ],
    });
  });

  it('không sửa object gốc (có thể đang nằm trong cache)', () => {
    const src = { phone: '0901234567' };
    sanitize(src);
    expect(src.phone).toBe('0901234567');
  });

  it('cắt mảng dài và để lại ghi chú', () => {
    const out = sanitize(Array.from({ length: 5 }, (_, i) => i), 3) as unknown[];
    expect(out.slice(0, 3)).toEqual([0, 1, 2]);
    expect(out[3]).toMatchObject({ _ghi_chu: expect.stringContaining('còn 2 dòng') });
  });
});

describe('sanitize — các lỗ review bảo mật bắt được', () => {
  it('bỏ toạ độ dạng hậu tố và link bản đồ của khách', () => {
    const out = sanitize({
      id: 1,
      customer_lat: 21.03,
      customer_lng: 105.85,
      delivery_lat: 1,
      customer_map_link: 'https://maps.google.com/?q=21.03,105.85',
      total: 9,
    });
    expect(out).toEqual({ id: 1, total: 9 });
  });

  it('bỏ số tài khoản ngân hàng, IP, user agent', () => {
    expect(sanitize({ account_no: '0123', ip: '1.2.3.4', user_agent: 'x', amount: 5 })).toEqual({ amount: 5 });
  });

  it('mảng/khối con dưới khoá phone/address thừa hưởng luật che', () => {
    const out = sanitize({
      phones: ['0901234567'],
      address: { line1: '12 Lê Lợi', ward: 'Phường X, Quận Y, Hà Nội' },
      customer_phone: 901234567,
    }) as Record<string, unknown>;
    expect(out.phones).toEqual(['090****567']);
    expect(JSON.stringify(out.address)).not.toContain('Lê Lợi');
    expect(out.customer_phone).toBe('901****567');
  });

  it('che SĐT lẫn trong ghi chú tự do, giữ phần chữ', () => {
    expect(sanitize({ note: 'giao trước 7h, gọi 0901 234 567 nhé' })).toEqual({
      note: 'giao trước 7h, gọi 090****567 nhé',
    });
  });

  it('không che nhầm số tiền hay số lượng', () => {
    expect(sanitize({ note: 'tổng 250000 đ, 12 món' })).toEqual({ note: 'tổng 250000 đ, 12 món' });
  });
});

describe('maskPhone / maskAddress', () => {
  it('số quá ngắn thì ẩn hết', () => {
    expect(maskPhone('123')).toBe('***');
  });

  it('địa chỉ ít hơn 3 phần thì không đoán được số nhà → ẩn cả', () => {
    expect(maskAddress('12 Lê Lợi, Hà Nội')).toBe('(đã ẩn)');
  });
});
