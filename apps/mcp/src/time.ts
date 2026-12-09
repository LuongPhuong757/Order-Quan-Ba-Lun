// Khoảng thời gian theo GIỜ VIỆT NAM (+07) cho các tool.
//
// Claude không biết "ca" của quán là gì, nên tool nhận một `ky` có tên tiếng Việt (ca_nay,
// hom_qua, 7_ngay…) hoặc tu_ngay/den_ngay dạng YYYY-MM-DD, rồi đổi ra mốc ms cho API.
//
// "Ca" = 12:00 hôm nay → 11:59:59 trưa hôm sau, Y HỆT `apps/web/src/lib/date-range.ts`
// (SHIFT_START_HOUR = 12): quán bán ĐÊM qua 0h, cắt theo nửa đêm là chẻ đôi một buổi bán. Hai
// chỗ phải cùng một mốc, không thì Claude báo "doanh thu ca này" lệch với màn Lịch sử.
// (Không import được từ apps/web — đó là code frontend, đi kèm React/Vite.)

export const VN_OFFSET_MS = 7 * 3600 * 1000;
export const DAY_MS = 24 * 3600 * 1000;
export const SHIFT_START_HOUR = 12;
/** Trần một lần hỏi: dài hơn là câu truy vấn quét cả bảng đơn — không đáng giữa giờ cao điểm. */
export const MAX_RANGE_DAYS = 366;

export const KY_VALUES = [
  'ca_nay',
  'ca_truoc',
  'hom_nay',
  'hom_qua',
  '7_ngay',
  '30_ngay',
  'thang_nay',
  'thang_truoc',
] as const;
export type Ky = (typeof KY_VALUES)[number];

export interface RangeInput {
  ky?: Ky;
  tu_ngay?: string;
  den_ngay?: string;
}

export interface ResolvedRange {
  start_ms: number;
  end_ms: number;
  /** Ngày VN (YYYY-MM-DD) cho các API lọc theo ngày (phiếu nhập, báo cáo NCC). */
  from: string;
  to: string;
  /** Câu mô tả để Claude nhắc lại cho người hỏi — tránh hiểu nhầm khoảng. */
  nhan: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function vnDayIso(ms: number): string {
  return new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
}

export function vnDayStartMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`) - VN_OFFSET_MS;
}

export function vnDayEndMs(iso: string): number {
  return vnDayStartMs(iso) + DAY_MS - 1;
}

export function addDaysIso(iso: string, days: number): string {
  return vnDayIso(vnDayStartMs(iso) + days * DAY_MS);
}

/** Mốc bắt đầu ca đang chạy: trước 12h trưa thì vẫn là ca bắt đầu từ trưa HÔM QUA. */
export function shiftStartMs(nowMs: number): number {
  const todayShift = vnDayStartMs(vnDayIso(nowMs)) + SHIFT_START_HOUR * 3600 * 1000;
  return nowMs >= todayShift ? todayShift : todayShift - DAY_MS;
}

function fmtVn(ms: number): string {
  const d = new Date(ms + VN_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const [y, m, day] = d.toISOString().slice(0, 10).split('-');
  return `${hh}:${mm} ${day}/${m}/${y}`;
}

function fromMs(start_ms: number, end_ms: number, ten: string): ResolvedRange {
  return {
    start_ms,
    end_ms,
    from: vnDayIso(start_ms),
    to: vnDayIso(end_ms),
    nhan: `${ten}: ${fmtVn(start_ms)} → ${fmtVn(end_ms)} (giờ VN)`,
  };
}

function fromDays(from: string, to: string, ten: string): ResolvedRange {
  return fromMs(vnDayStartMs(from), vnDayEndMs(to), ten);
}

function presetRange(ky: Ky, nowMs: number): ResolvedRange {
  const today = vnDayIso(nowMs);
  switch (ky) {
    case 'ca_nay':
      return fromMs(shiftStartMs(nowMs), nowMs, 'Ca này');
    case 'ca_truoc': {
      const start = shiftStartMs(nowMs);
      return fromMs(start - DAY_MS, start - 1, 'Ca trước');
    }
    case 'hom_nay':
      return fromDays(today, today, 'Hôm nay');
    case 'hom_qua': {
      const y = addDaysIso(today, -1);
      return fromDays(y, y, 'Hôm qua');
    }
    case '7_ngay':
      return fromDays(addDaysIso(today, -6), today, '7 ngày gần nhất');
    case '30_ngay':
      return fromDays(addDaysIso(today, -29), today, '30 ngày gần nhất');
    case 'thang_nay':
      return fromDays(`${today.slice(0, 7)}-01`, today, 'Tháng này');
    case 'thang_truoc': {
      const firstThis = `${today.slice(0, 7)}-01`;
      const lastPrev = addDaysIso(firstThis, -1);
      return fromDays(`${lastPrev.slice(0, 7)}-01`, lastPrev, 'Tháng trước');
    }
  }
}

/** Đổi input của tool ra khoảng cụ thể. Ném Error với câu tiếng Việt khi input sai — tool bắt
 *  lỗi đó và trả nguyên văn cho Claude để nó tự hỏi lại người dùng. */
export function resolveRange(input: RangeInput, nowMs: number, macDinh: Ky = 'ca_nay'): ResolvedRange {
  if (input.tu_ngay || input.den_ngay) {
    const tu = input.tu_ngay ?? input.den_ngay!;
    const den = input.den_ngay ?? input.tu_ngay!;
    if (!ISO_DAY.test(tu) || !ISO_DAY.test(den)) {
      throw new Error('Ngày phải có dạng YYYY-MM-DD, ví dụ 2026-12-01.');
    }
    if (tu > den) throw new Error(`tu_ngay (${tu}) đang sau den_ngay (${den}).`);
    const days = (vnDayStartMs(den) - vnDayStartMs(tu)) / DAY_MS + 1;
    if (days > MAX_RANGE_DAYS) {
      throw new Error(`Khoảng tối đa ${MAX_RANGE_DAYS} ngày một lần hỏi (đang là ${days} ngày).`);
    }
    return fromDays(tu, den, tu === den ? `Ngày ${tu}` : `Từ ${tu} đến ${den}`);
  }
  return presetRange(input.ky ?? macDinh, nowMs);
}
