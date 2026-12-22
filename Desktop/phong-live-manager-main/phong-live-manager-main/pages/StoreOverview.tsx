import React, { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fetchKolCollabs, fetchLiveReports, fetchStores, fetchVideoMetrics, fetchWholesale } from '../services/dataService';
import { computeDuplicates, reportDay } from './BDKol';
import { KolCollab, LiveReport, Store, VideoMetric, WholesaleOrder } from '../types';
import { formatCurrency, matchNames } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { affTotal, storeRevenue, useMonthStoreData } from '../utils/monthData';
import { getCurrentUserName, getPartnerId, isAdmin, isPartner, isRegularEmployee, isTrungKhong } from '../utils/permissionUtils';
import { MultiSelectDropdown } from '../components/MultiSelectDropdown';

/*
 * Store overview for one month, from the same data as the Dashboard and "Tổng kết tháng":
 * order files (total, net, cancellations), affiliate files (KOC revenue),
 * live session reports (live GMV, ad cost, ROI) and video sales.
 * A store without an order file this month is shown with what staff reported.
 */

const num = (v: unknown) => Number(v) || 0;
const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const SRC = [
  { key: 'live', vi: 'Live', zh: '直播', color: '#1d6ae5' },
  { key: 'aff', vi: 'Affiliate (KOC)', zh: '达人带货', color: '#f59e0b' },
  { key: 'video', vi: 'Video', zh: '视频', color: '#10b981' },
  { key: 'card', vi: 'Thẻ sản phẩm', zh: '商品卡', color: '#8b5cf6' },
  { key: 'si', vi: 'Bán sỉ', zh: '批发', color: '#e11d48' },
] as const;
const PIE = ['#1d6ae5', '#f59e0b', '#10b981', '#8b5cf6', '#ef4444', '#0ea5e9', '#94a3b8'];

export const StoreOverviewPage: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };

  const [stores, setStores] = useState<Store[]>([]);
  const [reports, setReports] = useState<LiveReport[]>([]);
  const [videos, setVideos] = useState<VideoMetric[]>([]);
  const [kols, setKols] = useState<KolCollab[]>([]);
  const [wholesale, setWholesale] = useState<WholesaleOrder[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [month, setMonth] = useState(ymNow());
  const [loading, setLoading] = useState(true);
  const company = isAdmin() || !isRegularEmployee() || isTrungKhong();
  const { summaries, affiliate, uploads, busy } = useMonthStoreData(month, company);

  const load = async () => {
    setLoading(true);
    try {
      let [st, rp, vd, kc] = await Promise.all([
        fetchStores(),
        fetchLiveReports(),
        fetchVideoMetrics().catch(() => [] as VideoMetric[]),
        fetchKolCollabs().catch(() => [] as KolCollab[]),
      ]);
      setWholesale(company ? await fetchWholesale().catch(() => []) : []);
      // Same visibility rules as before: partners see their stores, regular staff their own sessions.
      if (isPartner() && !isAdmin()) {
        const pid = getPartnerId();
        if (pid) {
          st = st.filter(s => s.partnerId === pid);
          const ids = st.map(s => s.id);
          rp = rp.filter(r => ids.includes(r.channelId));
          vd = vd.filter(v => ids.includes(v.storeId));
        }
      } else if (isRegularEmployee() && !isTrungKhong()) {
        const me = getCurrentUserName();
        if (me) rp = rp.filter(r => matchNames(r.hostName, me));
      }
      setStores(st.filter(s => s.id !== 'all'));
      setReports(rp);
      setVideos(vd);
      setKols(company ? kc : []);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const monthOptions = useMemo(() => {
    const set = new Set<string>([ymNow(), month]);
    reports.forEach(r => r.date && set.add(r.date.slice(0, 7)));
    uploads.forEach((u: any) => (u.to || '').slice(0, 7) && set.add((u.to || '').slice(0, 7)));
    return [...set].sort().reverse().slice(0, 24);
  }, [reports, uploads, month]);
  // First visit: if this month has no order file yet, open the latest month that has one.
  const [autoDone, setAutoDone] = useState(false);
  useEffect(() => {
    if (autoDone || !uploads.length) return;
    setAutoDone(true);
    const has = uploads.some((u: any) => u.kind === 'orders' && (u.to || '').slice(0, 7) === month);
    const latest = uploads.filter((u: any) => u.kind === 'orders').map((u: any) => (u.to || '').slice(0, 7)).filter(Boolean).sort().pop();
    if (!has && latest) setMonth(latest);
  }, [uploads]);
  const fileCount = (m: string) => uploads.filter((u: any) => u.kind === 'orders' && (u.to || '').slice(0, 7) === m).length;

  const ok = (id?: string) => selected.length === 0 || (!!id && selected.includes(id));

  const rows = useMemo(() => {
    const inM = (d?: string) => (d || '').slice(0, 7) === month;
    const m: Record<string, any> = {};
    const row = (sid: string) =>
      (m[sid] ||= {
        sid,
        name: sid ? stores.find(s => s.id === sid)?.name || sid : T('Chưa ghi cửa hàng', '未填写店铺'),
        hasFile: false,
        gross: 0,
        net: 0,
        cancel: 0,
        refund: 0,
        orders: 0,
        live: 0,
        aff: 0,
        video: 0,
        card: 0,
        liveGmv: 0,
        ad: 0,
        liveOrders: 0,
        views: 0,
        sessions: 0,
        mediaGmv: 0,
      });
    reports.forEach(r => {
      if (!inM(r.date) || (selected.length && !ok(r.channelId))) return;
      const x = row(r.channelId || '');
      x.liveGmv += num(r.gmv);
      x.ad += num(r.adCost);
      x.liveOrders += num(r.orders);
      x.views += num(r.totalViews);
      x.sessions += 1;
    });
    videos.forEach(v => {
      if (!inM(v.uploadDate) || (selected.length && !ok(v.storeId))) return;
      row(v.storeId || '').mediaGmv += num(v.sales);
    });
    Object.entries(summaries).forEach(([sid, s]) => {
      if (!s || !ok(sid)) return;
      const r = storeRevenue(s, affiliate[sid]);
      Object.assign(row(sid), { hasFile: true, ...r });
    });
    Object.keys(affiliate).forEach(sid => {
      if (!ok(sid)) return;
      const x = row(sid);
      if (!x.hasFile) x.aff = affTotal(affiliate[sid]);
    });
    // Stores without an affiliate file: KOC revenue entered by Team BD this month (same rule as the Dashboard)
    const dup = computeDuplicates(kols);
    kols.forEach(k => {
      if (!k.id || dup.get(k.id)?.level === 'red' || !num(k.gmv)) return;
      if (reportDay(k).slice(0, 7) !== month) return;
      const sid = k.storeId || '';
      if (selected.length && !ok(sid)) return;
      if (sid && Object.keys(affiliate[sid] || {}).length) return;
      const x = row(sid);
      if (!x.hasFile) x.aff += num(k.gmv);
    });
    // Stores without an order file: total = staff reports (live + affiliate + videos)
    Object.values(m).forEach((x: any) => {
      if (x.hasFile || x.isSi) return;
      x.live = x.liveGmv;
      x.video = x.mediaGmv;
      x.card = 0;
      x.gross = x.live + x.aff + x.video;
      x.net = x.gross;
      x.orders = x.liveOrders;
    });
    // Wholesale (Báo cáo sỉ) as its own row, before VAT; only when all stores are shown (same as the Dashboard)
    if (!selected.length) {
      const siT = wholesale
        .filter(w => (w.date || '').slice(0, 7) === month && w.orderStatus !== 'cancelled')
        .reduce((a, w) => a + num(w.amount), 0);
      if (siT > 0) {
        const x = row('__si');
        Object.assign(x, { name: T('Bán sỉ (Báo cáo sỉ)', '批发（批发报告）'), isSi: true, si: siT, gross: siT, net: siT, orders: 0 });
      }
    }
    return Object.values(m)
      .filter((x: any) => x.gross > 0 || x.liveGmv > 0 || x.ad > 0)
      .sort((a: any, b: any) => b.gross - a.gross);
  }, [reports, videos, kols, wholesale, summaries, affiliate, stores, selected, month, lang]);

  const tot = useMemo(() => {
    const t = { gross: 0, net: 0, cancel: 0, refund: 0, orders: 0, live: 0, aff: 0, video: 0, card: 0, liveGmv: 0, ad: 0, views: 0, files: 0 };
    rows.forEach((x: any) => {
      (Object.keys(t) as (keyof typeof t)[]).forEach(k => k !== 'files' && ((t as any)[k] += num(x[k])));
      if (x.hasFile) t.files += 1;
    });
    return t;
  }, [rows]);

  const pie = useMemo(() => {
    const top = rows.slice(0, 6).map((x: any) => ({ name: x.name, value: x.gross }));
    const rest = rows.slice(6).reduce((a: number, x: any) => a + x.gross, 0);
    if (rest > 0) top.push({ name: T('Các cửa hàng khác', '其他店铺'), value: rest });
    return top.filter(x => x.value > 0);
  }, [rows, lang]);

  const card = 'bg-white border border-slate-200 rounded-lg p-5 md:p-6';
  const roi = tot.ad > 0 ? tot.liveGmv / tot.ad : null;
  const monthName = (m: string) => (lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `Tháng ${m.slice(5, 7)}/${m.slice(0, 4)}`);

  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen space-y-6 text-slate-800">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">{T('Cửa hàng', '店铺')}</p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">{T('Tổng quan cửa hàng', '店铺总览')}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {T(
              'Cùng số liệu với Dashboard và Tổng kết tháng: file đơn hàng, file affiliate, báo cáo live, Quản lý Video.',
              '与仪表盘、月度汇总同一数据：订单文件、达人文件、直播报告、视频管理。'
            )}
            {busy && <span className="ml-2 text-[#1d6ae5]">{T('Đang tổng hợp file đơn hàng (chỉ lần đầu)…', '正在汇总订单文件（仅首次）…')}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={month} onChange={e => setMonth(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white font-medium">
            {monthOptions.map(m => (
              <option key={m} value={m}>
                {monthName(m)}
                {fileCount(m) ? T(` · ${fileCount(m)} file đơn hàng`, ` · ${fileCount(m)} 个订单文件`) : ''}
              </option>
            ))}
          </select>
          <MultiSelectDropdown
            label="Cửa hàng (店铺)"
            options={stores.map(s => ({ value: s.id, label: s.name }))}
            selected={selected}
            onChange={setSelected}
          />
          <button onClick={load} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            ⟳ {T('Làm mới', '刷新')}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải…', '加载中…')}</p>
      ) : (
        <>
          {/* Totals */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              { label: T('Tổng doanh thu', '总销售额'), value: `${sm(tot.gross)} ₫`, sub: T(`${rows.length} cửa hàng · ${tot.files} có file đơn hàng`, `${rows.length} 个店铺 · ${tot.files} 个有订单文件`), big: true },
              { label: T('Thực nhận', '实收'), value: `${sm(tot.net)} ₫`, sub: tot.gross > 0 ? T(`hủy ${((tot.cancel / tot.gross) * 100).toFixed(1)}% · hoàn ${((tot.refund / tot.gross) * 100).toFixed(1)}%`, `取消 ${((tot.cancel / tot.gross) * 100).toFixed(1)}% · 退款 ${((tot.refund / tot.gross) * 100).toFixed(1)}%`) : '' },
              { label: T('Số đơn', '订单数'), value: tot.orders.toLocaleString('vi-VN'), sub: '' },
              { label: T('Live (báo cáo phiên)', '直播（场次报告）'), value: `${sm(tot.liveGmv)} ₫`, sub: `${tot.views.toLocaleString('vi-VN')} ${T('lượt xem', '观看')}` },
              { label: T('Chi phí quảng cáo live', '直播广告费'), value: `${sm(tot.ad)} ₫`, sub: tot.liveGmv > 0 ? T(`${((tot.ad / tot.liveGmv) * 100).toFixed(1)}% GMV live`, `占直播GMV ${((tot.ad / tot.liveGmv) * 100).toFixed(1)}%`) : '' },
              { label: T('ROI live', '直播ROI'), value: roi === null ? '—' : roi.toFixed(2), sub: T('GMV live ÷ chi phí QC', '直播GMV ÷ 广告费'), tone: roi === null ? '' : roi >= 3 ? 'text-emerald-700' : roi >= 1 ? 'text-amber-700' : 'text-rose-700' },
            ].map(t => (
              <div key={t.label} className={`rounded-lg p-4 ${(t as any).big ? 'bg-[#1d6ae5] text-white' : 'bg-white border border-slate-200'}`}>
                <p className={`text-[11px] ${(t as any).big ? 'text-white/80' : 'text-slate-500'}`}>{t.label}</p>
                <p className={`text-xl font-semibold tabular-nums mt-1 ${(t as any).big ? '' : (t as any).tone || 'text-slate-900'}`}>{t.value}</p>
                <p className={`text-[11px] mt-0.5 ${(t as any).big ? 'text-white/80' : 'text-slate-400'}`}>{t.sub}</p>
              </div>
            ))}
          </div>

          {rows.length === 0 ? (
            <div className={card}>
              <p className="text-sm text-slate-500">{T(`${monthName(month)} chưa có số liệu cửa hàng.`, `${monthName(month)}暂无店铺数据。`)}</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                {/* Revenue by store, split by source */}
                <div className={`${card} xl:col-span-2`}>
                  <h3 className="text-[15px] font-semibold text-slate-900 mb-1">{T('Doanh thu theo cửa hàng', '各店铺销售额')}</h3>
                  <p className="text-xs text-slate-500 mb-3">{T('Chia theo Live, Affiliate, Video, Thẻ sản phẩm', '按直播、达人、视频、商品卡拆分')}</p>
                  <ResponsiveContainer width="100%" height={Math.max(220, rows.length * 34 + 60)}>
                    <BarChart data={rows} layout="vertical" margin={{ left: 8, right: 16 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                      <XAxis type="number" tickFormatter={(v: number) => sm(v)} tick={{ fontSize: 11, fill: '#64748b' }} />
                      <YAxis type="category" dataKey="name" width={170} tick={{ fontSize: 12, fill: '#334155' }} />
                      <Tooltip formatter={(v: any, n: any) => [formatCurrency(Number(v)), n]} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      {SRC.map(s => (
                        <Bar key={s.key} dataKey={s.key} name={T(s.vi, s.zh)} stackId="a" fill={s.color} isAnimationActive={false} />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {/* Share of total */}
                <div className={card}>
                  <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Tỷ trọng doanh thu', '销售额占比')}</h3>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={pie} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={1} stroke="none" isAnimationActive={false}>
                          {pie.map((_, i) => (
                            <Cell key={i} fill={PIE[i % PIE.length]} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(v: any) => formatCurrency(Number(v))} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <ul className="space-y-2 mt-3">
                    {pie.map((p, i) => (
                      <li key={p.name} className="flex items-center justify-between gap-2 text-sm">
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: PIE[i % PIE.length] }} />
                          <span className="truncate text-slate-700">{p.name}</span>
                        </span>
                        <span className="tabular-nums text-slate-900 font-medium">{tot.gross > 0 ? ((p.value / tot.gross) * 100).toFixed(1) : 0}%</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Detail table */}
              <div className={card}>
                <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Chi tiết cửa hàng', '店铺明细')}</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead>
                      <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
                        <th className="py-2 pr-3">{T('Cửa hàng', '店铺')}</th>
                        <th className="py-2 px-3 text-right">{T('Tổng doanh thu', '总销售额')}</th>
                        <th className="py-2 px-3 text-right">{T('Thực nhận', '实收')}</th>
                        <th className="py-2 px-3 text-right">{T('Hủy / hoàn', '取消/退款')}</th>
                        <th className="py-2 px-3 text-right">Live</th>
                        <th className="py-2 px-3 text-right">Affiliate</th>
                        <th className="py-2 px-3 text-right">Video</th>
                        <th className="py-2 px-3 text-right">{T('Thẻ SP', '商品卡')}</th>
                        <th className="py-2 px-3 text-right">{T('GMV live báo cáo', '直播报告GMV')}</th>
                        <th className="py-2 px-3 text-right">{T('Chi phí QC', '广告费')}</th>
                        <th className="py-2 px-3 text-right">ROI</th>
                        <th className="py-2 pl-3 text-right">{T('Đơn', '订单')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((x: any) => {
                        const r = x.ad > 0 ? x.liveGmv / x.ad : null;
                        const cr = x.hasFile && x.gross > 0 ? ((x.cancel + x.refund) / x.gross) * 100 : null;
                        return (
                          <tr key={x.sid} className="border-b border-slate-100 last:border-0">
                            <td className="py-3 pr-3">
                              <p className="font-medium text-slate-900">{x.name}</p>
                              <p className={`text-[11px] ${x.hasFile || x.isSi ? 'text-emerald-700' : 'text-amber-700'}`}>
                                {x.isSi ? T('Theo Báo cáo sỉ, trước VAT', '按批发报告，不含税') : x.hasFile ? T('Theo file đơn hàng', '按订单文件') : T('Chưa có file, theo báo cáo nhân viên', '无文件，按员工报告')}
                              </p>
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap text-right font-semibold text-slate-900">{sm(x.gross)}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right">{x.hasFile ? sm(x.net) : '—'}</td>
                            <td className={`py-3 px-3 text-right ${cr !== null && cr > 15 ? 'text-rose-700' : ''}`}>{cr === null ? '—' : `${cr.toFixed(1)}%`}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right">{sm(x.live)}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right">{sm(x.aff)}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right">{sm(x.video)}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right">{sm(x.card)}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right text-slate-600">{sm(x.liveGmv)}</td>
                            <td className="py-3 px-3 whitespace-nowrap text-right text-slate-600">{sm(x.ad)}</td>
                            <td className={`py-3 px-3 text-right font-medium ${r === null ? 'text-slate-400' : r >= 3 ? 'text-emerald-700' : r >= 1 ? 'text-amber-700' : 'text-rose-700'}`}>
                              {r === null ? '—' : r.toFixed(2)}
                            </td>
                            <td className="py-3 pl-3 whitespace-nowrap text-right">{x.orders.toLocaleString('vi-VN')}</td>
                          </tr>
                        );
                      })}
                      <tr className="border-t-2 border-slate-200 font-semibold text-slate-900">
                        <td className="py-3 pr-3">{T('Tổng', '合计')}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.gross)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.net)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{tot.gross > 0 ? `${(((tot.cancel + tot.refund) / tot.gross) * 100).toFixed(1)}%` : '—'}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.live)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.aff)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.video)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.card)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.liveGmv)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{sm(tot.ad)}</td>
                        <td className="py-3 px-3 whitespace-nowrap text-right">{roi === null ? '—' : roi.toFixed(2)}</td>
                        <td className="py-3 pl-3 whitespace-nowrap text-right">{tot.orders.toLocaleString('vi-VN')}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-slate-500 mt-3">
                  {T(
                    'Live, Affiliate, Video, Thẻ SP: theo file đơn hàng và file affiliate (cửa hàng chưa có file thì theo báo cáo nhân viên). GMV live báo cáo, chi phí QC, ROI: theo báo cáo phiên live.',
                    '直播、达人、视频、商品卡：按订单文件与达人文件（无文件的店铺按员工报告）。直播报告GMV、广告费、ROI：按直播场次报告。'
                  )}
                </p>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
};
