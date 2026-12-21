// Trang đăng nhập hiện ra khi bấm "Kết nối" Quán Bà Lùn trong Claude.
//
// Mở trên ĐIỆN THOẠI là chính → chữ to, ô nhập to, một nút duy nhất (CLAUDE.md §1). Không JS,
// không tải gì từ ngoài: CSP `default-src 'none'` chặn mọi thứ trừ CSS nội tuyến.
//
// CỐ Ý KHÔNG đặt `form-action` trong CSP: Chrome áp form-action cho cả CHUYỂN HƯỚNG sau khi gửi
// form, mà đích chuyển hướng là claude.ai (hoặc localhost của Claude Code) — chặn là kẹt đăng nhập.

export const LOGIN_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface LoginPageProps {
  /** Gói `pending` đã niêm phong — mang client + PKCE qua bước gửi form. */
  pending: string;
  /** Nơi sẽ nhận quyền, SUY RA từ redirect_uri đã qua danh sách cho phép (redirect.ts) — KHÔNG lấy
   *  `client_name`: chuỗi đó do bên đăng ký tự khai, kẻ lừa đảo ghi "Claude" cũng được. */
  destination: string;
  username?: string;
  error?: string;
}

export function renderLoginPage(p: LoginPageProps): string {
  const ai = escapeHtml(p.destination);
  const err = p.error ? `<p class="err" role="alert">${escapeHtml(p.error)}</p>` : '';
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Kết nối Quán Bà Lùn</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
         font: 18px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         background: #f5f5f4; color: #1c1917; padding: 16px; }
  main { width: 100%; max-width: 420px; background: #fff; border-radius: 16px; padding: 28px 24px;
         box-shadow: 0 2px 12px rgba(0,0,0,.08); }
  h1 { font-size: 28px; margin: 0 0 8px; }
  .sub { font-size: 16px; color: #57534e; margin: 0 0 24px; }
  label { display: block; font-size: 16px; font-weight: 600; margin: 16px 0 6px; }
  input { width: 100%; font-size: 20px; padding: 14px 16px; border: 2px solid #d6d3d1; border-radius: 12px; }
  input:focus { outline: none; border-color: #0f766e; }
  button { width: 100%; margin-top: 24px; font-size: 20px; font-weight: 700; padding: 16px;
           border: 0; border-radius: 12px; background: #0f766e; color: #fff; }
  .err { background: #fef2f2; color: #b91c1c; border-radius: 12px; padding: 12px 16px; font-size: 16px; }
  .note { font-size: 15px; color: #57534e; margin-top: 20px; }
</style>
</head>
<body>
<main>
  <h1>Quán Bà Lùn</h1>
  <p class="sub">Cho <strong>${ai}</strong> xem số liệu của quán (chỉ xem, không sửa được gì).</p>
  ${err}
  <form method="post" action="/oauth/login">
    <input type="hidden" name="pending" value="${escapeHtml(p.pending)}">
    <label for="u">Tên đăng nhập</label>
    <input id="u" name="username" autocomplete="username" autocapitalize="none" required value="${escapeHtml(p.username ?? '')}">
    <label for="p">Mật khẩu</label>
    <input id="p" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Đăng nhập và kết nối</button>
  </form>
  <p class="note">Dùng tài khoản của quán. Claude chỉ XEM được số liệu, không sửa được gì. Muốn cắt kết nối: đổi mật khẩu trên app quán.</p>
</main>
</body>
</html>`;
}

export function renderMessagePage(title: string, message: string): string {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:420px;margin:15dvh auto;padding:16px;color:#1c1917}
h1{font-size:24px}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
}
