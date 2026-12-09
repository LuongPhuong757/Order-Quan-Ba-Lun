import { describe, expect, it } from 'vitest';
import { Sealer } from './seal.js';

const SECRET = 'a'.repeat(40);

describe('Sealer', () => {
  it('mở lại đúng dữ liệu đã niêm phong', () => {
    const s = new Sealer(SECRET);
    const t = s.seal('access', { cid: 'c1', jwt: 'x' }, 60);
    expect(s.unseal('access', t)).toEqual({ cid: 'c1', jwt: 'x' });
  });

  it('từ chối khi dùng sai loại gói (client_id không làm access token được)', () => {
    const s = new Sealer(SECRET);
    const t = s.seal('client', { redirect_uris: [] }, 60);
    expect(s.unseal('access', t)).toBeNull();
  });

  it('từ chối gói đã hết hạn', () => {
    const s = new Sealer(SECRET);
    const now = Date.now();
    const t = s.seal('code', { n: 1 }, 10, now);
    expect(s.unseal('code', t, now + 9_000)).not.toBeNull();
    expect(s.unseal('code', t, now + 10_000)).toBeNull();
  });

  it('từ chối gói bị sửa một byte', () => {
    const s = new Sealer(SECRET);
    const t = s.seal('access', { cid: 'c1' }, 60);
    const raw = Buffer.from(t, 'base64url');
    raw[raw.length - 1] ^= 1;
    expect(s.unseal('access', raw.toString('base64url'))).toBeNull();
  });

  it('khoá khác (đổi MCP_SECRET) thì mọi token cũ thành rác', () => {
    const t = new Sealer(SECRET).seal('access', { cid: 'c1' }, 60);
    expect(new Sealer('b'.repeat(40)).unseal('access', t)).toBeNull();
  });

  it('chuỗi rác không làm nổ, chỉ trả null', () => {
    const s = new Sealer(SECRET);
    expect(s.unseal('access', 'khong-phai-token')).toBeNull();
    expect(s.unseal('access', '')).toBeNull();
  });

  it('expiryOf trả đúng mốc hết hạn', () => {
    const s = new Sealer(SECRET);
    const now = 1_700_000_000_000;
    const t = s.seal('access', {}, 3600, now);
    expect(s.expiryOf('access', t)).toBe(1_700_000_000 + 3600);
    expect(s.expiryOf('refresh', t)).toBeNull();
  });
});
