// Chạy TRỌN luồng như Claude sẽ làm, qua HTTP thật, với một API GIẢ (không đụng DB/server dev):
//   metadata → /register → /authorize → /oauth/login → /token → /mcp tools/call → /token refresh.
// Bắt được những thứ test đơn vị không bắt: SDK router đặt route ở đâu, PKCE, cookie JWT có được
// chuyển đúng sang API không, dữ liệu có bị che trước khi ra khỏi MCP không.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const JWT_CHU = 'jwt-cua-chu-quan';
const COOKIE = 'ssp_token_dev';
const REDIRECT = 'http://localhost:9999/callback';

let apiServer: Server;
let mcpServer: Server;
let base = '';
const apiCalls: string[] = [];

function fakeApi(): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    apiCalls.push(`${req.method} ${url.pathname}${url.search}`);
    const authed = (req.headers.cookie ?? '').includes(`${COOKIE}=${JWT_CHU}`);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'POST' && url.pathname === '/auth/login') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.headers.origin !== 'https://admin.dev.test') return json(403, { error: { message: 'CSRF' } });
        const { username, password } = JSON.parse(raw);
        if (username === 'chu' && password === 'dung') {
          return json(
            200,
            { data: { user: { name: 'chu', is_owner: true } } },
            { 'Set-Cookie': `${COOKIE}=${JWT_CHU}; Path=/; HttpOnly` },
          );
        }
        if (username === 'nv' && password === 'dung') {
          return json(200, { data: { user: { name: 'nv', is_owner: false } } }, { 'Set-Cookie': `${COOKIE}=jwt-nv; Path=/` });
        }
        return json(401, { error: { code: 'AUTH_INVALID_CRED', message: 'Sai mật khẩu' } });
      });
      return;
    }
    if (!authed) return json(401, { error: { message: 'No token' } });
    if (url.pathname === '/auth/me') return json(200, { data: { sub: 'u1', name: 'chu', is_owner: true, role: 'admin' } });
    if (url.pathname === '/orders/stats') return json(200, { data: { doanh_thu: 1250000, so_don: 12 } });
    if (url.pathname === '/orders/payment-summary') {
      return json(200, { data: { tien_mat: 500000, khach: [{ customer_phone: '0901234567', order_token: 'bi-mat' }] } });
    }
    return json(404, { error: { message: 'not found' } });
  });
}

function listen(s: Server): Promise<number> {
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
}

beforeAll(async () => {
  apiServer = fakeApi();
  const apiPort = await listen(apiServer);
  // Cổng MCP phải biết trước để làm publicUrl → mở cổng tạm lấy số rồi dùng lại.
  const probe = createServer();
  const mcpPort = await listen(probe);
  await new Promise((r) => probe.close(r));
  base = `http://localhost:${mcpPort}`;
  const app = createApp({
    port: mcpPort,
    publicUrl: new URL(base),
    secret: 's'.repeat(40),
    apiUrl: `http://127.0.0.1:${apiPort}`,
    apiOrigin: 'https://admin.dev.test',
    apiCookieName: COOKIE,
  });
  mcpServer = app.listen(mcpPort, '127.0.0.1');
  await new Promise((r) => mcpServer.once('listening', r));
});

afterAll(async () => {
  await new Promise((r) => mcpServer.close(r));
  await new Promise((r) => apiServer.close(r));
});

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

async function register(): Promise<string> {
  const res = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

async function openLoginPage(clientId: string): Promise<string> {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st-123',
  });
  const res = await fetch(`${base}/authorize?${q}`);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain('Quán Bà Lùn');
  return /name="pending" value="([^"]+)"/.exec(html)![1];
}

function login(pending: string, username: string, password: string): Promise<Response> {
  return fetch(`${base}/oauth/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ pending, username, password }),
  });
}

function token(params: Record<string, string>): Promise<Response> {
  return fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
}

function mcp(accessToken: string | null, body: unknown): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('MCP Quán Bà Lùn — luồng kết nối của Claude', () => {
  it('công bố metadata OAuth đúng các endpoint', async () => {
    const res = await fetch(`${base}/.well-known/oauth-authorization-server`);
    const meta = (await res.json()) as Record<string, string>;
    expect(meta.authorization_endpoint).toBe(`${base}/authorize`);
    expect(meta.token_endpoint).toBe(`${base}/token`);
    expect(meta.registration_endpoint).toBe(`${base}/register`);
  });

  it('/mcp không có token → 401 kèm chỉ dẫn tới metadata (để Claude tự bật đăng nhập)', async () => {
    const res = await mcp(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata');
  });

  it('sai mật khẩu → hiện lại trang với lỗi; nhân viên (không phải chủ) gõ đúng → vào được', async () => {
    const pending = await openLoginPage(await register());
    const sai = await login(pending, 'chu', 'sai');
    expect(sai.status).toBe(200);
    expect(await sai.text()).toContain('Sai tên đăng nhập hoặc mật khẩu');
    // 2026-12-21: mọi tài khoản của quán đều kết nối được (API vẫn tự chặn theo vai trò).
    const nv = await login(pending, 'nv', 'dung');
    expect(nv.status).toBe(302);
    expect(new URL(nv.headers.get('location')!).searchParams.get('code')).toBeTruthy();
  });

  it('/register với redirect_uri lạ → bị chặn (chống lừa chủ quán đăng nhập hộ kẻ xấu)', async () => {
    const res = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://evil.example/cb'], token_endpoint_auth_method: 'none' }),
    });
    expect(res.status).toBe(400);
  });

  it('trang đăng nhập hiện đích thật, không tin client_name tự khai', async () => {
    const res = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Ngân hàng ABC', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }),
    });
    const clientId = ((await res.json()) as { client_id: string }).client_id;
    const q = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: REDIRECT,
      code_challenge: challenge, code_challenge_method: 'S256',
    });
    const html = await (await fetch(`${base}/authorize?${q}`)).text();
    expect(html).toContain('Claude Code trên máy tính này');
    expect(html).not.toContain('Ngân hàng ABC');
  });

  it('đổi code thiếu redirect_uri → bị từ chối', async () => {
    const clientId = await register();
    const ok = await login(await openLoginPage(clientId), 'chu', 'dung');
    const code = new URL(ok.headers.get('location')!).searchParams.get('code')!;
    const res = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId });
    expect(res.status).toBe(400);
  });

  it('chủ quán đăng nhập → đổi được token → gọi tool ra số liệu ĐÃ CHE, rồi refresh được', async () => {
    const clientId = await register();
    const pending = await openLoginPage(clientId);

    const ok = await login(pending, 'chu', 'dung');
    expect(ok.status).toBe(302);
    const loc = new URL(ok.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe(REDIRECT);
    expect(loc.searchParams.get('state')).toBe('st-123');
    const code = loc.searchParams.get('code')!;

    const exchange = {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: REDIRECT,
    };
    const tRes = await token(exchange);
    expect(tRes.status).toBe(200);
    const tokens = (await tRes.json()) as { access_token: string; refresh_token: string; expires_in: number };
    expect(tokens.expires_in).toBe(3600);
    expect(tokens.access_token).not.toContain(JWT_CHU);

    // Code chỉ dùng được MỘT lần.
    expect((await token(exchange)).status).toBe(400);

    const list = await mcp(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.status).toBe(200);
    const names = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toHaveLength(12);
    expect(names).toContain('tong_quan_ban_hang');

    const call = await mcp(tokens.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'tong_quan_ban_hang', arguments: { ky: 'hom_nay' } },
    });
    const result = ((await call.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
    expect(result.isError).toBeFalsy();
    const text = result.content[0].text;
    expect(text).toContain('1250000');
    expect(text).toContain('Hôm nay');
    expect(text).toContain('090****567');
    expect(text).not.toContain('0901234567');
    expect(text).not.toContain('bi-mat');
    expect(apiCalls.some((c) => c.startsWith('GET /orders/stats?start_ms='))).toBe(true);

    const r = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { access_token: string }).access_token).toBeTruthy();
  });

  it('CHỈ ĐỌC: gọi đủ 12 tool, MCP chỉ gửi GET tới API (ngoài lần đăng nhập) và tool nào cũng gắn readOnlyHint', async () => {
    const clientId = await register();
    const pending = await openLoginPage(clientId);
    const ok = await login(pending, 'chu', 'dung');
    const code = new URL(ok.headers.get('location')!).searchParams.get('code')!;
    const tRes = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: REDIRECT,
    });
    const { access_token } = (await tRes.json()) as { access_token: string };

    const list = await mcp(access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = ((await list.json()) as {
      result: { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] };
    }).result.tools;
    expect(tools).toHaveLength(12);
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(t.annotations?.destructiveHint, t.name).toBe(false);
    }

    // Gọi từng tool (tham số rỗng → mặc định). Fake API trả 404 cho phần lớn đường — không sao,
    // thứ cần đo là PHƯƠNG THỨC MCP gửi đi, không phải kết quả.
    const truoc = apiCalls.length;
    for (const [i, t] of tools.entries()) {
      await mcp(access_token, { jsonrpc: '2.0', id: 10 + i, method: 'tools/call', params: { name: t.name, arguments: {} } });
    }
    const goiMoi = apiCalls.slice(truoc);
    expect(goiMoi.length).toBeGreaterThan(0);
    expect(goiMoi.filter((c) => !c.startsWith('GET '))).toEqual([]);
  });

  it('token giả → 401 chứ không phải 500 (câu lỗi vào header phải là ASCII)', async () => {
    const res = await mcp('gia-mao-123', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it('PKCE sai verifier → không đổi được token', async () => {
    const clientId = await register();
    const ok = await login(await openLoginPage(clientId), 'chu', 'dung');
    const code = new URL(ok.headers.get('location')!).searchParams.get('code')!;
    const res = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: 'x'.repeat(43),
      client_id: clientId,
      redirect_uri: REDIRECT,
    });
    expect(res.status).toBe(400);
  });
});
