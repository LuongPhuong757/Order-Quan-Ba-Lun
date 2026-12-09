// Danh sách redirect_uri được phép đăng ký — chặn lừa đảo qua đăng ký client tự do (DCR).
//
// Vì sao cần: /register mở cho mọi người (Claude tự đăng ký, không có bước duyệt tay). Không chặn
// đích thì kẻ xấu đăng ký client với redirect_uri về máy hắn, gửi chủ quán link /authorize trên
// ĐÚNG tên miền quán; chủ quán gõ mật khẩu → code bay về máy hắn → hắn xem số liệu quán mãi mãi.
// PKCE không cứu được vì chính hắn tạo code_challenge.
//
// Chỉ 2 loại đích hợp lệ:
//   - claude.ai / claude.com — Connector trên web + app điện thoại.
//   - loopback (localhost / 127.0.0.1 / [::1], cổng bất kỳ, RFC 8252) — Claude Code trên máy.
//     Kẻ xấu không nhận được redirect về loopback của MÁY CHỦ QUÁN, nên mở loopback là an toàn.
// Anthropic đổi URL callback → thêm vào CLAUDE_CALLBACKS, đừng nới thành "mọi *.claude.ai".

const CLAUDE_CALLBACKS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export type RedirectKind = 'claude-web' | 'loopback';

export function classifyRedirect(uri: string): RedirectKind | null {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (u.username || u.password || u.hash) return null;
  if (CLAUDE_CALLBACKS.has(`${u.origin}${u.pathname}`) && u.search === '') return 'claude-web';
  if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname)) return 'loopback';
  return null;
}

/** Chữ hiện trên trang đăng nhập: chủ quán biết mình đang cho AI ở đâu vào. */
export function destinationLabel(uri: string): string {
  return classifyRedirect(uri) === 'loopback' ? 'Claude Code trên máy tính này' : 'Claude (claude.ai)';
}
