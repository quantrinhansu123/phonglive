import { useEffect, useMemo, useState } from 'react';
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
} from '../services/dataService';
import { KolCollab, LiveReport, Personnel, Product, Store, WholesaleOrder } from '../types';
import { affRecords, useMonthStoreData } from './monthData';
import { computeDuplicates, reportDay } from '../pages/BDKol';
import { Settlement, settlementTotals } from './settlement';

/*
 * Lãi lỗ tháng (toàn công ty), dùng chung cho trang Lãi lỗ và Dashboard:
 *   Doanh thu thực = quyết toán sàn (nếu đã nhập) / file đơn hàng sau hủy-hoàn (Tổng kết tháng) / báo cáo live (cửa hàng chưa có file) + bán sỉ trước VAT
 *   − Giá vốn      = số lượng bán theo SKU (file đơn hàng) × giá vốn danh mục; live: sản phẩm nhân viên nhập; sỉ: giá vốn lúc nhập
 *   − Quảng cáo (file TikTok Ads, không có file thì số nhân viên nhập) − hoa hồng affiliate − phí sàn − vận chuyển − booking KOC + bồi thường
 *   − Lương (Nhân sự) − Chi phí cố định (nhập theo tháng)
 */

export const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const num = (v: unknown) => Number(v) || 0;

export type FixedItem = { id: string; name: string; amount: number };

export const useProfitLoss = (month: string, enabled = true) => {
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
  const [loading, setLoading] = useState(true);
  const [settlements, setSettlements] = useState<Record<string, Settlement>>({});
  const { summaries, affiliate, busy } = useMonthStoreData(month, enabled);

  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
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
  }, [month, enabled]);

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

  return {
    pl,
    loading,
    busy,
    stores,
    products,
    skuMap,
    setSkuMap,
    skuTitles,
    settlements,
    setSettlements,
    fixed,
    setFixed,
    feePct,
    setFeePct,
    fixedSaved,
    setFixedSaved,
    fixedFromPrev,
    setFixedFromPrev,
    storeName,
  };
};
