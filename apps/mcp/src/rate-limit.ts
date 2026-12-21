// Cửa sổ trượt đơn giản, giữ trong RAM.
//
// Đủ cho 1 người dùng + 1 container. Mất khi restart là chấp nhận được: mục đích là chặn một
// vòng lặp tool của Claude dội API giữa giờ cao điểm 19h–23h, không phải chống tấn công phân tán
// (việc đó API đã có throttler 600 req/phút/IP).

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Ghi nhận 1 lượt; trả `false` nếu đã vượt trần (lượt này KHÔNG được tính). */
  hit(key: string, nowMs = Date.now()): boolean {
    if (this.blocked(key, nowMs)) return false;
    this.record(key, nowMs);
    return true;
  }

  /** Chỉ KIỂM, không đếm — cho chỗ chỉ muốn phạt lượt thất bại (đăng nhập sai). */
  blocked(key: string, nowMs = Date.now()): boolean {
    return this.recent(key, nowMs).length >= this.limit;
  }

  /** Chỉ ĐẾM 1 lượt. */
  record(key: string, nowMs = Date.now()): void {
    this.hits.set(key, [...this.recent(key, nowMs), nowMs]);
    // Dọn khoá nguội để Map không phình mãi theo số IP từng gõ sai mật khẩu.
    if (this.hits.size > 1000) {
      for (const [k, v] of this.hits) {
        if (!v.some((t) => t > nowMs - this.windowMs)) this.hits.delete(k);
      }
    }
  }

  private recent(key: string, nowMs: number): number[] {
    return (this.hits.get(key) ?? []).filter((t) => t > nowMs - this.windowMs);
  }
}

/** Khoá giới hạn theo IP. IPv6 gộp về /64: nhà mạng cấp nguyên khối /64 cho một thuê bao, đếm
 *  theo địa chỉ đầy đủ thì xoay địa chỉ trong khối là lách được trần. */
export function ipKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (!v4.includes(':')) return v4;
  const [head] = v4.split('::');
  const groups = head.split(':').filter(Boolean);
  const full = v4.includes('::') ? [...groups, '0', '0', '0', '0'].slice(0, 4) : v4.split(':').slice(0, 4);
  return `${full.join(':')}::/64`;
}
