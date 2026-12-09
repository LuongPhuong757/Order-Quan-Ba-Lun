// MCP Quán Bà Lùn — cho Claude (claude.ai, app điện thoại, Claude Code) đọc số liệu quán tức thời.
//
// Chạy CONTAINER RIÊNG chứ không nằm trong apps/api (user chốt 2026-12-08): một câu hỏi nặng
// của Claude hay lỗi trong MCP không được làm chậm/sập POS giữa giờ cao điểm. MCP chết thì quán
// vẫn bán bình thường. Toàn bộ route nằm ở app.ts.
import { createApp, log } from './app.js';
import { loadConfig } from './config.js';

const cfg = loadConfig();
createApp(cfg).listen(cfg.port, () => {
  log('mcp_listening', { port: cfg.port, public_url: cfg.publicUrl.toString(), api: cfg.apiUrl });
});
