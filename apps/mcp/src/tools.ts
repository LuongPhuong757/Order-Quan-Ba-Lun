// 12 tool CHỈ ĐỌC cho Claude. Mỗi tool = một hoặc vài GET tới API, rồi lọc qua `sanitize`.
//
// Nguyên tắc:
//   - KHÔNG có tool nào gọi POST/PATCH/DELETE. Chủ quán chốt "chỉ xem". Muốn thêm tool ghi thì
//     phải bàn lại từ đầu (xác nhận từng thao tác, audit…), đừng lẳng lặng thêm vào đây.
//   - Số liệu trả NGUYÊN từ API, không tự cộng/nhân ở MCP: mọi phép tính đã nằm trong service
//     của API và khớp màn admin. MCP chỉ chọn endpoint + đổi tên → id + đổi khoảng thời gian.
//   - Mỗi kết quả kèm `khoang` (câu mô tả khoảng thời gian) để Claude nói rõ đang báo số của lúc nào.
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { ApiClient, ApiError } from './api-client.js';
import { sanitize } from './mask.js';
import { extractItems, findByName } from './lookup.js';
import { SlidingWindowLimiter } from './rate-limit.js';
import { KY_VALUES, resolveRange, type Ky, type RangeInput } from './time.js';

/** 30 lần gọi tool / phút / kết nối — chủ quán chốt "giới hạn nhẹ" để không đè POS giờ cao điểm. */
const TOOL_CALLS_PER_MIN = 30;
const limiter = new SlidingWindowLimiter(TOOL_CALLS_PER_MIN, 60_000);

export const SERVER_INSTRUCTIONS = `Đây là dữ liệu THẬT, cập nhật tức thời của Quán Bà Lùn (quán ăn đêm ở Việt Nam).
- Chỉ XEM được, không sửa/tạo/huỷ được gì.
- Tiền tính bằng VND. Giờ là giờ Việt Nam (+07).
- "Ca" của quán chạy từ 12:00 trưa hôm nay tới 12:00 trưa hôm sau (quán bán đêm qua 0h).
- Mỗi kết quả có trường "khoang": luôn nói rõ cho người hỏi số liệu là của khoảng thời gian nào.
- Chỉ báo số có trong kết quả tool, không tự ước lượng. Thiếu thì nói thiếu.
- Số điện thoại/địa chỉ khách đã được che bớt có chủ đích.
- Trả lời bằng tiếng Việt, ngắn gọn, số tiền viết dạng 1.250.000đ.`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const rangeShape = {
  ky: z
    .enum(KY_VALUES)
    .optional()
    .describe('Khoảng có sẵn: ca_nay, ca_truoc, hom_nay, hom_qua, 7_ngay, 30_ngay, thang_nay, thang_truoc'),
  tu_ngay: z.string().max(100).optional().describe('Ngày bắt đầu YYYY-MM-DD (giờ VN). Dùng thay cho ky.'),
  den_ngay: z.string().max(100).optional().describe('Ngày kết thúc YYYY-MM-DD (giờ VN), tính cả ngày này.'),
};

interface Ctx {
  api: ApiClient;
  jwt: string;
}

function text(obj: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(sanitize(obj)) }] };
}

function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: `Lỗi: ${message}` }], isError: true };
}

/** Bọc mọi tool: lấy JWT từ token đã xác thực, giới hạn tần suất, đổi lỗi ra câu tiếng Việt. */
function wrap<A>(api: ApiClient, fn: (args: A, ctx: Ctx) => Promise<unknown>) {
  return async (args: A, extra: { authInfo?: AuthInfo }): Promise<CallToolResult> => {
    const jwt = extra.authInfo?.extra?.jwt;
    if (typeof jwt !== 'string') return fail('Chưa đăng nhập quán. Hãy kết nối lại.');
    if (!limiter.hit(extra.authInfo!.clientId)) {
      return fail(`Hỏi quá ${TOOL_CALLS_PER_MIN} lần/phút. Đợi 1 phút rồi hỏi tiếp.`);
    }
    try {
      return text(await fn(args, { api, jwt }));
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) return fail('Phiên đăng nhập quán đã hết. Hãy kết nối lại.');
        if (err.status === 403) return fail('Tài khoản không có quyền xem mục này.');
        return fail(err.message);
      }
      return fail(err instanceof Error ? err.message : 'Lỗi không xác định');
    }
  };
}

function range(args: RangeInput, macDinh: Ky) {
  return resolveRange(args, Date.now(), macDinh);
}

async function tableId(ctx: Ctx, ban?: string): Promise<string | undefined> {
  if (!ban) return undefined;
  return findByName(extractItems(await ctx.api.get(ctx.jwt, '/tables')), ban, 'bàn').id;
}

async function supplierId(ctx: Ctx, ncc?: string): Promise<string | undefined> {
  if (!ncc) return undefined;
  return findByName(extractItems(await ctx.api.get(ctx.jwt, '/suppliers')), ncc, 'nhà cung cấp').id;
}

export function createMcpServer(api: ApiClient): McpServer {
  const server = new McpServer(
    { name: 'quan-ba-lun', title: 'Quán Bà Lùn', version: '1.0.0' },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    'tong_quan_ban_hang',
    {
      title: 'Tổng quan bán hàng',
      description:
        'Doanh thu, số đơn, tiền mặt / chuyển khoản (tách theo từng mã QR) trong một khoảng. Mặc định: ca này. Dùng cho "hôm nay bán được bao nhiêu", "ca trước thu bao nhiêu tiền mặt".',
      inputSchema: rangeShape,
      annotations: READ_ONLY,
    },
    wrap(api, async (a: RangeInput, ctx) => {
      const r = range(a, 'ca_nay');
      const q = { start_ms: r.start_ms, end_ms: r.end_ms };
      const [thong_ke, thanh_toan] = await Promise.all([
        ctx.api.get(ctx.jwt, '/orders/stats', q),
        ctx.api.get(ctx.jwt, '/orders/payment-summary', q),
      ]);
      return { khoang: r.nhan, thong_ke, thanh_toan };
    }),
  );

  server.registerTool(
    'ban_dang_mo',
    {
      title: 'Bàn đang mở',
      description:
        'Tình hình NGAY LÚC NÀY: các bàn đang có đơn (món đã gọi, tạm tính), bàn ngồi quá lâu chưa thanh toán, số món đang chờ bếp.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    wrap(api, async (_a: Record<string, never>, ctx) => {
      const [don_dang_mo, ban_qua_lau_chua_tt, mon_cho_bep] = await Promise.all([
        ctx.api.get(ctx.jwt, '/orders'),
        ctx.api.get(ctx.jwt, '/orders/stale-unpaid'),
        ctx.api.get(ctx.jwt, '/orders/kitchen-count'),
      ]);
      return { khoang: 'Ngay lúc này', don_dang_mo, ban_qua_lau_chua_tt, mon_cho_bep };
    }),
  );

  server.registerTool(
    'mon_ban_chay',
    {
      title: 'Món bán chạy',
      description: 'Số lượng và doanh thu từng món trong một khoảng. Mặc định: ca này.',
      inputSchema: rangeShape,
      annotations: READ_ONLY,
    },
    wrap(api, async (a: RangeInput, ctx) => {
      const r = range(a, 'ca_nay');
      const data = await ctx.api.get<object>(ctx.jwt, '/dish-sales', { start_ms: r.start_ms, end_ms: r.end_ms });
      return { khoang: r.nhan, ...data };
    }),
  );

  server.registerTool(
    'tim_don',
    {
      title: 'Tìm đơn',
      description:
        'Danh sách đơn (lịch sử) theo khoảng, có thể lọc theo bàn và trạng thái. Mặc định: hôm nay, mọi trạng thái, 50 đơn/trang.',
      inputSchema: {
        ...rangeShape,
        ban: z.string().max(100).optional().describe('Tên bàn, vd "Bàn 5", "Mang về 01"'),
        trang_thai: z
          .enum(['all', 'paid', 'unpaid', 'cancelled', 'debt'])
          .optional()
          .describe('paid=đã thanh toán, unpaid=chưa, cancelled=huỷ, debt=ghi nợ'),
        trang: z.number().int().min(1).optional(),
      },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: RangeInput & { ban?: string; trang_thai?: string; trang?: number }, ctx) => {
      const r = range(a, 'hom_nay');
      const data = await ctx.api.get<object>(ctx.jwt, '/orders/history', {
        start_ms: r.start_ms,
        end_ms: r.end_ms,
        table_id: await tableId(ctx, a.ban),
        status: a.trang_thai,
        page: a.trang ?? 1,
        page_size: 50,
      });
      return { khoang: r.nhan, ...data };
    }),
  );

  server.registerTool(
    'don_online',
    {
      title: 'Đơn đặt online',
      description: 'Đơn khách đặt trên web. Mặc định: đơn đang CHỜ DUYỆT (WAITING).',
      inputSchema: {
        trang_thai: z
          .enum(['WAITING', 'CONFIRMED', 'REJECTED'])
          .optional()
          .describe('WAITING=chờ duyệt, CONFIRMED=đã nhận, REJECTED=đã từ chối'),
        so_gio: z.number().int().min(1).max(720).optional().describe('Chỉ lấy đơn trong N giờ gần nhất'),
      },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: { trang_thai?: string; so_gio?: number }, ctx) => {
      const data = await ctx.api.get<object>(ctx.jwt, '/admin/online-orders', {
        status: a.trang_thai ?? 'WAITING',
        hours: a.so_gio,
      });
      return { khoang: a.so_gio ? `${a.so_gio} giờ gần nhất` : 'Mặc định của màn Đơn online', ...data };
    }),
  );

  server.registerTool(
    'yeu_cau_tai_ban',
    {
      title: 'Yêu cầu gọi món tại bàn',
      description: 'Các yêu cầu khách quét QR gọi món tại bàn đang chờ nhân viên duyệt, ngay lúc này.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    wrap(api, async (_a: Record<string, never>, ctx) => ({
      khoang: 'Ngay lúc này',
      ...(await ctx.api.get<object>(ctx.jwt, '/table-requests/pending')),
    })),
  );

  server.registerTool(
    'truy_cap_shop',
    {
      title: 'Lượt truy cập trang đặt hàng',
      description:
        'Lượt vào trang khách, khách mới/quen, đơn online theo ngày, giỏ hàng bỏ dở 24 giờ qua. Mặc định 7 ngày.',
      inputSchema: { so_ngay: z.number().int().min(1).max(90).optional() },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: { so_ngay?: number }, ctx) => {
      const days = a.so_ngay ?? 7;
      const [luot_truy_cap, khach, don, gio_hang_bo_do] = await Promise.all([
        ctx.api.get(ctx.jwt, '/admin/analytics/traffic', { days }),
        ctx.api.get(ctx.jwt, '/admin/analytics/customers', { days }),
        ctx.api.get(ctx.jwt, '/admin/analytics/orders', { days }),
        ctx.api.get(ctx.jwt, '/admin/analytics/carts', { hours: 24 }),
      ]);
      return { khoang: `${days} ngày gần nhất`, luot_truy_cap, khach, don, gio_hang_bo_do };
    }),
  );

  server.registerTool(
    'cong_no_ncc',
    {
      title: 'Công nợ nhà cung cấp',
      description:
        'Quán đang nợ từng nhà cung cấp bao nhiêu. Có tên NCC thì kèm lịch sử các lần trả tiền cho NCC đó.',
      inputSchema: { ncc: z.string().max(100).optional().describe('Tên nhà cung cấp') },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: { ncc?: string }, ctx) => {
      const id = await supplierId(ctx, a.ncc);
      if (!id) return { khoang: 'Số dư hiện tại', cong_no: await ctx.api.get(ctx.jwt, '/suppliers/balances/all') };
      const [so_du, lan_tra] = await Promise.all([
        ctx.api.get(ctx.jwt, `/suppliers/${encodeURIComponent(id)}/balance`),
        ctx.api.get(ctx.jwt, `/suppliers/${encodeURIComponent(id)}/payments`),
      ]);
      return { khoang: 'Số dư hiện tại', so_du, lan_tra };
    }),
  );

  server.registerTool(
    'phieu_nhap',
    {
      title: 'Phiếu nhập hàng',
      description:
        'Phiếu nhập hàng từ nhà cung cấp (ngày, NCC, tổng tiền, tên hàng). Mặc định: 30 ngày gần nhất, 50 phiếu mới nhất.',
      inputSchema: {
        ...rangeShape,
        ncc: z.string().max(100).optional().describe('Tên nhà cung cấp'),
        gioi_han: z.number().int().min(1).max(200).optional(),
      },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: RangeInput & { ncc?: string; gioi_han?: number }, ctx) => {
      const r = range(a, '30_ngay');
      const data = await ctx.api.get<object>(ctx.jwt, '/supplier-deliveries', {
        supplier_id: await supplierId(ctx, a.ncc),
        from: r.from,
        to: r.to,
        limit: a.gioi_han ?? 50,
      });
      return { khoang: `Từ ${r.from} đến ${r.to}`, ...data };
    }),
  );

  server.registerTool(
    'gia_von_nguyen_lieu',
    {
      title: 'Giá vốn & giá nguyên liệu',
      description:
        'Giá vốn (food cost) từng món theo giá nhập gần đây. Có tên nguyên liệu thì trả lịch sử giá nhập của nguyên liệu đó. Đơn vị gốc trong dữ liệu là g/ml.',
      inputSchema: {
        so_ngay: z.number().int().min(7).max(365).optional().describe('Cửa sổ tính giá, mặc định 90 ngày'),
        nguyen_lieu: z.string().max(100).optional().describe('Tên nguyên liệu, vd "hành lá"'),
      },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: { so_ngay?: number; nguyen_lieu?: string }, ctx) => {
      if (a.nguyen_lieu) {
        const ing = findByName(extractItems(await ctx.api.get(ctx.jwt, '/ingredients')), a.nguyen_lieu, 'nguyên liệu');
        const data = await ctx.api.get<object>(ctx.jwt, '/supplier-reports/history', { ingredient_id: ing.id });
        return { khoang: 'Toàn bộ lịch sử nhập', nguyen_lieu: ing.name, ...data };
      }
      const days = a.so_ngay ?? 90;
      const data = await ctx.api.get<object>(ctx.jwt, '/supplier-reports/food-cost', { window_days: days });
      return { khoang: `Giá nhập ${days} ngày gần nhất`, ...data };
    }),
  );

  server.registerTool(
    'menu',
    {
      title: 'Thực đơn',
      description: 'Món trong thực đơn: giá, nhóm, còn/hết hàng. Có thể tìm theo tên hoặc chỉ lấy món đang hết.',
      inputSchema: {
        tim: z.string().max(100).optional().describe('Một phần tên món'),
        chi_mon_het: z.boolean().optional().describe('true = chỉ món đang báo hết'),
      },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: { tim?: string; chi_mon_het?: boolean }, ctx) => ({
      khoang: 'Ngay lúc này',
      ...(await ctx.api.get<object>(ctx.jwt, '/menu', {
        q: a.tim,
        stock: a.chi_mon_het ? 'out' : undefined,
        page_size: 300,
      })),
    })),
  );

  server.registerTool(
    'nhat_ky_thao_tac',
    {
      title: 'Nhật ký thao tác nhân viên',
      description: 'Ai đã làm gì trên app (huỷ món, sửa giá, đổi bàn…). Mặc định: hôm nay, 50 dòng/trang.',
      inputSchema: {
        ...rangeShape,
        nguoi: z.string().max(100).optional().describe('Tên nhân viên'),
        trang: z.number().int().min(1).optional(),
      },
      annotations: READ_ONLY,
    },
    wrap(api, async (a: RangeInput & { nguoi?: string; trang?: number }, ctx) => {
      const r = range(a, 'hom_nay');
      const data = await ctx.api.get<object>(ctx.jwt, '/admin/audit', {
        actor: a.nguoi,
        from: r.start_ms,
        to: r.end_ms,
        page: a.trang ?? 1,
        page_size: 50,
      });
      return { khoang: r.nhan, ...data };
    }),
  );

  return server;
}
