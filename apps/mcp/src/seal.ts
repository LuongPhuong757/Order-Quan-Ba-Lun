// Niêm phong (AES-256-GCM) — thay cho một database lưu client/code/token.
//
// Vì sao KHÔNG lưu DB/file: MCP chỉ có 1 người dùng (chủ quán). Lưu trạng thái nghĩa là thêm
// volume, thêm bảng, thêm việc dọn token hết hạn — và tệ nhất: mỗi lần deploy container mới mà
// quên mount volume là Claude mất kết nối. Niêm phong thì token TỰ MANG nội dung của nó (đã mã
// hoá + chống sửa), container nào có cùng MCP_SECRET cũng đọc được → deploy không làm rơi phiên.
//
// Mỗi gói mang `typ` để gói loại này không dùng thay được loại kia (vd đem client_id đi làm
// access token), và `exp` (giây) để hết hạn mà không cần ai dọn.
//
// Giá phải trả: không thu hồi được TỪNG token. Thu hồi bằng một trong hai cách:
//   1. Đổi mật khẩu tài khoản chủ quán trên app → token_version đổi → JWT bên trong token chết
//      → lần gọi sau MCP trả 401 → Claude bắt đăng nhập lại.
//   2. Đổi MCP_SECRET → mọi token/client cũ thành rác.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export type SealType = 'client' | 'pending' | 'code' | 'access' | 'refresh';

interface Envelope<T> {
  typ: SealType;
  exp: number;
  data: T;
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

export class Sealer {
  private readonly key: Buffer;

  constructor(secret: string) {
    // HKDF thay vì dùng thẳng secret: secret là chuỗi người gõ, độ dài/entropy tuỳ hứng;
    // HKDF ra đúng 32 byte và tách miền ("ordbl-mcp-v1") khỏi mọi chỗ khác lỡ dùng chung secret.
    this.key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'ordbl-mcp-v1', 32));
  }

  seal<T>(typ: SealType, data: T, ttlSeconds: number, nowMs = Date.now()): string {
    const env: Envelope<T> = { typ, exp: Math.floor(nowMs / 1000) + ttlSeconds, data };
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(env), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  /** Trả `null` cho MỌI kiểu hỏng (sai khoá, bị sửa, sai loại, hết hạn) — người gọi chỉ cần biết
   *  "dùng được hay không", còn lý do cụ thể không nên lộ ra cho bên ngoài dò. */
  unseal<T>(typ: SealType, token: string, nowMs = Date.now()): T | null {
    const env = this.open<T>(token);
    if (!env || env.typ !== typ) return null;
    if (env.exp * 1000 <= nowMs) return null;
    return env.data;
  }

  /** Thời điểm hết hạn (giây epoch) của một gói đúng loại — để báo `expires_in` cho Claude. */
  expiryOf(typ: SealType, token: string): number | null {
    const env = this.open<unknown>(token);
    return env && env.typ === typ ? env.exp : null;
  }

  private open<T>(token: string): Envelope<T> | null {
    try {
      const raw = Buffer.from(token, 'base64url');
      if (raw.length <= IV_BYTES + TAG_BYTES) return null;
      const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, IV_BYTES));
      decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      const plain = Buffer.concat([
        decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
      return JSON.parse(plain) as Envelope<T>;
    } catch {
      return null;
    }
  }
}
