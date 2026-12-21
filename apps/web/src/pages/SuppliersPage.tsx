// Màn Quản lý nhà cung cấp (M3.D-31) — route riêng `/suppliers`, không phải tab của `/menu`.
//
// `/menu` là màn của món ăn và công thức; nhập hàng là nghiệp vụ hằng ngày của người khác, tần
// suất khác, quyền khác. Nhét chung thì cả hai màn đều rối.
//
// Bước 1 của lộ trình có 2 tab: Nhà cung cấp, Phiếu nhập. Tab "Biến động giá" thuộc bước 2 nên
// CHƯA dựng ở đây — một tab trống hiện chữ "sắp có" chỉ là nhiễu, không phải tiến độ.
//
// LỆCH SO VỚI SPEC (M3.D-31 mô tả "Mặt hàng" là tab thứ 4): `IngredientsPanel` là một MODAL
// (`.modal-overlay`, full màn hình), không phải panel nhúng được. Đặt nó làm nội dung tab thì nó
// che luôn thanh tab vừa bấm. Giữ nguyên quyết định quan trọng hơn — DÙNG LẠI đúng panel đó,
// không viết cái thứ hai (M3.D-32) — và đổi lối vào thành một nút. Sửa panel thành inline sẽ
// kéo theo đổi hành vi của màn `/menu` đang chạy, đắt hơn nhiều so với đổi một cái nút.
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { api, extractError } from '../lib/api.ts';
import { digitsOnly, formatMoneyInput } from '../lib/money-input.ts';
import { useToast } from '../components/Toast.tsx';
import { useConfirm } from '../components/ConfirmDialog.tsx';
import { useAuth } from '../lib/auth-context.tsx';
import { C } from '../lib/online-ui.ts';
import { IngredientsPanel } from './IngredientsPanel.tsx';
import { DeliveryFormPanel } from './DeliveryFormPanel.tsx';
import { pendingDeliveriesStore } from '../lib/pending-deliveries-badge.ts';
import { MyDraftsBlock } from './MyDraftsBlock.tsx';
import { SupplierStatsPanel } from './SupplierStatsPanel.tsx';
import { Dropdown } from '../components/ui/Dropdown.tsx';
import { Icon } from '../components/ui/Icon.tsx';
import { Sheet } from '../components/ui/Sheet.tsx';
import { tongConPhaiTra, type TraTienRow } from '../lib/supplier-stats.ts';
import { SupplierTransfersPanel } from './SupplierTransfersPanel.tsx';
import { dangChoDuyet } from '../lib/delivery-draft.ts';
import { SupplierItemsScreen } from './SupplierItemsScreen.tsx';
import type { Balance } from './SupplierPayments.tsx';
import { SupplierAccountDialog } from './SupplierAccountPanel.tsx';
import { SupplierOverview } from './SupplierOverview.tsx';
import { SupplierPriceScreen } from './SupplierPriceScreen.tsx';
import { SupplierDeliveryScreen } from './SupplierDeliveryScreen.tsx';
import { DishSalesScreen } from './DishSalesScreen.tsx';
import { SupplierDetailScreen } from './SupplierDetailScreen.tsx';
import { presetRange, type DayRange } from '../lib/date-range.ts';
import { FoodCostPanel } from './FoodCostPanel.tsx';

type Supplier = {
  id: string;
  name: string;
  phone: string;
  note: string | null;
  is_active: boolean;
  period_amount: number;
  period_deliveries: number;
  last_delivery_date: string | null;
};

type Delivery = {
  id: string;
  supplier_id: string;
  supplier_name: string;
  delivery_date: string;
  status: string;
  source: 'STAFF' | 'SUPPLIER';
  created_by_user_id: string | null;
  created_by_name: string;
  updated_at: number;
  note: string | null;
  total_amount: number;
  /** Tên các mặt hàng trong phiếu — nguồn cho ô tìm kiếm "phiếu nào có món này". */
  items: string[];
};

type Tab = 'suppliers' | 'stats' | 'transfers' | 'deliveries' | 'prices' | 'items' | 'foodcost' | 'dishes';

/** Những tab mà bộ lọc NCC có tác dụng. Tab "Nhà cung cấp" chính là danh sách NCC nên lọc nó là
 *  vô nghĩa; "Giá vốn món" tính trên công thức món, không đi qua NCC nào cả. */
const TABS_CO_LOC: Tab[] = ['stats'];

/** Tab đã dựng lại theo mockup — chúng tự vẽ đầu trang (`pagehead`) và thanh lọc riêng, nên
 *  tiêu đề chung và hàng lọc cũ của màn phải im đi, không thì hiện hai lần. */
const TAB_TU_VE_DAU_TRANG: Tab[] = ['suppliers', 'prices', 'deliveries', 'dishes', 'transfers', 'items', 'foodcost'];

const vnd = (n: number) => n.toLocaleString('vi-VN');
const VN_OFFSET_MS = 7 * 3600_000;

/** Số phiếu mỗi trang ở tab "Phiếu nhập". Bằng đúng nhịp của tab Thống kê và tab Mặt hàng nhập —
 *  ba bảng cùng màn mà nhảy trang khác nhau thì người dùng phải học ba lần. */
const CO_TRANG_PHIEU = 15;

export function SuppliersPage() {
  const toast = useToast();
  const { user } = useAuth();
  // Hai câu hỏi KHÁC NHAU, đừng gộp lại (2026-09-09, khi thêm role Báo cáo):
  //   `isAdmin`     = được GHI (thêm NCC, nhập hàng, duyệt phiếu, trả nợ).
  //   `canSeeMoney` = được NHÌN công nợ / giá vốn — admin và role `report` đều được.
  // Trước đây một mình `isAdmin` gánh cả hai, nên role `report` mở màn này ra là công nợ trống
  // trơn dù nó có quyền xem. order/bếp không vào được màn này (RoleGate ở App.tsx).
  const isAdmin = user?.role === 'admin';
  const canSeeMoney = isAdmin || user?.role === 'report';

  const [tab, setTab] = useState<Tab>('suppliers');
  // Kỳ xem của màn Tổng quan (2026-09-19). Mặc định 30 ngày — cùng nhịp với tab "Thống kê" và
  // tab "Món đã bán"; ba khu của cùng một màn mà mở ra ba kỳ khác nhau thì con số nào cũng
  // phải kiểm lại trước khi tin. `/suppliers` nhận `from`/`to` nên đây là bộ lọc THẬT, không
  // phải lọc ở phía màn hình.
  const [range, setRange] = useState<DayRange>(() => presetRange('30d', Date.now()));
  /** Đổi tab. Kỳ dùng chung cho cả trang, nhưng khoảng CA (chip "Ca này"/"Ca trước", chỉ có ở
   *  tab Món đã bán) thì các tab khác không hiểu — API của chúng lọc theo ngày, gặp `from`/`to`
   *  rỗng là trả toàn bộ lịch sử trong khi chip vẫn đang chỉ một ca. Nên rời tab đó khi đang
   *  xem ca là về lại 30 ngày, thay vì im lặng đổi nghĩa con số. */
  /** Tab Phiếu nhập mở với bộ lọc "Chờ duyệt" bật sẵn — chỉ khi đi từ nút "Xem tất cả" của khối
   *  phiếu chờ duyệt. Mọi lối vào khác (bấm tab) vẫn mở danh sách đầy đủ. */
  const [moChiCho, setMoChiCho] = useState(false);
  /** Phiếu nháp vừa gửi — khối "Phiếu nháp của bạn" tô nổi nó (chỉ role Báo cáo). */
  const [vuaGui, setVuaGui] = useState<string | null>(null);
  const laBaoCao = user?.role === 'report';
  const chonTab = (t: Tab, opts?: { chiCho?: boolean }) => {
    if (t !== 'dishes' && range.shift) setRange(presetRange('30d', Date.now()));
    setMoChiCho(!!opts?.chiCho);
    setTab(t);
  };
  // MỘT bộ lọc NCC dùng chung cho cả trang, không phải mỗi tab một cái: chủ quán đang xem chi
  // tiêu của một NCC rồi chuyển tab để nhìn góc khác của CÙNG NCC đó — bắt chọn lại ở mỗi tab là
  // ba lần chọn cho một câu hỏi.
  const [filterSupplierId, setFilterSupplierId] = useState('');

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  /** Đã có danh sách phiếu ít nhất một lần (2026-11-05). Từ đó tab Phiếu nhập KHÔNG gỡ ra khi tải
   *  lại: gỡ ra là mất sạch bộ lọc NCC / "Chờ duyệt" / ô tìm (state nằm trong màn con), nên duyệt
   *  3 phiếu của một NCC là phải lọc lại 3 lần (chủ quán báo). Tải lại thì danh sách cũ đứng yên
   *  vài trăm ms rồi tự thay bằng số mới. */
  const [daTaiPhieu, setDaTaiPhieu] = useState(false);
  const [detail, setDetail] = useState<Supplier | null>(null);
  // `editingId` = đang SỬA phiếu đó (2026-09-07) thay vì nhập phiếu mới.
  const [showForm, setShowForm] = useState<{ supplierId?: string; editingId?: string } | null>(null);
  const [showEditor, setShowEditor] = useState<Supplier | 'new' | null>(null);
  const [showIngredients, setShowIngredients] = useState(false);
  const [balances, setBalances] = useState<Map<string, Balance>>(new Map());
  // Tăng lên mỗi khi có thứ làm đổi công nợ (phiếu mới, thanh toán, số dư đầu kỳ) — khối công nợ
  // trong chi tiết NCC nạp lại theo giá trị này.
  const [balanceTick, setBalanceTick] = useState(0);
  /** Lần trả NHÁP đang chờ duyệt (2026-12-21) — đếm cạnh tên tab "Chuyển khoản NCC", và màn Tổng
   *  quan liệt kê ở "Cần xử lý" + ô "trả nháp" trên dòng NCC. Lấy cả DANH SÁCH (không chỉ số đếm)
   *  để hai chỗ đó khỏi gọi API riêng. */
  const [traNhap, setTraNhap] = useState<TraTienRow[]>([]);
  const soTraNhap = traNhap.length;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [s, d] = await Promise.all([
        api.get<{ data: { items: Supplier[] } }>('/suppliers', {
          params: { from: range.from || undefined, to: range.to || undefined },
        }),
        api.get<{ data: { items: Delivery[] } }>('/supplier-deliveries', {
          // `limit` cao hơn hẳn mặc định 200 của API: tab "Phiếu nhập" tự lọc và phân trang ở
          // phía màn hình, mà tìm "cá" trong 200 phiếu gần nhất thì phiếu cũ hơn im lặng biến
          // mất — kiểu bỏ sót không ai phát hiện ra. Trần thật nằm ở API (2000).
          params: { supplier_id: filterSupplierId || undefined, limit: 2000 },
        }),
      ]);
      setSuppliers(s.data.data.items);
      setDeliveries(d.data.data.items);
      setDaTaiPhieu(true);
      // Danh sách vừa tải là nguồn mới nhất — badge "chờ duyệt" ở nav khớp ngay sau khi duyệt /
      // huỷ / lập phiếu nháp, không phải đợi nhịp poll 60s.
      pendingDeliveriesStore.refetch();
    } catch (err) {
      toast.push('error', extractError(err).message);
    } finally {
      setLoading(false);
    }

    // Công nợ lấy MỘT lượt cho cả danh sách, không gọi 30 lần. Tách khỏi `Promise.all` ở trên vì
    // không phải role nào cũng đọc được — lỗi 403 ở đây không được phép làm hỏng cả màn hình.
    if (!canSeeMoney) return;
    try {
      const b = await api.get<{ data: { items: Balance[] } }>('/suppliers/balances/all');
      setBalances(new Map(b.data.data.items.map((x) => [x.supplier_id!, x])));
    } catch {
      setBalances(new Map());
    }
    api
      .get<{ data: { items: TraTienRow[] } }>('/supplier-reports/payments', { params: { pending: 'only' } })
      .then((r) => setTraNhap(r.data.data.items))
      .catch(() => setTraNhap([]));
  }, [toast, canSeeMoney, filterSupplierId, range]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Giữ bản chi tiết đồng bộ với danh sách sau mỗi lần tải lại — nếu không, số liệu trong khung
  // chi tiết đứng im sau khi vừa nhập thêm một phiếu cho chính NCC đó.
  useEffect(() => {
    if (!detail) return;
    const fresh = suppliers.find((s) => s.id === detail.id);
    if (fresh && fresh !== detail) setDetail(fresh);
  }, [suppliers, detail]);

  // Tổng mua theo NCC ĐANG LỌC (2026-09-26): ô lọc NCC dùng chung cho cả trang, mà con số này
  // trước đây cộng mọi NCC — chọn một NCC xong tổng vẫn là cả chợ.
  const periodTotal = suppliers
    .filter((s) => !filterSupplierId || s.id === filterSupplierId)
    .reduce((sum, s) => sum + s.period_amount, 0);

  /** Tổng CÒN PHẢI TRẢ của mọi NCC (chủ quán yêu cầu 2026-09-08) — luật cộng nằm ở
   *  `tongConPhaiTra`.
   *
   *  `balances` chỉ nạp cho admin (role `order` không đọc được công nợ) nên với nhân viên order
   *  map rỗng → dòng "Tổng nợ" không hiện, đúng như thẻ NCC bên dưới. */
  const debtTotal = tongConPhaiTra(balances.values());
  /** Phiếu nhập đang chờ duyệt — số cạnh tên tab "Phiếu nhập" (2026-12-21), cùng lý do số ở tab
   *  Chuyển khoản: số đỏ trên menu NCC giờ cộng cả hai loại, phải chỉ được việc nằm ở tab nào. */
  const soPhieuCho = deliveries.filter((d) => dangChoDuyet(d.status)).length;

  const tabs: Array<{ value: Tab; label: string }> = [
    // Đổi tên từ "Nhà cung cấp" (2026-09-19): tab này không còn là danh sách NCC nữa mà là
    // màn tổng quan — trùng tên với tiêu đề trang thì không nói lên nó khác gì các tab kia.
    { value: 'suppliers', label: 'Tổng quan' },
    { value: 'stats', label: 'Thống kê' },
    // "Chuyển khoản NCC" (2026-10-15): chỗ GHI/SỬA/XOÁ tiền trả NCC. Từ 2026-12-21 mở cả cho role
    // `report` — họ ghi lần trả NHÁP ở đây, admin duyệt cũng ở đây. Ngay cạnh Thống kê vì hai tab
    // cùng nói về tiền đã chi. Số trong ngoặc = việc đang chờ duyệt ở tab đó.
    ...(canSeeMoney
      ? [{ value: 'transfers' as const, label: `Chuyển khoản NCC${soTraNhap > 0 ? ` (${soTraNhap})` : ''}` }]
      : []),
    { value: 'deliveries', label: `Phiếu nhập${soPhieuCho > 0 ? ` (${soPhieuCho})` : ''}` },
    { value: 'prices', label: 'Biến động giá' },
    { value: 'items', label: 'Mặt hàng nhập' },
    { value: 'foodcost', label: 'Giá vốn món' },
    // Ngay cạnh "Giá vốn món": hai tab này là cặp — bán chạy mà lãi mỏng thì đang bán hộ ai.
    { value: 'dishes', label: 'Món đã bán' },
  ];

  return (
    <div className="container wide ncc-page with-bottom-nav">
      {/* Khối ĐẦU TRANG, trên cả hàng tab: người lập nháp mở mục NCC là thấy ngay phiếu của mình
          đang ở đâu, không phải biết nó nằm trong tab nào (2026-10-23). */}
      {laBaoCao && !loading && (
        <MyDraftsBlock
          deliveries={deliveries}
          highlightId={vuaGui}
          onEdit={(d) => setShowForm({ supplierId: d.supplier_id, editingId: d.id })}
          onChanged={() => refresh()}
        />
      )}

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, flexWrap: 'wrap' }}>
        {/* KHÔNG có tiêu đề "Nhà cung cấp" ở đây (chủ quán chốt 2026-09-21). Thanh dưới đáy
            đã sáng mục "NCC", và các màn đã dựng theo bản thiết kế tự vẽ đầu trang riêng — thêm
            một dòng tiêu đề nữa chỉ ăn mất một hàng mà không nói thêm điều gì. */}
        {/* `tabstrip` (styles.css) — repo đã có sẵn class này đúng cho ca này: giữ tab trên
            MỘT hàng và cho vuốt ngang thay vì bóp chữ. Hàng tab ở đây viết `display:flex` trần
            nên khi thêm tab thứ sáu ("Thống kê") nó rộng 410px và kéo cả trang tràn ngang ở
            390px. `minWidth: 0` là phần bắt buộc để `overflow-x` có tác dụng trong flex cha. */}
        <div
          role="tablist"
          aria-label="Khu vực màn nhà cung cấp"
          className="tabstrip"
          style={{ gap: 4, flex: '1 1 auto', minWidth: 0 }}
        >
          {tabs.map((t) => {
            const active = tab === t.value;
            return (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => chonTab(t.value)}
                style={{
                  minHeight: 44,
                  padding: '0 14px',
                  border: 'none',
                  borderBottom: `2px solid ${active ? C.accent : 'transparent'}`,
                  borderRadius: 0,
                  background: 'transparent',
                  color: active ? C.accent : C.muted,
                  cursor: 'pointer',
                  fontSize: 16,
                  fontWeight: active ? 700 : 500,
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* KHÔNG có hàng [⋯] [+ Nhập hàng] dưới dãy tab (chủ quán 2026-11-12: "đã ở màn Tổng quan rồi,
          các màn khác thì bỏ đi"). Nhập hàng / Mặt hàng / Thêm NCC nằm trong dải "Sổ nợ" của tab
          Tổng quan; tab Phiếu nhập có nút "Tạo phiếu nhập" riêng. */}

      {/* Không cắt theo tháng nữa (chủ quán chốt 2026-09-06): mọi tab dưới đây nhìn TOÀN BỘ
          lịch sử. Cắt theo tháng làm lọt đúng thứ cần bắt nhất — vụ NCC tăng giá vắt qua ranh
          giới hai tháng thì mỗi tháng nhìn riêng đều thấy giá phẳng. */}
      {/* Tab Tổng quan và Thống kê không dùng hàng này: cả hai tự vẽ lọc + dải số của mình (Thống kê
          từ 2026-11-12 — ô chọn NCC nằm cạnh kỳ xem, "Tổng mua/Tổng nợ" đã có trong dải 4 số). Để
          nguyên thì cùng một con số hiện hai lần trên một màn. */}
      {tab !== 'suppliers' && tab !== 'stats' && <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          margin: '16px 0',
          flexWrap: 'wrap',
        }}
      >
        {TABS_CO_LOC.includes(tab) && (
          // `flex: 1 1 220px` + `minWidth: 0`: rộng 220px khi còn chỗ, CO lại khi không. Đặt
          // `minWidth: 220` cứng thì ở 390px nó cộng với dòng "Tổng mua" thành 412px và cả
          // trang bị kéo ngang.
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <Dropdown
              full
              value={filterSupplierId}
              neutralValue=""
              placeholder="Tất cả nhà cung cấp"
              ariaLabel="Lọc theo nhà cung cấp"
              sheetTitle="Chọn nhà cung cấp"
              onChange={setFilterSupplierId}
              options={[
                { value: '', label: 'Tất cả nhà cung cấp' },
                ...suppliers.map((x) => ({ value: x.id, label: x.name })),
              ]}
            />
          </div>
        )}
        {/* Tab "Tổng quan" có dải KPI riêng nên KHÔNG lặp lại "Tổng mua"/"Tổng nợ" ở đây —
            cùng một con số hiện hai chỗ trên một màn là mời người đọc đi so xem chỗ nào đúng. */}
        {/* "Tổng mua" và nút "Xuất Excel" của tab con NẰM CHUNG một dòng. Nút do panel con
            (SupplierReports) dựng vì chỉ nó biết dữ liệu đang lọc/sắp xếp; nó bắn vào ô
            'sup-toolbar-slot' dưới đây bằng portal thay vì chiếm thêm một dòng riêng —
            trên điện thoại mỗi dòng thừa là một lần phải vuốt. */}
        <div
          style={{
            marginLeft: 'auto',
            fontSize: 14,
            color: C.mutedOnTint,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          {!TAB_TU_VE_DAU_TRANG.includes(tab) && (
            <span>
              Tổng mua:{' '}
              <strong style={{ fontSize: 18 }}>
                {vnd(periodTotal)}đ
              </strong>
            </span>
          )}
          {/* Tổng nợ đứng NGAY CẠNH tổng mua: hai con số này luôn được đọc cùng nhau ("mua ngần
              này, còn nợ ngần này"). Tô cam khi còn nợ để mắt bắt được ngay giữa dòng chữ xám. */}
          {balances.size > 0 && !TAB_TU_VE_DAU_TRANG.includes(tab) && (
            <span>
              Tổng nợ:{' '}
              <strong style={{ fontSize: 18, color: debtTotal > 0 ? '#c2410c' : '#15803d' }}>
                {vnd(debtTotal)}đ
              </strong>
            </span>
          )}
          <span id="sup-toolbar-slot" style={{ display: 'flex', gap: 8 }} />
        </div>
      </div>}

      {/* Tab Phiếu nhập đang giữ danh sách cũ trong lúc tải lại (xem `daTaiPhieu`) — chen thêm dòng
          này lên trên là cả bảng nhảy xuống rồi nhảy lên mỗi lần duyệt một phiếu. */}
      {loading && !(tab === 'deliveries' && daTaiPhieu) && <p style={{ color: C.muted }}>Đang tải…</p>}

      {tab === 'suppliers' && !loading && (
        <SupplierOverview
          suppliers={suppliers}
          balances={balances}
          deliveries={deliveries}
          traNhap={traNhap}
          isAdmin={isAdmin}
          canSeeMoney={canSeeMoney}
          range={range}
          onRangeChange={setRange}
          onNhapHang={() => setShowForm({})}
          onMatHang={() => setShowIngredients(true)}
          onThemNcc={() => setShowEditor('new')}
          onOpen={setDetail}
          onGoTab={chonTab}
          onEditDelivery={(d) => setShowForm({ supplierId: d.supplier_id, editingId: d.id })}
          onDeliveryChanged={() => {
            refresh();
            setBalanceTick((t) => t + 1);
          }}
        />
      )}

      {/* Tab này có bộ lọc thời gian RIÊNG bên trong (2026-09-08). Các tab còn lại vẫn nhìn
          toàn bộ lịch sử — xem chú thích ở khối bộ lọc phía trên. */}
      {tab === 'stats' && (
        <SupplierStatsPanel
          supplierId={filterSupplierId || undefined}
          suppliers={suppliers.map((x) => ({ id: x.id, name: x.name }))}
          onSupplierChange={setFilterSupplierId}
        />
      )}

      {tab === 'transfers' && canSeeMoney && <SupplierTransfersPanel suppliers={suppliers} balances={balances} onChanged={() => void refresh()} />}

      {tab === 'deliveries' && (!loading || daTaiPhieu) && (
        <SupplierDeliveryScreen
          deliveries={deliveries}
          suppliers={suppliers}
          range={range}
          onRangeChange={setRange}
          onEdit={(d) => setShowForm({ supplierId: d.supplier_id, editingId: d.id })}
          onNew={() => setShowForm({})}
          moChiCho={moChiCho}
          onChanged={() => {
            refresh();
            setBalanceTick((t) => t + 1);
          }}
        />
      )}

      {tab === 'prices' && (
        <SupplierPriceScreen suppliers={suppliers} range={range} onRangeChange={setRange} />
      )}

      {tab === 'items' && (
        // Tự vẽ lọc kỳ + NCC + dải số (2026-11-13) — xem đầu `SupplierItemsScreen.tsx`.
        <SupplierItemsScreen suppliers={suppliers} range={range} onRangeChange={setRange} />
      )}

      {/* Giá vốn dùng cửa sổ bình quân 90 ngày của riêng nó, không theo tháng đang chọn ở trên —
          giá vốn là con số để định giá bán, cắt theo tháng thì nhảy lung tung. */}
      {tab === 'foodcost' && <FoodCostPanel />}

      {/* Bộ lọc thời gian RIÊNG bên trong, cùng lệ với tab "Thống kê" — số món bán ra chỉ có
          nghĩa khi gắn với một kỳ. */}
      {tab === 'dishes' && <DishSalesScreen range={range} onRangeChange={setRange} />}

      {/* Mở lại ĐÚNG panel đang dùng ở màn Menu (M3.D-32). Danh mục nguyên liệu là MỘT bảng;
          dựng UI thứ hai để sửa cùng bảng đó là nguồn bug và lệch hành vi. */}
      {showIngredients && <IngredientsPanel onClose={() => setShowIngredients(false)} />}

      {detail && (
        <SupplierDetailScreen
          supplier={detail}
          isAdmin={isAdmin}
          canSeeMoney={canSeeMoney}
          refreshKey={balanceTick}
          range={range}
          onRangeChange={setRange}
          onClose={() => setDetail(null)}
          onEdit={() => setShowEditor(detail)}
          onDeleted={() => {
            setDetail(null);
            refresh();
            // NCC biến mất kéo theo dòng nợ của nó — bảng công nợ phải tính lại.
            setBalanceTick((t) => t + 1);
          }}
          onIntake={() => setShowForm({ supplierId: detail.id })}
          onEditDelivery={(id) => setShowForm({ supplierId: detail.id, editingId: id })}
          onChanged={() => {
            refresh();
            setBalanceTick((t) => t + 1);
          }}
        />
      )}

      {showForm && (
        <DeliveryFormPanel
          suppliers={suppliers}
          lockedSupplierId={showForm.supplierId}
          editingId={showForm.editingId}
          onClose={() => setShowForm(null)}
          onSaved={(id) => {
            refresh();
            // Người lập nháp: đóng màn NCC đang mở (nếu lập từ đó) để lộ khối "Phiếu nháp của
            // bạn" ở đầu trang, tô nổi phiếu vừa gửi — họ thấy ngay nó đã nằm trong hàng chờ.
            if (laBaoCao && id) {
              setDetail(null);
              setVuaGui(id);
            }
            // Phiếu mới làm tăng nợ — khối công nợ đang mở phải tính lại, không thì con số ở đó
            // đứng im và lệch với thẻ ngoài danh sách.
            setBalanceTick((t) => t + 1);
          }}
        />
      )}

      {showEditor && (
        <SupplierEditor
          supplier={showEditor === 'new' ? null : showEditor}
          onClose={() => setShowEditor(null)}
          onSaved={() => {
            setShowEditor(null);
            refresh();
            // NCC mới có thể đã kèm số dư đầu kỳ — công nợ phải tính lại ngay.
            setBalanceTick((t) => t + 1);
          }}
        />
      )}
    </div>
  );
}

/** Hỏi rồi xoá một NCC. Trả `true` nếu đã xoá xong.
 *
 * Tách ra khỏi component vì có HAI nút gọi tới nó: nút ngoài màn chi tiết (đường chính) và nút
 * trong form Sửa thông tin (giữ lại cho người đang sửa dở thấy sai mối thì xoá luôn). Hai chỗ mà
 * chép hai lần thì sớm muộn lời cảnh báo công nợ ở một chỗ bị quên cập nhật.
 */
async function confirmAndDeleteSupplier(
  supplier: Supplier,
  confirm: ReturnType<typeof useConfirm>,
  toast: ReturnType<typeof useToast>,
): Promise<boolean> {
  const ok = await confirm({
    title: `Xoá "${supplier.name}"?`,
    variant: 'danger',
    message:
      'Nhà cung cấp sẽ biến mất khỏi danh sách. Phiếu nhập đã ghi không đổi, ' +
      'nhưng công nợ chưa trả của NCC này cũng biến khỏi bảng công nợ.',
    confirmLabel: 'Xoá',
  });
  if (!ok) return false;
  try {
    await api.delete(`/suppliers/${supplier.id}`);
    toast.push('success', `Đã xoá "${supplier.name}"`);
    return true;
  } catch (err) {
    toast.push('error', extractError(err).message);
    return false;
  }
}

function SupplierEditor({
  supplier,
  onClose,
  onSaved,
}: {
  supplier: Supplier | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  // Giữ nguyên chuỗi người dùng gõ (đã chèn dấu chấm) chứ không giữ số: gõ dở "1.0" mà ép về
  // number rồi format lại mỗi phím sẽ nhảy con trỏ về cuối ô.
  const [owed, setOwed] = useState('');
  const [saving, setSaving] = useState(false);

  // Chỉ hỏi nợ cũ lúc TẠO MỚI. Sửa NCC đã có thì dùng nút riêng trong khối công nợ — nhét vào
  // đây sẽ khiến người sửa số điện thoại vô tình ghi đè một con số tiền mà họ không định đụng
  // tới. (Chốt "chỉ chủ quán" của M3.D-40 đã bỏ 2026-09-07.)
  const askOpening = !supplier;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body = { name: name.trim(), phone: phone.trim() };
      if (supplier) {
        await api.patch(`/suppliers/${supplier.id}`, body);
      } else {
        await api.post('/suppliers', {
          ...body,
          // Mốc số dư là NGÀY TẠO NCC — không hỏi nữa. Nhập số nợ đúng lúc đang ngồi đối chiếu
          // sổ với NCC thì mốc luôn là hôm nay; hỏi thêm một ô ngày chỉ tổ gõ nhầm.
          ...(askOpening
            ? {
                opening_balance: Number(digitsOnly(owed) || 0),
                opening_balance_date: new Date(Date.now() + VN_OFFSET_MS)
                  .toISOString()
                  .slice(0, 10),
              }
            : {}),
        });
      }
      toast.push('success', supplier ? 'Đã lưu' : `Đã thêm "${body.name}"`);
      onSaved();
    } catch (err) {
      toast.push('error', extractError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!supplier) return;
    if (await confirmAndDeleteSupplier(supplier, confirm, toast)) onSaved();
  };

  return (
    // Tấm CHUNG của app (2026-11-12, chủ quán chốt cho mọi hộp của màn NCC): điện thoại trượt từ
    // đáy, máy tính giữa màn, nút Lưu dính đáy. Sheet render qua portal ở z 10500 → nằm TRÊN màn Chi
    // tiết NCC (9000) mà nó hay được mở từ đó.
    <Sheet
      title={supplier ? 'Sửa nhà cung cấp' : 'Thêm nhà cung cấp'}
      onClose={onClose}
      giuaKhiRong
      footer={
        <div className="ds-foot">
          <button type="submit" form="ncc-editor-form" className="ds-btn ds-btn--primary" disabled={saving}>
            {saving ? 'Đang lưu…' : supplier ? 'Lưu' : 'Thêm nhà cung cấp'}
          </button>
        </div>
      }
    >
      <form id="ncc-editor-form" onSubmit={save} style={{ padding: '4px 16px 12px', overflowY: 'auto' }}>
        <label style={{ display: 'block', marginBottom: 12 }}>
          <span style={{ fontSize: 14, color: C.mutedOnTint }}>Tên *</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={128}
            style={{ width: '100%', minHeight: 44, fontSize: 16 }}
          />
        </label>
        <label style={{ display: 'block', marginBottom: 12 }}>
          <span style={{ fontSize: 14, color: C.mutedOnTint }}>Số điện thoại</span>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            maxLength={32}
            style={{ width: '100%', minHeight: 44, fontSize: 16 }}
          />
        </label>
        {askOpening && (
          <label style={{ display: 'block', marginBottom: 16 }}>
            <span style={{ fontSize: 14, color: C.mutedOnTint }}>Số tiền đang nợ (đ) *</span>
            <input
              value={owed}
              onChange={(e) => setOwed(formatMoneyInput(e.target.value))}
              required
              inputMode="numeric"
              placeholder="0"
              style={{ width: '100%', minHeight: 44, fontSize: 18, fontWeight: 700 }}
            />
            <span style={{ display: 'block', fontSize: 13, color: C.mutedOnTint, marginTop: 4 }}>
              Chưa nợ gì thì điền 0.
            </span>
          </label>
        )}

        {/* Xoá: chữ đỏ có viền ở CUỐI form (không đứng cạnh nút Lưu như trước — dễ bấm nhầm). */}
        {supplier && (
          <button type="button" className="ck-xoa" onClick={remove} style={{ marginTop: 8 }}>
            <Icon name="xoa" size={18} />Xoá nhà cung cấp
          </button>
        )}
      </form>
    </Sheet>
  );
}
