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
  fetchShopSummary,
  fetchSkuMap,
  fetchSkuPack,
  fetchSkuSeller,
  fetchStores,
  fetchWholesale,
} from '../services/dataService';
import { KolCollab, LiveReport, Personnel, Product, Store, WholesaleOrder } from '../types';
import { affRecords, useMonthStoreData } from './monthData';
import { computeDuplicates, reportDay } from '../pages/BDKol';
import { mergeSettlement, SettlementRecord, settlementParts, settlementTotals } from './settlement';
import { guessPack } from './skuPack';
import { isCombo, makeCostOf } from './productFamily';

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
  const [skuPack, setSkuPack] = useState<Record<string, number>>({});
  const [skuSeller, setSkuSeller] = useState<Record<string, string>>({});
  const [refSum, setRefSum] = useState<{ month: string; sum: Record<string, any> } | null>(null);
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
  const [settlements, setSettlements] = useState<Record<string, SettlementRecord>>({});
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
      fetchSkuPack().catch(() => ({})),
      fetchSkuSeller().catch(() => ({})),
    ]).then(([st, p, m, t, r, w, k, ps, pk, sl]) => {
      setSkuPack((pk as any) || {});
      setSkuSeller((sl as any) || {});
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
    // Latest earlier month with order files: its cost ratio is used for revenue that has no SKU quantities
    (async () => {
      let m = month;
      for (let i = 0; i < 3; i++) {
        m = prevMonth(m);
        const d = await fetchShopSummary(m).catch(() => ({}));
        if (stop) return;
        if (Object.values(d || {}).some((x: any) => x?.sq?.length)) return setRefSum({ month: m, sum: d });
      }
      setRefSum(null);
    })();
    return () => {
      stop = true;
    };
  }, [month, enabled]);

  const storeName = (id: string) => stores.find(s => s.id === id)?.name || id;
  // Catalog cost; combos / duplicated entries without a cost take it from the single product of the same family
  const costInfo = useMemo(() => makeCostOf(products), [products]);
  const costOf = (productId?: string) => costInfo(productId).cost;

  /* ---------------- figures ---------------- */
  const pl = useMemo(() => {
    const [y, mo] = month.split('-').map(Number);
    const daysInMonth = new Date(y, mo, 0).getDate();
    const today = new Date();
    const isCur = month === ymNow();
    const elapsed = isCur ? today.getDate() : daysInMonth;
    const share = elapsed / daysInMonth; // salary and fixed costs counted up to today in the running month

    const fileStores = Object.keys(summaries).filter(id => summaries[id] && num(summaries[id].net) !== 0);
    const rows: Record<string, { id: string; name: string; revenue: number; cogs: number; cogsEst: number; ads: number; com: number; fee: number; ship: number; adj: number; settled: boolean; partial?: boolean; source: 'file' | 'staff' }> = {};
    const row = (id: string, source: 'file' | 'staff') => (rows[id] ||= { id, name: storeName(id), revenue: 0, cogs: 0, cogsEst: 0, ads: 0, com: 0, fee: 0, ship: 0, adj: 0, settled: false, source });

    // 1. Stores with an order file: net revenue; cost of goods = quantity of each SKU × units per SKU × catalog cost
    type SkuRow = { sku: string; title: string; pid: string; name: string; cost: number; costDerived?: boolean; pack: number; how: 'saved' | 'title' | 'default'; q: number; a: number; stores: Set<string> };
    const skus: Record<string, SkuRow> = {};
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
        if (!q && !a) return;
        const x = (skus[sku] ||= { sku, title: skuTitles[sku] || '', pid: skuMap[sku] || '', name: '', cost: 0, pack: 1, how: 'default', q: 0, a: 0, stores: new Set() });
        x.q += q;
        x.a += a;
        x.stores.add(id);
      });
    });
    const perStoreSku: Record<string, Record<string, { q: number; a: number }>> = {};
    fileStores.forEach(id => (summaries[id].sq || []).forEach(([sku, q, a]) => ((perStoreSku[id] ||= {})[sku] = { q, a })));
    let mappedRevenue = 0;
    let mappedCost = 0;
    let unmappedRevenue = 0;
    Object.values(skus).forEach(x => {
      const p = products.find(pp => pp.id === x.pid);
      x.name = p?.name || '';
      x.cost = costOf(x.pid);
      x.costDerived = costInfo(x.pid).derived;
      if (skuPack[x.sku]) {
        x.pack = num(skuPack[x.sku]);
        x.how = 'saved';
      } else if (p && isCombo(p)) {
        // The catalog item is the combo itself: its cost already covers every unit
        x.pack = 1;
        x.how = 'title';
      } else {
        const g = guessPack(x.title, p?.name);
        x.pack = g.pack;
        x.how = g.how;
      }
      const unit = x.pack * x.cost;
      if (unit > 0) {
        mappedRevenue += x.a;
        mappedCost += x.q * unit;
        Object.entries(perStoreSku).forEach(([id, m]) => m[x.sku] && (rows[id].cogs += m[x.sku].q * unit));
      } else unmappedRevenue += x.a;
    });
    // Cost ratio for revenue without SKU detail: this month's SKUs that have a cost; if none, the latest earlier month with order files
    const unitOf = (sku: string) => {
      const p = products.find(pp => pp.id === skuMap[sku]);
      const pack = num(skuPack[sku]) || (p && isCombo(p) ? 1 : guessPack(skuTitles[sku], p?.name).pack);
      return pack * costOf(p?.id);
    };
    let refRatio = 0;
    if (refSum) {
      let ra = 0;
      let rc = 0;
      Object.values(refSum.sum).forEach((x: any) =>
        (x?.sq || []).forEach(([sku, q, a]: [string, number, number]) => {
          const u = unitOf(sku);
          if (u > 0) {
            ra += a;
            rc += q * u;
          }
        })
      );
      refRatio = ra > 0 ? rc / ra : 0;
    }
    const ownRatio = mappedRevenue > 0 ? mappedCost / mappedRevenue : 0;
    const ratioFrom = ownRatio > 0 ? month : refRatio > 0 ? refSum!.month : '';
    const ratio = ownRatio || refRatio;
    Object.values(skus).forEach(x => {
      if (x.pack * x.cost > 0) return;
      Object.entries(perStoreSku).forEach(([id, m]) => m[x.sku] && (rows[id].cogsEst += m[x.sku].a * ratio));
    });
    const unmapped = Object.values(skus).filter(x => !(x.pack * x.cost > 0));

    // 2. Stores without an order file: live reports of the month (sessions without products entered: same cost ratio, as an estimate)
    const monthReports = reports.filter(r => (r.date || '').slice(0, 7) === month);
    let staffNoItems = 0;
    monthReports.forEach(r => {
      if (!r.channelId || fileStores.includes(r.channelId)) return;
      const x = row(r.channelId, 'staff');
      x.revenue += num(r.gmv);
      const items = r.items || [];
      if (items.length) x.cogs += items.reduce((s, it) => s + num(it.quantity) * num(it.unitCost), 0);
      else if (num(r.gmv) > 0) {
        staffNoItems += 1;
        x.cogsEst += num(r.gmv) * ratio;
      }
    });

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
    // Order-file stores whose totals have no SKU quantities yet: estimate
    fileStores.forEach(id => !summaries[id].sq && (rows[id].cogsEst += rows[id].revenue * ratio));
    let settledNoFile = 0;
    // Settlement entered for a store: its revenue, platform fees, shipping, affiliate commission and adjustments come from it
    Object.entries(settlements).forEach(([id, st]) => {
      const x = settlementTotals(mergeSettlement(st, month));
      if (!x.revenue && !x.costs) return;
      const r = row(id, rows[id]?.source || 'file');
      // Settled only part of the days the order file covers (e.g. weekly settlements so far):
      // keep the order-file revenue and apply the settled fee rates to it
      const days = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 864e5) + 1;
      const covered = settlementParts(st, month).reduce((d, p) => d + days(p.from < `${month}-01` ? `${month}-01` : p.from, p.to), 0);
      const sum = summaries[id];
      if (fileStores.includes(id) && sum?.from && sum?.to && x.revenue > 0 && covered < days(sum.from, sum.to)) {
        const k = r.revenue / x.revenue;
        r.fee = x.fee * k;
        r.ship = x.ship * k;
        r.com = x.aff * k;
        r.adj = x.adj * k;
        r.settled = true;
        r.partial = true;
        return;
      }
      // No order file this month for this store: cost of goods estimated on the settled revenue
      if (!fileStores.includes(id)) {
        r.cogs = 0;
        r.cogsEst = x.revenue * ratio;
        settledNoFile += 1;
      }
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
      unmapped: unmapped.sort((a, b) => b.a - a.a),
      skuRows: Object.values(skus).sort((a, b) => b.a - a.a),
      unmappedRevenue,
      noQty,
      ratioFrom,
      settledNoFile,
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
  }, [summaries, affiliate, ads, reports, wholesale, kols, personnel, fixed, feePct, skuMap, skuPack, skuTitles, products, stores, month, settlements, refSum]);

  return {
    pl,
    loading,
    busy,
    stores,
    products,
    skuMap,
    setSkuMap,
    skuPack,
    setSkuPack,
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
    costOf,
    skuSeller,
  };
};
