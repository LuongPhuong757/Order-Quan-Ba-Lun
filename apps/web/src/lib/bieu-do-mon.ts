/**
 * Gom số phần bán của MỘT món thành các cột biểu đồ — phần bung ra ở màn "Món đã bán"
 * (chủ quán duyệt bản vẽ 2026-12-08).
 *
 * API trả số phần theo TỪNG GIỜ (`/dish-sales/series`); file này chọn cỡ cột theo độ dài kỳ:
 *   - kỳ ≤ 36 giờ (Ca này, Ca trước, Hôm nay)  → mỗi cột 1 giờ
 *   - kỳ ≤ 62 ngày (7 ngày, 30 ngày, tự chọn)   → mỗi cột 1 CA, 12h trưa → 12h trưa hôm sau
 *   - dài hơn (Toàn bộ)                         → mỗi cột 1 tuần, tính từ ca thứ Hai
 *
 * Chia theo CA chứ không theo ngày lịch: quán bán đêm, một buổi bán vắt qua 0h. Chia theo ngày
 * lịch thì một đêm bị chẻ làm hai cột và cột nào cũng trông như bán ít.
 *
 * Bộ lọc kỳ lại tính theo ngày lịch (0h → 24h), nên cột đầu/cuối thường là ca bị cắt dở. Vẫn
 * vẽ chúng (chủ quán chốt) để TỔNG các cột bằng đúng cột "Số phần" của bảng, nhưng đánh dấu
 * `chuaTron` để tô nhạt và KHÔNG đem vào phép so tăng/giảm — so một ca 4 tiếng với một ca 24
 * tiếng thì con số % nói sai.
 */
import { shiftRangeMs, shiftStartMs, vnDayEndMs, vnDayStartMs, type DayRange } from './date-range.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const VN_OFFSET_MS = 7 * HOUR_MS;

/** Kỳ ngắn hơn ngưỡng này vẽ theo giờ. 36h chứ không phải 24h: "Ca trước" dài đúng 24h. */
const NGUONG_THEO_GIO_MS = 36 * HOUR_MS;
/** Kỳ dài hơn ngưỡng này vẽ theo tuần — quá 62 cột thì điện thoại phải vuốt mỏi tay. */
const NGUONG_THEO_CA_MS = 62 * DAY_MS;

const THU = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

export type DiemGio = { h_ms: number; qty: number };
export type DonViCot = 'gio' | 'ca' | 'tuan';

export type CotBieuDo = {
  startMs: number;
  qty: number;
  /** Cột bị kỳ lọc cắt dở (đầu/cuối kỳ) hoặc còn đang chạy. */
  chuaTron: boolean;
  /** Dòng nhãn trên: thứ / giờ / "Tuần". */
  l1: string;
  /** Dòng nhãn dưới: ngày. Chỉ ghi tháng ở cột đầu và cột mùng 1 ("01/12", "02", "03"…) —
   *  "02/12" ở mọi cột rộng hơn cột 34px, trên điện thoại các nhãn dính liền nhau. Rỗng khi
   *  theo giờ. */
  l2: string;
  /** Ngày đầy đủ dd/MM — cho câu tóm tắt, nơi không có cột bên cạnh để suy ra tháng. */
  ngay: string;
  /** Ghi chú cột dở: "đang chạy" / "chưa trọn". */
  l3: string;
};

export type TomTat = {
  /** Số cột trọn ở MỖI nửa đem ra so. */
  n: number;
  dau: number;
  sau: number;
  /** % thay đổi nửa sau so nửa đầu; `null` khi nửa đầu bằng 0 (chia cho 0 không nói gì). */
  pct: number | null;
  cao: CotBieuDo;
};

export type BieuDo = { donVi: DonViCot; cot: CotBieuDo[]; tong: number; tomTat: TomTat | null };

/** Hai đầu kỳ đang lọc, epoch ms. `null` = không giới hạn đầu đó ("Toàn bộ"). */
export type KyMs = { fromMs: number | null; toMs: number | null };

/** Kỳ đang lọc ra hai mốc ms — CÙNG quy đổi mà API dùng (`mocKy` ở `dish-sales.service`):
 *  chip ca theo `shiftRangeMs`, khoảng ngày từ 0h ngày đầu tới 23:59:59.999 ngày cuối giờ VN.
 *  Lệch một chút ở đây là cột đầu/cuối bị đánh dấu dở sai. */
export function kyMsCua(range: DayRange, nowMs: number): KyMs {
  if (range.shift) {
    const r = shiftRangeMs(nowMs, range.shift);
    return { fromMs: r.start_ms, toMs: r.end_ms ?? null };
  }
  return {
    fromMs: range.from ? vnDayStartMs(range.from) : null,
    toMs: range.to ? vnDayEndMs(range.to) : null,
  };
}

const dd = (n: number) => String(n).padStart(2, '0');
/** Ngày giờ VN của một mốc — đọc bằng getUTC* sau khi cộng +7, không phụ thuộc múi giờ máy. */
const vn = (ms: number) => new Date(ms + VN_OFFSET_MS);

/** Đầu tuần chứa mốc này = 12h trưa thứ Hai của ca chứa mốc đó. */
function dauTuan(ms: number): number {
  const ca = shiftStartMs(ms);
  const thu = vn(ca).getUTCDay(); // 0 = CN
  return ca - ((thu + 6) % 7) * DAY_MS;
}

function chonDonVi(dai: number): DonViCot {
  if (dai <= NGUONG_THEO_GIO_MS) return 'gio';
  if (dai <= NGUONG_THEO_CA_MS) return 'ca';
  return 'tuan';
}

export function dungBieuDo(diem: DiemGio[], ky: KyMs, nowMs: number): BieuDo {
  const rong: BieuDo = { donVi: 'ca', cot: [], tong: 0, tomTat: null };
  // "Toàn bộ" không có mốc đầu → bắt đầu từ giờ đầu tiên có bán.
  const start = ky.fromMs ?? diem[0]?.h_ms ?? null;
  if (start === null) return rong;
  // Kỳ chạm tới tương lai (vd "7 ngày" gồm cả phần còn lại của hôm nay) thì dừng ở BÂY GIỜ —
  // vẽ cột cho những giờ chưa tới là bày ra một dãy số 0 trông như ế hàng.
  const end = Math.min(ky.toMs ?? nowMs, nowMs);
  if (end < start) return rong;

  const donVi = chonDonVi(end - start);
  const buoc = donVi === 'gio' ? HOUR_MS : donVi === 'ca' ? DAY_MS : WEEK_MS;
  const dau =
    donVi === 'gio' ? Math.floor(start / HOUR_MS) * HOUR_MS : donVi === 'ca' ? shiftStartMs(start) : dauTuan(start);

  const moc: number[] = [];
  for (let b = dau; b <= end; b += buoc) moc.push(b);

  const cot: CotBieuDo[] = moc.map((b, i) => {
    const ket = b + buoc;
    const qty = diem.reduce((s, p) => (p.h_ms >= b && p.h_ms < ket ? s + p.qty : s), 0);
    // `end` là mốc CUỐI CÙNG còn thuộc kỳ (vd 23:59:59.999), nên cột trọn khi ket - 1 <= end.
    const chuaTron = b < start || ket - 1 > end;
    const dangChay = nowMs >= b && nowMs < ket;
    const d = vn(b);
    const ngayThang = `${dd(d.getUTCDate())}/${dd(d.getUTCMonth() + 1)}`;
    return {
      startMs: b,
      qty,
      chuaTron,
      l1: donVi === 'gio' ? `${d.getUTCHours()}h` : donVi === 'ca' ? THU[d.getUTCDay()] : 'Tuần',
      l2: donVi === 'gio' ? '' : i === 0 || d.getUTCDate() === 1 ? ngayThang : dd(d.getUTCDate()),
      ngay: ngayThang,
      l3: chuaTron ? (dangChay ? 'đang chạy' : 'chưa trọn') : '',
    };
  });

  return { donVi, cot, tong: cot.reduce((s, c) => s + c.qty, 0), tomTat: tomTat(cot) };
}

/** So nửa sau với nửa đầu, CHỈ trên các cột trọn. Dưới 2 cột trọn thì không có gì để so. */
function tomTat(cot: CotBieuDo[]): TomTat | null {
  const tron = cot.filter((c) => !c.chuaTron);
  if (tron.length < 2) return null;
  const n = Math.floor(tron.length / 2);
  const tong = (xs: CotBieuDo[]) => xs.reduce((s, c) => s + c.qty, 0);
  const dau = tong(tron.slice(0, n));
  const sau = tong(tron.slice(tron.length - n));
  const cao = tron.reduce((a, c) => (c.qty > a.qty ? c : a), tron[0]);
  return { n, dau, sau, pct: dau > 0 ? Math.round(((sau - dau) / dau) * 100) : null, cao };
}
