import React, { useEffect, useMemo, useState } from 'react';
import {
  fetchAffiliateVideos,
  fetchShopOrders,
  fetchShopSummary,
  fetchShopUploads,
  saveShopSummary,
} from '../services/dataService';
import { KolCollab, LiveReport, Personnel, Store, VideoMetric } from '../types';
import { computeDuplicates, reportDay } from '../pages/BDKol';
import { formatCurrency, matchNames } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import type { AffiliateVideo, ShopOrderLine } from '../utils/shopImport';
import { StoreMonthSummary, summarizeLines } from '../utils/shopSummary';

/*
 * Monthly picture of revenue for the director: by sales channel (store order files),
 * by department (Live reports, Team BD's KOCs in the affiliate file, Media videos),
 * and the people and KOCs that stand out. Everything is read from the same data the other pages use.
 */

const num = (v: unknown) => Number(v) || 0;
const handle = (s?: string) => (s || '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, '');
const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

interface Props {
  reports: LiveReport[];
  kols: KolCollab[];
  videos: VideoMetric[];
  personnel: Personnel[];
  stores: Store[];
  selectedStore: string;
  defaultMonth: string;
}

type Row = { name: string; value: number; share: number; sub: string };

export const DepartmentBoard: React.FC<Props> = ({ reports, kols, videos, personnel, stores, selectedStore, defaultMonth }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };
  const monthName = (m: string) => (lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `Tháng ${m.slice(5, 7)}/${m.slice(0, 4)}`);

  const [uploads, setUploads] = useState<any[]>([]);
  const [month, setMonth] = useState(defaultMonth);
  const [picked, setPicked] = useState(false);
  const [summaries, setSummaries] = useState<Record<string, StoreMonthSummary>>({});
  const [affiliate, setAffiliate] = useState<Record<string, Record<string, AffiliateVideo>>>({});
  const [busy, setBusy] = useState('');

  useEffect(() => {
    fetchShopUploads()
      .then(setUploads)
      .catch(() => setUploads([]));
  }, []);

  const fileMonths = useMemo(() => {
    const m: Record<string, { orders: Set<string>; videos: Set<string> }> = {};
    uploads.forEach(u => {
      const k = (u.to || u.from || '').slice(0, 7);
      if (!k) return;
      const x = (m[k] ||= { orders: new Set(), videos: new Set() });
      (u.kind === 'orders' ? x.orders : x.videos).add(u.storeId);
    });
    return m;
  }, [uploads]);

  // Follow the Dashboard period; if that month has no store file yet, show the latest month that has one.
  useEffect(() => {
    if (picked) return;
    if (fileMonths[defaultMonth]) setMonth(defaultMonth);
    else {
      const latest = Object.keys(fileMonths).sort().pop();
      setMonth(latest || defaultMonth);
    }
  }, [defaultMonth, fileMonths, picked]);

  const monthOptions = useMemo(() => {
    const set = new Set<string>([ymNow(), defaultMonth, month, ...Object.keys(fileMonths)]);
    reports.forEach(r => r.date && set.add(r.date.slice(0, 7)));
    return [...set].filter(Boolean).sort().reverse().slice(0, 18);
  }, [fileMonths, reports, defaultMonth, month]);

  // Load the month's store totals and affiliate files. Store totals missing for an uploaded order file
  // are built once from that store's order lines and saved, so later visits are fast.
  useEffect(() => {
    let stop = false;
    (async () => {
      setBusy(T('Đang tải số liệu cửa hàng…', '正在加载店铺数据…'));
      const [sum, aff] = await Promise.all([
        fetchShopSummary(month).catch(() => ({})),
        fetchAffiliateVideos(month).catch(() => ({})),
      ]);
      if (stop) return;
      setSummaries(sum as any);
      setAffiliate(aff as any);
      const missing = [...(fileMonths[month]?.orders || [])].filter(sid => !(sum as any)[sid]);
      for (const sid of missing) {
        if (stop) return;
        const name = stores.find(s => s.id === sid)?.name || sid;
        setBusy(T(`Đang tổng hợp file đơn hàng ${name} (lần đầu)…`, `正在汇总 ${name} 的订单文件（首次）…`));
        try {
          const o = await fetchShopOrders(month, sid);
          const list = Object.values(o[sid] || {}) as ShopOrderLine[];
          if (!list.length) continue;
          const s = summarizeLines(list);
          await saveShopSummary(month, sid, s).catch(() => {});
          if (!stop) setSummaries(prev => ({ ...prev, [sid]: s }));
        } catch {
          /* skip this store */
        }
      }
      if (!stop) setBusy('');
    })();
    return () => {
      stop = true;
    };
  }, [month, fileMonths]);

  const storeOk = (id?: string) => selectedStore === 'all' || id === selectedStore;
  const deptOf = (name: string) => personnel.find(p => matchNames(p.fullName, name))?.department || '';

  const data = useMemo(() => {
    const inMonth = (d?: string) => (d || '').slice(0, 7) === month;

    /* Sales channels from the store order files */
    const ch = { live: 0, video: 0, card: 0, other: 0 };
    const chNet = { live: 0, video: 0, card: 0, other: 0 };
    let gross = 0;
    let net = 0;
    let cancel = 0;
    let refund = 0;
    let orders = 0;
    const storeNet: Record<string, number> = {};
    Object.entries(summaries).forEach(([sid, s]) => {
      if (!storeOk(sid) || !s) return;
      gross += num(s.gross);
      net += num(s.net);
      cancel += num(s.cancel);
      refund += num(s.refund);
      orders += num(s.orders);
      storeNet[sid] = num(s.net);
      (Object.keys(ch) as (keyof typeof ch)[]).forEach(k => {
        ch[k] += num(s.ch?.[k]?.gross);
        chNet[k] += num(s.ch?.[k]?.net);
      });
    });

    /* Team Live: live session reports */
    const hosts: Record<string, { gmv: number; ad: number; n: number }> = {};
    const storeLive: Record<string, number> = {};
    reports.forEach(r => {
      if (!inMonth(r.date) || !storeOk(r.channelId)) return;
      const h = (hosts[r.hostName || '—'] ||= { gmv: 0, ad: 0, n: 0 });
      h.gmv += num(r.gmv);
      h.ad += num(r.adCost);
      h.n += 1;
      storeLive[r.channelId] = (storeLive[r.channelId] || 0) + num(r.gmv);
    });
    const liveTotal = Object.values(hosts).reduce((a, h) => a + h.gmv, 0);

    /* Team Media: video sales */
    const media: Record<string, { gmv: number; n: number }> = {};
    videos.forEach(v => {
      if (!inMonth(v.uploadDate) || !storeOk(v.storeId)) return;
      const m = (media[v.personInCharge || '—'] ||= { gmv: 0, n: 0 });
      m.gmv += num(v.sales);
      m.n += 1;
    });
    const mediaTotal = Object.values(media).reduce((a, m) => a + m.gmv, 0);

    /* Team BD: KOC revenue from the affiliate files, credited to the BD person who brought the KOC
       (first counted entry for that KOC, same store preferred). Stores without an affiliate file this month
       fall back to the revenue BD entered by hand. */
    const dup = computeDuplicates(kols);
    const counted = kols
      .filter(k => k.id && dup.get(k.id)?.level !== 'red' && handle(k.creatorId))
      .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    const ownerByHS = new Map<string, string>();
    const ownerByH = new Map<string, string>();
    counted.forEach(k => {
      const h = handle(k.creatorId);
      if (k.storeId && !ownerByHS.has(`${h}|${k.storeId}`)) ownerByHS.set(`${h}|${k.storeId}`, k.staffName);
      if (!ownerByH.has(h)) ownerByH.set(h, k.staffName);
    });
    const bd: Record<string, { gmv: number; kocs: Set<string> }> = {};
    const kocs: Record<string, { name: string; gmv: number; orders: number; stores: Set<string>; owner: string }> = {};
    let affTotal = 0;
    let unowned = 0;
    const storesWithAff = new Set<string>();
    Object.entries(affiliate).forEach(([sid, recs]) => {
      if (!storeOk(sid)) return;
      const all = Object.values(recs || {});
      if (!all.length) return;
      storesWithAff.add(sid);
      const useCreators = all.some(v => v.kind === 'creator');
      all
        .filter(v => (useCreators ? v.kind === 'creator' : v.kind !== 'creator'))
        .forEach(v => {
          const h = handle(v.cr);
          const g = num(v.gmv);
          if (!h || !g) return;
          affTotal += g;
          const owner = ownerByHS.get(`${h}|${sid}`) || ownerByH.get(h) || '';
          const k = (kocs[h] ||= { name: v.cr, gmv: 0, orders: 0, stores: new Set(), owner });
          k.gmv += g;
          k.orders += num(v.ord);
          k.stores.add(sid);
          if (owner) {
            const b = (bd[owner] ||= { gmv: 0, kocs: new Set() });
            b.gmv += g;
            b.kocs.add(h);
          } else unowned += g;
        });
    });
    kols.forEach(k => {
      if (!k.id || dup.get(k.id)?.level === 'red' || !storeOk(k.storeId)) return;
      if (k.storeId && storesWithAff.has(k.storeId)) return; // the file already counts this store
      if (reportDay(k).slice(0, 7) !== month || !num(k.gmv)) return;
      const b = (bd[k.staffName || '—'] ||= { gmv: 0, kocs: new Set() });
      b.gmv += num(k.gmv);
      b.kocs.add(handle(k.creatorId));
    });
    const bdTotal = Object.values(bd).reduce((a, b) => a + b.gmv, 0);

    const deptTotal = liveTotal + bdTotal + mediaTotal;
    const headcount = (re: RegExp) => personnel.filter(p => re.test((p.department || '').toLowerCase())).length;
    const depts = [
      { key: 'live', vi: 'Team Live', zh: '直播团队', color: '#1d6ae5', value: liveTotal, people: Object.keys(hosts).length || headcount(/live/), note: T('theo báo cáo phiên live', '按直播报告') },
      { key: 'bd', vi: 'Team BD – KOL/KOC', zh: 'BD团队 – 达人', color: '#e0a526', value: bdTotal, people: Object.keys(bd).length || headcount(/bd/), note: storesWithAff.size ? T('KOC do BD phụ trách, theo file affiliate', '按达人文件，BD负责的达人') : T('theo số BD tự nhập', '按BD录入') },
      { key: 'media', vi: 'Team Media – Video', zh: '媒体团队 – 视频', color: '#0f9f8f', value: mediaTotal, people: Object.keys(media).length || headcount(/media/), note: T('theo Quản lý Video', '按视频管理') },
    ].map(d => ({ ...d, share: deptTotal > 0 ? (d.value / deptTotal) * 100 : 0, perPerson: d.people ? d.value / d.people : 0 }));

    const toRows = <X,>(m: Record<string, X>, val: (x: X) => number, sub: (x: X) => string, total: number): Row[] =>
      Object.entries(m)
        .map(([name, x]) => ({ name, value: val(x), share: total > 0 ? (val(x) / total) * 100 : 0, sub: sub(x) }))
        .filter(r => r.value > 0)
        .sort((a, b) => b.value - a.value)
        .slice(0, 5);

    const topLive = toRows(hosts, h => h.gmv, h => `${h.n} ${T('phiên', '场')}${h.ad > 0 ? ` · ROI ${(h.gmv / h.ad).toFixed(1)}` : ''}`, liveTotal);
    const topBd = toRows(bd, b => b.gmv, b => `${b.kocs.size} KOC ${T('có doanh thu', '有销售额')}`, bdTotal);
    const topMedia = toRows(media, m => m.gmv, m => `${m.n} video`, mediaTotal);
    const topKoc = Object.values(kocs)
      .sort((a, b) => b.gmv - a.gmv)
      .slice(0, 8);

    // Stores: net revenue from the order file when there is one, otherwise live GMV
    const storeIds = new Set([...Object.keys(storeNet), ...Object.keys(storeLive)]);
    const topStores = [...storeIds]
      .filter(storeOk)
      .map(sid => ({ sid, net: storeNet[sid], live: storeLive[sid] || 0 }))
      .map(s => ({ ...s, value: s.net ?? s.live }))
      .filter(s => s.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);

    return {
      shop: { gross, net, cancel, refund, orders, ch, chNet, has: Object.keys(storeNet).length > 0, stores: Object.keys(storeNet).length },
      depts,
      deptTotal,
      topLive,
      topBd,
      topMedia,
      topKoc,
      topStores,
      affTotal,
      unowned,
      hasAff: storesWithAff.size > 0,
    };
  }, [summaries, affiliate, reports, kols, videos, personnel, month, selectedStore, lang]);

  const storeName = (id: string) => stores.find(s => s.id === id)?.name || id;
  const channels = [
    { key: 'live' as const, vi: 'Live', zh: '直播', color: '#1d6ae5' },
    { key: 'video' as const, vi: 'Video (KOC + kênh)', zh: '视频（达人+自营）', color: '#e0a526' },
    { key: 'card' as const, vi: 'Thẻ sản phẩm', zh: '商品卡', color: '#0f9f8f' },
    { key: 'other' as const, vi: 'Khác', zh: '其他', color: '#94a3b8' },
  ];

  const Board: React.FC<{ title: string; rows: Row[]; color: string; empty: string }> = ({ title, rows, color, empty }) => (
    <div className="border border-slate-200 rounded-lg p-4">
      <p className="text-sm font-semibold text-slate-900 mb-3">{title}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-400">{empty}</p>
      ) : (
        <ol className="space-y-3">
          {rows.map((r, i) => (
            <li key={r.name}>
              <div className="flex items-baseline justify-between gap-2">
                <span className={`text-sm truncate ${i === 0 ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>
                  <span className="text-slate-400 tabular-nums mr-1.5">{i + 1}.</span>
                  {r.name}
                  {i === 0 && (
                    <span className="ml-2 text-[10px] uppercase tracking-wide font-semibold rounded px-1.5 py-0.5 text-white" style={{ background: color }}>
                      {T('Nổi bật', '最佳')}
                    </span>
                  )}
                </span>
                <span className="text-sm font-semibold tabular-nums text-slate-900 whitespace-nowrap">{sm(r.value)} ₫</span>
              </div>
              <div className="flex items-center gap-2 mt-1">
                <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(2, r.share)}%`, background: color }} />
                </div>
                <span className="text-[11px] text-slate-500 tabular-nums w-11 text-right">{r.share.toFixed(1)}%</span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">{r.sub}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );

  const d = data;
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-slate-900">{T('Doanh thu theo kênh, bộ phận và cá nhân', '按渠道、部门与个人的销售额')}</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {T(
              'Cả tháng, lấy từ: file đơn hàng và file affiliate (Tổng kết tháng), báo cáo Live, Team BD, Quản lý Video.',
              '整月数据，来源：订单文件与达人文件（月度汇总）、直播报告、BD团队、视频管理。'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {busy && <span className="text-xs text-[#1d6ae5]">{busy}</span>}
          <select
            value={month}
            onChange={e => {
              setPicked(true);
              setMonth(e.target.value);
            }}
            className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white font-medium"
          >
            {monthOptions.map(m => {
              const f = fileMonths[m];
              return (
                <option key={m} value={m}>
                  {monthName(m)}
                  {f ? T(` · ${f.orders.size} file đơn, ${f.videos.size} file affiliate`, ` · ${f.orders.size} 订单文件，${f.videos.size} 达人文件`) : ''}
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {/* Channels (store order files) */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-500 mb-2">{T('Theo kênh bán – số liệu cửa hàng', '按销售渠道 – 店铺数据')}</p>
        {d.shop.has ? (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-[11px] text-slate-500">{T('Tổng tiền hàng', '订单总额')}</p>
                <p className="text-xl font-semibold tabular-nums">{sm(d.shop.gross)} ₫</p>
                <p className="text-[11px] text-slate-500">{d.shop.orders.toLocaleString('vi-VN')} {T('đơn', '单')} · {d.shop.stores} {T('cửa hàng', '店铺')}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-[11px] text-slate-500">{T('Doanh thu thực (trừ hủy, hoàn)', '实际销售额（扣除取消、退款）')}</p>
                <p className="text-xl font-semibold tabular-nums text-[#1d6ae5]">{sm(d.shop.net)} ₫</p>
                <p className="text-[11px] text-slate-500">{d.shop.gross > 0 ? ((d.shop.net / d.shop.gross) * 100).toFixed(1) : 0}% {T('tổng tiền hàng', '订单总额')}</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-[11px] text-slate-500">{T('Đã hủy', '已取消')}</p>
                <p className="text-xl font-semibold tabular-nums text-rose-700">{sm(d.shop.cancel)} ₫</p>
                <p className="text-[11px] text-slate-500">{d.shop.gross > 0 ? ((d.shop.cancel / d.shop.gross) * 100).toFixed(1) : 0}%</p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-[11px] text-slate-500">{T('Hoàn / trả', '退货退款')}</p>
                <p className="text-xl font-semibold tabular-nums text-rose-700">{sm(d.shop.refund)} ₫</p>
                <p className="text-[11px] text-slate-500">{d.shop.gross > 0 ? ((d.shop.refund / d.shop.gross) * 100).toFixed(1) : 0}%</p>
              </div>
            </div>
            <div className="flex h-3 rounded-full overflow-hidden bg-slate-100 mt-4">
              {channels.map(c =>
                d.shop.ch[c.key] > 0 ? (
                  <div key={c.key} style={{ width: `${(d.shop.ch[c.key] / d.shop.gross) * 100}%`, background: c.color }} title={T(c.vi, c.zh)} />
                ) : null
              )}
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
              {channels.map(c => (
                <div key={c.key} className="border-l-2 pl-3" style={{ borderColor: c.color }}>
                  <p className="text-sm text-slate-600">{T(c.vi, c.zh)}</p>
                  <p className="tabular-nums">
                    <span className="text-lg font-semibold text-slate-900">{d.shop.gross > 0 ? ((d.shop.ch[c.key] / d.shop.gross) * 100).toFixed(1) : 0}%</span>
                    <span className="text-sm text-slate-500 ml-2">{sm(d.shop.ch[c.key])} ₫</span>
                  </p>
                  <p className="text-[11px] text-slate-400">{T('Thực nhận', '实收')} {sm(d.shop.chNet[c.key])} ₫</p>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="text-sm text-slate-500">
            {T(`${monthName(month)} chưa có file đơn hàng. Tải ở mục Tổng kết tháng.`, `${monthName(month)} 尚无订单文件，请在月度汇总中上传。`)}
          </p>
        )}
      </div>

      {/* Departments */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-500 mb-2">{T('Theo bộ phận', '按部门')}</p>
        {d.deptTotal > 0 ? (
          <>
            <div className="flex h-3 rounded-full overflow-hidden bg-slate-100">
              {d.depts.filter(x => x.share > 0).map(x => (
                <div key={x.key} style={{ width: `${x.share}%`, background: x.color }} title={`${T(x.vi, x.zh)} ${x.share.toFixed(1)}%`} />
              ))}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              {d.depts.map(x => (
                <div key={x.key} className="border-l-2 pl-3" style={{ borderColor: x.color }}>
                  <p className="text-sm text-slate-600">{T(x.vi, x.zh)}</p>
                  <p className="tabular-nums">
                    <span className="text-2xl font-semibold text-slate-900">{x.share.toFixed(1)}%</span>
                    <span className="text-sm text-slate-500 ml-2">{formatCurrency(x.value)}</span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {x.people} {T('người', '人')} · {T('bình quân', '人均')} {sm(x.perPerson)} ₫/{T('người', '人')}
                  </p>
                  <p className="text-[11px] text-slate-400">{x.note}</p>
                </div>
              ))}
            </div>
            {d.hasAff && d.unowned > 0 && (
              <p className="text-xs text-amber-700 mt-3">
                {T(
                  `Còn ${sm(d.unowned)} ₫ doanh thu KOC trong file affiliate chưa có nhân viên BD nào nhập KOC đó (xem danh sách ở Tổng kết tháng).`,
                  `达人文件中还有 ${sm(d.unowned)} ₫ 的达人销售额尚无BD员工录入（详见月度汇总）。`
                )}
              </p>
            )}
            {!d.hasAff && (
              <p className="text-xs text-slate-500 mt-3">
                {T(
                  `${monthName(month)} chưa có file affiliate nên doanh thu Team BD đang lấy theo số BD tự nhập.`,
                  `${monthName(month)} 尚无达人文件，BD团队销售额暂按BD录入数据计算。`
                )}
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-slate-500">{T('Chưa có doanh thu bộ phận nào trong tháng này.', '本月暂无部门销售额。')}</p>
        )}
      </div>

      {/* People who stand out */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-500 mb-2">{T('Cá nhân nổi bật', '优秀个人')}</p>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Board title={T('Host live', '主播')} rows={d.topLive} color="#1d6ae5" empty={T('Chưa có báo cáo live', '暂无直播报告')} />
          <Board title={T('Nhân viên BD (doanh thu KOC phụ trách)', 'BD员工（负责达人销售额）')} rows={d.topBd} color="#e0a526" empty={T('Chưa có doanh thu KOC', '暂无达人销售额')} />
          <Board title={T('Nhân viên Media (doanh số video)', '媒体员工（视频销售额）')} rows={d.topMedia} color="#0f9f8f" empty={T('Chưa có doanh số video', '暂无视频销售额')} />
        </div>
      </div>

      {/* KOCs and stores */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="border border-slate-200 rounded-lg p-4">
          <p className="text-sm font-semibold text-slate-900 mb-3">{T('KOC doanh thu cao nhất (file affiliate)', '销售额最高的达人（达人文件）')}</p>
          {d.topKoc.length === 0 ? (
            <p className="text-sm text-slate-400">{T('Chưa có file affiliate tháng này.', '本月尚无达人文件。')}</p>
          ) : (
            <table className="w-full text-sm tabular-nums">
              <tbody>
                {d.topKoc.map((k, i) => (
                  <tr key={k.name} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-2 text-slate-400 w-6">{i + 1}</td>
                    <td className="py-2 pr-2">
                      <p className="font-medium text-slate-900">@{k.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {[...k.stores].map(storeName).join(', ')} · {k.orders.toLocaleString('vi-VN')} {T('đơn', '单')}
                      </p>
                    </td>
                    <td className="py-2 pr-2 text-xs">
                      {k.owner ? <span className="text-slate-600">{k.owner}</span> : <span className="text-amber-700">{T('Chưa có BD nhận', '无BD负责')}</span>}
                    </td>
                    <td className="py-2 text-right font-semibold">{sm(k.gmv)} ₫</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="border border-slate-200 rounded-lg p-4">
          <p className="text-sm font-semibold text-slate-900 mb-3">{T('Cửa hàng doanh thu cao nhất', '销售额最高的店铺')}</p>
          {d.topStores.length === 0 ? (
            <p className="text-sm text-slate-400">{T('Chưa có số liệu.', '暂无数据。')}</p>
          ) : (
            <table className="w-full text-sm tabular-nums">
              <tbody>
                {d.topStores.map((s, i) => (
                  <tr key={s.sid} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-2 text-slate-400 w-6">{i + 1}</td>
                    <td className="py-2 pr-2">
                      <p className="font-medium text-slate-900">{storeName(s.sid)}</p>
                      <p className="text-[11px] text-slate-500">
                        {s.net !== undefined ? T('Thực nhận theo file đơn hàng', '按订单文件实收') : T('GMV live (chưa có file đơn hàng)', '直播GMV（无订单文件）')}
                        {s.live > 0 && s.net !== undefined ? ` · Live ${sm(s.live)} ₫` : ''}
                      </p>
                    </td>
                    <td className="py-2 text-right font-semibold">{sm(s.value)} ₫</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
