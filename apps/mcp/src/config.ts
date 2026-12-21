// Cấu hình MCP — đọc 1 lần lúc khởi động, thiếu biến bắt buộc thì CHẾT NGAY (không chạy nửa vời).
//
// Vì sao chết sớm thay vì rơi về mặc định: thiếu MCP_SECRET mà tự sinh khoá ngẫu nhiên thì mỗi
// lần deploy mọi token cũ thành rác → Claude báo "mất kết nối" mà không ai hiểu vì sao. Thiếu
// API_URL thì tool nào cũng lỗi mạng. Cả hai nên lộ ra ở `docker logs` ngay lúc container lên.

export interface McpConfig {
  /** Cổng HTTP trong container (Caddy proxy vào đây). */
  port: number;
  /** URL công khai Claude gọi tới, KHÔNG có dấu `/` cuối. Vd https://mcp-dev.quanbalun.site */
  publicUrl: URL;
  /** Khoá bí mật ≥32 ký tự: mã hoá token/client/code. Đổi khoá = thu hồi MỌI kết nối. */
  secret: string;
  /** API nội bộ, vd http://ordbl_dev_api:3001 (tên CONTAINER — xem đầu Caddyfile vì sao). */
  apiUrl: string;
  /** Một origin nằm trong ALLOWED_ORIGIN của API — bắt buộc cho POST /auth/login (CSRF). */
  apiOrigin: string;
  /** Tên cookie JWT của API: prod `ssp_token`, dev `ssp_token_dev`. */
  apiCookieName: string;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key]?.trim();
  if (!v) throw new Error(`[mcp] Thiếu biến môi trường ${key}`);
  return v;
}

const MIN_SECRET_LENGTH = 32;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const secret = required(env, 'MCP_SECRET');
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`[mcp] MCP_SECRET phải dài ít nhất ${MIN_SECRET_LENGTH} ký tự`);
  }
  const publicUrl = new URL(required(env, 'MCP_PUBLIC_URL').replace(/\/+$/, ''));
  return {
    port: Number(env.MCP_PORT || 3002),
    publicUrl,
    secret,
    apiUrl: required(env, 'API_URL').replace(/\/+$/, ''),
    apiOrigin: required(env, 'API_ORIGIN').replace(/\/+$/, ''),
    apiCookieName: env.API_COOKIE_NAME?.trim() || 'ssp_token',
  };
}
