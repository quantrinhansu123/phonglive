import React, { useEffect, useMemo, useState } from 'react';
import {
  fetchAdCosts,
  fetchFixedCosts,
  fetchKolCollabs,
  fetchLiveReports,
  fetchPersonnel,
  fetchSettlements,
  fetchProducts,
  fetchShopProducts,
  fetchSkuMap,
  fetchStores,
  fetchWholesale,
  saveFixedCosts,
  saveSettlement,
  saveSkuMap,
} from '../services/dataService';
import { KolCollab, LiveReport, Personnel, Product, Store, WholesaleOrder } from '../types';
import { exportToExcel } from '../utils/excelUtils';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { isAdmin } from '../utils/permissionUtils';
import { affRecords, useMonthStoreData } from '../utils/monthData';
import { computeDuplicates, reportDay } from './BDKol';
import { parseSettlementText, Settlement, SETTLEMENT_FIELDS, SettlementKey, settlementTotals } from '../utils/settlement';

/*
 * Lãi lỗ tháng (toàn công ty):
 *   Doanh thu thực = file đơn hàng (sau hủy/hoàn) + báo cáo live của cửa hàng chưa có file + bán sỉ (trước VAT)
 *   − Giá vốn      = số lượng bán theo SKU (file đơn hàng) × giá vốn danh mục; live: sản phẩm nhân viên nhập; sỉ: giá vốn lúc nhập
 *   − Chi phí bán hàng = quảng cáo (file TikTok Ads, không có file thì số nhân viên nhập) + hoa hồng affiliate + phí sàn + booking KOC
 *   − Nhân công (lương tháng ở Nhân sự) − Chi phí cố định (nhập theo tháng)
 */

const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const num = (v: unknown) => Number(v) || 0;
const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

type FixedItem = { id: string; name: string; amount: number };

export const ProfitLoss: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };

  const [month, setMonth] = useState(ymNow());
  const [stores, setStores] = useState<Store[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [skuMap, setSkuMap] = useState<Record<string, string>>({});
  const [skuTitles, setSkuTitles] = useState<Record<string, string>>({});
  const [ads, setAds] = useState<Record<string, any>>({});
  const [reports, setReports] = useState<LiveReport[]>([]);
  const [wholesale, setWholesale] = useState<WholesaleOrder[]>([]);
  const [kols, setKols] = useState<KolCollab[]>([]);
  const [personnel, setPersonnel] = useState<Personnel[]>([]);
  const [fixed, setFixed] = useState<FixedItem[]>([]);
  const [feePct, setFeePct] = useState(0);
  const [fixedSaved, setFixedSaved] = useState(true);
  const [fixedFromPrev, setFixedFromPrev] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showSku, setShowSku] = useState(false);
  const [showSalary, setShowSalary] = useState(false);
  const [loading, setLoading] = useState(true);
  const [settlements, setSettlements] = useState<Record<string, Settlement>>({});
  const [stDlg, setStDlg] = useState<{ storeId: string; data: Settlement; paste: string } | null>(null);
  const { summaries, affiliate, busy } = useMonthStoreData(month, true);

  useEffect(() => {
    Promise.all([
      fetchStores(),
      fetchProducts().catch(() => []),
      fetchSkuMap().catch(() => ({})),
      fetchShopProducts().catch(() => ({})),
      fetchLiveReports().catch(() => []),
      fetchWholesale().catch(() => []),
      fetchKolCollabs().catch(() => []),
      fetchPersonnel().catch(() => []),
    ]).then(([st, p, m, t, r, w, k, ps]) => {
      setStores(st.filter(s => s.id !== 'all'));
      setProducts(p);
      setSkuMap(m || {});
      setSkuTitles(t || {});
      setReports(r);
      setWholesale(w);
      setKols(k);
      setPersonnel(ps);
    });
  }, []);

  useEffect(() => {
    let stop = false;
    setLoading(true);
    Promise.all([fetchAdCosts(month).catch(() => ({})), fetchFixedCosts(month).catch(() => ({})), fetchFixedCosts(prevMonth(month)).catch(() => ({})), fetchSettlements(month).catch(() => ({}))]).then(([a, f, pf, st]: any[]) => {
      if (stop) return;
      setAds(a || {});
      setSettlements(st || {});
      const src: any = f && (f.items || f.feePct !== undefined) ? f : pf;
      const items = Object.entries(src?.items || {}).map(([id, v]: [string, any]) => ({ id, name: v.name || '', amount: num(v.amount) }));
      setFixed(items);
      setFeePct(num(src?.feePct));
      const fromPrev = src === pf && (items.length > 0 || num(pf?.feePct) > 0);
      setFixedFromPrev(fromPrev);
      setFixedSaved(!fromPrev);
      setLoading(false);
    });
    return () => {
      stop = true;
    };
  }, [month]);

  const storeName = (id: string) => stores.find(s => s.id === id)?.name || id;
  const costOf = (productId?: string) => num(products.find(p => p.id === productId)?.costPrice);

  /* ---------------- figures ---------------- */
  const pl = useMemo(() => {
    const [y, mo] = month.split('-').map(Number);
    const daysInMonth = new Date(y, mo, 0).getDate();
    const today = new Date();
    const isCur = month === ymNow();
    const elapsed = isCur ? today.getDate() : daysInMonth;
    const share = elapsed / daysInMonth; // salary and fixed costs counted up to today in the running month

    const fileStores = Object.keys(summaries).filter(id => summaries[id] && num(summaries[id].net) !== 0);
    const rows: Record<string, { id: string; name: string; revenue: number; cogs: number; cogsEst: number; ads: number; com: number; fee: number; ship: number; adj: number; settled: boolean; source: 'file' | 'staff' }> = {};
    const row = (id: string, source: 'file' | 'staff') => (rows[id] ||= { id, name: storeName(id), revenue: 0, cogs: 0, cogsEst: 0, ads: 0, com: 0, fee: 0, ship: 0, adj: 0, settled: false, source });

    // 1. Stores with an order file: net revenue, cost of goods from SKU quantities
    const unmapped: Record<string, { sku: string; q: number; a: number; stores: Set<string> }> = {};
    let mappedRevenue = 0;
    let mappedCost = 0;
    let unmappedRevenue = 0;
    let noQty = 0;
    fileStores.forEach(id => {
      const s = summaries[id];
      const r = row(id, 'file');
      r.revenue = num(s.net);
      if (!s.sq) {
        noQty += r.revenue;
        return;
      }
      s.sq.forEach(([sku, q, a]) => {
        const pid = skuMap[sku];
        const c = pid ? costOf(pid) : 0;
        if (pid && c > 0) {
          r.cogs += q * c;
          mappedRevenue += a;
          mappedCost += q * c;
        } else if (q > 0) {
          const u = (unmapped[sku] ||= { sku, q: 0, a: 0, stores: new Set() });
          u.q += q;
          u.a += a;
          u.stores.add(id);
          unmappedRevenue += a;
        }
      });
    });
    // Revenue of SKUs without a cost price: same cost ratio as the SKUs that have one (shown separately as an estimate)
    const ratio = mappedRevenue > 0 ? mappedCost / mappedRevenue : 0;
    Object.values(unmapped).forEach(u => u.stores.forEach(id => (rows[id].cogsEst += (u.a / u.stores.size) * ratio)));

    // 2. Stores without an order file: live reports of the month
    const monthReports = reports.filter(r => (r.date || '').slice(0, 7) === month);
    monthReports.forEach(r => {
      if (!r.channelId || fileStores.includes(r.channelId)) return;
      const x = row(r.channelId, 'staff');
      x.revenue += num(r.gmv);
      x.cogs += (r.items || []).reduce((s, it) => s + num(it.quantity) * num(it.unitCost), 0);
    });
    const staffNoItems = monthReports.filter(r => r.channelId && !fileStores.includes(r.channelId) && num(r.gmv) > 0 && !(r.items || []).length).length;

    // 3. Ads: TikTok Ads files; stores without one use what staff entered in the live reports
    Object.entries(ads).forEach(([id, a]: [string, any]) => {
      const days = Object.values(a?.days || {}) as any[];
      const camps = Object.values(a?.camps || {}) as any[];
      const dc = days.reduce((x, d) => x + num(d.c), 0);
      const c = dc > 0 ? dc : camps.reduce((x, k) => x + num(k.c), 0);
      if (c > 0) row(id, rows[id]?.source || 'file').ads += c;
    });
    monthReports.forEach(r => {
      if (!r.channelId || ads[r.channelId]) return;
      if (num(r.adCost) > 0) row(r.channelId, rows[r.channelId]?.source || 'staff').ads += num(r.adCost);
    });

    // 4. Affiliate commission (affiliate files) and platform fee on order-file revenue
    Object.entries(affiliate).forEach(([id, recs]) => {
      const c = affRecords(recs as any).reduce((s, v) => s + num(v.com), 0);
      if (c > 0) row(id, rows[id]?.source || 'file').com += c;
    });
    Object.values(rows).forEach(r => (r.fee = r.source === 'file' ? (r.revenue * feePct) / 100 : 0));
    // Settlement entered for a store: its revenue, platform fees, shipping, affiliate commission and adjustments come from it
    Object.entries(settlements).forEach(([id, st]) => {
      const x = settlementTotals(st || {});
      if (!x.revenue && !x.costs) return;
      const r = row(id, rows[id]?.source || 'file');
      r.revenue = x.revenue;
      r.fee = x.fee;
      r.ship = x.ship;
      r.com = x.aff;
      r.adj = x.adj;
      r.settled = true;
    });

    // 5. Wholesale (before VAT), not cancelled
    const ws = wholesale.filter(w => (w.date || '').slice(0, 7) === month && w.orderStatus !== 'cancelled');
    const wsRevenue = ws.reduce((s, w) => s + num(w.amount), 0);
    const wsCogs = ws.reduce((s, w) => s + num(w.quantity) * (num(w.unitCost) || costOf(w.productId)), 0);

    // 6. KOC booking fees entered in Team BD this month
    const dup = computeDuplicates(kols);
    const booking = kols.filter(k => !(k.id && dup.get(k.id)?.level === 'red') && reportDay(k).slice(0, 7) === month).reduce((s, k) => s + num(k.price), 0);

    // 7. Salaries (Nhân sự) and fixed costs
    const salaryRows = personnel
      .map(p => ({ name: p.fullName, dept: p.department || '', amount: num(p.monthlySalary?.[month]) || num(p.baseSalary) }))
      .filter(p => p.amount > 0);
    const salaryMonth = salaryRows.reduce((s, p) => s + p.amount, 0);
    const fixedMonth = fixed.reduce((s, f) => s + num(f.amount), 0);
    const salary = salaryMonth * share;
    const fixedCost = fixedMonth * share;

    const list = Object.values(rows).filter(r => r.revenue || r.ads || r.com);
    const sumBy = (k: 'revenue' | 'cogs' | 'cogsEst' | 'ads' | 'com' | 'fee' | 'ship' | 'adj') => list.reduce((s, r) => s + r[k], 0);
    const revenue = sumBy('revenue') + wsRevenue;
    const cogs = sumBy('cogs') + wsCogs;
    const cogsEst = sumBy('cogsEst');
    const adsT = sumBy('ads');
    const com = sumBy('com');
    const fee = sumBy('fee');
    const ship = sumBy('ship');
    const adj = sumBy('adj');
    const settledCount = list.filter(r => r.settled).length;
    const unsettledFile = list.filter(r => !r.settled && r.source === 'file').length;
    const gross = revenue - cogs - cogsEst;
    const selling = adsT + com + fee + ship + booking - adj;
    const profit = gross - selling - salary - fixedCost;
    return {
      isCur,
      elapsed,
      daysInMonth,
      list: list.sort((a, b) => b.revenue - a.revenue),
      unmapped: Object.values(unmapped).sort((a, b) => b.a - a.a),
      unmappedRevenue,
      noQty,
      staffNoItems,
      ratio,
      wsRevenue,
      wsCogs,
      wsCount: ws.length,
      booking,
      salaryRows,
      salaryMonth,
      fixedMonth,
      salary,
      fixedCost,
      revenue,
      cogs,
      cogsEst,
      ads: adsT,
      com,
      fee,
      ship,
      adj,
      settledCount,
      unsettledFile,
      gross,
      selling,
      profit,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaries, affiliate, ads, reports, wholesale, kols, personnel, fixed, feePct, skuMap, products, stores, month, settlements]);

  const pctOf = (v: number) => (pl.revenue > 0 ? `${((v / pl.revenue) * 100).toFixed(1)}%` : '–');

  /* ---------------- actions ---------------- */
  const saveFixed = async () => {
    setSaving(true);
    try {
      const items: Record<string, { name: string; amount: number }> = {};
      fixed.filter(f => f.name.trim() || f.amount).forEach(f => (items[f.id] = { name: f.name.trim(), amount: num(f.amount) }));
      await saveFixedCosts(month, { items, feePct: num(feePct) });
      setFixedSaved(true);
      setFixedFromPrev(false);
    } catch (e: any) {
      alert(e?.message || 'Lỗi');
    } finally {
      setSaving(false);
    }
  };
  const setItem = (id: string, patch: Partial<FixedItem>) => {
    setFixed(list => list.map(f => (f.id === id ? { ...f, ...patch } : f)));
    setFixedSaved(false);
  };
  const saveSt = async () => {
    if (!stDlg?.storeId) return;
    setSaving(true);
    try {
      const data: Settlement = {};
      SETTLEMENT_FIELDS.forEach(f => {
        const n = Math.abs(num(stDlg.data[f.key]));
        if (n) data[f.key] = n;
      });
      data.at = new Date().toISOString();
      data.by = localStorage.getItem('currentUser') || '';
      await saveSettlement(month, stDlg.storeId, data as any);
      setSettlements(x => ({ ...x, [stDlg.storeId]: data }));
      setStDlg(null);
    } catch (e: any) {
      alert(e?.message || 'Lỗi');
    } finally {
      setSaving(false);
    }
  };
  const removeSt = async (id: string) => {
    if (!confirm(T(`Xóa quyết toán tháng ${month.slice(5)}/${month.slice(0, 4)} của ${storeName(id)}?`, `删除 ${storeName(id)} ${month} 的结算？`))) return;
    await saveSettlement(month, id, null);
    setSettlements(x => {
      const y = { ...x };
      delete y[id];
      return y;
    });
  };

  const mapSku = async (sku: string, productId: string) => {
    setSkuMap(m => ({ ...m, [sku]: productId }));
    await saveSkuMap({ [sku]: productId || null }).catch(() => alert(T('Không lưu được', '保存失败')));
  };

  const exportExcel = () =>
    exportToExcel(
      [
        { [T('Khoản mục', '项目')]: T('Doanh thu thực', '实际销售额'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.revenue) },
        { [T('Khoản mục', '项目')]: T('Giá vốn hàng bán', '销售成本'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.cogs) },
        { [T('Khoản mục', '项目')]: T('Giá vốn ước tính (SKU chưa ghép)', '估算成本（未匹配SKU）'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.cogsEst) },
        { [T('Khoản mục', '项目')]: T('Lãi gộp', '毛利'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.gross) },
        { [T('Khoản mục', '项目')]: T('Chi phí quảng cáo', '广告费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.ads) },
        { [T('Khoản mục', '项目')]: T('Hoa hồng affiliate', '达人佣金'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.com) },
        { [T('Khoản mục', '项目')]: T('Phí sàn', '平台费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.fee) },
        { [T('Khoản mục', '项目')]: T('Phí vận chuyển người bán trả', '商家运费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.ship) },
        { [T('Khoản mục', '项目')]: T('Bồi thường / điều chỉnh của sàn', '平台赔付/调整'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.adj) },
        { [T('Khoản mục', '项目')]: T('Phí booking KOC', '达人坑位费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.booking) },
        { [T('Khoản mục', '项目')]: T('Lương nhân sự', '人员工资'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.salary) },
        ...fixed.map(f => ({ [T('Khoản mục', '项目')]: f.name, [T('Số tiền (₫)', '金额 (₫)')]: -Math.round((num(f.amount) * pl.elapsed) / pl.daysInMonth) })),
        { [T('Khoản mục', '项目')]: T('Lãi / lỗ', '利润/亏损'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.profit) },
      ],
      `lai-lo-${month}`
    );

  const months = useMemo(() => {
    const out: string[] = [];
    const d = new Date();
    for (let i = 0; i < 12; i++) {
      const x = new Date(d.getFullYear(), d.getMonth() - i, 1);
      out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`);
    }
    return out;
  }, []);

  const Card = 'bg-white border border-slate-200 rounded-lg p-5 md:p-6';
  const prorate = pl.isCur ? T(` (tạm tính ${pl.elapsed}/${pl.daysInMonth} ngày)`, `（按 ${pl.elapsed}/${pl.daysInMonth} 天折算）`) : '';
  const Line = ({ label, value, sub, minus, strong, onClick }: { label: string; value: number; sub?: string; minus?: boolean; strong?: boolean; onClick?: () => void }) => (
    <div className={`grid grid-cols-[1fr_auto_70px] items-baseline gap-3 py-2 ${strong ? 'border-t border-slate-200 font-semibold text-slate-900' : 'text-slate-700'}`}>
      <span>
        {onClick ? (
          <button onClick={onClick} className="text-left hover:text-[#1d6ae5]">
            {label} ▾
          </button>
        ) : (
          label
        )}
        {sub && <span className="block text-xs font-normal text-slate-400">{sub}</span>}
      </span>
      <span className={`text-right tabular-nums ${strong && value < 0 ? 'text-rose-700' : ''}`}>
        {minus && value ? '− ' : ''}
        {formatCurrency(Math.round(value))}
      </span>
      <span className="text-right text-xs tabular-nums text-slate-400">{pctOf(value)}</span>
    </div>
  );

  if (!isAdmin()) return <p className="text-sm text-slate-500">{T('Chỉ admin xem được trang này.', '仅管理员可查看此页。')}</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{T('Lãi lỗ', '损益')}</h1>
          <p className="text-sm text-slate-500">{T('Toàn công ty, theo tháng', '全公司 · 按月')}</p>
        </div>
        <div className="flex items-end gap-2">
          <label className="text-sm">
            <span className="block text-xs text-slate-500">{T('Tháng', '月份')}</span>
            <select value={month} onChange={e => setMonth(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 bg-white">
              {months.map(m => (
                <option key={m} value={m}>
                  {m.slice(5)}/{m.slice(0, 4)}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => exportExcel()} className="rounded-md px-3 py-2 text-sm border border-slate-300 bg-white hover:bg-slate-50">
            {T('Xuất Excel', '导出 Excel')}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải…', '加载中…')}</p>
      ) : (
        <>
          {/* Tiles */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className={`rounded-lg p-5 text-white ${pl.profit < 0 ? 'bg-rose-600' : 'bg-[#1d6ae5]'}`}>
              <p className="text-sm text-white/80">{pl.profit < 0 ? T('Lỗ', '亏损') : T('Lãi', '利润')}{pl.isCur ? T(' (đến hôm nay)', '（截至今天）') : ''}</p>
              <p className="text-3xl font-semibold tabular-nums mt-1">{sm(pl.profit)} ₫</p>
              <p className="text-xs text-white/80 mt-2">
                {T('Tỷ suất', '利润率')} {pctOf(pl.profit)}
              </p>
            </div>
            {[
              { vi: 'Doanh thu thực', zh: '实际销售额', v: pl.revenue },
              { vi: 'Lãi gộp', zh: '毛利', v: pl.gross },
              { vi: 'Tổng chi phí', zh: '总费用', v: pl.selling + pl.salary + pl.fixedCost },
            ].map(x => (
              <div key={x.vi} className="rounded-lg border border-slate-200 bg-white p-5">
                <p className="text-sm text-slate-600">{T(x.vi, x.zh)}</p>
                <p className="text-2xl font-semibold tabular-nums text-slate-900 mt-1">{sm(x.v)} ₫</p>
                <p className="text-xs text-slate-500 mt-1 tabular-nums">{x.vi === 'Doanh thu thực' ? formatCurrency(Math.round(x.v)) : `${pctOf(x.v)} ${T('doanh thu', '销售额')}`}</p>
              </div>
            ))}
          </div>
          {busy && <p className="text-sm text-[#1d6ae5]">{T('Đang tính lại số lượng bán theo SKU từ file đơn hàng…', '正在根据订单文件重新计算各SKU销量…')}</p>}

          <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
            {/* Statement */}
            <div className={`${Card} xl:col-span-3`}>
              <h2 className="font-semibold text-slate-900 mb-2">{T(`Báo cáo lãi lỗ tháng ${month.slice(5)}/${month.slice(0, 4)}`, `${month.slice(0, 4)}年${Number(month.slice(5))}月损益表`)}</h2>
              <div className="text-sm">
                <Line
                  label={T('Doanh thu thực', '实际销售额')}
                  value={pl.revenue}
                  sub={T(
                    `Sàn (sau hủy/hoàn) ${sm(pl.revenue - pl.wsRevenue)} ₫${pl.wsRevenue ? ` · Bán sỉ trước VAT ${sm(pl.wsRevenue)} ₫` : ''}`,
                    `平台（扣除取消/退款）${sm(pl.revenue - pl.wsRevenue)} ₫${pl.wsRevenue ? ` · 批发（不含税）${sm(pl.wsRevenue)} ₫` : ''}`
                  )}
                />
                <Line label={T('Giá vốn hàng bán', '销售成本')} value={pl.cogs} minus sub={T('Số lượng bán × giá vốn trong danh mục sản phẩm', '销量 × 商品目录成本价')} />
                {pl.cogsEst > 0 && (
                  <Line
                    label={T('Giá vốn ước tính (SKU chưa ghép)', '估算成本（未匹配SKU）')}
                    value={pl.cogsEst}
                    minus
                    sub={T(`${pl.unmapped.length} mã SKU chưa ghép sản phẩm, tạm tính theo tỷ lệ giá vốn ${(pl.ratio * 100).toFixed(1)}%`, `${pl.unmapped.length} 个SKU未匹配商品，按成本率 ${(pl.ratio * 100).toFixed(1)}% 估算`)}
                    onClick={() => setShowSku(v => !v)}
                  />
                )}
                <Line label={T('Lãi gộp', '毛利')} value={pl.gross} strong />
                <Line label={T('Chi phí quảng cáo', '广告费')} value={pl.ads} minus sub={T('File TikTok Ads; cửa hàng chưa có file lấy số nhân viên nhập ở báo cáo live', 'TikTok Ads 文件；无文件的店铺取直播报告录入数')} />
                <Line
                  label={T('Hoa hồng affiliate', '达人佣金')}
                  value={pl.com}
                  minus
                  sub={pl.settledCount ? T('Theo quyết toán sàn (gồm hoa hồng quảng cáo cửa hàng)', '按平台结算（含联盟店铺广告佣金）') : T('Hoa hồng dự kiến trong file affiliate', '联盟文件中的预计佣金')}
                />
                <Line
                  label={T('Phí sàn', '平台费')}
                  value={pl.fee}
                  minus
                  sub={
                    pl.settledCount
                      ? T(
                          `Theo quyết toán ${pl.settledCount} cửa hàng: giao dịch, hoa hồng TikTok, xử lý đơn, hoàn xu, voucher Xtra${pl.unsettledFile ? ` · ${pl.unsettledFile} cửa hàng chưa nhập quyết toán tính ${feePct || 0}%` : ''}`,
                          `按 ${pl.settledCount} 个店铺的结算：交易手续费、佣金、订单处理、返现、Xtra 券${pl.unsettledFile ? ` · ${pl.unsettledFile} 个店铺未录入结算，按 ${feePct || 0}%` : ''}`
                        )
                      : T(`${feePct || 0}% doanh thu sàn (chưa nhập quyết toán)`, `平台销售额的 ${feePct || 0}%（未录入结算）`)
                  }
                />
                {pl.ship > 0 && <Line label={T('Phí vận chuyển người bán trả', '商家运费')} value={pl.ship} minus />}
                {pl.adj !== 0 && <Line label={T('Bồi thường / điều chỉnh của sàn', '平台赔付/调整')} value={pl.adj} sub={T('Cộng vào lãi', '计入利润')} />}
                {pl.booking > 0 && <Line label={T('Phí booking KOC', '达人坑位费')} value={pl.booking} minus sub={T('Giá booking nhân viên BD nhập', 'BD 录入的坑位费')} />}
                <Line label={T('Lương nhân sự', '人员工资') + prorate} value={pl.salary} minus sub={T(`${pl.salaryRows.length} người · cả tháng ${sm(pl.salaryMonth)} ₫`, `${pl.salaryRows.length} 人 · 全月 ${sm(pl.salaryMonth)} ₫`)} onClick={() => setShowSalary(v => !v)} />
                {showSalary && (
                  <div className="ml-4 mb-2 text-xs text-slate-600 max-h-60 overflow-y-auto">
                    {Object.entries(
                      pl.salaryRows.reduce((g: Record<string, { n: number; a: number }>, p) => {
                        const x = (g[p.dept || '—'] ||= { n: 0, a: 0 });
                        x.n += 1;
                        x.a += p.amount;
                        return g;
                      }, {})
                    )
                      .sort((a, b) => b[1].a - a[1].a)
                      .map(([d, x]) => (
                        <div key={d} className="flex justify-between py-0.5">
                          <span>
                            {d} ({x.n})
                          </span>
                          <span className="tabular-nums">{formatCurrency(x.a)}</span>
                        </div>
                      ))}
                  </div>
                )}
                <Line label={T('Chi phí cố định', '固定费用') + prorate} value={pl.fixedCost} minus sub={T(`Cả tháng ${sm(pl.fixedMonth)} ₫`, `全月 ${sm(pl.fixedMonth)} ₫`)} />
                <Line label={pl.profit < 0 ? T('Lỗ', '亏损') : T('Lãi', '利润')} value={pl.profit} strong />
              </div>
              {(pl.noQty > 0 || pl.staffNoItems > 0) && (
                <div className="mt-3 text-xs text-[#b7791f] space-y-1">
                  {pl.noQty > 0 && <p>{T(`${sm(pl.noQty)} ₫ doanh thu chưa có số lượng theo SKU (đang tính lại), giá vốn phần này chưa có.`, `${sm(pl.noQty)} ₫ 销售额尚无SKU销量（正在重算），该部分成本暂缺。`)}</p>}
                  {pl.staffNoItems > 0 && <p>{T(`${pl.staffNoItems} phiên live (cửa hàng chưa có file đơn hàng) chưa nhập sản phẩm nên thiếu giá vốn.`, `${pl.staffNoItems} 场直播（无订单文件的店铺）未录入商品，成本缺失。`)}</p>}
                </div>
              )}
            </div>

            {/* Fixed costs */}
            <div className={`${Card} xl:col-span-2`}>
              <div className="flex items-center justify-between mb-2">
                <h2 className="font-semibold text-slate-900">{T('Chi phí cố định hàng tháng', '每月固定费用')}</h2>
                {fixedFromPrev && <span className="text-xs text-amber-600">{T('Đang lấy theo tháng trước', '沿用上月')}</span>}
              </div>
              <div className="space-y-2">
                {fixed.map(f => (
                  <div key={f.id} className="flex gap-2">
                    <input value={f.name} onChange={e => setItem(f.id, { name: e.target.value })} placeholder={T('Tên khoản (VD Thuê mặt bằng)', '项目名称（如房租）')} className="flex-1 min-w-0 border border-slate-300 rounded-md px-2 py-1.5 text-sm" />
                    <input
                      value={f.amount ? f.amount.toLocaleString('vi-VN') : ''}
                      onChange={e => setItem(f.id, { amount: Number(e.target.value.replace(/\D/g, '')) || 0 })}
                      inputMode="numeric"
                      placeholder="0"
                      className="w-36 border border-slate-300 rounded-md px-2 py-1.5 text-sm text-right tabular-nums"
                    />
                    <button
                      onClick={() => {
                        setFixed(list => list.filter(x => x.id !== f.id));
                        setFixedSaved(false);
                      }}
                      className="px-2 text-slate-400 hover:text-rose-600"
                      title={T('Bỏ dòng', '删除')}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  onClick={() => {
                    setFixed(list => [...list, { id: newId(), name: '', amount: 0 }]);
                    setFixedSaved(false);
                  }}
                  className="text-sm text-[#1d6ae5] hover:underline"
                >
                  + {T('Thêm khoản chi phí', '添加费用')}
                </button>
              </div>
              <label className="flex items-center justify-between gap-3 mt-4 pt-4 border-t border-slate-100 text-sm">
                <span className="text-slate-600">{T('Phí sàn (% doanh thu sàn)', '平台费（占平台销售额 %）')}</span>
                <input
                  value={feePct || ''}
                  onChange={e => {
                    setFeePct(Number(e.target.value.replace(',', '.').replace(/[^\d.]/g, '')) || 0);
                    setFixedSaved(false);
                  }}
                  inputMode="decimal"
                  placeholder="0"
                  className="w-24 border border-slate-300 rounded-md px-2 py-1.5 text-right tabular-nums"
                />
              </label>
              <div className="flex items-center justify-between mt-4">
                <span className="text-sm text-slate-600">
                  {T('Tổng cố định', '固定费用合计')}: <b className="tabular-nums">{formatCurrency(pl.fixedMonth)}</b>
                </span>
                <button onClick={saveFixed} disabled={saving || fixedSaved} className="px-4 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50">
                  {saving ? T('Đang lưu…', '保存中…') : fixedSaved ? T('Đã lưu', '已保存') : T(`Lưu cho tháng ${month.slice(5)}`, `保存 ${Number(month.slice(5))} 月`)}
                </button>
              </div>
            </div>
          </div>

          {/* Platform settlement */}
          <div className={Card}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="font-semibold text-slate-900">{T('Quyết toán sàn (结算金额)', '平台结算（结算金额）')}</h2>
                <p className="text-sm text-slate-500">{T('Số tiền TikTok Shop thực trả theo từng cửa hàng: dùng thay cho phí sàn % và hoa hồng ước tính.', 'TikTok Shop 按店铺实际结算金额，替代平台费比例与预计佣金。')}</p>
              </div>
              <button onClick={() => setStDlg({ storeId: '', data: {}, paste: '' })} className="rounded-md px-3 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
                {T('Nhập quyết toán', '录入结算')}
              </button>
            </div>
            {Object.keys(settlements).length === 0 ? (
              <p className="text-sm text-slate-500">{T('Chưa nhập quyết toán tháng này.', '本月尚未录入结算。')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-500 border-b">
                      <th className="py-2 px-2">{T('Cửa hàng', '店铺')}</th>
                      <th className="py-2 px-2 text-right">{T('Tổng giao dịch', '总成交额')}</th>
                      <th className="py-2 px-2 text-right">{T('Phí sàn', '平台费')}</th>
                      <th className="py-2 px-2 text-right">{T('Vận chuyển', '运费')}</th>
                      <th className="py-2 px-2 text-right">{T('Hoa hồng affiliate', '联盟佣金')}</th>
                      <th className="py-2 px-2 text-right">{T('Điều chỉnh', '调整')}</th>
                      <th className="py-2 px-2 text-right">{T('Thực nhận', '结算金额')}</th>
                      <th className="py-2 px-2 text-right">{T('Phí / doanh thu', '费用占比')}</th>
                      <th className="py-2 px-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(settlements).map(([id, st]) => {
                      const x = settlementTotals(st);
                      return (
                        <tr key={id} className="border-b border-slate-100">
                          <td className="py-2 px-2 font-medium text-slate-800">{storeName(id)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.revenue)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.fee)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.ship)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.aff)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.adj)}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-medium">{formatCurrency(x.total)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{x.revenue ? `${((x.costs / x.revenue) * 100).toFixed(1)}%` : '–'}</td>
                          <td className="py-2 px-2 text-right whitespace-nowrap">
                            <button onClick={() => setStDlg({ storeId: id, data: { ...st }, paste: '' })} className="text-xs text-[#1d6ae5] hover:underline mr-3">
                              {T('Sửa', '编辑')}
                            </button>
                            <button onClick={() => removeSt(id)} className="text-xs text-rose-600 hover:underline">
                              {T('Xóa', '删除')}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Unmapped SKUs */}
          {showSku && pl.unmapped.length > 0 && (
            <div className={Card}>
              <h2 className="font-semibold text-slate-900">{T('Ghép mã SKU với sản phẩm để lấy giá vốn', '将SKU匹配商品以获取成本')}</h2>
              <p className="text-sm text-slate-500 mb-3">{T('Chọn sản phẩm trong danh mục cho từng mã. Lưu ngay, dùng chung với trang Đối soát KOC.', '为每个SKU选择目录商品，即时保存，与达人对账共用。')}</p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-500 border-b">
                      <th className="py-2 px-2">SKU</th>
                      <th className="py-2 px-2">{T('Tên trên sàn', '平台商品名')}</th>
                      <th className="py-2 px-2 text-right">{T('SL bán', '销量')}</th>
                      <th className="py-2 px-2 text-right">{T('Doanh thu', '销售额')}</th>
                      <th className="py-2 px-2">{T('Sản phẩm (giá vốn)', '商品（成本）')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pl.unmapped.slice(0, 60).map(u => (
                      <tr key={u.sku} className="border-b border-slate-100">
                        <td className="py-1.5 px-2 font-mono text-xs">{u.sku || '—'}</td>
                        <td className="py-1.5 px-2 max-w-[340px] truncate" title={skuTitles[u.sku]}>
                          {skuTitles[u.sku] || '–'}
                        </td>
                        <td className="py-1.5 px-2 text-right tabular-nums">{u.q.toLocaleString('vi-VN')}</td>
                        <td className="py-1.5 px-2 text-right tabular-nums">{formatCurrency(u.a)}</td>
                        <td className="py-1.5 px-2">
                          <select value={skuMap[u.sku] || ''} onChange={e => mapSku(u.sku, e.target.value)} disabled={!u.sku} className="border border-slate-300 rounded-md px-2 py-1 bg-white max-w-[260px]">
                            <option value="">—</option>
                            {products.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({formatCurrency(num(p.costPrice))})
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* By store */}
          <div className={Card}>
            <h2 className="font-semibold text-slate-900 mb-3">{T('Theo cửa hàng (trước lương và chi phí cố định)', '按店铺（未扣工资及固定费用）')}</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500 border-b">
                    <th className="py-2 px-2">{T('Cửa hàng', '店铺')}</th>
                    <th className="py-2 px-2 text-right">{T('Doanh thu thực', '实际销售额')}</th>
                    <th className="py-2 px-2 text-right">{T('Giá vốn', '成本')}</th>
                    <th className="py-2 px-2 text-right">{T('Quảng cáo', '广告费')}</th>
                    <th className="py-2 px-2 text-right">{T('Phí sàn, hoa hồng, vận chuyển', '平台费、佣金、运费')}</th>
                    <th className="py-2 px-2 text-right">{T('Lãi cửa hàng', '店铺利润')}</th>
                    <th className="py-2 px-2 text-right">%</th>
                  </tr>
                </thead>
                <tbody>
                  {pl.list.map(r => {
                    const p = r.revenue - r.cogs - r.cogsEst - r.ads - r.com - r.fee - r.ship + r.adj;
                    return (
                      <tr key={r.id} className="border-b border-slate-100">
                        <td className="py-2 px-2">
                          <span className="font-medium text-slate-800">{r.name}</span>
                          {r.settled ? (
                            <span className="ml-2 text-xs text-emerald-700">{T('theo quyết toán', '按结算')}</span>
                          ) : (
                            r.source === 'staff' && <span className="ml-2 text-xs text-slate-400">{T('theo báo cáo live', '按直播报告')}</span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.revenue))}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.cogs + r.cogsEst))}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.ads))}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.com + r.fee + r.ship - r.adj))}</td>
                        <td className={`py-2 px-2 text-right tabular-nums font-medium ${p < 0 ? 'text-rose-700' : 'text-slate-900'}`}>{formatCurrency(Math.round(p))}</td>
                        <td className="py-2 px-2 text-right tabular-nums text-slate-500">{r.revenue > 0 ? `${((p / r.revenue) * 100).toFixed(1)}%` : '–'}</td>
                      </tr>
                    );
                  })}
                  {pl.wsCount > 0 && (
                    <tr className="border-b border-slate-100">
                      <td className="py-2 px-2 font-medium text-slate-800">{T('Bán sỉ', '批发')}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(pl.wsRevenue))}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(pl.wsCogs))}</td>
                      <td className="py-2 px-2 text-right">–</td>
                      <td className="py-2 px-2 text-right">–</td>
                      <td className="py-2 px-2 text-right tabular-nums font-medium">{formatCurrency(Math.round(pl.wsRevenue - pl.wsCogs))}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{pl.wsRevenue > 0 ? `${(((pl.wsRevenue - pl.wsCogs) / pl.wsRevenue) * 100).toFixed(1)}%` : '–'}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
      {stDlg && (() => {
        const x = settlementTotals(stDlg.data);
        const setV = (k: SettlementKey, val: string) => setStDlg(d => (d ? { ...d, data: { ...d.data, [k]: Number(val.replace(/\D/g, '')) || 0 } } : d));
        return (
          <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center p-4" onClick={() => !saving && setStDlg(null)}>
            <div className="bg-white rounded-lg w-full max-w-2xl p-6 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-semibold text-slate-900">{T(`Quyết toán sàn tháng ${month.slice(5)}/${month.slice(0, 4)}`, `${month.slice(0, 4)}年${Number(month.slice(5))}月平台结算`)}</h3>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Cửa hàng', '店铺')} *</span>
                <select value={stDlg.storeId} onChange={e => setStDlg(d => (d ? { ...d, storeId: e.target.value } : d))} className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
                  <option value="">—</option>
                  {stores.map(st => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Dán số liệu: trên Seller Center → Tài chính, bôi đen khối 结算金额, Ctrl+C rồi dán vào đây', '粘贴数据：在卖家中心 → 财务，选中“结算金额”区域，Ctrl+C 后粘贴到此处')}</span>
                <textarea
                  value={stDlg.paste}
                  onChange={e => {
                    const text = e.target.value;
                    const parsed = parseSettlementText(text);
                    setStDlg(d => (d ? { ...d, paste: text, data: { ...d.data, ...parsed } } : d));
                  }}
                  rows={3}
                  className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2">
                {SETTLEMENT_FIELDS.map(f => (
                  <label key={f.key} className="flex items-center justify-between gap-2 text-sm">
                    <span className={`min-w-0 ${f.group === 'total' ? 'font-semibold text-slate-900' : 'text-slate-600'}`}>
                      {f.group === 'adj' ? '+ ' : f.group === 'rev' || f.group === 'total' ? '' : '− '}
                      {lang === 'zh' ? f.zh : f.vi}
                      <span className="block text-[11px] text-slate-400">{lang === 'zh' ? f.vi : f.zh}</span>
                    </span>
                    <input
                      value={stDlg.data[f.key] ? Number(stDlg.data[f.key]).toLocaleString('vi-VN') : ''}
                      onChange={e => setV(f.key, e.target.value)}
                      inputMode="numeric"
                      placeholder="0"
                      className="w-40 shrink-0 border border-slate-300 rounded-md px-2 py-1.5 text-right tabular-nums"
                    />
                  </label>
                ))}
              </div>
              <div className="rounded-md bg-slate-50 px-4 py-3 text-sm space-y-1">
                <div className="flex justify-between">
                  <span>{T('Tổng giao dịch (总成交额)', '总成交额')}</span>
                  <b className="tabular-nums">{formatCurrency(x.revenue)}</b>
                </div>
                <div className="flex justify-between">
                  <span>{T('Tổng phí (总费用)', '总费用')}</span>
                  <b className="tabular-nums">− {formatCurrency(x.costs)}</b>
                </div>
                <div className="flex justify-between">
                  <span>{T('Điều chỉnh (调整)', '调整')}</span>
                  <b className="tabular-nums">{formatCurrency(x.adj)}</b>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1">
                  <span>{T('Thực nhận tính ra', '计算结算金额')}</span>
                  <b className="tabular-nums">{formatCurrency(x.computed)}</b>
                </div>
                {!!stDlg.data.total && (
                  <p className={x.diff === 0 ? 'text-emerald-700' : 'text-rose-600'}>
                    {x.diff === 0 ? T('Khớp với số tiền quyết toán trên sàn.', '与平台结算金额一致。') : T(`Lệch ${formatCurrency(x.diff)} so với số quyết toán trên sàn, kiểm tra lại các ô.`, `与平台结算金额相差 ${formatCurrency(x.diff)}，请核对。`)}
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setStDlg(null)} disabled={saving} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
                  {T('Hủy', '取消')}
                </button>
                <button onClick={saveSt} disabled={saving || !stDlg.storeId || !x.revenue} className="px-5 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50">
                  {saving ? T('Đang lưu…', '保存中…') : T('Lưu', '保存')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
