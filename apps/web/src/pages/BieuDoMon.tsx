// Biểu đồ cột số phần bán của MỘT món — nằm trên danh sách đơn khi bấm tên món ở màn
// "Món đã bán" (chủ quán duyệt bản vẽ 2026-12-08).
//
// Câu nó trả lời: "trong kỳ đang xem, món này bán lên hay xuống". Số ghi sẵn trên đầu từng cột
// vì người dùng là chủ quán lớn tuổi trên điện thoại — không có rê chuột để hiện số.
// Chia cột (giờ / ca / tuần) và phép so tăng giảm nằm ở `lib/bieu-do-mon.ts`, có test.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { dungBieuDo, type BieuDo, type DiemGio, type DonViCot, type KyMs } from '../lib/bieu-do-mon.ts';

const num = (n: number) => n.toLocaleString('vi-VN');
/** Chiều cao cột cao nhất, px. */
const CAO_TOI_DA = 150;
/** Bề rộng tối thiểu một cột, px — dưới mức này số "22" trên đầu cột chạm nhau. */
const RONG_COT = 34;

const CHU: Record<DonViCot, { theo: string; dv: string; ghiChu: string; tron: string; do: string }> = {
  gio: { theo: 'theo giờ', dv: 'giờ', ghiChu: 'Mỗi cột là một giờ', tron: 'Giờ đã qua', do: 'Giờ chưa trọn hoặc đang chạy' },
  ca: {
    theo: 'theo ca', dv: 'ca', ghiChu: 'Mỗi cột là một ca, 12h trưa → 12h trưa hôm sau',
    tron: 'Ca trọn vẹn', do: 'Ca chưa trọn (đầu / cuối kỳ)',
  },
  tuan: {
    theo: 'theo tuần', dv: 'tuần', ghiChu: 'Kỳ dài nên mỗi cột là một tuần, tính từ ca thứ Hai',
    tron: 'Tuần trọn vẹn', do: 'Tuần chưa trọn (đầu / cuối kỳ)',
  },
};

function cauTomTat(bd: BieuDo): { chu: string; tang: boolean } | null {
  const t = bd.tomTat;
  if (!t) return null;
  const dv = CHU[bd.donVi].dv;
  // Theo giờ thì nói giờ ("20h"); theo ca/tuần nói đủ ngày/tháng — nhãn cột chỉ có "05".
  const khi = bd.donVi === 'gio' ? t.cao.l1 : bd.donVi === 'ca' ? `${t.cao.l1} ${t.cao.ngay}` : `tuần từ ${t.cao.ngay}`;
  const cao = `Cao nhất: ${khi} — ${num(t.cao.qty)} phần.`;
  const cuoi = `${t.n} ${dv} cuối bán ${num(t.sau)} phần`;
  if (t.pct === null) return { chu: `${cuoi}, ${t.n} ${dv} đầu chưa bán phần nào. ${cao}`, tang: true };
  if (t.pct === 0) return { chu: `${cuoi}, bằng ${t.n} ${dv} đầu. ${cao}`, tang: true };
  return t.pct > 0
    ? { chu: `${cuoi}, nhiều hơn ${t.n} ${dv} đầu (${num(t.dau)} phần): tăng ${t.pct}%. ${cao}`, tang: true }
    : { chu: `${cuoi}, ít hơn ${t.n} ${dv} đầu (${num(t.dau)} phần): giảm ${-t.pct}%. ${cao}`, tang: false };
}

export function BieuDoMon({ params, ky }: {
  /** Tham số món + kỳ gửi API — CÙNG bộ với danh sách đơn bên dưới, để hai bên nói một kỳ. */
  params: Record<string, string | number | undefined>;
  /** Hai đầu kỳ, tính cùng lúc với `params`. */
  ky: KyMs;
}) {
  const [diem, setDiem] = useState<DiemGio[] | null>(null);
  const [loi, setLoi] = useState(false);
  // `params` là object mới mỗi lần render — so bằng chuỗi để không gọi lại API vô ích.
  const khoa = JSON.stringify(params);

  useEffect(() => {
    let huy = false;
    setDiem(null);
    setLoi(false);
    api.get<{ data: { items: DiemGio[] } }>('/dish-sales/series', { params: JSON.parse(khoa) })
      .then((r) => { if (!huy) setDiem(r.data.data.items); })
      .catch(() => { if (!huy) setLoi(true); });
    return () => { huy = true; };
  }, [khoa]);

  // Kỳ dài thì cột tràn bề ngang và phải vuốt — mở ra ở cột MỚI NHẤT (bên phải), vì câu người
  // xem hỏi trước tiên là "dạo này thế nào", không phải "hồi đầu kỳ".
  const cuon = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = cuon.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [diem]);

  if (loi) return <div className="bdmon"><p className="bdmon__ghi">Không tải được biểu đồ. Đóng món rồi mở lại để thử lần nữa.</p></div>;
  if (diem === null) return <div className="bdmon"><p className="bdmon__ghi">Đang tải biểu đồ…</p></div>;

  const bd = dungBieuDo(diem, ky, Date.now());
  if (bd.cot.length === 0) return <div className="bdmon"><p className="bdmon__ghi">Chưa bán phần nào trong kỳ đang xem.</p></div>;

  const chu = CHU[bd.donVi];
  const max = Math.max(1, ...bd.cot.map((c) => c.qty));
  const tt = cauTomTat(bd);
  const coCotDo = bd.cot.some((c) => c.chuaTron);

  return (
    <div className="bdmon">
      {/* Không lặp tên món và tổng số phần: tấm chứa biểu đồ đã có tên món ở tiêu đề và ô
          "Số phần" ngay phía trên — tổng các cột luôn bằng đúng ô đó. */}
      <div className="bdmon__head">
        <h3 className="bdmon__t">Số phần bán {chu.theo}</h3>
        <span className="bdmon__ghi">{chu.ghiChu}</span>
      </div>

      {tt && (
        <p className={`bdmon__tomtat${tt.tang ? '' : ' is-giam'}`}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
               strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={tt.tang ? 'M3 17l6-6 4 4 8-8M14 7h7v7' : 'M3 7l6 6 4-4 8 8M14 17h7v-7'} />
          </svg>
          <span>{tt.chu}</span>
        </p>
      )}

      <div className="bdmon__cuon" ref={cuon} role="img"
           aria-label={`Biểu đồ số phần ${chu.theo}: ${bd.cot.map((c) => `${c.l1} ${bd.donVi === 'gio' ? '' : c.ngay} ${c.qty} phần`).join(', ')}`}>
        <div className="bdmon__hang" style={{ minWidth: bd.cot.length * RONG_COT }}>
          {bd.cot.map((c) => (
            <div className="bdmon__cot" key={c.startMs} aria-hidden="true">
              <span className={`bdmon__so${c.chuaTron ? ' is-do' : ''}`}>{num(c.qty)}</span>
              <span className="bdmon__khung">
                <span
                  className={`bdmon__thanh${c.qty === 0 ? ' is-0' : c.chuaTron ? ' is-do' : ''}`}
                  style={{ height: c.qty === 0 ? 2 : Math.max(4, Math.round((c.qty / max) * CAO_TOI_DA)) }}
                />
              </span>
              <span className="bdmon__l1">{c.l1}</span>
              {c.l2 && <span className="bdmon__l2">{c.l2}</span>}
              <span className="bdmon__l3">{c.l3}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="bdmon__chuthich">
        <span><i className="bdmon__o" />{chu.tron}</span>
        {coCotDo && <span><i className="bdmon__o is-do" />{chu.do}</span>}
      </div>
    </div>
  );
}
