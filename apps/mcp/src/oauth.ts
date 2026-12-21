// Máy chủ OAuth 2.1 cho MCP — để claude.ai / Claude Code kết nối bằng tài khoản app của quán.
//
// Luồng (SDK lo phần giao thức: metadata, /register, /authorize, /token, PKCE):
//   1. Claude tự đăng ký client (/register) → client_id = thông tin client ĐÃ NIÊM PHONG.
//   2. /authorize → `authorize()` dưới đây vẽ trang đăng nhập, mang theo gói `pending`.
//   3. Chủ quán gõ mật khẩu → POST /oauth/login → gọi /auth/login của API → lấy JWT.
//      Mọi tài khoản của quán đều vào được (2026-12-21; trước chỉ chủ quán).
//   4. Chuyển về Claude kèm `code` (niêm phong JWT + PKCE, sống 5 phút, dùng 1 lần).
//   5. /token đổi code → access token (1 giờ) + refresh token (30 ngày, xoay vòng).
//
// Không có database — xem đầu seal.ts vì sao, và cách thu hồi kết nối.
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { ApiClient, ApiError } from './api-client.js';
import { LOGIN_PAGE_CSP, renderLoginPage, renderMessagePage } from './login-page.js';
import { ipKey, SlidingWindowLimiter } from './rate-limit.js';
import { classifyRedirect, destinationLabel } from './redirect.js';
import { Sealer } from './seal.js';

const CLIENT_PREFIX = 'c_';
const CLIENT_TTL_S = 5 * 365 * 86_400;
const PENDING_TTL_S = 15 * 60;
const CODE_TTL_S = 5 * 60;
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_S = 30 * 86_400;
/** Trần tuyệt đối của một lần đăng nhập: refresh xoay vòng bao nhiêu lần cũng không quá mốc này.
 *  Không có trần thì một refresh token lộ ra (JWT bên trong sống 3650 ngày) dùng được vô hạn. */
const SESSION_MAX_MS = 90 * 86_400_000;
// Chỉ đếm lần GÕ SAI. Ba tầng: theo IP (/64 với IPv6), theo tên đăng nhập (chống xoay IP dò một
// tài khoản), và toàn máy chủ (chống botnet). Chỉ 1 người dùng thật, nên trần thấp không hại ai.
const FAIL_WINDOW_MS = 15 * 60_000;
const FAIL_PER_IP = 10;
const FAIL_PER_USER = 5;
const FAIL_GLOBAL = 30;
const FAIL_GLOBAL_WINDOW_MS = 60 * 60_000;
const MAX_USERNAME = 100;
const MAX_PASSWORD = 200;
// Giới hạn metadata khi đăng ký: client_id CHÍNH LÀ metadata niêm phong, để to là URL/log phình.
const MAX_REDIRECT_URIS = 5;
const MAX_FIELD = 300;

type ClientBlob = Omit<OAuthClientInformationFull, 'client_id'>;

interface Pending {
  cid: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes?: string[];
}

interface CodeData {
  cid: string;
  jwt: string;
  codeChallenge: string;
  redirectUri: string;
  /** Mã dùng-một-lần: đánh dấu vào `usedCodes` khi đổi token. */
  n: string;
  at: number;
}

interface TokenData {
  cid: string;
  jwt: string;
  /** Mốc đăng nhập GỐC (ms) — giữ nguyên qua mọi lần refresh, để áp SESSION_MAX_MS. */
  at: number;
}

export interface McpAuthExtra extends Record<string, unknown> {
  jwt: string;
}

export class QuanOAuthProvider implements OAuthServerProvider {
  /** Mã code đã đổi → hạn (ms). Trong RAM: restart giữa 5 phút sống của code là chuyện hiếm,
   *  và tệ nhất chỉ cho đổi lại một code của CHÍNH người vừa đăng nhập. */
  private readonly usedCodes = new Map<string, number>();
  private readonly failByIp = new SlidingWindowLimiter(FAIL_PER_IP, FAIL_WINDOW_MS);
  private readonly failByUser = new SlidingWindowLimiter(FAIL_PER_USER, FAIL_WINDOW_MS);
  private readonly failGlobal = new SlidingWindowLimiter(FAIL_GLOBAL, FAIL_GLOBAL_WINDOW_MS);

  constructor(
    private readonly sealer: Sealer,
    private readonly api: ApiClient,
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId: string) => {
        if (!clientId.startsWith(CLIENT_PREFIX)) return undefined;
        const blob = this.sealer.unseal<ClientBlob>('client', clientId.slice(CLIENT_PREFIX.length));
        return blob ? { ...blob, client_id: clientId } : undefined;
      },
      registerClient: (client) => {
        assertSafeClientMetadata(client);
        const { client_id: _ignored, ...rest } = client as OAuthClientInformationFull;
        const clientId = CLIENT_PREFIX + this.sealer.seal<ClientBlob>('client', rest, CLIENT_TTL_S);
        return { ...rest, client_id: clientId };
      },
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    // Kiểm lại ở đây chứ không chỉ lúc đăng ký: client niêm phong trước khi có danh sách cho phép
    // (hoặc danh sách bị thu hẹp sau này) vẫn còn hạn 5 năm.
    if (!classifyRedirect(params.redirectUri)) {
      sendHtml(res, 400, renderMessagePage('Không cho phép', 'Địa chỉ nhận kết nối này không phải của Claude.'));
      return;
    }
    const pending = this.sealer.seal<Pending>(
      'pending',
      {
        cid: client.client_id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state,
        scopes: params.scopes,
      },
      PENDING_TTL_S,
    );
    sendHtml(res, 200, renderLoginPage({ pending, destination: destinationLabel(params.redirectUri) }));
  }

  /** POST /oauth/login — nhận form của trang đăng nhập. Không thuộc SDK, main.ts gắn riêng. */
  readonly handleLogin = async (req: Request, res: Response): Promise<void> => {
    // Ép về chuỗi: `username=a&username=b` cho ra MẢNG, `.trim()` trên mảng là sập 500.
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    const pendingRaw = str(body.pending, 8192);
    const username = str(body.username, MAX_USERNAME).trim();
    const password = str(body.password, MAX_PASSWORD);

    const p = this.sealer.unseal<Pending>('pending', pendingRaw);
    const client = p ? await this.clientsStore.getClient(p.cid) : undefined;
    if (!p || !client) {
      sendHtml(res, 400, renderMessagePage('Hết hạn', 'Trang đăng nhập đã quá 15 phút. Hãy quay lại Claude và bấm Kết nối lần nữa.'));
      return;
    }
    const again = (error: string, status = 200) =>
      sendHtml(
        res,
        status,
        renderLoginPage({ pending: pendingRaw, destination: destinationLabel(p.redirectUri), username, error }),
      );

    const now = Date.now();
    const ip = ipKey(req.ip);
    const user = username.toLowerCase();
    if (this.failByIp.blocked(ip, now) || this.failByUser.blocked(user, now) || this.failGlobal.blocked('*', now)) {
      again('Gõ sai quá nhiều lần. Đợi 15 phút rồi thử lại.', 429);
      return;
    }
    const failed = () => {
      this.failByIp.record(ip, now);
      this.failByUser.record(user, now);
      this.failGlobal.record('*', now);
      // Một câu chung cho "không có tài khoản" và "sai mật khẩu" — không cho kẻ dò biết tên nào có thật.
      again('Sai tên đăng nhập hoặc mật khẩu.');
    };

    let jwt: string;
    try {
      // 2026-12-21 chủ quán chốt: MỌI tài khoản của quán đăng nhập được (trước chỉ chủ quán — D-05 cũ).
      // Mỗi người chỉ xem được thứ quyền của mình cho phép: MCP gọi API bằng chính JWT người đó,
      // guard theo vai trò của API vẫn chặn như trên app. MCP vẫn CHỈ ĐỌC.
      const r = await this.api.login(username, password);
      jwt = r.jwt;
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        failed();
        return;
      }
      again('Không kết nối được hệ thống quán. Thử lại sau ít phút.', 502);
      return;
    }

    const code = this.sealer.seal<CodeData>(
      'code',
      { cid: p.cid, jwt, codeChallenge: p.codeChallenge, redirectUri: p.redirectUri, n: randomUUID(), at: now },
      CODE_TTL_S,
    );
    const target = new URL(p.redirectUri);
    target.searchParams.set('code', code);
    if (p.state) target.searchParams.set('state', p.state);
    res.redirect(302, target.toString());
  };

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.readCode(client, authorizationCode).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    // PKCE (code_verifier ↔ codeChallenge) đã được SDK kiểm trước khi gọi tới đây.
    const data = this.readCode(client, authorizationCode);
    // OAuth 2.1: lúc xin mã có redirect_uri thì lúc đổi mã BẮT BUỘC gửi lại đúng nó.
    if (redirectUri !== data.redirectUri) {
      throw new InvalidGrantError('redirect_uri không khớp lúc xin mã');
    }
    this.consumeCode(data.n);
    return this.issueTokens(data.cid, data.jwt, data.at);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const data = this.sealer.unseal<TokenData>('refresh', refreshToken);
    if (!data || data.cid !== client.client_id) throw new InvalidGrantError('Refresh token không hợp lệ hoặc đã hết hạn');
    if (!(Date.now() - data.at < SESSION_MAX_MS)) {
      throw new InvalidGrantError('Đã kết nối quá 90 ngày — đăng nhập lại cho chắc');
    }
    const me = await this.api.me(data.jwt);
    if (!me) throw new InvalidGrantError('Tài khoản đã đổi mật khẩu hoặc bị khoá — đăng nhập lại');
    return this.issueTokens(data.cid, data.jwt, data.at);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const data = this.sealer.unseal<TokenData>('access', token);
    // Câu lỗi của InvalidTokenError đi vào header WWW-Authenticate (SDK bearerAuth) — header chỉ
    // nhận ASCII, chữ có dấu làm Node ném ERR_INVALID_CHAR → 500 thay vì 401, Claude không biết mà
    // đăng nhập lại. Bắt được 2026-12-09 khi smoke test trên server dev. GIỮ KHÔNG DẤU.
    if (!data) throw new InvalidTokenError('Token invalid or expired');
    // Hỏi API (cache 60s) để token chết NGAY khi người đó đổi mật khẩu, không đợi hết 1 giờ.
    const me = await this.api.me(data.jwt);
    if (!me) throw new InvalidTokenError('Shop session ended (password changed?) - reconnect');
    const extra: McpAuthExtra = { jwt: data.jwt };
    return {
      token,
      clientId: data.cid,
      scopes: [],
      expiresAt: this.sealer.expiryOf('access', token) ?? undefined,
      extra,
    };
  }

  private readCode(client: OAuthClientInformationFull, code: string): CodeData {
    const data = this.sealer.unseal<CodeData>('code', code);
    if (!data || data.cid !== client.client_id || this.usedCodes.has(data.n)) {
      throw new InvalidGrantError('Mã xác thực không hợp lệ, đã dùng hoặc đã hết hạn');
    }
    return data;
  }

  private consumeCode(n: string): void {
    const now = Date.now();
    for (const [k, exp] of this.usedCodes) if (exp <= now) this.usedCodes.delete(k);
    this.usedCodes.set(n, now + CODE_TTL_S * 1000);
  }

  private issueTokens(cid: string, jwt: string, at: number): OAuthTokens {
    // Refresh không được sống quá mốc trần của lần đăng nhập gốc.
    const leftS = Math.floor((at + SESSION_MAX_MS - Date.now()) / 1000);
    const refreshTtl = Math.max(1, Math.min(REFRESH_TTL_S, leftS));
    return {
      access_token: this.sealer.seal<TokenData>('access', { cid, jwt, at }, ACCESS_TTL_S),
      token_type: 'bearer',
      expires_in: ACCESS_TTL_S,
      refresh_token: this.sealer.seal<TokenData>('refresh', { cid, jwt, at }, refreshTtl),
    };
  }
}

/** Chặn lúc /register: chỉ đích của Claude (redirect.ts), metadata gọn. */
function assertSafeClientMetadata(client: Partial<OAuthClientInformationFull>): void {
  const uris = client.redirect_uris ?? [];
  if (uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    throw new InvalidClientMetadataError(`Cần 1–${MAX_REDIRECT_URIS} redirect_uri`);
  }
  for (const u of uris) {
    if (String(u).length > MAX_FIELD || !classifyRedirect(String(u))) {
      throw new InvalidClientMetadataError('redirect_uri không được phép: chỉ nhận Claude (claude.ai) hoặc localhost');
    }
  }
  for (const [k, v] of Object.entries(client)) {
    if (typeof v === 'string' && v.length > MAX_FIELD) {
      throw new InvalidClientMetadataError(`Trường ${k} quá dài`);
    }
  }
}

function sendHtml(res: Response, status: number, html: string): void {
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': LOGIN_PAGE_CSP,
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    .send(html);
}
