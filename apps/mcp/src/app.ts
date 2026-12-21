// Dựng ứng dụng Express của MCP — tách khỏi main.ts để test chạy được cả luồng HTTP thật
// (đăng ký → đăng nhập → đổi token → gọi tool) mà không phải mở cổng cố định.
//
// Đường đi:  Claude ──HTTPS──▶ Caddy (mcp[-dev].<domain>) ──▶ container này :3002
//                                                              └─HTTP nội bộ─▶ ordbl[_dev]_api:3001
//
// Transport "stateless" (không session): mỗi POST /mcp dựng server mới, xong là bỏ. Không giữ gì
// trong RAM giữa các lượt → restart/deploy không làm Claude mất mạch. Đủ cho tool chỉ-đọc.
import express from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpConfig } from './config.js';
import { ApiClient } from './api-client.js';
import { QuanOAuthProvider } from './oauth.js';
import { Sealer } from './seal.js';
import { createMcpServer } from './tools.js';

export function log(msg: string, extra: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), msg, ...extra })}\n`);
}

export function createApp(cfg: McpConfig): express.Express {
  const api = new ApiClient(cfg);
  const provider = new QuanOAuthProvider(new Sealer(cfg.secret), api);
  const mcpUrl = new URL('/mcp', cfg.publicUrl);

  const app = express();
  app.disable('x-powered-by');
  // Sau Caddy (cùng network Docker, IP private) → tin X-Forwarded-For để giới hạn đăng nhập theo
  // IP thật của người gõ, không phải IP của Caddy (thiếu dòng này thì mọi người chung 1 "IP").
  app.set('trust proxy', 'loopback, uniquelocal');

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Metadata OAuth (/.well-known/*), /register, /authorize, /token — SDK lo.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: cfg.publicUrl,
      resourceServerUrl: mcpUrl,
      resourceName: 'Quán Bà Lùn',
    }),
  );

  app.post('/oauth/login', express.urlencoded({ extended: false, limit: '10kb' }), provider.handleLogin);

  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });

  app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req, res) => {
    const server = createMcpServer(api);
    // enableJsonResponse: tool chỉ-đọc trả một cục là xong, không cần luồng SSE.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      log('mcp_error', { error: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Lỗi máy chủ MCP' }, id: null });
      }
    }
  });

  // Stateless → không có luồng SSE (GET) hay đóng phiên (DELETE).
  const methodNotAllowed: express.RequestHandler = (_req, res) => {
    res
      .status(405)
      .set('Allow', 'POST')
      .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  return app;
}
