# M8 — MCP cho Claude: hỏi số liệu quán tức thời

Chốt với chủ quán ngày 2026-12-07/08. Code: `apps/mcp/`, image `Dockerfile.mcp`.

## 1. Mục tiêu

Chủ quán hỏi Claude (app điện thoại, claude.ai, Claude Code) kiểu "ca này bán bao nhiêu",
"đang nợ NCC nào bao nhiêu", "bàn nào ngồi lâu chưa trả tiền" → Claude gọi MCP → MCP gọi API
của quán → trả số **của đúng lúc hỏi**.

## 2. Quyết định đã chốt

| # | Quyết định | Lý do |
|---|---|---|
| D-01 | MCP **remote** trên VPS, Streamable HTTP, thêm làm Connector trên claude.ai | Dùng được cả trên điện thoại lẫn Claude Code |
| D-02 | Lấy dữ liệu **qua API NestJS**, không đọc thẳng MySQL | Số khớp 100% màn admin (quy đổi g/KG, đơn huỷ, nợ…); quyền của API vẫn có hiệu lực |
| D-03 | **Chỉ đọc** — không có tool nào POST/PATCH/DELETE | Rủi ro ≈ 0. Muốn thêm tool ghi phải bàn lại từ đầu |
| D-04 | Phạm vi: bán hàng, đơn online + gọi món tại bàn, NCC/kho/giá vốn, menu + nhật ký thao tác | Chủ quán chọn đủ 4 nhóm |
| D-05 | **Mọi tài khoản** của quán đăng nhập được (đổi 2026-12-21; trước chỉ `is_owner`) | Chủ quán chốt. MCP gọi API bằng JWT của chính người đó → guard vai trò của API vẫn áp dụng; vẫn chỉ đọc |
| D-06 | Đăng nhập **OAuth** bằng tài khoản app (không dùng link bí mật) | Thu hồi được; lộ link không lộ dữ liệu |
| D-07 | **App riêng** `apps/mcp`, container riêng | MCP lỗi/quá tải không chạm POS giờ cao điểm |
| D-08 | **Che** SĐT (`090****567`, cả SĐT lẫn trong ghi chú), địa chỉ chỉ từ phường/xã; **bỏ** `order_token`, toạ độ (`*_lat/_lng`, link bản đồ), STK ngân hàng, IP, mật khẩu | "Che bớt" |
| D-09 | Lên **dev trước** (`mcp.dev.<domain>`), prod chỉ khi chủ quán ra lệnh | Quy trình chung của repo |
| D-10 | "Realtime" = mỗi câu hỏi lấy số mới; cache 30 giây; không tự báo động | Tự báo cuối ca để đợt sau (Scheduled Task) |
| D-11 | Giới hạn 30 lần gọi tool/phút; khoảng thời gian tối đa 366 ngày/lần hỏi | Không đè POS 19h–23h |

## 3. Tool (12, đều chỉ đọc)

| Tool | Gọi API | Mặc định |
|---|---|---|
| `tong_quan_ban_hang` | `/orders/stats` + `/orders/payment-summary` | ca này |
| `ban_dang_mo` | `/orders`, `/orders/stale-unpaid`, `/orders/kitchen-count` | ngay lúc này |
| `mon_ban_chay` | `/dish-sales` | ca này |
| `tim_don` | `/orders/history` (+ `/tables` để đổi tên bàn → id) | hôm nay, 50 đơn/trang |
| `don_online` | `/admin/online-orders` | đang chờ duyệt |
| `yeu_cau_tai_ban` | `/table-requests/pending` | ngay lúc này |
| `truy_cap_shop` | `/admin/analytics/{traffic,customers,orders,carts}` | 7 ngày |
| `cong_no_ncc` | `/suppliers/balances/all`, hoặc `/suppliers/:id/{balance,payments}` | số dư hiện tại |
| `phieu_nhap` | `/supplier-deliveries` | 30 ngày, 50 phiếu |
| `gia_von_nguyen_lieu` | `/supplier-reports/food-cost`, hoặc `/supplier-reports/history` | 90 ngày |
| `menu` | `/menu` | tất cả món |
| `nhat_ky_thao_tac` | `/admin/audit` | hôm nay |

Khoảng thời gian: `ky` = `ca_nay | ca_truoc | hom_nay | hom_qua | 7_ngay | 30_ngay | thang_nay |
thang_truoc`, hoặc `tu_ngay`/`den_ngay` (YYYY-MM-DD, giờ VN). **Ca = 12:00 → 12:00 hôm sau**,
khớp `SHIFT_START_HOUR` của `apps/web/src/lib/date-range.ts` — đổi một bên phải đổi bên kia.

## 4. Đăng nhập & token (không có database)

```
Claude ─/register─▶ client_id = thông tin client ĐÃ NIÊM PHONG (AES-256-GCM)
       ─/authorize─▶ trang đăng nhập (chữ to) ─POST /oauth/login─▶ API /auth/login (kèm Origin)
       ◀── redirect ?code= (niêm phong JWT + PKCE, 5 phút, dùng 1 lần)
       ─/token─▶ access token (1 giờ) + refresh token (30 ngày, xoay vòng)
       ─/mcp (Bearer)─▶ mỗi lượt hỏi /auth/me (cache 60s) → token chết ngay khi đổi mật khẩu
```

**Chống lừa đảo / dò mật khẩu** (sau review bảo mật 2026-12-08, `redirect.ts`):
- `/register` chỉ nhận redirect_uri là `https://claude.ai|claude.com/api/mcp/auth_callback` hoặc
  loopback `http://localhost|127.0.0.1|[::1]:<cổng>`. Anthropic đổi URL callback → sửa `CLAUDE_CALLBACKS`.
- Trang đăng nhập hiện đích suy từ redirect_uri, KHÔNG hiện `client_name` tự khai.
- Gõ sai: trần 10 lần/15 phút theo IP (IPv6 gộp /64), 5 lần/15 phút theo tên đăng nhập, 30 lần/giờ
  cả máy chủ. "Không có tài khoản" và "sai mật khẩu" nhận cùng một câu.
- Một lần đăng nhập sống tối đa **90 ngày** dù refresh bao nhiêu lần.

**Cắt kết nối Claude:** đổi mật khẩu tài khoản đó trên app (chậm nhất 60 giây), hoặc đổi
`MCP_SECRET` (cắt mọi kết nối). Không có nút thu hồi từng token, vì token không được lưu ở đâu.

Server dev có `JWT_LIFETIME_DAYS=7` → trên dev, cứ 7 ngày Claude bắt đăng nhập lại. Prod là 3650.

## 5. Biến môi trường (container MCP)

| Biến | Dev | Ghi chú |
|---|---|---|
| `MCP_PUBLIC_URL` | `https://mcp.dev.${DOMAIN}` | URL nhập vào Claude là `<URL này>/mcp` |
| `MCP_SECRET` | tự sinh trong `.env.dev` | ≥32 ký tự. `deploy-dev.sh` tự thêm nếu thiếu, không bao giờ ghi đè |
| `API_URL` | `http://ordbl_dev_api:3001` | Tên **container**, không phải tên service |
| `API_ORIGIN` | `https://admin.dev.${DOMAIN}` | Phải nằm trong `ALLOWED_ORIGIN` của API (CSRF) |
| `API_COOKIE_NAME` | `ssp_token_dev` | Prod: `ssp_token` |

## 6. Kết nối Claude

- **claude.ai / app điện thoại:** Settings → Connectors → Add custom connector → URL
  `https://mcp.dev.<domain>/mcp` → Connect → đăng nhập bằng tài khoản chủ quán.
- **Claude Code:** `claude mcp add --transport http quan-ba-lun https://mcp.dev.<domain>/mcp`
  rồi `/mcp` để đăng nhập.

## 7. Lên dev (cần làm tay một lần)

1. Tạo bản ghi DNS **A** `mcp.dev.<domain>` → IP VPS (giống `admin.dev`).
2. Merge vào `develop` + push → CI deploy. `deploy-dev.sh` tự sinh `MCP_SECRET`, dựng
   `ordbl_dev_mcp`, render site block `mcp.dev` vào Caddy.
3. Chưa có DNS lúc deploy → chạy lại `./deploy-dev.sh --caddy` sau khi DNS lên.
4. Kiểm: `curl https://mcp.dev.<domain>/health` → `{"ok":true}`.

## 8. Lên production (CHƯA làm, đợi lệnh)

Cố ý **chưa** thêm vào `docker-compose.prod.yml` / `Caddyfile`, để merge develop → production
không kéo theo một container thiếu `MCP_SECRET`. Khi chủ quán ra lệnh:
service `mcp` (container `ordbl_mcp`, `API_URL=http://ordbl_api:3001`,
`API_ORIGIN=https://admin.${DOMAIN}`, `API_COOKIE_NAME=ssp_token`) + block `mcp.{$DOMAIN}` trong
`Caddyfile` + `MCP_SECRET` trong `.env.production` (khác dev) + DNS `mcp.<domain>`.

## 9. Ngoài phạm vi (lần này)

Tool ghi (bật/tắt món, duyệt đơn…), nhiều tài khoản/phân quyền theo vai trò, tự báo cáo cuối ca,
cảnh báo tự động, số liệu máy chủ (đã có MCP `grafana-quan` riêng).
