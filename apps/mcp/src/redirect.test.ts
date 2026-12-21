import { describe, expect, it } from 'vitest';
import { classifyRedirect } from './redirect.js';
import { ipKey } from './rate-limit.js';

describe('classifyRedirect — chỉ nhận đích của Claude', () => {
  it('nhận callback claude.ai / claude.com và loopback cổng bất kỳ', () => {
    expect(classifyRedirect('https://claude.ai/api/mcp/auth_callback')).toBe('claude-web');
    expect(classifyRedirect('https://claude.com/api/mcp/auth_callback')).toBe('claude-web');
    expect(classifyRedirect('http://localhost:53682/callback')).toBe('loopback');
    expect(classifyRedirect('http://127.0.0.1:9000/cb')).toBe('loopback');
    expect(classifyRedirect('http://[::1]:9000/cb')).toBe('loopback');
  });

  it('từ chối đích lạ và các biến thể giả mạo', () => {
    for (const u of [
      'https://evil.example/cb',
      'https://claude.ai.evil.example/api/mcp/auth_callback',
      'https://evil.example@claude.ai/api/mcp/auth_callback',
      'https://claude.ai/khac',
      'http://claude.ai/api/mcp/auth_callback',
      'https://localhost/cb',
      'http://localhost.evil.example/cb',
      'javascript:alert(1)',
      'không phải url',
    ]) {
      expect(classifyRedirect(u), u).toBeNull();
    }
  });
});

describe('ipKey', () => {
  it('IPv4 giữ nguyên, IPv6 gộp về /64', () => {
    expect(ipKey('1.2.3.4')).toBe('1.2.3.4');
    expect(ipKey('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(ipKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8:1:2:bbbb::9')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });
});
