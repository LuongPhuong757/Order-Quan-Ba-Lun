// Gọi apps/api qua mạng nội bộ Docker, bằng CHÍNH JWT của tài khoản chủ quán.
//
// Vì sao đi qua API mà không đọc thẳng MySQL: số liệu phải khớp 100% màn admin — quy đổi g/KG,
// phiếu cũ sai 1000×, đơn huỷ, đơn nợ… đều nằm trong service của API. Đọc thẳng bảng là viết
// lại (và lệch dần) toàn bộ logic đó. Kèm theo: quyền của API (AdminGuard/ReportGuard) vẫn có
// hiệu lực, MCP không mở thêm cửa nào API chưa mở.
//
// Ba bẫy đã biết của API (CLAUDE.md §5):
//   - POST thiếu header `Origin` → 403 CSRF. Chỉ /auth/login là POST ở đây.
//   - Request không xin JSON (`Accept`) có thể nhận index.html của SPA thay vì dữ liệu.
//   - JWT đi bằng COOKIE (tên khác nhau giữa dev/prod), không phải header Authorization.
import { createHash } from 'node:crypto';
import type { McpConfig } from './config.js';

const CACHE_TTL_MS = 30_000;
const ME_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 300;
const REQUEST_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface LoginResult {
  jwt: string;
  isOwner: boolean;
  name: string;
}

export interface Me {
  sub: string;
  name: string;
  is_owner: boolean;
  role: string | null;
}

type Query = Record<string, string | number | boolean | undefined>;

interface CacheEntry {
  exp: number;
  value: unknown;
}

function hashJwt(jwt: string): string {
  return createHash('sha256').update(jwt).digest('hex').slice(0, 16);
}

function errorMessage(body: unknown, status: number): string {
  const b = body as { error?: { message?: string }; message?: string } | null;
  return b?.error?.message || b?.message || `API trả lỗi HTTP ${status}`;
}

export class ApiClient {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly cfg: McpConfig) {}

  /** Đăng nhập bằng tài khoản app. Sai mật khẩu → ApiError 401 với câu của API. */
  async login(username: string, password: string): Promise<LoginResult> {
    const res = await fetch(`${this.cfg.apiUrl}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: this.cfg.apiOrigin,
      },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as {
      data?: { user?: { name?: string; is_owner?: boolean } };
    } | null;
    if (!res.ok) throw new ApiError(res.status, errorMessage(body, res.status));

    const prefix = `${this.cfg.apiCookieName}=`;
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(prefix));
    const jwt = cookie?.slice(prefix.length).split(';')[0];
    if (!jwt) {
      // Gần như chắc chắn là API_COOKIE_NAME sai (prod `ssp_token`, dev `ssp_token_dev`).
      throw new ApiError(500, `Không thấy cookie ${this.cfg.apiCookieName} trong phản hồi đăng nhập`);
    }
    return { jwt, isOwner: !!body?.data?.user?.is_owner, name: body?.data?.user?.name ?? '' };
  }

  /** Kiểm JWT còn sống (chưa đổi mật khẩu, chưa khoá tài khoản). `null` = đã chết. */
  async me(jwt: string): Promise<Me | null> {
    try {
      return await this.get<Me>(jwt, '/auth/me', {}, ME_TTL_MS);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  }

  async get<T = unknown>(jwt: string, path: string, query: Query = {}, ttlMs = CACHE_TTL_MS): Promise<T> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    const url = `${this.cfg.apiUrl}${path}${qs.size ? `?${qs}` : ''}`;
    // Khoá cache gắn với NGƯỜI (băm JWT) — phòng sau này có thêm tài khoản thứ hai.
    const key = `${hashJwt(jwt)} ${url}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.exp > now) return hit.value as T;

    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        Cookie: `${this.cfg.apiCookieName}=${jwt}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { data?: T } | null;
    if (!res.ok) throw new ApiError(res.status, errorMessage(body, res.status));
    const value = (body?.data ?? body) as T;

    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(key, { exp: now + ttlMs, value });
    return value;
  }
}
