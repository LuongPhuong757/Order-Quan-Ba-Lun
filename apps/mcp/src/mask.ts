// Lọc dữ liệu TRƯỚC khi đưa cho Claude.
//
// Ba việc, theo thứ tự nghiêm trọng:
//   1. BỎ HẲN mọi thứ là chìa khoá: `order_token` của đơn online là bearer credential (ai có nó
//      là xem/sửa được đơn — xem C-INFRA-03 trong Caddyfile), cùng password/secret/session.
//      Toạ độ lat/lng cũng bỏ: nó chỉ thẳng vào cửa nhà khách, chính xác hơn mọi địa chỉ.
//   2. CHE số điện thoại (090****123) và địa chỉ (bỏ số nhà + tên đường, giữ phường/xã trở ra)
//      — chủ quán chốt "che bớt": vẫn nhận ra khách quen, vẫn đếm được theo khu vực.
//   3. CẮT mảng dài: Claude đọc 2000 dòng phiếu nhập là tốn ngữ cảnh mà chẳng ích gì.
//
// Làm theo TÊN KHOÁ chứ không theo từng endpoint: API thêm field mới mang tên `*_phone` thì vẫn
// tự bị che, không phải nhớ sửa MCP. Cái giá là có thể che thừa — chấp nhận được, che thiếu thì không.

// `session` chỉ bỏ khi là MÃ phiên (session_token/session_id), không bỏ `sessions` — số lượt
// truy cập của màn analytics mang đúng tên đó.
// Toạ độ khớp theo HẬU TỐ: API dùng `customer_lat`/`customer_lng`, không phải `lat` trần.
// `map_link` (link Google Maps) chứa nguyên toạ độ nên bỏ cùng.
const DROP_KEY = new RegExp(
  [
    'token', 'password', 'secret', 'pin_hash', 'api_?key', 'otp',
    '^session_(token|id)$', '^jti$', 'ip_hash', '^ip(_address)?$', 'user_agent',
    '(^|_)(lat|lng|lon)$', 'latitude', 'longitude', 'coord', 'map_?(link|url)', 'maps_',
    'account_?(no|number)', 'so_tai_khoan', '(^|_)stk$',
  ].join('|'),
  'i',
);
const PHONE_KEY = /(phone|sdt|so_dien_thoai|mobile)/i;
const ADDRESS_KEY = /(address|dia_chi|street|line1|line2)/i;
// Số ĐT khách tự gõ lẫn vào ghi chú ("giao trước 7h, gọi 0901234567"): quét theo GIÁ TRỊ.
const PHONE_IN_TEXT = /(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/g;
const EMAIL_KEY = /email/i;

export const MAX_ARRAY_ITEMS = 150;

export function maskPhone(v: string): string {
  const digits = v.replace(/\D/g, '');
  if (digits.length < 7) return '***';
  return `${digits.slice(0, 3)}****${digits.slice(-3)}`;
}

/** "12 Ngõ 5 Lê Lợi, Phường X, Quận Y, Hà Nội" → "Phường X, Quận Y, Hà Nội".
 *  Ít hơn 3 phần thì không biết phần nào là số nhà → ẩn cả. */
export function maskAddress(v: string): string {
  const parts = v.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return '(đã ẩn)';
  return parts.slice(1).join(', ');
}

export function maskEmail(v: string): string {
  const at = v.indexOf('@');
  return at > 0 ? `${v[0]}***${v.slice(at)}` : '(đã ẩn)';
}

function maskValue(key: string, value: unknown): unknown {
  // Số ĐT lưu dạng number (mất số 0 đầu) vẫn phải che.
  if (typeof value === 'number' && PHONE_KEY.test(key)) return maskPhone(String(value));
  if (typeof value !== 'string' || value === '') return value;
  if (PHONE_KEY.test(key)) return maskPhone(value);
  if (ADDRESS_KEY.test(key)) return maskAddress(value);
  if (EMAIL_KEY.test(key)) return maskEmail(value);
  return value.replace(PHONE_IN_TEXT, (m) => maskPhone(m));
}

/** Trả bản SAO đã lọc — không đụng vào object gốc (có thể đang nằm trong cache). */
// `parentKey`: phần tử của `phones: [...]` hay khoá con của `address: {line1…}` thừa hưởng luật
// che của khoá CHA — không có nó thì mảng số điện thoại lọt nguyên văn.
export function sanitize(input: unknown, maxItems = MAX_ARRAY_ITEMS, parentKey = ''): unknown {
  if (Array.isArray(input)) {
    const kept = input.slice(0, maxItems).map((x) => sanitize(x, maxItems, parentKey));
    if (input.length > maxItems) {
      return [
        ...kept,
        { _ghi_chu: `…còn ${input.length - maxItems} dòng nữa bị lược bớt; hãy thu hẹp khoảng thời gian hoặc bộ lọc.` },
      ];
    }
    return kept;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (DROP_KEY.test(k)) continue;
      // Khoá con trung tính (`value`, `0`…) dưới cha `phone`/`address` → che theo cha.
      const key = PHONE_KEY.test(parentKey) || ADDRESS_KEY.test(parentKey) || EMAIL_KEY.test(parentKey)
        ? `${parentKey}.${k}`
        : k;
      out[k] = v && typeof v === 'object' ? sanitize(v, maxItems, key) : maskValue(key, v);
    }
    return out;
  }
  return maskValue(parentKey, input);
}
