// Nguồn: docs/MILESTONE-02-ONLINE-ORDERING-SPEC.md §4.1 (dòng ~230-260).
// Đủ 21 key + kiểu parse của bảng `store_settings` (key-value, cột `value` luôn là text —
// 20 key từ phase 8, rồi phase 9 (D-12/D-14) xoá key auto-OFF và thêm 2 key câu chữ —
// xem entity `store-settings.entity.ts`). SettingsService (plan 08-05) đọc bảng này để biết
// cách parse `value` theo `kind` và giá trị fallback khi DB chưa có row (quán mới cài).
//
// Module thuần: không import gì từ @nestjs/* hay typeorm (chỉ 1 `import type` từ @order/schemas,
// không kéo theo runtime nào).

import type { ShipFeeTier } from '@order/schemas';

export type SettingKind = 'bool' | 'int' | 'float' | 'string' | 'json';

export type SettingDefault =
  | { key: string; kind: 'bool'; default: boolean }
  | { key: string; kind: 'int'; default: number }
  | { key: string; kind: 'float'; default: number }
  | { key: string; kind: 'string'; default: string }
  | { key: string; kind: 'json'; default: unknown };

export const SETTINGS_DEFAULTS: readonly SettingDefault[] = [
  { key: 'online_ordering_enabled', kind: 'bool', default: true },
  { key: 'online_ordering_off_mode', kind: 'string', default: 'MANUAL' },
  { key: 'online_ordering_off_reason', kind: 'string', default: '' },
  { key: 'online_ordering_off_until_ms', kind: 'json', default: null },
  // [] = chưa cấu hình giờ mở cửa → evaluateOrderingStatus() coi là KHÔNG giới hạn giờ,
  // luôn mở (xem isWithinOpenHours() trong store-status.ts). Không phải "đóng cửa cả tuần".
  { key: 'open_hours', kind: 'json', default: [] },
  { key: 'store_phone', kind: 'string', default: '' },
  // ── Footer trang khách (2026-08-04) — địa chỉ + 2 kênh liên hệ ──
  // Rỗng = footer ẨN HẲN dòng/nút tương ứng (không hiện link chết) — xem Footer.tsx apps/shop.
  // Chủ quán sửa ở /admin (khối "Thông tin quán"), ăn ngay không cần build lại (tiền lệ D-14).
  { key: 'store_address', kind: 'string', default: '' },
  { key: 'store_facebook_url', kind: 'string', default: '' },
  { key: 'store_instagram_url', kind: 'string', default: '' },
  // Số điện thoại Zalo HOẶC link đầy đủ (zalo.me / Zalo OA) — FE tự nhận dạng dạng nào.
  { key: 'store_zalo', kind: 'string', default: '' },
  // null = chưa cấu hình toạ độ quán → chưa tính được distance_km (Haversine cần gốc thật).
  { key: 'store_lat', kind: 'json', default: null },
  { key: 'store_lng', kind: 'json', default: null },
  // ── Bảng phí giao theo BẬC GIÁ TRỊ ĐƠN (2026-08-07) ──
  // `[{ min_subtotal, free_km, per_km }, …]` — xem `@order/schemas/ship-fee.ts` (công thức dùng
  // chung cho cả 3 nơi: trang khách, màn duyệt đơn, và BE).
  // `[]` = CHƯA CẤU HÌNH → không đâu hiện phí tạm tính, ô phí ship ở màn duyệt để trống, câu chữ
  // quay về "quán sẽ báo phí khi gọi lại". Mặc định phải là rỗng chứ không phải một bảng "hợp
  // lý": mỗi quán một bảng giá, đoán hộ họ là khách đọc được con số quán chưa bao giờ đồng ý.
  { key: 'ship_fee_tiers', kind: 'json', default: [] },
  { key: 'distance_factor', kind: 'float', default: 1.3 },
  // ── Bán kính giao tối đa — TỰ TỪ CHỐI đơn giao ở quá xa ──
  //
  // `0` = không giới hạn. Mặc định là **30 km** (chủ dự án chốt 2026-08-09, ghi đè lựa chọn `0`
  // của bản 2026-08-07).
  //
  // ⚠ HỆ QUẢ PHẢI BIẾT: key này chưa tồn tại trong DB của quán đang chạy, nên fallback ở đây LÀ
  // giá trị có hiệu lực thật. Nghĩa là ngay lần deploy đầu tiên, đơn giao có toạ độ xa hơn 30 km
  // sẽ bị từ chối TỰ ĐỘNG mà không ai phải bật gì. Bản trước cố ý để `0` chính vì lo điều đó;
  // quyết định nay là 30 km, và 30 km rộng hơn mọi chuyến giao thực tế của một quán ăn nên rủi ro
  // chấp nhận được — nhưng nếu sau này thấy mất đơn không rõ lý do thì đây là chỗ nhìn đầu tiên.
  //
  // Chỉ có nghĩa với đơn GIAO và chỉ khi tính được km (có toạ độ quán + khách chia sẻ vị trí) —
  // xem `delivery-radius.ts` về vì sao "không biết khách ở đâu" không được thành "quá xa".
  { key: 'max_delivery_km', kind: 'float', default: 30 },
  { key: 'pickup_enabled', kind: 'bool', default: true },
  { key: 'delivery_enabled', kind: 'bool', default: true },
  { key: 'escalate_sms_after_s', kind: 'int', default: 90 },
  // ── D-14 (chốt 2026-07-31) — 2 câu chữ chủ quán tự sửa ở `/admin/settings` ──
  // Đổi chữ là ăn ngay ở trang khách, KHÔNG cần build lại — quan trọng vì Milestone 2 đang cấm
  // deploy production. **Độ dài KHÔNG giới hạn** (cột `store_settings.value` là text): chủ quán tự
  // soạn câu, không ai đoán trước được họ viết dài bao nhiêu, nên tầng nào cũng không được cắt.
  { key: 'closed_banner_text', kind: 'string', default: 'Hiện chúng tôi đang đóng cửa, đơn của quý khách cứ tiếp tục đặt và chúng tôi sẽ xử lý sớm nhất có thể' },
  { key: 'closed_submit_confirm_text', kind: 'string', default: 'Chúng tôi đã tiếp nhận đơn, và sẽ liên hệ khi quán mở lại' },
  // ⚠ Key `escalate_autooff_…` cũ (mức leo thang thứ 4 — tự TẮT nhận đơn sau 1800s) ĐÃ BỊ XOÁ HẲN
  // theo D-12 — không phải để lại no-op. Tên key cố ý không viết đủ ở đây để lệnh kiểm
  // "không còn nơi nào tham chiếu key đó" giữ được ý nghĩa.
  // Lý do xoá thay vì giữ: `outbox-rules.ts` chưa bao giờ sinh
  // hàng `level = 'L4'` (có test khẳng định điều đó), và `OnlineOrderSettingsPanel.tsx` không có UI nào
  // render key này — giữ lại một setting không ai đọc là mời người sau cài lại auto-OFF.
  // Dòng cũ trong DB (nếu admin từng ghi) được `readAll()` bỏ qua tự nhiên qua `if (!kind) continue`,
  // không cần xoá tay. D-12 ghi đè M2.D-36 (phần auto-OFF) và M2.D-60 — xem OVERRIDE-DEBT.md OD-15.
  { key: 'notify_sms_recipients', kind: 'json', default: [] },
  { key: 'notify_email_recipients', kind: 'json', default: [] },
  { key: 'eta_pickup_min', kind: 'int', default: 15 },
  { key: 'eta_pickup_max', kind: 'int', default: 25 },
  { key: 'eta_delivery_min', kind: 'int', default: 30 },
  { key: 'eta_delivery_max', kind: 'int', default: 45 },
  // ── Bảng xếp hạng "Top món" trên trang khách (chỉ đạo 2026-08-04) ──
  // Số hiển thị là SUM suất SERVED THẬT của đơn đã thanh toán (POS + online) —
  // KHÔNG có setting "số cộng thêm": DESIGN.md apps/shop cấm số liệu bán hàng bịa.
  { key: 'top_dishes_enabled', kind: 'bool', default: true },
  { key: 'top_dishes_limit', kind: 'int', default: 10 },
  // 'all' | '30d' | '7d' | 'today' — khoảng thời gian cộng dồn số suất.
  { key: 'top_dishes_window', kind: 'string', default: 'all' },
  // Danh sách menu_item_id chủ quán không muốn lộ trên bảng xếp hạng.
  { key: 'top_dishes_hidden_ids', kind: 'json', default: [] },
  // ── OTP đăng nhập bằng SĐT (2026-08-04) ──
  // Mặc định TẮT vì kênh gửi thật (ZNS/SMS) chưa đăng ký — sender hiện là mock ghi log,
  // bật lên khi chưa có kênh thật = khách không nhận được mã = không ai đặt được đơn.
  // Bật ở /admin (khu Đơn hàng online) sau khi cắm sender thật, hoặc để thử nghiệm.
  { key: 'otp_login_enabled', kind: 'bool', default: false },
  // ── Xác thực chuyển khoản với ngân hàng (2026-09-25, viết lại 2026-10-02) ──
  //
  // Nay công tắc chỉ còn điều khiển MỘT THỨ: cột "Xác thực" (✓ / ✗) ở màn Lịch sử có hiện hay
  // không. Vòng hỏi ngân hàng 5 phút ở màn thu tiền ĐÃ BỊ GỠ HẲN (chủ quán 2026-10-02) — màn thu
  // tiền không còn dải xanh/đỏ nào, và LUÔN đi qua bước chụp bill bất kể ngân hàng đã báo tiền về
  // hay chưa. Đừng cài lại đường "đã xác thực thì bỏ qua chụp bill": đó chính là thứ vừa bị gỡ.
  //
  // Phần đối soát chạy y nguyên và KHÔNG phụ thuộc công tắc này: mã đơn vẫn sinh, nội dung CK vẫn
  // mang mã + tiền tố, webhook vẫn ghi sổ, `bank_verified` vẫn tính từ `PaymentIntent.paid_at`.
  // Tắt công tắc chỉ là GIẤU cột đi, không làm mất dữ liệu nào.
  //
  // MẶC ĐỊNH BẬT (đổi từ `false` 2026-10-02 theo yêu cầu chủ quán). ⚠ Fallback này chỉ có hiệu
  // lực khi DB CHƯA có row `bank_verify_enabled`; quán nào đã từng bấm lưu ở /admin thì giá trị
  // trong DB mới là giá trị thật — đổi dòng này KHÔNG bật hộ họ, phải bật bằng tay ở
  // Cài đặt → Mã QR nhận tiền.
  //
  // Cầu dao `BANK_VERIFY_DISABLED=1` ép tắt bất kể cột này — xem
  // `SettingsService.isBankVerifyEnabled()`, đường DUY NHẤT được phép đọc cờ này.
  { key: 'bank_verify_enabled', kind: 'bool', default: true },
  // ── Tự phát hành hoá đơn qua meInvoice cho đơn thu vào QR HKD (2026-10-13 / 2026-11-09) ──
  // MẶC ĐỊNH TẮT. Chủ quán hoặc admin bật (AdminGuard của /admin/settings). Tắt = hành vi cũ:
  // thu ngân tick tay ô Misa ở màn Lịch sử. Bật mà máy chủ chưa có thông tin meInvoice thì đơn
  // báo lỗi rõ ràng chứ không mất — xem `EInvoiceService`.
  { key: 'hkd_einvoice_enabled', kind: 'bool', default: false },
  // ── Bản đồ (2026-08-07) — 2 công tắc RIÊNG cho 2 nơi, không phải một ──
  // Chủ quán yêu cầu tắt được "nếu lag ảnh hưởng hệ thống". Hai nơi có rủi ro hoàn toàn khác nhau
  // nên gộp thành một công tắc là buộc họ hi sinh cái không có vấn đề để cứu cái có:
  //  - `map_checkout_enabled`: map trong trang khách. Khách dùng 4G, đang ở bước dễ bỏ giỏ nhất →
  //    đây là cái đáng tắt trước khi mạng khu vực chậm.
  //  - `map_admin_enabled`: map tổng quan ở màn duyệt đơn. Đã nằm sau một nút bấm (không tải khi
  //    vào trang), nên gần như không có lý do phải tắt cùng lúc với cái trên.
  // Mặc định BẬT vì đây là tính năng vừa được đặt làm; tắt là hành động có chủ ý của chủ quán.
  { key: 'map_checkout_enabled', kind: 'bool', default: true },
  { key: 'map_admin_enabled', kind: 'bool', default: true },
  // ── Khoá tỉnh ở ô địa chỉ giao (2026-08-11) ──
  // Bật = ô "Tỉnh / Thành phố" của khách khoá cứng về Bắc Ninh (`DEFAULT_PROVINCE_CODE` ở
  // `vn-address.ts`), khách chỉ còn chọn xã. Tắt = chọn được cả 34 tỉnh.
  //
  // Mặc định TẮT, và đây là lựa chọn có chủ đích chứ không phải quên: bật sẵn là ĐANG THU HẸP
  // vùng khách đặt được ngay lúc deploy, âm thầm, cho một quán đã geocode cả Hà Nội lẫn Bắc Ninh
  // (xem `address-geo.ts`). Thu hẹp ai được đặt hàng phải là một cú bấm có chủ đích của chủ quán
  // ở /admin, không phải hệ quả kèm theo của một lần cập nhật code.
  //
  // Đây CHỈ là cờ hiển thị cho trang khách. BE không lấy nó làm điều kiện nhận đơn — chặn đơn quá
  // xa là việc của `delivery-radius.ts` dựa trên toạ độ thật, và cách đó không loại nhầm người ở
  // rìa tỉnh. Xem thêm ghi chú ở `public-store.ts`.
  { key: 'province_lock_enabled', kind: 'bool', default: false },
  // ── In hoá đơn (2026-09-19) ──
  // Máy in nằm trong mạng LAN của quán, VPS không với tới được; người cầm job là "cầu in" chạy
  // trên máy tính bảng ở quầy. Vì vậy địa chỉ máy in để Ở ĐÂY chứ không cấu hình trên tablet:
  // đổi máy in hay đổi IP thì sửa một ô ở /admin, không phải trèo vào Termux gõ lại file.
  { key: 'printing_enabled', kind: 'bool', default: false },
  // Máy in nối vào cầu in bằng đường nào. Quyết định CẢ hai đầu:
  //   'LAN' → cầu in là script Node trong Termux, mở socket TCP tới `printer_host`.
  //   'USB' → cầu in là trang web /print-bridge mở trong Chrome trên máy POS Android, đẩy byte
  //           qua WebUSB. Không có địa chỉ IP nào cả, nên `printer_host` bị bỏ qua.
  // Đây KHÔNG phải chi tiết kỹ thuật nhỏ: ở chế độ USB, bắt buộc `printer_host` là chặn đứng
  // việc in mà không nói lý do — xem `claimNext()`.
  { key: 'printer_connection', kind: 'string', default: 'LAN' },
  { key: 'printer_host', kind: 'string', default: '' },
  // 9100 là cổng in thô (RAW/JetDirect) — mặc định của mọi máy in mạng, Xprinter không ngoại lệ.
  { key: 'printer_port', kind: 'int', default: 9100 },
  // Khổ GIẤY tính bằng mm: 58 hoặc 80. Quan trọng hơn vẻ ngoài của nó: đặt sai là lỗi CÂM —
  // máy vẫn in, chữ vẫn sắc nét, chỉ nằm gọn nửa trái tờ giấy 80mm và không có thông báo nào.
  // Mặc định 80 vì đó là khổ của máy để bàn phổ thông (vd Xprinter XP-D600).
  { key: 'printer_paper_width_mm', kind: 'int', default: 80 },
  // Độ đậm chữ trên giấy: 1 thường · 2 đậm · 3 rất đậm.
  //
  // Ảnh gửi xuống máy in là 1-BIT — mỗi chấm chỉ có đen hoặc trắng, không có "đen hơn". Nên
  // cách duy nhất làm chữ đậm lên là cho NHIỀU CHẤM thành đen hơn, tức nét dày ra. Ba mức lần
  // lượt: font thường → font đậm → font đậm + nở nét ngang 1 chấm.
  //
  // Để thành cài đặt chứ không phải hằng số vì chỉ nhìn ảnh trên màn hình thì không đoán được
  // giấy thật ra sao: giấy nhiệt rẻ tiền loang mực, đầu in cũ thì nhạt. Chủ quán cầm tờ giấy
  // lên là chỉnh được ngay, không phải chờ một lần deploy.
  { key: 'printer_darkness', kind: 'int', default: 2 },
  // Nhiệt đầu in: 0 không đụng vào máy · 1 cao · 2 rất cao. Xem `cmdHeat()`.
  // Mặc định 0 vì không phải firmware nào cũng hiểu lệnh, và máy không hiểu sẽ in ra ký tự rác
  // ở đầu MỌI tờ giấy. Chủ quán tự bật khi thấy chữ nhạt, thấy rác thì tắt lại.
  { key: 'printer_heat', kind: 'int', default: 0 },
  // Máy 58mm ĐỂ BÀN có dao cắt, máy CẦM TAY thì không. Bật nhầm trên máy không dao thì các tờ
  // hoá đơn dính liền nhau và người đứng quầy tưởng máy hỏng — nên để người cài tự chọn.
  { key: 'printer_auto_cut', kind: 'bool', default: true },
  // Tên quán in trên đầu hoá đơn. Trước tính năng này tên quán nằm rải rác trong code FE;
  // tờ giấy đưa cho khách thì phải sửa được mà không cần deploy.
  { key: 'store_name', kind: 'string', default: 'Quán Bà Lún' },
  // ── Báo bàn ngồi quá lâu chưa thanh toán (2026-10-12) ──
  // Số PHÚT tính từ lúc mở bàn; quá mốc này mà đơn còn món và chưa thu tiền thì MỌI tài khoản
  // thấy dải đỏ trên đầu màn hình — xem `orders/stale-unpaid.ts`. `0` = tắt cảnh báo.
  // 180 = 3 tiếng (chủ quán chốt): quán đêm khách ngồi lai rai 2 tiếng là thường, quá 3 tiếng mà
  // chưa trả thì đáng nhìn lại.
  { key: 'stale_unpaid_alert_min', kind: 'int', default: 180 },
  // ── M7.D-15 — công tắc khách tự gọi món tại bàn (2026-10-13) ──
  // MẶC ĐỊNH TẮT: deploy lên prod không được tự bật một tính năng chưa ai thử trên quán thật.
  // Tắt = cửa vào bàn (`/api/public/table/open`) và gửi món (`/table/cart`) trả TABLE_ORDERING_OFF;
  // khách vẫn XEM thực đơn bình thường. Key mới chưa có row trong DB nên fallback này CÓ hiệu lực.
  { key: 'table_ordering_enabled', kind: 'bool', default: false },
  // ── Hạn mức tiền chuyển khoản vào mã QR HKD mỗi ca (2026-11-20) ──
  // Mục đích: giữ doanh thu hộ kinh doanh dưới ngưỡng thuế (chủ quán chốt). Ca = 12h trưa → 12h
  // trưa hôm sau, tính theo giờ THU TIỀN, cộng CHUNG mọi mã HKD — xem `orders/hkd-shift-cap.ts`.
  // Chặn CỨNG ở trần (không ai được vượt, kể cả chủ quán); từ mốc cảnh báo trở lên thì hộp thu
  // tiền hiện dải vàng. MẶC ĐỊNH TẮT cùng lý do `table_ordering_enabled`: deploy không được tự
  // đổi cách thu tiền của quán — chủ quán bật ở Cài đặt → Thanh toán.
  { key: 'hkd_shift_cap_enabled', kind: 'bool', default: false },
  { key: 'hkd_shift_cap_vnd', kind: 'int', default: 6_000_000 },
  { key: 'hkd_shift_warn_vnd', kind: 'int', default: 5_000_000 },
  // ── Trứng vịt lộn tự thêm theo nồi lẩu (2026-12-21) — luật ở `@order/schemas/auto-egg.ts` ──
  // MẶC ĐỊNH TẮT (chủ quán chốt): deploy không được tự cộng thêm tiền vào bill của khách — chủ
  // quán bật ở Cài đặt → Tại bàn. Key mới chưa có row trong DB nên fallback này CÓ hiệu lực.
  { key: 'auto_egg_enabled', kind: 'bool', default: false },
  // Số quả MỖI NỒI. Đọc từ màn gọi món của MỌI nhân viên qua `GET /orders/auto-egg-config`.
  { key: 'auto_egg_per_pot', kind: 'int', default: 5 },
] as const;

// Map key → giá trị đã parse. Dùng chung giữa SettingsService và SettingsController để
// không khai type trùng.
export type StoreSettingsMap = {
  online_ordering_enabled: boolean;
  online_ordering_off_mode: 'MANUAL' | 'UNTIL_TOMORROW';
  online_ordering_off_reason: string;
  online_ordering_off_until_ms: number | null;
  open_hours: Array<{ dow: 0 | 1 | 2 | 3 | 4 | 5 | 6; from: string; to: string }>;
  store_phone: string;
  store_address: string;
  store_facebook_url: string;
  store_instagram_url: string;
  store_zalo: string;
  store_lat: number | null;
  store_lng: number | null;
  /** Đọc từ DB nên có thể là dữ liệu rác — LUÔN chạy qua `normalizeShipFeeTiers()` trước khi dùng
   *  (cùng cách các key json khác được canh ở chỗ dùng, ví dụ `top_dishes_hidden_ids`). */
  ship_fee_tiers: ShipFeeTier[];
  distance_factor: number;
  /** Bán kính giao tối đa (km). `0` = không giới hạn — xem `delivery-radius.ts`. */
  max_delivery_km: number;
  pickup_enabled: boolean;
  delivery_enabled: boolean;
  escalate_sms_after_s: number;
  closed_banner_text: string;
  closed_submit_confirm_text: string;
  notify_sms_recipients: string[];
  notify_email_recipients: string[];
  eta_pickup_min: number;
  eta_pickup_max: number;
  eta_delivery_min: number;
  eta_delivery_max: number;
  top_dishes_enabled: boolean;
  top_dishes_limit: number;
  top_dishes_window: string;
  top_dishes_hidden_ids: string[];
  otp_login_enabled: boolean;
  /** Cột "Xác thực" (✓ / ✗) ở màn Lịch sử có hiện hay không. CẤM đọc thẳng — đi qua
   *  `SettingsService.isBankVerifyEnabled()`, vì cột có thể ghi `true` mà cầu dao môi trường
   *  đang ép tắt. */
  bank_verify_enabled: boolean;
  /** Tự phát hành hoá đơn cho đơn thu vào QR HKD. Mặc định TẮT. */
  hkd_einvoice_enabled: boolean;
  map_checkout_enabled: boolean;
  map_admin_enabled: boolean;
  /** Khoá ô tỉnh của khách về `DEFAULT_PROVINCE_CODE` (Bắc Ninh). Cờ HIỂN THỊ, không phải luật
   *  nhận đơn — xem ghi chú ở `SETTINGS_DEFAULTS`. */
  province_lock_enabled: boolean;
  /** Công tắc tổng của việc in. TẮT mặc định: quán chưa dựng cầu in mà bật sẵn thì mỗi lần
   *  thanh toán lại xếp thêm một job không ai lấy, hàng đợi dài ra vô ích. */
  printing_enabled: boolean;
  /** IP máy in trong LAN quán, ví dụ `192.168.1.50`. Rỗng = chưa cấu hình, cầu in sẽ báo lỗi
   *  rõ ràng thay vì thử kết nối vào hư không. */
  /** 'LAN' (cầu in Termux, TCP 9100) hoặc 'USB' (cầu in web, WebUSB trên máy POS Android). */
  printer_connection: string;
  printer_host: string;
  printer_port: number;
  /** 58 hoặc 80. Đổi số này là đổi bề ngang ảnh hoá đơn (384 / 576 chấm). */
  printer_paper_width_mm: number;
  /** 1 = thường · 2 = đậm · 3 = rất đậm (nở nét, có thể bí dấu tiếng Việt). */
  printer_darkness: number;
  /** 0 = không đụng vào máy in · 1 = nhiệt cao · 2 = rất cao. */
  printer_heat: number;
  printer_auto_cut: boolean;
  store_name: string;
  /** Phút kể từ lúc mở bàn mới báo "ngồi quá lâu chưa thanh toán". `0` = tắt. */
  stale_unpaid_alert_min: number;
  /** M7.D-15 — cho khách quét QR tự gọi món tại bàn. Mặc định TẮT. */
  table_ordering_enabled: boolean;
  /** Bật chặn tiền vào mã HKD theo ca. Mặc định TẮT. */
  hkd_shift_cap_enabled: boolean;
  /** Trần tiền chuyển khoản vào (mọi) mã HKD trong một ca — tối đa ĐÚNG bằng số này. */
  hkd_shift_cap_vnd: number;
  /** Từ số này trở lên hộp thu tiền hiện dải vàng "sắp hết hạn mức". `0` = không cảnh báo. */
  hkd_shift_warn_vnd: number;
  /** Tự thêm trứng vịt lộn vào giỏ khi nhân viên gọi món nhóm Set Lẩu. Mặc định TẮT. */
  auto_egg_enabled: boolean;
  /** Số quả trứng mỗi nồi lẩu. */
  auto_egg_per_pot: number;
};

export const SETTINGS_DEFAULTS_MAP: StoreSettingsMap = Object.fromEntries(
  SETTINGS_DEFAULTS.map((d) => [d.key, d.default]),
) as unknown as StoreSettingsMap;

export const SETTINGS_KIND_BY_KEY: Record<string, SettingKind> = Object.fromEntries(
  SETTINGS_DEFAULTS.map((d) => [d.key, d.kind]),
);
