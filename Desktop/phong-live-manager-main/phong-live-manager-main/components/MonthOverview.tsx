import React, { useEffect, useMemo, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { fetchAdCosts, fetchAffiliateVideos, fetchProducts, fetchShopAccounts, fetchShopOrders, fetchShopSummary, fetchShopProducts, fetchShopUploads, fetchSkuMap, fetchWholesale, saveShopSummary } from '../services/dataService';
import { attributeKoc } from '../utils/kocAttribution';
import { KolCollab, LiveReport, Personnel, Product, VideoMetric, WholesaleOrder } from '../types';
import { computeDuplicates, reportDay } from '../pages/BDKol';
import { formatCurrency, matchNames } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import type { AffiliateVideo, ShopOrderLine } from '../utils/shopImport';
import { isCurrent, summarizeLines } from '../utils/shopSummary';
import { storeRevenue } from '../utils/monthData';

/*
 * Dashboard in three parts for one month:
 *   1. Total revenue = Live + Affiliate (KOC) + Video
 *   2. Share of each source (chart)
 *   3. Staff of the month: revenue, KPI, reached or not
 * Sources: live reports (Quản lý Live), affiliate file (Tổng kết tháng) or Team BD entries,
 * video sales (Quản lý Video), KPI from Nhân sự.
 */

const num = (v: unknown) => Number(v) || 0;
const affRecordsSum = (recs: Record<string, AffiliateVideo> | undefined, add: (g: number) => void) => {
  const all = Object.values(recs || {});
  const useCreators = all.some(v => v.kind === 'creator');
  all.filter(v => (useCreators ? v.kind === 'creator' : v.kind !== 'creator')).forEach(v => add(Number(v.gmv) || 0));
};
const handle = (s?: string) => (s || '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, '');
const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const COLORS = { live: '#1d6ae5', aff: '#f59e0b', video: '#10b981', card: '#8b5cf6', si: '#e11d48' };

interface Props {
  month: string;
  reports: LiveReport[];
  kols: KolCollab[];
  videos: VideoMetric[];
  personnel: Personnel[];
  selectedStore: string;
  showCompany: boolean; // admin: whole company; others only see their own live sessions
  onMonthChange?: (m: string) => void;
}

type Source = { live: number; aff: number; video: number };

export const MonthOverview: React.FC<Props> = ({ month, reports, kols, videos, personnel, selectedStore, showCompany, onMonthChange }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };
  const monthName = (m: string) => (lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `tháng ${m.slice(5, 7)}/${m.slice(0, 4)}`);

  const [aff, setAff] = useState<Record<string, Record<string, Record<string, AffiliateVideo>>>>({});
  const [shop, setShop] = useState<Record<string, Record<string, any>>>({});
  const [showAll, setShowAll] = useState(false);

  const [uploads, setUploads] = useState<any[] | null>(null);
  const [wholesale, setWholesale] = useState<WholesaleOrder[]>([]);
  const [attCfg, setAttCfg] = useState<{ products: Product[]; skuMap: Record<string, string>; accounts: Record<string, string[]>; titles: Record<string, string> }>({ products: [], skuMap: {}, accounts: {}, titles: {} });
  useEffect(() => {
    if (!showCompany) return;
    fetchWholesale().then(setWholesale).catch(() => setWholesale([]));
    Promise.all([fetchProducts().catch(() => []), fetchSkuMap().catch(() => ({})), fetchShopAccounts().catch(() => ({})), fetchShopProducts().catch(() => ({}))]).then(([products, skuMap, accounts, titles]) =>
      setAttCfg({ products, skuMap, accounts, titles: titles || {} })
    );
  }, [showCompany]);
  const [busy, setBusy] = useState('');
  const [adCosts, setAdCosts] = useState<Record<string, any>>({});
  useEffect(() => {
    if (!showCompany) return;
    fetchAdCosts(month).then(d => setAdCosts(d || {})).catch(() => setAdCosts({}));
  }, [showCompany, month]);
  useEffect(() => {
    if (showCompany) fetchShopUploads().then(setUploads).catch(() => setUploads([]));
  }, [showCompany]);

  useEffect(() => {
    if (!showCompany || uploads === null) return;
    let stop = false;
    [month, prevMonth(month)].forEach(m => {
      if (aff[m] === undefined) fetchAffiliateVideos(m).then(d => setAff(x => ({ ...x, [m]: d as any }))).catch(() => setAff(x => ({ ...x, [m]: {} })));
    });
    (async () => {
      for (const m of [month, prevMonth(month)]) {
        if (stop) return;
        let sum: Record<string, any> = shop[m] || (await fetchShopSummary(m).catch(() => ({})));
        if (stop) return;
        setShop(x => ({ ...x, [m]: sum }));
        // Order files uploaded for this month whose totals are not built yet (older uploads): build them once.
        const need = new Set<string>();
        uploads.forEach(u => {
          if (u.kind !== 'orders' || !u.storeId) return;
          if ((u.from || '').slice(0, 7) === m || (u.to || '').slice(0, 7) === m) need.add(u.storeId);
        });
        for (const sid of need) {
          if (stop) return;
          if (isCurrent(sum[sid])) continue;
          setBusy(T('Đang tổng hợp file đơn hàng (chỉ lần đầu)…', '正在汇总订单文件（仅首次）…'));
          try {
            const o = await fetchShopOrders(m, sid);
            const list = Object.values(o[sid] || {}) as ShopOrderLine[];
            if (!list.length) continue;
            const one = summarizeLines(list);
            saveShopSummary(m, sid, one).catch(() => {});
            sum = { ...sum, [sid]: one };
            if (!stop) setShop(x => ({ ...x, [m]: sum }));
          } catch {
            /* skip this store */
          }
        }
      }
      if (!stop) setBusy('');
    })();
    return () => {
      stop = true;
    };
  }, [month, showCompany, uploads]);

  const storeOk = (id?: string) => selectedStore === 'all' || id === selectedStore;

  // Who brought each KOC (first counted Team BD entry; same store preferred)
  const owners = useMemo(() => {
    const dup = computeDuplicates(kols);
    const byHS = new Map<string, string>();
    const byH = new Map<string, string>();
    kols
      .filter(k => k.id && dup.get(k.id)?.level !== 'red' && handle(k.creatorId))
      .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
      .forEach(k => {
        const h = handle(k.creatorId);
        if (k.storeId && !byHS.has(`${h}|${k.storeId}`)) byHS.set(`${h}|${k.storeId}`, k.staffName);
        if (!byH.has(h)) byH.set(h, k.staffName);
      });
    return { byHS, byH, dup };
  }, [kols]);

  // maxDay: for the running month, last month is compared on the same number of days.
  const compute = (m: string, maxDay = 31, skip: Set<string> = new Set()) => {
    const storeOk = (id?: string) => (selectedStore === 'all' || id === selectedStore) && !(id && skip.has(id));
    const inM = (d?: string) => (d || '').slice(0, 7) === m && Number((d || '').slice(8, 10) || 1) <= maxDay;
    const people: Record<string, { live: number; aff: number; video: number; sessions: number; kocs: Set<string>; clips: number }> = {};
    const add = (name: string) => (people[name || '—'] ||= { live: 0, aff: 0, video: 0, sessions: 0, kocs: new Set(), clips: 0 });
    const src: Source = { live: 0, aff: 0, video: 0 };

    reports.forEach(r => {
      if (!inM(r.date) || !storeOk(r.channelId)) return;
      src.live += num(r.gmv);
      const p = add(r.hostName);
      p.live += num(r.gmv);
      p.sessions += 1;
    });
    videos.forEach(v => {
      if (!inM(v.uploadDate) || !storeOk(v.storeId)) return;
      src.video += num(v.sales);
      const p = add(v.personInCharge);
      p.video += num(v.sales);
      p.clips += 1;
    });
    // KOC revenue per BD person: stores whose order file has per-order creator + SKU detail are split
    // order by order (same as "Đối soát doanh thu KOC"); otherwise the affiliate file, otherwise what BD entered.
    const detailed = Object.keys(shop[m] || {}).filter(sid => storeOk(sid) && (shop[m] as any)[sid]?.cs);
    if (detailed.length) {
      const red = new Set(kols.filter(k => k.id && owners.dup.get(k.id)?.level === 'red').map(k => k.id!));
      const at = attributeKoc(shop[m] as any, detailed, kols, red, attCfg.products, attCfg.skuMap, attCfg.accounts, attCfg.titles);
      Object.values(at.staff).forEach(r => {
        const p = add(r.staff);
        p.aff += r.net;
        r.kocs.forEach(h => p.kocs.add(h));
      });
    }
    const withFile = new Set<string>(detailed);
    Object.entries(aff[m] || {}).forEach(([sid, recs]) => {
      if (!storeOk(sid)) return;
      if (detailed.includes(sid)) {
        // KOC total for the store still comes from the affiliate file; people are counted above
        affRecordsSum(recs, g => (src.aff += g));
        return;
      }
      const all = Object.values(recs || {});
      if (!all.length) return;
      withFile.add(sid);
      const useCreators = all.some(v => v.kind === 'creator');
      all
        .filter(v => (useCreators ? v.kind === 'creator' : v.kind !== 'creator'))
        .forEach(v => {
          const g = num(v.gmv);
          if (!g) return;
          src.aff += g;
          const h = handle(v.cr);
          const owner = owners.byHS.get(`${h}|${sid}`) || owners.byH.get(h);
          if (owner) {
            const p = add(owner);
            p.aff += g;
            p.kocs.add(h);
          }
        });
    });
    kols.forEach(k => {
      if (!k.id || owners.dup.get(k.id)?.level === 'red' || !storeOk(k.storeId)) return;
      if (k.storeId && withFile.has(k.storeId)) return;
      if (!inM(reportDay(k)) || !num(k.gmv)) return;
      src.aff += num(k.gmv);
      const p = add(k.staffName);
      p.aff += num(k.gmv);
      p.kocs.add(handle(k.creatorId));
    });
    return { src, people, withFile: withFile.size };
  };

  const cur = useMemo(() => compute(month), [month, reports, kols, videos, aff, owners, selectedStore, shop, attCfg]);
  const nowYm = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();
  const prev = useMemo(
    () => compute(prevMonth(month), month === nowYm ? new Date().getDate() : 31),
    [month, reports, kols, videos, aff, owners, selectedStore]
  );

  /* Revenue by source.
   * When the store order files of the month are uploaded, they are the total (every order of the shop):
   *   Affiliate = KOC revenue in the affiliate file; Live, Video and Product card = the shop's own part of
   *   each channel (channel total minus what KOCs sold through that channel).
   * Without order files the total is what staff reported: live sessions + affiliate + videos. */
  const fromFiles = (m: string) => {
    const sums = shop[m] || {};
    const ids = Object.keys(sums).filter(sid => storeOk(sid) && sums[sid]);
    if (!ids.length) return null;
    const t = { gross: 0, net: 0, cancel: 0, refund: 0, orders: 0, aff: 0, own: { live: 0, video: 0, card: 0 } };
    ids.forEach(sid => {
      const r = storeRevenue(sums[sid], aff[m]?.[sid]);
      t.gross += r.gross;
      t.net += r.net;
      t.cancel += r.cancel;
      t.refund += r.refund;
      t.orders += r.orders;
      t.aff += r.aff;
      t.own.live += r.live;
      t.own.video += r.video;
      t.own.card += r.card;
    });
    return { ...t, stores: ids.length };
  };
  const fileCur = useMemo(() => fromFiles(month), [shop, aff, month, selectedStore]);
  const filePrev = useMemo(() => fromFiles(prevMonth(month)), [shop, aff, month, selectedStore]);
  const mode: 'file' | 'staff' = fileCur ? 'file' : 'staff';
  // Stores without an order file this month still count, from what staff reported for them.
  const rest = useMemo(() => {
    const ids = new Set(Object.keys(shop[month] || {}).filter(sid => shop[month]?.[sid]));
    return compute(month, 31, ids);
  }, [shop, month, reports, kols, videos, aff, owners, selectedStore]);
  const restPrev = useMemo(() => {
    const m = prevMonth(month);
    const ids = new Set(Object.keys(shop[m] || {}).filter(sid => shop[m]?.[sid]));
    return compute(m, month === nowYm ? new Date().getDate() : 31, ids);
  }, [shop, month, reports, kols, videos, aff, owners, selectedStore]);
  const restTotal = rest.src.live + rest.src.aff + rest.src.video;
  // Wholesale (Báo cáo sỉ): revenue before VAT, not tied to a store, so only counted when all stores are shown.
  const siOf = (m: string, maxDay = 31) => {
    const by: Record<string, number> = {};
    let t = 0;
    if (selectedStore !== 'all') return { t, by };
    wholesale.forEach(w => {
      if ((w.date || '').slice(0, 7) !== m || Number((w.date || '').slice(8, 10)) > maxDay || w.orderStatus === 'cancelled') return;
      t += num(w.amount);
      if (w.owner) by[w.owner] = (by[w.owner] || 0) + num(w.amount);
    });
    return { t, by };
  };
  const si = useMemo(() => siOf(month), [wholesale, month, selectedStore]);
  const siPrev = useMemo(() => siOf(prevMonth(month), month === nowYm ? new Date().getDate() : 31), [wholesale, month, selectedStore]);
  const latestFileMonth = (uploads || [])
    .filter(u => u.kind === 'orders')
    .map(u => (u.to || '').slice(0, 7))
    .filter(Boolean)
    .sort()
    .pop();
  const hasAffFile = Object.keys(aff[month] || {}).some(sid => storeOk(sid) && Object.keys(aff[month]?.[sid] || {}).length > 0);

  const total = (mode === 'file' ? fileCur!.gross + restTotal : cur.src.live + cur.src.aff + cur.src.video) + si.t;
  const prevTotal =
    siPrev.t +
    (mode === 'file'
      ? filePrev
        ? filePrev.gross + restPrev.src.live + restPrev.src.aff + restPrev.src.video
        : 0
      : prev.src.live + prev.src.aff + prev.src.video);
  // Ad cost from the TikTok Ads files (Chi phí quảng cáo page): the daily overview covers every campaign; else the campaign files.
  const ad = Object.entries(adCosts)
    .filter(([sid]) => storeOk(sid))
    .reduce(
      (s, [, a]: [string, any]) => {
        const days = Object.values(a?.days || {}) as any[];
        const camps = Object.values(a?.camps || {}) as any[];
        const dc = days.reduce((x, d) => x + num(d.c), 0);
        return {
          cost: s.cost + (dc > 0 ? dc : camps.reduce((x, c) => x + num(c.c), 0)),
          gross: s.gross + (dc > 0 ? days.reduce((x, d) => x + num(d.g), 0) : camps.reduce((x, c) => x + num(c.g), 0)),
        };
      },
      { cost: 0, gross: 0 }
    );
  const sources = (
    mode === 'file'
      ? [
          { key: 'live', vi: 'Live', zh: '直播', color: COLORS.live, value: fileCur!.own.live + rest.src.live, prev: filePrev ? filePrev.own.live + restPrev.src.live : 0, note: T('Kênh LIVE của shop (file đơn hàng)', '店铺直播渠道（订单文件）') },
          {
            key: 'aff',
            vi: 'Affiliate (KOC)',
            zh: '达人带货',
            color: COLORS.aff,
            value: fileCur!.aff + rest.src.aff,
            prev: filePrev ? filePrev.aff + restPrev.src.aff : 0,
            note: hasAffFile ? T('Theo file affiliate (KOC)', '按达人文件') : T('Chưa có file affiliate: đang gộp trong Video', '无达人文件：暂计入视频'),
          },
          { key: 'video', vi: 'Video', zh: '视频', color: COLORS.video, value: fileCur!.own.video + rest.src.video, prev: filePrev ? filePrev.own.video + restPrev.src.video : 0, note: T('Video kênh shop (file đơn hàng)', '店铺视频（订单文件）') },
          { key: 'card', vi: 'Thẻ sản phẩm', zh: '商品卡', color: COLORS.card, value: fileCur!.own.card, prev: filePrev?.own.card || 0, note: T('Khách mua thẳng từ trang sản phẩm', '商品卡直接购买') },
        ]
      : [
          { key: 'live', vi: 'Live', zh: '直播', color: COLORS.live, value: cur.src.live, prev: prev.src.live, note: T('Báo cáo phiên live', '直播报告') },
          {
            key: 'aff',
            vi: 'Affiliate (KOC)',
            zh: '达人带货',
            color: COLORS.aff,
            value: cur.src.aff,
            prev: prev.src.aff,
            note: cur.withFile ? T(`File affiliate ${cur.withFile} cửa hàng`, `${cur.withFile} 个店铺的达人文件`) : T('Chưa có file, theo số Team BD nhập', '无文件，按BD录入'),
          },
          { key: 'video', vi: 'Video', zh: '视频', color: COLORS.video, value: cur.src.video, prev: prev.src.video, note: T('Doanh số video (Quản lý Video)', '视频销售额') },
        ]
  )
    .concat(
      si.t > 0 || siPrev.t > 0
        ? [{ key: 'si', vi: 'Bán sỉ', zh: '批发', color: COLORS.si, value: si.t, prev: siPrev.t, note: T('Báo cáo sỉ, trước VAT', '批发报告，不含税') }]
        : []
    )
    .map(s => ({ ...s, pct: total > 0 ? (s.value / total) * 100 : 0 }));

  const change = (a: number, b: number) => (b > 0 ? ((a - b) / b) * 100 : null);
  const Change: React.FC<{ a: number; b: number }> = ({ a, b }) => {
    const c = change(a, b);
    if (c === null) return null;
    return (
      <span className={`text-xs font-medium tabular-nums ${c >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
        {c >= 0 ? '▲' : '▼'} {Math.abs(c).toFixed(1)}%
      </span>
    );
  };

  /* ---- Part 3: staff of the month ---- */
  const today = new Date();
  const ymToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const [y, mo] = month.split('-').map(Number);
  const daysInMonth = new Date(y, mo, 0).getDate();
  const elapsed = month < ymToday ? daysInMonth : month > ymToday ? 0 : today.getDate();
  const isRunning = month === ymToday;

  const staff = useMemo(() => {
    const peopleAll = { ...cur.people };
    Object.keys(si.by).forEach(o => {
      if (!Object.keys(peopleAll).some(n => matchNames(n, o))) peopleAll[o] = { live: 0, aff: 0, video: 0, sessions: 0, kocs: new Set(), clips: 0 };
    });
    const rows = Object.entries(peopleAll)
      .filter(([name]) => name && name !== '—')
      .map(([name, p]) => {
        const per = personnel.find(x => matchNames(x.fullName, name));
        const siV = Object.entries(si.by).filter(([o]) => matchNames(o, name)).reduce((a, [, v]) => a + v, 0);
        const revenue = p.live + p.aff + p.video + siV;
        const target = per ? num(per.monthlyKPI?.[month]) || num(per.monthlyKPITarget) : 0;
        const kpiPct = target > 0 ? (revenue / target) * 100 : null;
        const dept =
          per?.department ||
          (p.live >= p.aff && p.live >= p.video ? 'Live' : p.aff >= p.video ? 'BD' : 'Media');
        const detail = [
          p.sessions ? `${p.sessions} ${T('phiên live', '场直播')}` : '',
          p.kocs.size ? `${p.kocs.size} KOC` : '',
          p.clips ? `${p.clips} video` : '',
          siV ? `${T('sỉ', '批发')} ${sm(siV)}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return { name: per?.fullName || name, dept, revenue, target, kpiPct, detail };
      })
      .filter(r => r.revenue > 0);
    // People with a KPI but no revenue yet this month
    personnel.forEach(p => {
      const target = num(p.monthlyKPI?.[month]) || num(p.monthlyKPITarget);
      if (target > 0 && !rows.some(r => matchNames(r.name, p.fullName))) {
        rows.push({ name: p.fullName, dept: p.department || '', revenue: 0, target, kpiPct: 0, detail: '' });
      }
    });
    return rows.sort((a, b) => b.revenue - a.revenue);
  }, [cur, personnel, month, lang, si]);

  const reached = staff.filter(s => s.kpiPct !== null && s.kpiPct >= 100).length;
  const withKpi = staff.filter(s => s.kpiPct !== null).length;
  const shown = showAll ? staff : staff.slice(0, 10);
  const medal = ['🥇', '🥈', '🥉'];

  const Card = 'bg-white border border-slate-200 rounded-lg p-5 md:p-6';
  const H = ({ n, vi, zh }: { n: number; vi: string; zh: string }) => (
    <h3 className="flex items-center gap-2 text-[15px] font-semibold text-slate-900 mb-4">
      <span className="w-6 h-6 rounded-full bg-[#1d6ae5] text-white text-xs flex items-center justify-center">{n}</span>
      {T(vi, zh)}
    </h3>
  );

  return (
    <div className="space-y-6">
      {/* ===== 1. Total revenue ===== */}
      <div className={Card}>
        <H n={1} vi="Doanh thu tổng" zh="总销售额" />
        <div className={`grid grid-cols-1 sm:grid-cols-2 ${sources.length === 4 ? 'xl:grid-cols-5' : 'lg:grid-cols-4'} gap-4`}>
          <div className="rounded-lg bg-[#1d6ae5] text-white p-5">
            <p className="text-sm text-white/80">{T(`Tổng doanh thu ${monthName(month)}`, `${monthName(month)}总销售额`)}</p>
            <p className="text-3xl font-semibold tabular-nums mt-1">{sm(total)} ₫</p>
            <p className="text-xs text-white/80 mt-2 tabular-nums">{formatCurrency(total)}</p>
            {prevTotal > 0 && (
              <p className="text-xs text-white/90 mt-1">
                {T('Tháng trước', '上月')} {sm(prevTotal)} ₫ ·{' '}
                {(() => {
                  const c = change(total, prevTotal)!;
                  return `${c >= 0 ? '▲' : '▼'} ${Math.abs(c).toFixed(1)}%`;
                })()}
                {isRunning ? T(' (so cùng số ngày)', '（同期天数对比）') : ''}
              </p>
            )}
          </div>
          {sources.map(s => (
            <div key={s.key} className="rounded-lg border border-slate-200 p-5" style={{ borderTop: `3px solid ${s.color}` }}>
              <div className="flex items-center justify-between">
                <p className="text-sm text-slate-600">{T(s.vi, s.zh)}</p>
                <Change a={s.value} b={s.prev} />
              </div>
              <p className="text-2xl font-semibold tabular-nums text-slate-900 mt-1">{sm(s.value)} ₫</p>
              <p className="text-xs text-slate-500 mt-1">
                {s.pct.toFixed(1)}% {T('tổng doanh thu', '总额')}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">{s.note}</p>
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-500 mt-3">
          {mode === 'file'
            ? T(
                `Theo file đơn hàng ${fileCur!.stores} cửa hàng (Tổng kết tháng): ${fileCur!.orders.toLocaleString('vi-VN')} đơn · đã hủy ${sm(fileCur!.cancel)} ₫ · hoàn ${sm(fileCur!.refund)} ₫ · thực nhận ${sm(fileCur!.net)} ₫. Báo cáo live nhân viên nhập: ${sm(cur.src.live)} ₫.${restTotal > 0 ? ` Cộng thêm ${sm(restTotal)} ₫ theo báo cáo nhân viên của các cửa hàng chưa có file đơn hàng.` : ''}`,
                `按 ${fileCur!.stores} 个店铺的订单文件（月度汇总）：${fileCur!.orders} 单 · 取消 ${sm(fileCur!.cancel)} ₫ · 退款 ${sm(fileCur!.refund)} ₫ · 实收 ${sm(fileCur!.net)} ₫。员工直播报告：${sm(cur.src.live)} ₫。${restTotal > 0 ? `另加无订单文件店铺的员工报告 ${sm(restTotal)} ₫。` : ''}`
              )
            : T(
                `${monthName(month)} chưa có file đơn hàng, nên tổng đang tính theo báo cáo nhân viên (live + affiliate + video). Tải file đơn hàng ở Tổng kết tháng để có tổng doanh thu cửa hàng.`,
                `${monthName(month)}尚无订单文件，总额暂按员工报告（直播+达人+视频）计算。请在月度汇总上传订单文件。`
              )}
          {mode === 'staff' && latestFileMonth && latestFileMonth !== month && onMonthChange && (
            <button onClick={() => onMonthChange(latestFileMonth)} className="ml-2 text-[#1d6ae5] font-medium hover:underline">
              {T(`Xem ${monthName(latestFileMonth)} (đã có file đơn hàng)`, `查看${monthName(latestFileMonth)}（已有订单文件）`)}
            </button>
          )}
          {busy && <span className="ml-2 text-[#1d6ae5]">{busy}</span>}
        </p>
        {ad.cost > 0 && (
          <a href="#/chi-phi-quang-cao" className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-rose-200 bg-rose-50/60 px-4 py-3 text-sm hover:bg-rose-50">
            <span className="text-slate-600">{T('Chi phí quảng cáo', '广告费')}</span>
            <span className="text-lg font-semibold tabular-nums text-rose-700">{sm(ad.cost)} ₫</span>
            <span className="text-slate-600">
              {T('Chiếm', '占销售额')} <b className="tabular-nums">{total > 0 ? ((ad.cost / total) * 100).toFixed(1) : '–'}%</b> {T('doanh thu', '')}
            </span>
            <span className="text-slate-600">
              {T('GMV từ QC', '广告GMV')} <b className="tabular-nums">{sm(ad.gross)} ₫</b> · ROI <b className="tabular-nums">{(ad.gross / ad.cost).toFixed(2)}</b>
            </span>
            <span className="ml-auto text-[#1d6ae5]">{T('Xem chi tiết →', '查看详情 →')}</span>
          </a>
        )}
      </div>

      {/* ===== 2. Share chart ===== */}
      <div className={Card}>
        <H n={2} vi="Mỗi nguồn chiếm bao nhiêu %" zh="各来源占比" />
        {total > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
            <div className="relative h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={sources.filter(s => s.value > 0)}
                    dataKey="value"
                    nameKey="vi"
                    cx="50%"
                    cy="50%"
                    innerRadius={70}
                    outerRadius={110}
                    paddingAngle={2}
                    stroke="none"
                    isAnimationActive={false}
                  >
                    {sources
                      .filter(s => s.value > 0)
                      .map(s => (
                        <Cell key={s.key} fill={s.color} />
                      ))}
                  </Pie>
                  <Tooltip formatter={(v: any, _n: any, it: any) => [`${formatCurrency(Number(v))} (${it.payload.pct.toFixed(1)}%)`, T(it.payload.vi, it.payload.zh)]} />
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <p className="text-xs text-slate-500">{T('Tổng', '合计')}</p>
                <p className="text-xl font-semibold tabular-nums text-slate-900">{sm(total)} ₫</p>
              </div>
            </div>
            <div className="space-y-4">
              {sources.map(s => (
                <div key={s.key}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex items-center gap-2 text-sm text-slate-700">
                      <span className="w-3 h-3 rounded-sm" style={{ background: s.color }} />
                      {T(s.vi, s.zh)}
                    </span>
                    <span className="tabular-nums">
                      <b className="text-lg text-slate-900">{s.pct.toFixed(1)}%</b>
                      <span className="text-sm text-slate-500 ml-2">{sm(s.value)} ₫</span>
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 mt-1.5 overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${s.pct}%`, background: s.color }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-500">{T(`Chưa có doanh thu ${monthName(month)}.`, `${monthName(month)}暂无销售额。`)}</p>
        )}
      </div>

      {/* ===== 3. Staff of the month ===== */}
      <div className={Card}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <H n={3} vi="Nhân viên nổi bật trong tháng" zh="本月优秀员工" />
          {withKpi > 0 && (
            <p className="text-sm text-slate-600">
              {T('Đạt KPI', '达成KPI')}: <b className="text-emerald-700">{reached}</b>/{withKpi} {T('người', '人')}
              {isRunning && <span className="text-slate-400"> · {T(`đã qua ${elapsed}/${daysInMonth} ngày`, `已过 ${elapsed}/${daysInMonth} 天`)}</span>}
            </p>
          )}
        </div>
        {staff.length === 0 ? (
          <p className="text-sm text-slate-500">{T('Chưa có số liệu nhân viên tháng này.', '本月暂无员工数据。')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-2 w-10">#</th>
                  <th className="py-2 pr-3">{T('Nhân viên', '员工')}</th>
                  <th className="py-2 pr-3">{T('Bộ phận', '部门')}</th>
                  <th className="py-2 pr-3 text-right">{T('Doanh thu', '销售额')}</th>
                  <th className="py-2 pr-3 text-right">KPI</th>
                  <th className="py-2 pr-3 w-48">{T('% KPI', 'KPI完成率')}</th>
                  <th className="py-2">{T('Kết quả', '结果')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => {
                  const pctBar = r.kpiPct === null ? 0 : Math.min(100, r.kpiPct);
                  const ok = r.kpiPct !== null && r.kpiPct >= 100;
                  const pace = isRunning && r.target > 0 ? (elapsed / daysInMonth) * 100 : null;
                  return (
                    <tr key={r.name} className={`border-b border-slate-100 last:border-0 ${i < 3 ? 'bg-amber-50/40' : ''}`}>
                      <td className="py-3 pr-2 text-base">{i < 3 && r.revenue > 0 ? medal[i] : <span className="text-slate-400 text-sm">{i + 1}</span>}</td>
                      <td className="py-3 pr-3">
                        <p className={`text-slate-900 ${i < 3 ? 'font-semibold' : ''}`}>{r.name}</p>
                        {r.detail && <p className="text-[11px] text-slate-400">{r.detail}</p>}
                      </td>
                      <td className="py-3 pr-3 text-slate-600">{r.dept || '—'}</td>
                      <td className="py-3 pr-3 text-right font-semibold text-slate-900">{sm(r.revenue)} ₫</td>
                      <td className="py-3 pr-3 text-right text-slate-500">{r.target > 0 ? `${sm(r.target)} ₫` : '—'}</td>
                      <td className="py-3 pr-3">
                        {r.kpiPct === null ? (
                          <span className="text-xs text-slate-400">{T('Chưa đặt KPI', '未设KPI')}</span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                              <div className={`h-full rounded-full ${ok ? 'bg-emerald-500' : 'bg-[#1d6ae5]'}`} style={{ width: `${pctBar}%` }} />
                              {pace !== null && <div className="absolute top-0 bottom-0 w-0.5 bg-slate-500" style={{ left: `${pace}%` }} title={T('Tiến độ cần đạt hôm nay', '今日应达进度')} />}
                            </div>
                            <span className="text-xs w-12 text-right">{r.kpiPct.toFixed(0)}%</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3">
                        {r.kpiPct === null ? (
                          <span className="text-xs text-slate-400">—</span>
                        ) : ok ? (
                          <span className="inline-block rounded-full bg-emerald-100 text-emerald-700 text-xs font-semibold px-2.5 py-1">{T('Đạt', '达成')}</span>
                        ) : (
                          <span className="inline-block rounded-full bg-amber-100 text-amber-800 text-xs font-semibold px-2.5 py-1 whitespace-nowrap">
                            {T('Chưa đạt', '未达成')}
                            {isRunning && r.target > r.revenue ? ` · ${T('còn', '差')} ${sm(r.target - r.revenue)}` : ''}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {staff.length > 10 && (
              <button onClick={() => setShowAll(v => !v)} className="mt-3 text-sm text-[#1d6ae5] font-medium hover:underline">
                {showAll ? T('Thu gọn', '收起') : T(`Xem tất cả ${staff.length} người`, `查看全部 ${staff.length} 人`)}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
