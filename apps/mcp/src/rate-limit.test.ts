import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from './rate-limit.js';

describe('SlidingWindowLimiter', () => {
  it('cho đúng N lượt trong cửa sổ, lượt thứ N+1 bị chặn', () => {
    const l = new SlidingWindowLimiter(2, 1000);
    expect(l.hit('k', 0)).toBe(true);
    expect(l.hit('k', 10)).toBe(true);
    expect(l.hit('k', 20)).toBe(false);
  });

  it('qua hết cửa sổ thì mở lại', () => {
    const l = new SlidingWindowLimiter(1, 1000);
    expect(l.hit('k', 0)).toBe(true);
    expect(l.hit('k', 999)).toBe(false);
    expect(l.hit('k', 1001)).toBe(true);
  });

  it('mỗi khoá đếm riêng', () => {
    const l = new SlidingWindowLimiter(1, 1000);
    expect(l.hit('a', 0)).toBe(true);
    expect(l.hit('b', 0)).toBe(true);
  });
});
