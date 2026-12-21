import { boDau, khopTuKhoa } from './tim-mon.ts';
// Phép gộp cho màn Nhà cung cấp (2026-09-08).
//
// Ra đời cho riêng tab "Thống kê"; từ 2026-09-08 các tab "Mặt hàng nhập" và "Phiếu nhập" dùng
// chung `locMon`/`locPhieuTheoMon`/`phanTrang` ở đây — ba tab tự viết lấy luật lọc và luật kẹp
// trang thì gõ cùng một chữ ở ba tab sẽ ra ba tập kết quả khác nhau.
//
// THUẦN, không React, không gọi API — cùng lệ với `spend-buckets`/`kds-group`: phần dễ sai nhất
// của màn này là số học (gộp bucket, chọn top NCC, phân trang sau khi lọc), và số học thì test
// được mà không cần dựng cả màn hình lên.
//
// Ba nguồn dữ liệu vào đây đều đã bị server chặn ở phiếu ĐÃ DUYỆT — không có chỗ nào trong file
// này được phép nới thêm.

/** Một cặp (ngày, NCC) từ `GET /supplier-reports/daily`. */
export type DailyRow = {
  delivery_date: string;
  supplier_id: string;
  supplier_name: string;
  amount: number;
  deliveries: number;
};

/** Một cặp (NCC, mặt hàng) từ `GET /supplier-reports/pairs`. */
export type PairRow = {
  supplier_id: string;
  supplier_name: string;
  ingredient_id: string;
  ingredient_name: string;
  base_unit: string;
  deliveries: number;
  qty_base: number;
  amount: number;
  last_date: string;
};

/** Một phiếu nhập từ `GET /supplier-reports/deliveries`. */
export type DeliveryStatRow = {
  delivery_id: string;
  delivery_date: string;
  supplier_id: string;
  supplier_name: string;
  note: string | null;
  amount: number;
  lines: number;
  items: string[];
};

/** Một lần trả tiền cho NCC từ `GET /supplier-reports/payments`. */
export type TraTienRow = {
  payment_id: string;
  paid_on: string;
  supplier_id: string;
  supplier_name: string;
  amount: number;
  method: 'CASH' | 'TRANSFER';
  /** Tài khoản nguồn khi chuyển khoản (2026-10-15). NULL với tiền mặt và lần CK ghi trước đó. */
  paid_from_account_id: string | null;
  paid_from_label: string | null;
  note: string | null;
  created_by_name: string;
  /** Nháp chờ duyệt (2026-12-21) — chỉ có trong danh sách `pending=only`. API cũ không trả. */
  status?: 'CONFIRMED' | 'PENDING_REVIEW';
  created_by_user_id?: string | null;
  /** Sổ webhook đã khớp một khoản tiền ra ngân hàng với lần trả này. */
  bank_matched?: boolean;
};

const DAY_MS = 24 * 3600 * 1000;

// `boDau` chuyển sang `tim-mon.ts` (2026-09-26) để file đó không phải import ngược từ đây;
// giữ export cho chỗ nào đang import từ file này.
export { boDau };

/** Bỏ dấu + thường hoá + cắt khoảng trắng hai đầu, để gõ "ca" tìm được "Cá". Cùng công thức với
 *  các màn khác của repo. Ô TÌM thì đừng dùng hàm này — dùng `khopTuKhoa` (xem `tim-mon.ts`). */
export function khongDau(s: string): string {
  return boDau(s).trim();
}

// ── Biểu đồ chi tiêu theo thời gian ─────────────────────────────────────────

export type Bucket = 'day' | 'week' | 'month';

export type SpendSeries = {
  supplier_id: string;
  supplier_name: string;
  /** Tổng tiền cả kỳ — dùng để xếp hạng và ghi cạnh chú giải. */
  total: number;
  /** Cùng độ dài với `labels`; ô không có phiếu là 0. */
  values: number[];
};

export type SpendChart = {
  bucket: Bucket;
  /** Nhãn trục ngang, đã định dạng để hiện. */
  labels: string[];
  series: SpendSeries[];
  total: number;
};

/** Id giả của đường gộp phần đuôi. Không NCC nào có id này vì id thật là uuid. */
export const KHAC_ID = '__khac__';

/**
 * Gộp theo ngày / tuần / tháng tuỳ độ dài kỳ.
 *
 * Ngưỡng chọn theo SỐ CỘT vẽ ra được chứ không theo "cảm giác dài": quá ~60 điểm thì trên màn
 * 390px hai điểm cạnh nhau cách nhau chưa tới 5px, đường trở thành một vệt răng cưa không đọc
 * được. 62 ngày ≈ 2 tháng vẫn vẽ theo ngày; 400 ngày ≈ 57 tuần; dài hơn thì theo tháng.
 */
export function chonBucket(soNgay: number): Bucket {
  if (soNgay <= 62) return 'day';
  if (soNgay <= 400) return 'week';
  return 'month';
}

/** Thứ Hai của tuần chứa `iso`. Tuần bắt đầu thứ Hai vì lịch nhập hàng của quán chạy theo tuần
 *  làm việc, không theo tuần Chủ nhật kiểu Mỹ. */
export function dauTuan(iso: string): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  const thu = new Date(ms).getUTCDay(); // 0 = CN
  const lui = (thu + 6) % 7;
  return new Date(ms - lui * DAY_MS).toISOString().slice(0, 10);
}

/** Khoá bucket của một ngày. */
export function khoaBucket(iso: string, bucket: Bucket): string {
  if (bucket === 'day') return iso;
  if (bucket === 'week') return dauTuan(iso);
  return iso.slice(0, 7);
}

/** Nhãn hiện trên trục ngang. Không kèm năm ở mức ngày/tuần: kỳ dài nhất vẽ theo ngày là 2
 *  tháng nên năm luôn thừa, mà thêm năm thì nhãn dài gấp đôi và phải xoay chữ. */
export function nhanBucket(khoa: string, bucket: Bucket): string {
  if (bucket === 'month') {
    const [y, m] = khoa.split('-');
    return `${m}/${y}`;
  }
  const [, m, d] = khoa.split('-');
  return `${d}/${m}`;
}

/** Mọi khoá bucket từ `from` tới `to`, kể cả bucket KHÔNG có phiếu nào.
 *
 *  Bỏ qua bucket rỗng thì hai ngày cách nhau ba tuần bị vẽ sát nhau và đường đi lên trông như
 *  tăng đều — biểu đồ nói dối về nhịp mua hàng. */
export function lietKeBucket(from: string, to: string, bucket: Bucket): string[] {
  if (!from || !to || from > to) return [];
  const out: string[] = [];
  if (bucket === 'month') {
    let [y, m] = from.split('-').map(Number);
    const het = to.slice(0, 7);
    for (let i = 0; i < 600; i++) {
      const khoa = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
      out.push(khoa);
      if (khoa >= het) break;
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
    return out;
  }
  const buoc = bucket === 'week' ? 7 : 1;
  let cur = bucket === 'week' ? dauTuan(from) : from;
  const hetMs = Date.parse(`${bucket === 'week' ? dauTuan(to) : to}T00:00:00Z`);
  for (let ms = Date.parse(`${cur}T00:00:00Z`); ms <= hetMs; ms += buoc * DAY_MS) {
    cur = new Date(ms).toISOString().slice(0, 10);
    out.push(cur);
    if (out.length >= 600) break;
  }
  return out;
}

/**
 * Dựng dữ liệu biểu đồ đường: mỗi NCC một đường, phần đuôi gộp thành "Khác".
 *
 * `topN` = 8 vì bảng màu phân loại chỉ có 8 sắc phân biệt được cho người mù màu; đường thứ 9
 * trở đi không được sinh thêm màu mà phải gộp lại (nếu không hai NCC sẽ chung một màu và chú
 * giải thành vô nghĩa).
 *
 * `range` rỗng hai đầu = "tất cả": khi đó lấy luôn ngày nhỏ nhất/lớn nhất trong dữ liệu làm
 * hai đầu, chứ không kéo tới hôm nay — kéo tới hôm nay thì kỳ "tất cả" của một quán mới mở
 * vẫn ra biểu đồ toàn số 0 ở đuôi.
 */
export function buildSpendChart(
  rows: DailyRow[],
  range: { from: string; to: string },
  topN = 8,
): SpendChart {
  if (rows.length === 0) return { bucket: 'day', labels: [], series: [], total: 0 };

  const ngay = rows.map((r) => r.delivery_date).sort();
  const from = range.from || ngay[0];
  const to = range.to || ngay[ngay.length - 1];
  const soNgay = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  const bucket = chonBucket(Math.max(1, soNgay));
  const khoas = lietKeBucket(from, to, bucket);
  const viTri = new Map(khoas.map((k, i) => [k, i]));

  // Tổng theo NCC để xếp hạng, và ma trận (NCC × bucket) để vẽ.
  const tong = new Map<string, { name: string; total: number; values: number[] }>();
  for (const r of rows) {
    const i = viTri.get(khoaBucket(r.delivery_date, bucket));
    if (i === undefined) continue; // ngoài kỳ — server đã lọc, đây chỉ là chốt chặn
    let s = tong.get(r.supplier_id);
    if (!s) {
      s = { name: r.supplier_name, total: 0, values: new Array(khoas.length).fill(0) };
      tong.set(r.supplier_id, s);
    }
    s.total += r.amount;
    s.values[i] += r.amount;
  }

  const xepHang = [...tong.entries()].sort((a, b) => b[1].total - a[1].total);
  const dau = xepHang.slice(0, topN);
  const duoi = xepHang.slice(topN);

  const series: SpendSeries[] = dau.map(([id, s]) => ({
    supplier_id: id,
    supplier_name: s.name,
    total: s.total,
    values: s.values,
  }));

  if (duoi.length > 0) {
    const values = new Array(khoas.length).fill(0);
    let total = 0;
    for (const [, s] of duoi) {
      total += s.total;
      for (let i = 0; i < values.length; i++) values[i] += s.values[i];
    }
    series.push({
      supplier_id: KHAC_ID,
      supplier_name: `Khác (${duoi.length} NCC)`,
      total,
      values,
    });
  }

  return {
    bucket,
    labels: khoas.map((k) => nhanBucket(k, bucket)),
    series,
    total: series.reduce((s, x) => s + x.total, 0),
  };
}

// ── Biến động công nợ ───────────────────────────────────────────────────────

/** Một ngày trong `GET /supplier-reports/debt-flow`. */
export type DebtFlowRow = {
  day: string;
  /** Nợ mới phát sinh — tổng phiếu nhập ĐÃ DUYỆT giao trong ngày. */
  incurred: number;
  /** Tiền đã trả cho NCC trong ngày. */
  paid: number;
};

/** Một ngày doanh thu bán hàng — lấy từ `revenue_by_day` của `GET /orders/stats`. */
export type RevenueDayRow = { day: string; revenue: number };

export type DebtChart = {
  bucket: Bucket;
  labels: string[];
  /** Nợ mới theo từng mốc trục. */
  noMoi: number[];
  /** Tiền đã trả theo từng mốc trục. */
  daTra: number[];
  /** Dư nợ còn lại ở CUỐI mỗi mốc — đường luỹ kế. */
  duNo: number[];
  /** Doanh thu bán hàng theo từng mốc trục (2026-10-13) — để so tiền vào với tiền ra NCC. */
  doanhThu: number[];
  tongNoMoi: number;
  tongDaTra: number;
  tongDoanhThu: number;
  /** Dư nợ ở cuối kỳ. Phải TRÙNG ô "Còn phải trả" của màn — xem docblock dưới. */
  duNoCuoi: number;
};

/**
 * Dựng biểu đồ biến động công nợ từ `debt-flow` (2026-10-02).
 *
 * Dùng CHUNG bộ `chonBucket`/`lietKeBucket` với `buildSpendChart`, nên hai biểu đồ trên cùng
 * màn luôn có cùng mốc trục: kỳ ngắn thì theo ngày, kỳ dài tự gộp tuần/tháng. Tự viết một
 * cách chia mốc riêng thì sẽ có ngày biểu đồ chi tiêu chia theo tuần còn biểu đồ nợ chia theo
 * ngày, và không ai đọc chéo được hai cái nữa.
 *
 * ── Vì sao `duNo` cộng dồn ở FE chứ không để server trả sẵn ──
 * Server trả `opening` (dư nợ ngay trước kỳ) và số phát sinh từng ngày; phép cộng dồn phải
 * chạy SAU khi đã gộp bucket, mà việc gộp bucket là chuyện của màn hình (phụ thuộc bề rộng
 * kỳ người dùng chọn). Cộng ở server thì server phải biết luật gộp của FE.
 *
 * ── Bất biến phải giữ ──
 * `duNoCuoi` = `opening` + tổng nợ mới − tổng đã trả, và con số đó phải TRÙNG ô "Còn phải
 * trả" khi kỳ kết thúc ở hôm nay. Trùng được là vì `opening` của server đã gồm cả
 * `suppliers.opening_balance` (nợ cũ ngoài hệ thống). Đổi một trong hai chỗ mà quên chỗ kia
 * thì màn hiện hai con số nợ khác nhau — xem `tongConPhaiTra`.
 *
 * ── Doanh thu (2026-10-13, chủ quán yêu cầu) ──
 * `revenue` là doanh thu bán hàng TOÀN QUÁN theo ngày (cùng số với màn Lịch sử), gộp vào CÙNG
 * mốc trục để đọc chéo "hôm đó bán được bao nhiêu, nhập nợ bao nhiêu, trả NCC bao nhiêu". Nó
 * KHÔNG đụng tới `duNo` — doanh thu không trả nợ NCC tự động.
 */
export function buildDebtChart(
  opening: number,
  rows: DebtFlowRow[],
  range: { from: string; to: string },
  revenue: RevenueDayRow[] = [],
): DebtChart {
  const rong: DebtChart = {
    bucket: 'day',
    labels: [],
    noMoi: [],
    daTra: [],
    duNo: [],
    doanhThu: [],
    tongNoMoi: 0,
    tongDaTra: 0,
    tongDoanhThu: 0,
    duNoCuoi: opening,
  };
  if (rows.length === 0 && revenue.length === 0) return rong;

  // Trục phủ cả ngày có nợ LẪN ngày có doanh thu: kỳ "Tất cả" (from/to rỗng) mà chỉ lấy ngày
  // của nợ thì doanh thu những ngày chưa nhập hàng bị cắt mất.
  const ngay = [...rows.map((r) => r.day), ...revenue.map((r) => r.day)].sort();
  const from = range.from || ngay[0];
  const to = range.to || ngay[ngay.length - 1];
  const soNgay = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  const bucket = chonBucket(Math.max(1, soNgay));
  const khoas = lietKeBucket(from, to, bucket);
  const viTri = new Map(khoas.map((k, i) => [k, i]));

  const noMoi = new Array<number>(khoas.length).fill(0);
  const daTra = new Array<number>(khoas.length).fill(0);
  for (const r of rows) {
    const i = viTri.get(khoaBucket(r.day, bucket));
    if (i === undefined) continue; // ngoài kỳ — server đã lọc, đây chỉ là chốt chặn
    noMoi[i] += r.incurred;
    daTra[i] += r.paid;
  }
  const doanhThu = new Array<number>(khoas.length).fill(0);
  let tongDoanhThu = 0;
  for (const r of revenue) {
    const i = viTri.get(khoaBucket(r.day, bucket));
    if (i === undefined) continue;
    doanhThu[i] += r.revenue;
    tongDoanhThu += r.revenue;
  }

  // Dư nợ ở CUỐI mỗi mốc, không phải đầu: con số người ta muốn đọc là "hết ngày hôm đó quán
  // còn nợ bao nhiêu".
  const duNo: number[] = [];
  let con = opening;
  let congNo = 0;
  let congTra = 0;
  for (let i = 0; i < khoas.length; i++) {
    congNo += noMoi[i];
    congTra += daTra[i];
    con = opening + congNo - congTra;
    duNo.push(con);
  }

  return {
    bucket,
    labels: khoas.map((k) => nhanBucket(k, bucket)),
    noMoi,
    daTra,
    duNo,
    doanhThu,
    tongNoMoi: congNo,
    tongDaTra: congTra,
    tongDoanhThu,
    duNoCuoi: con,
  };
}

// ── Bảng 1: thống kê theo mặt hàng ──────────────────────────────────────────

export type ItemStat = {
  ingredient_id: string;
  ingredient_name: string;
  base_unit: string;
  /** Số lần mặt hàng này xuất hiện trên một phiếu trong kỳ. */
  deliveries: number;
  qty_base: number;
  amount: number;
  /** Số NCC đã bán mặt hàng này trong kỳ. */
  suppliers: number;
  /** Ngày nhập gần nhất trong kỳ — cột "thời gian" để sắp xếp. */
  last_date: string;
};

/**
 * Gộp các cặp (NCC × mặt hàng) lên mức MẶT HÀNG.
 *
 * Câu hỏi của bảng này là "món nào nhập nhiều nhất", mà cùng một món mua từ ba NCC thì ở mức
 * cặp nó là ba dòng và không dòng nào trả lời được câu hỏi đó. Cột "NCC" giữ lại số nhà cung
 * cấp để vẫn thấy món nào đang mua rải rác nhiều nơi.
 *
 * KHÔNG cộng `qty_base` giữa các MẶT HÀNG khác nhau ở chỗ gọi: đơn vị gốc mỗi món một kiểu
 * (g, ml, cái) nên tổng khối lượng toàn bảng là con số vô nghĩa. Trong cùng một dòng thì cộng
 * được vì mọi cặp của một mặt hàng dùng chung đơn vị gốc.
 */
export function gopTheoMon(pairs: PairRow[]): ItemStat[] {
  const map = new Map<string, ItemStat>();
  const ncc = new Map<string, Set<string>>();
  for (const p of pairs) {
    let it = map.get(p.ingredient_id);
    if (!it) {
      it = {
        ingredient_id: p.ingredient_id,
        ingredient_name: p.ingredient_name,
        base_unit: p.base_unit,
        deliveries: 0,
        qty_base: 0,
        amount: 0,
        suppliers: 0,
        last_date: '',
      };
      map.set(p.ingredient_id, it);
      ncc.set(p.ingredient_id, new Set<string>());
    }
    it.deliveries += p.deliveries;
    it.qty_base += p.qty_base;
    it.amount += p.amount;
    ncc.get(p.ingredient_id)!.add(p.supplier_id);
    if (p.last_date > it.last_date) it.last_date = p.last_date;
  }
  for (const [id, it] of map) it.suppliers = ncc.get(id)!.size;
  return [...map.values()];
}

/** Lọc bảng mặt hàng theo tên món (không dấu). Chuỗi rỗng = không lọc. */
export function locMon<T extends { ingredient_name: string }>(rows: T[], q: string): T[] {
  // `khopTuKhoa` (2026-09-26): khoảng trắng và dấu người dùng gõ là một phần của từ khoá —
  // cùng luật với ô tìm ở tab Món đã bán, chủ quán yêu cầu ba tab NCC khớp y nhau.
  if (!q.trim()) return rows;
  return rows.filter((r) => khopTuKhoa(r.ingredient_name, q));
}

// ── Bảng 2: thống kê theo phiếu nhập ────────────────────────────────────────

/**
 * Lọc phiếu theo tên MÓN có trong phiếu — gõ "cá" ra mọi phiếu có cá.
 *
 * Cố ý KHÔNG khớp cả tên NCC: màn đã có ô lọc NCC riêng ở trên, và nếu ô này khớp luôn tên NCC
 * thì gõ một chữ trùng cả hai bên sẽ cho ra tập kết quả không ai giải thích được.
 *
 * Nhận mọi hàng có `items` chứ không riêng `DeliveryStatRow`: tab "Phiếu nhập" lọc trên phiếu
 * đọc từ `/supplier-deliveries` (kiểu khác, có thêm trạng thái và ảnh) nhưng luật khớp phải y
 * hệt tab Thống kê — hai hàm giống nhau là hai chỗ để lệch.
 */
export function locPhieuTheoMon<T extends { items: string[] }>(rows: T[], q: string): T[] {
  if (!q.trim()) return rows;
  return rows.filter((r) => r.items.some((ten) => khopTuKhoa(ten, q)));
}

// ── Công nợ ─────────────────────────────────────────────────────────────────

/**
 * Tổng tiền CÒN PHẢI TRẢ cho các NCC — dòng "Tổng nợ" ở đầu màn.
 *
 * Chỉ cộng khoản dương, KHÔNG bù trừ khoản đã trả dư. Câu hỏi khi nhìn con số này là "cần chuẩn
 * bị bao nhiêu tiền để trả hết nợ", mà tiền lỡ trả dư cho NCC A thì không dùng trả nợ NCC B
 * được — bù trừ vào sẽ cho ra một con số thấp hơn số tiền thật sự phải có.
 */
export function tongConPhaiTra(balances: Iterable<{ balance: number }>): number {
  let tong = 0;
  for (const b of balances) tong += Math.max(0, b.balance);
  return tong;
}

/**
 * Cộng các lần trả trong kỳ, tách theo hình thức.
 *
 * Tách tiền mặt / chuyển khoản vì đó là hai cái ví khác nhau của quán: con số chuyển khoản đối
 * chiếu được với sao kê ngân hàng, còn tiền mặt thì chỉ có sổ này làm chứng.
 *
 * KHÔNG liên quan tới "còn nợ": số này cắt theo kỳ đang lọc, còn nợ là luỹ kế toàn thời gian
 * (xem `tongConPhaiTra`). Đặt hai con số cạnh nhau trên màn thì phải ghi rõ điều đó.
 */
export function tongTraTien(rows: Iterable<{ amount: number; method: 'CASH' | 'TRANSFER' }>): {
  tong: number;
  tienMat: number;
  chuyenKhoan: number;
} {
  let tienMat = 0;
  let chuyenKhoan = 0;
  for (const r of rows) {
    if (r.method === 'TRANSFER') chuyenKhoan += r.amount;
    else tienMat += r.amount;
  }
  return { tong: tienMat + chuyenKhoan, tienMat, chuyenKhoan };
}

// ── Sắp xếp & phân trang ────────────────────────────────────────────────────

export type Chieu = 'asc' | 'desc';

/** Sắp xếp ổn định theo một khoá số hoặc chữ. Chữ so bằng `localeCompare('vi')` để "Ớt" nằm
 *  đúng chỗ thay vì bị đẩy xuống cuối theo mã Unicode. */
export function sapXep<T>(rows: T[], khoa: (r: T) => number | string, chieu: Chieu): T[] {
  return [...rows].sort((a, b) => {
    const x = khoa(a);
    const y = khoa(b);
    const d = typeof x === 'string' ? x.localeCompare(String(y), 'vi') : Number(x) - Number(y);
    return chieu === 'asc' ? d : -d;
  });
}

export type TrangKetQua<T> = {
  rows: T[];
  /** Trang thực sự đang hiện, đã kẹp về khoảng hợp lệ. */
  page: number;
  totalPages: number;
  total: number;
};

/**
 * Cắt một trang.
 *
 * KẸP `page` về khoảng hợp lệ ngay tại đây thay vì bắt màn hình nhớ reset: đang ở trang 7 rồi
 * gõ tìm kiếm còn 3 kết quả thì màn hình sẽ trắng trơn dù rõ ràng có kết quả — lỗi trông như
 * "tìm kiếm hỏng".
 */
export function phanTrang<T>(rows: T[], page: number, size: number): TrangKetQua<T> {
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages);
  return {
    rows: rows.slice((p - 1) * size, p * size),
    page: p,
    totalPages,
    total: rows.length,
  };
}

// ── Định dạng ───────────────────────────────────────────────────────────────

/** Tiền rút gọn cho trục biểu đồ: 1.250.000 → "1,3tr". Trục dọc chỉ có ~50px bề ngang nên số
 *  đầy đủ không vừa; số đầy đủ vẫn hiện ở tooltip và trong bảng. */
export function tienGon(n: number): string {
  const am = n < 0 ? '-' : '';
  const v = Math.abs(n);
  if (v >= 1_000_000_000) return `${am}${(v / 1_000_000_000).toFixed(1).replace('.', ',').replace(',0', '')} tỷ`;
  if (v >= 1_000_000) return `${am}${(v / 1_000_000).toFixed(1).replace('.', ',').replace(',0', '')}tr`;
  if (v >= 1_000) return `${am}${Math.round(v / 1_000)}k`;
  return `${am}${v}`;
}

/** Khối lượng theo đơn vị gốc. DB lưu g/ml nên số thô rất to — đổi sang kg/lít khi đủ lớn
 *  (memory: đơn vị gốc vs đơn vị mua). */
export function luongGon(qty: number, baseUnit: string): string {
  const u = baseUnit.toLowerCase();
  if ((u === 'g' || u === 'ml') && Math.abs(qty) >= 1000) {
    const to = u === 'g' ? 'kg' : 'l';
    return `${(qty / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ${to}`;
  }
  return `${qty.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ${baseUnit}`;
}
