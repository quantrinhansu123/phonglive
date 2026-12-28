import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { MultiSelectDropdown } from '../components/MultiSelectDropdown';
import { deleteAdCosts, fetchAdCosts, fetchKolCollabs, fetchLiveReports, fetchStores, logShopUpload, saveAdCosts } from '../services/dataService';
import { KolCollab, LiveReport, Store } from '../types';
import { isAdmin as isAdminUser } from '../utils/permissionUtils';
import { adPeriodFromName, parseAdsFile, ParsedAds } from '../utils/adsImport';
import { exportToExcel } from '../utils/excelUtils';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { handleOf } from '../utils/kocAttribution';
import { storeRevenue, useMonthStoreData } from '../utils/monthData';
import { computeDuplicates, reportDay } from './BDKol';

/*
 * Chi phí quảng cáo: TikTok Ads (GMV Max) files uploaded per store.
 *  - Campaign overview (by day): total ad cost of the shop, ads GMV, orders
 *  - Campaign files (Live / product): cost per campaign; a live campaign named after a KOC is linked to the BD staff of that KOC
 * Revenue for "% doanh thu" comes from the order files (Tổng kết tháng), the same totals as the Dashboard.
 */

const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const num = (v: unknown) => Number(v) || 0;
const fmtDay = (d: string) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');

interface StoreAds {
  days?: Record<string, { c: number; g: number; o: number }>;
  camps?: Record<string, { n: string; t: 'live' | 'product'; c: number; g: number; o: number; v: number; k: string; f: string; to: string }>;
  cur?: string;
  rate?: number;
}

export const AdCosts: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };
  const isAdmin = isAdminUser();

  const [month, setMonth] = useState(ymNow());
  const [stores, setStores] = useState<Store[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [ads, setAds] = useState<Record<string, StoreAds>>({});
  const [kols, setKols] = useState<KolCollab[]>([]);
  const [lives, setLives] = useState<LiveReport[]>([]);
  const [loading, setLoading] = useState(true);
  const { summaries, affiliate } = useMonthStoreData(month, true);

  const [upload, setUpload] = useState<{ files: File[]; storeId: string; rate: string } | null>(null);
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const reqRef = useRef(0);
  const load = async (m = month) => {
    const req = ++reqRef.current;
    setLoading(true);
    try {
      const [st, a, k, l] = await Promise.all([fetchStores(), fetchAdCosts(m).catch(() => ({})), fetchKolCollabs().catch(() => []), fetchLiveReports().catch(() => [])]);
      if (req !== reqRef.current) return; // a newer load (other month) is running
      setStores(st.filter(s => s.id !== 'all'));
      setAds(a || {});
      setKols(k);
      setLives(l);
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  };
  useEffect(() => {
    load(month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const storeName = (id: string) => stores.find(s => s.id === id)?.name || id;
  const storeIds = useMemo(() => {
    const ids = Object.keys(ads).filter(id => Object.keys(ads[id]?.days || {}).length || Object.keys(ads[id]?.camps || {}).length);
    return picked.length ? ids.filter(id => picked.includes(id)) : ids;
  }, [ads, picked]);

  /* ---------------- totals ---------------- */
  const data = useMemo(() => {
    const perStore = storeIds.map(id => {
      const a = ads[id] || {};
      const days = Object.values(a.days || {});
      const camps = Object.values(a.camps || {}).filter(Boolean);
      const dayCost = days.reduce((s, d) => s + num(d.c), 0);
      const campCost = camps.reduce((s, c) => s + num(c.c), 0);
      const live = camps.filter(c => c.t === 'live');
      const liveCost = live.reduce((s, c) => s + num(c.c), 0);
      const liveGross = live.reduce((s, c) => s + num(c.g), 0);
      // The overview file covers every campaign of the shop; without it, the campaign files are the total.
      const cost = dayCost > 0 ? dayCost : campCost;
      const gross = dayCost > 0 ? days.reduce((s, d) => s + num(d.g), 0) : camps.reduce((s, c) => s + num(c.g), 0);
      const orders = dayCost > 0 ? days.reduce((s, d) => s + num(d.o), 0) : camps.reduce((s, c) => s + num(c.o), 0);
      const liveEntered = lives.filter(r => r.channelId === id && (r.date || '').slice(0, 7) === month).reduce((s, r) => s + num(r.adCost), 0);
      const sum = summaries[id];
      const revenue = sum ? storeRevenue(sum, affiliate[id]).gross : 0;
      return {
        id,
        name: storeName(id),
        cost,
        gross,
        orders,
        liveCost,
        liveGross,
        otherCost: Math.max(0, cost - liveCost),
        revenue,
        liveEntered,
        hasDaily: dayCost > 0,
        days: Object.keys(a.days || {}).length,
        camps: new Set(Object.entries(a.camps || {}).filter(([, c]) => c).map(([k, c]: [string, any]) => c.id || k)).size,
        rate: a.rate || 0,
        cur: a.cur || '',
      };
    });
    const t = perStore.reduce(
      (s, r) => ({
        cost: s.cost + r.cost,
        gross: s.gross + r.gross,
        orders: s.orders + r.orders,
        liveCost: s.liveCost + r.liveCost,
        otherCost: s.otherCost + r.otherCost,
        revenue: s.revenue + r.revenue,
      }),
      { cost: 0, gross: 0, orders: 0, liveCost: 0, otherCost: 0, revenue: 0 }
    );

    // Daily chart (all chosen stores together)
    const byDay: Record<string, { d: string; cost: number; gross: number }> = {};
    storeIds.forEach(id =>
      Object.entries(ads[id]?.days || {}).forEach(([d, v]) => {
        const x = (byDay[d] ||= { d, cost: 0, gross: 0 });
        x.cost += num(v.c);
        x.gross += num(v.g);
      })
    );
    const daily = Object.values(byDay)
      .sort((a, b) => a.d.localeCompare(b.d))
      .map(x => ({ ...x, label: fmtDay(x.d), roi: x.cost ? +(x.gross / x.cost).toFixed(2) : 0 }));

    // Campaigns, linked to the BD staff of the KOC in the campaign name
    const dup = computeDuplicates(kols);
    const red = new Set(kols.filter(k => k.id && dup.get(k.id)?.level === 'red').map(k => k.id!));
    const inMonth = kols.filter(k => !red.has(k.id || '') && reportDay(k).slice(0, 7) === month);
    const campaigns = storeIds
      .flatMap(id =>
        Object.values(
          Object.entries(ads[id]?.camps || {}).reduce((g: Record<string, any>, [key, c]: [string, any]) => {
            if (!c) return g;
            const cid = c.id || key;
            const x = (g[cid] ||= { ...c, c: 0, g: 0, o: 0, v: 0, cid });
            x.c += num(c.c);
            x.g += num(c.g);
            x.o += num(c.o);
            x.v += num(c.v);
            if (c.f && (!x.f || c.f < x.f)) x.f = c.f;
            if (c.to && (!x.to || c.to > x.to)) x.to = c.to;
            return g;
          }, {})
        ).map((c: any) => {
          const cid = c.cid;
          const h = c.k && !/\s/.test(c.k) ? c.k : '';
          const rows = h ? kols.filter(k => handleOf(k.creatorId) === h && (!k.storeId || k.storeId === id)) : [];
          const staff = Array.from(new Set(rows.map(k => k.staffName).filter(Boolean)));
          const entered = h ? inMonth.filter(k => handleOf(k.creatorId) === h).reduce((s, k) => s + num(k.adCost), 0) : 0;
          return { id: cid, storeId: id, store: storeName(id), ...c, handle: h, staff, entered };
        })
      )
      .filter(c => c.c > 0 || c.g > 0)
      .sort((a, b) => b.c - a.c);
    const idle = storeIds.reduce((s, id) => s + Object.values(ads[id]?.camps || {}).filter(c => !num(c.c) && !num(c.g)).length, 0);

    // Ad cost staff entered in Team BD this month (for comparison)
    const bdEntered = inMonth.filter(k => !picked.length || picked.includes(k.storeId || '')).reduce((s, k) => s + num(k.adCost), 0);
    return { perStore: perStore.sort((a, b) => b.cost - a.cost), t, daily, campaigns, idle, bdEntered };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ads, storeIds, summaries, affiliate, kols, lives, month, stores, picked]);

  const roi = (g: number, c: number) => (c > 0 ? (g / c).toFixed(2) : '–');
  const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '–');

  /* ---------------- upload ---------------- */
  const runUpload = async () => {
    if (!upload || !upload.files.length || !upload.storeId) return;
    const rate = Number(String(upload.rate).replace(/[^\d.]/g, '')) || 0;
    const fallback = { from: `${month}-01`, to: `${month}-${String(new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate()).padStart(2, '0')}` };
    const done: string[] = [];
    let target = month;
    try {
      for (const file of upload.files) {
        setBusy(T(`Đang đọc ${file.name}…`, `正在读取 ${file.name}…`));
        const p: ParsedAds = await parseAdsFile(file, rate, fallback);
        if (p.currency !== 'VND') localStorage.setItem('adUsdRate', String(rate));
        if (p.kind === 'daily') {
          const byMonth: Record<string, Record<string, unknown>> = {};
          p.days.forEach(d => ((byMonth[d.d.slice(0, 7)] ||= {})[`days/${d.d}`] = { c: d.cost, g: d.gross, o: d.orders }));
          for (const [m, patch] of Object.entries(byMonth)) await saveAdCosts(m, upload.storeId, { ...patch, cur: p.currency, rate: p.currency === 'VND' ? 1 : rate });
        } else {
          const m = p.to.slice(0, 7);
          const patch: Record<string, unknown> = { cur: p.currency, rate: p.currency === 'VND' ? 1 : rate };
          // One record per campaign and per file period: weekly files add up; a file overlapping an earlier one replaces it
          const keyOf = (c: { id: string; from: string; to: string }) => `${c.id}_${c.from}_${c.to}`;
          p.campaigns.forEach(c => (patch[`camps/${keyOf(c)}`] = { id: c.id, n: c.name, t: c.type, c: c.cost, g: c.gross, o: c.orders, v: c.views, k: c.target, f: c.from, to: c.to }));
          const old = ((await fetchAdCosts(m).catch(() => ({}))) as any)?.[upload.storeId]?.camps || {};
          Object.entries(old).forEach(([k, v]: [string, any]) => {
            if (patch[`camps/${k}`]) return;
            if (v?.f && v?.to && v.f <= p.to && p.from <= v.to && (v.t || 'product') === (p.campaigns[0]?.type || v.t)) patch[`camps/${k}`] = null;
          });
          await saveAdCosts(m, upload.storeId, patch);
        }
        const totalVnd = p.kind === 'daily' ? p.days.reduce((s, d) => s + d.cost, 0) : p.campaigns.reduce((s, c) => s + c.cost, 0);
        await logShopUpload({
          kind: 'ads',
          storeId: upload.storeId,
          file: file.name,
          from: p.from,
          to: p.to,
          rows: p.kind === 'daily' ? p.days.length : p.campaigns.length,
          by: localStorage.getItem('currentUser') || '',
        });
        done.push(
          `${file.name}: ${p.kind === 'daily' ? T(`${p.days.length} ngày`, `${p.days.length} 天`) : T(`${p.campaigns.length} chiến dịch`, `${p.campaigns.length} 个广告系列`)} · ${formatCurrency(totalVnd)}${
            p.currency !== 'VND' ? ` (${p.costOriginal.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${p.currency})` : ''
          }`
        );
        target = p.to.slice(0, 7);
      }
      alert(T('Đã cập nhật:\n', '已更新：\n') + done.join('\n'));
      setUpload(null);
      if (target !== month) setMonth(target);
      else await load(month);
    } catch (e: any) {
      alert((done.length ? T('Đã cập nhật:\n', '已更新：\n') + done.join('\n') + '\n\n' : '') + (e?.message || T('Tải file không thành công', '上传失败')));
      if (done.length) await load(month);
    } finally {
      setBusy('');
    }
  };

  const removeStore = async (id: string) => {
    if (!confirm(T(`Xóa toàn bộ chi phí quảng cáo ${storeName(id)} của tháng ${month.slice(5)}/${month.slice(0, 4)}? Có thể tải file lên lại sau.`, `删除 ${storeName(id)} 在 ${month} 的全部广告费数据？之后可重新上传。`))) return;
    await deleteAdCosts(month, id);
    await load(month);
  };

  const exportExcel = () =>
    exportToExcel(
      data.campaigns.map(c => ({
        [T('Cửa hàng', '店铺')]: c.store,
        [T('Chiến dịch', '广告系列')]: c.n,
        [T('Loại', '类型')]: c.t === 'live' ? 'LIVE' : T('Sản phẩm', '商品'),
        [T('KOC / shop', '达人/店铺')]: c.k,
        [T('NV phụ trách KOC', '负责BD')]: c.staff.join(', '),
        [T('Chi phí (₫)', '花费 (₫)')]: c.c,
        [T('GMV từ QC (₫)', '广告GMV (₫)')]: c.g,
        ROI: c.c ? +(c.g / c.c).toFixed(2) : 0,
        [T('Đơn', '订单')]: c.o,
        [T('Lượt xem live', '直播观看')]: c.v,
        [T('NV khai chi phí QC (₫)', '员工填报广告费 (₫)')]: c.entered,
      })),
      `chi-phi-quang-cao-${month}`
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

  const Card = 'bg-white border border-slate-200 rounded-lg p-5';
  const t = data.t;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{T('Chi phí quảng cáo', '广告费')}</h1>
          <p className="text-sm text-slate-500">{T('Từ file TikTok Ads (GMV Max) tải lên theo cửa hàng', '按店铺上传的 TikTok Ads（GMV Max）文件')}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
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
          <MultiSelectDropdown
            label={T('Cửa hàng', '店铺')}
            options={Object.keys(ads).map(id => ({ value: id, label: storeName(id) }))}
            selected={picked}
            onChange={setPicked}
            wide
          />
          <button
            onClick={() => setUpload({ files: [], storeId: picked.length === 1 ? picked[0] : '', rate: localStorage.getItem('adUsdRate') || '' })}
            className="rounded-md px-3 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]"
          >
            {T('Tải file chi phí quảng cáo', '上传广告费文件')}
          </button>
          {data.campaigns.length > 0 && (
            <button onClick={() => exportExcel()} className="rounded-md px-3 py-2 text-sm border border-slate-300 bg-white hover:bg-slate-50">
              {T('Xuất Excel', '导出 Excel')}
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải…', '加载中…')}</p>
      ) : !storeIds.length ? (
        <div className={`${Card} text-center py-12`}>
          <p className="text-slate-700">{T(`Tháng ${month.slice(5)}/${month.slice(0, 4)} chưa có file chi phí quảng cáo.`, `${month} 尚无广告费文件。`)}</p>
          <p className="text-sm text-slate-500 mt-1">
            {T('Tải file "Campaign overview data" (theo ngày) và file chiến dịch Live/Sản phẩm từ TikTok Ads Manager.', '请上传 TikTok Ads Manager 的“Campaign overview data”（按天）和直播/商品广告系列文件。')}
          </p>
        </div>
      ) : (
        <>
          {/* Tiles */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
            <div className="rounded-lg bg-[#1d6ae5] text-white p-5 col-span-2 lg:col-span-1">
              <p className="text-sm text-white/80">{T('Tổng chi phí quảng cáo', '广告总花费')}</p>
              <p className="text-3xl font-semibold tabular-nums mt-1">{sm(t.cost)} ₫</p>
              <p className="text-xs text-white/80 mt-2 tabular-nums">{formatCurrency(t.cost)}</p>
            </div>
            {[
              { vi: 'GMV từ quảng cáo', zh: '广告带来GMV', v: `${sm(t.gross)} ₫`, s: formatCurrency(t.gross) },
              { vi: 'ROI quảng cáo', zh: '广告ROI', v: roi(t.gross, t.cost), s: T('GMV từ QC ÷ chi phí', '广告GMV ÷ 花费') },
              { vi: 'Chi phí / doanh thu cửa hàng', zh: '广告费占店铺销售额', v: pct(t.cost, t.revenue), s: t.revenue ? `${T('Doanh thu', '销售额')} ${sm(t.revenue)} ₫` : T('Chưa có file đơn hàng', '尚无订单文件') },
              { vi: 'Đơn từ quảng cáo', zh: '广告订单', v: t.orders.toLocaleString('vi-VN'), s: `${T('Chi phí/đơn', '单均花费')} ${t.orders ? formatCurrency(Math.round(t.cost / t.orders)) : '–'}` },
              { vi: 'Quảng cáo LIVE', zh: '直播广告', v: `${sm(t.liveCost)} ₫`, s: `${pct(t.liveCost, t.cost)} · ${T('còn lại', '其余')} ${sm(t.otherCost)} ₫` },
            ].map(x => (
              <div key={x.vi} className="rounded-lg border border-slate-200 bg-white p-5">
                <p className="text-sm text-slate-600">{T(x.vi, x.zh)}</p>
                <p className="text-2xl font-semibold tabular-nums text-slate-900 mt-1">{x.v}</p>
                <p className="text-xs text-slate-500 mt-1 tabular-nums">{x.s}</p>
              </div>
            ))}
          </div>
          {data.bdEntered > 0 && (
            <p className="text-sm text-slate-600 -mt-2">
              {T('Chi phí QC nhân viên khai ở Team BD tháng này', '本月 BD 员工填报的广告费')}: <b className="tabular-nums">{formatCurrency(data.bdEntered)}</b> ({pct(data.bdEntered, t.cost)} {T('so với file', '占文件')})
            </p>
          )}

          {/* Daily chart */}
          {data.daily.length > 0 && (
            <div className={Card}>
              <h2 className="font-semibold text-slate-900 mb-3">{T('Chi phí và GMV quảng cáo theo ngày', '每日广告花费与GMV')}</h2>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.daily} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                    <YAxis yAxisId="m" tickFormatter={v => sm(v)} tick={{ fontSize: 11 }} width={60} />
                    <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11 }} width={35} />
                    <Tooltip formatter={(v: any, n: any) => (n === 'ROI' ? v : formatCurrency(v))} />
                    <Legend />
                    <Bar yAxisId="m" dataKey="cost" name={T('Chi phí', '花费')} fill="#e11d48" radius={[3, 3, 0, 0]} />
                    <Bar yAxisId="m" dataKey="gross" name={T('GMV từ QC', '广告GMV')} fill="#1d6ae5" radius={[3, 3, 0, 0]} />
                    <Line yAxisId="r" dataKey="roi" name="ROI" stroke="#10b981" strokeWidth={2} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* By store */}
          <div className={Card}>
            <h2 className="font-semibold text-slate-900 mb-3">{T('Theo cửa hàng', '按店铺')}</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500 border-b">
                    <th className="py-2 px-2">{T('Cửa hàng', '店铺')}</th>
                    <th className="py-2 px-2 text-right">{T('Chi phí', '花费')}</th>
                    <th className="py-2 px-2 text-right">{T('GMV từ QC', '广告GMV')}</th>
                    <th className="py-2 px-2 text-right">ROI</th>
                    <th className="py-2 px-2 text-right">{T('Doanh thu cửa hàng', '店铺销售额')}</th>
                    <th className="py-2 px-2 text-right">{T('Chi phí / doanh thu', '花费占比')}</th>
                    <th className="py-2 px-2 text-right">{T('QC LIVE (file)', '直播广告（文件）')}</th>
                    <th className="py-2 px-2 text-right">{T('QC LIVE nhân viên nhập', '员工录入直播广告费')}</th>
                    <th className="py-2 px-2">{T('Dữ liệu', '数据')}</th>
                    {isAdmin && <th className="py-2 px-2"></th>}
                  </tr>
                </thead>
                <tbody>
                  {data.perStore.map(r => (
                    <tr key={r.id} className="border-b border-slate-100">
                      <td className="py-2 px-2 font-medium text-slate-800">{r.name}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(r.cost)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(r.gross)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{roi(r.gross, r.cost)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{r.revenue ? formatCurrency(r.revenue) : '–'}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{pct(r.cost, r.revenue)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(r.liveCost)}</td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {r.liveEntered ? (
                          <span className={r.liveCost && Math.abs(r.liveEntered - r.liveCost) <= r.liveCost * 0.1 ? 'text-emerald-700' : 'text-rose-600'}>{formatCurrency(r.liveEntered)}</span>
                        ) : (
                          <span className="text-slate-400">–</span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-xs text-slate-500">
                        {r.days > 0 && T(`${r.days} ngày`, `${r.days} 天`)}
                        {r.days > 0 && r.camps > 0 && ' · '}
                        {r.camps > 0 && T(`${r.camps} chiến dịch`, `${r.camps} 个广告系列`)}
                        {r.cur && r.cur !== 'VND' && ` · 1 ${r.cur} = ${r.rate.toLocaleString('vi-VN')} ₫`}
                      </td>
                      {isAdmin && (
                        <td className="py-2 px-2 text-right">
                          <button onClick={() => removeStore(r.id)} className="text-xs text-rose-600 hover:underline">
                            {T('Xóa', '删除')}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Campaigns */}
          {data.campaigns.length > 0 && (
            <div className={Card}>
              <h2 className="font-semibold text-slate-900 mb-3">{T('Theo chiến dịch', '按广告系列')}</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-500 border-b">
                      <th className="py-2 px-2">{T('Chiến dịch', '广告系列')}</th>
                      <th className="py-2 px-2">{T('Loại', '类型')}</th>
                      <th className="py-2 px-2">{T('KOC / shop', '达人/店铺')}</th>
                      <th className="py-2 px-2">{T('NV phụ trách KOC', '负责BD')}</th>
                      <th className="py-2 px-2 text-right">{T('Chi phí', '花费')}</th>
                      <th className="py-2 px-2 text-right">{T('GMV từ QC', '广告GMV')}</th>
                      <th className="py-2 px-2 text-right">ROI</th>
                      <th className="py-2 px-2 text-right">{T('Đơn', '订单')}</th>
                      <th className="py-2 px-2 text-right">{T('NV khai chi phí QC', '员工填报广告费')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.campaigns.map(c => (
                      <tr key={c.storeId + c.id} className="border-b border-slate-100">
                        <td className="py-2 px-2 max-w-[320px]">
                          <p className="truncate text-slate-800" title={c.n}>
                            {c.n}
                          </p>
                          {storeIds.length > 1 && <p className="text-xs text-slate-400">{c.store}</p>}
                        </td>
                        <td className="py-2 px-2">
                          <span className={`text-xs px-2 py-0.5 rounded-full ${c.t === 'live' ? 'bg-rose-50 text-rose-700' : 'bg-slate-100 text-slate-600'}`}>{c.t === 'live' ? 'LIVE' : T('Sản phẩm', '商品')}</span>
                        </td>
                        <td className="py-2 px-2 text-slate-700">{c.handle ? `@${c.handle}` : c.k || '–'}</td>
                        <td className="py-2 px-2 text-slate-700">{c.staff.length ? c.staff.join(', ') : c.handle ? <span className="text-amber-600">{T('Chưa có ở Team BD', 'BD 未登记')}</span> : '–'}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(c.c)}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(c.g)}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{roi(c.g, c.c)}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{num(c.o).toLocaleString('vi-VN')}</td>
                        <td className="py-2 px-2 text-right tabular-nums">
                          {c.handle ? (
                            c.entered ? (
                              <span className={Math.abs(c.entered - c.c) <= c.c * 0.1 ? 'text-emerald-700' : 'text-rose-600'}>{formatCurrency(c.entered)}</span>
                            ) : (
                              <span className="text-slate-400">{T('Chưa khai', '未填报')}</span>
                            )
                          ) : (
                            '–'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {data.idle > 0 && <p className="text-xs text-slate-500 mt-2">{T(`${data.idle} chiến dịch không phát sinh chi phí trong kỳ, không hiện.`, `${data.idle} 个广告系列本期无花费，未显示。`)}</p>}
            </div>
          )}
        </>
      )}

      {/* Upload dialog */}
      {upload && (
        <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center p-4" onClick={() => !busy && setUpload(null)}>
          <div className="bg-white rounded-lg w-full max-w-md p-6 space-y-4 shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-slate-900">{T('Tải file chi phí quảng cáo', '上传广告费文件')}</h3>
            <p className="text-sm text-slate-500">
              {T(
                'File xuất từ TikTok Ads Manager: "Campaign overview data" (theo ngày) và file chiến dịch Live / Sản phẩm. Chọn được nhiều file cùng lúc. Tải theo ngày, tuần hay cả tháng đều được: các ngày khác nhau được cộng dồn, file trùng ngày với file cũ sẽ thay file cũ.',
                'TikTok Ads Manager 导出的文件：“Campaign overview data”（按天）及直播/商品广告系列文件。可一次选择多个文件。按天、按周或按月上传均可：不同日期累加，与旧文件日期重叠则替换。'
              )}
            </p>
            <label className="block">
              <span className="text-xs text-slate-500">{T('Cửa hàng', '店铺')} *</span>
              <select value={upload.storeId} onChange={e => setUpload(u => (u ? { ...u, storeId: e.target.value } : u))} className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
                <option value="">—</option>
                {stores.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".xlsx,.xls,.csv"
              onChange={e => {
                const files = Array.from(e.target.files || []);
                setUpload(u => (u ? { ...u, files } : u));
              }}
              className="block w-full text-sm"
            />
            {upload.files.length > 0 && (
              <ul className="text-xs text-slate-600 space-y-0.5">
                {upload.files.map(f => {
                  const p = adPeriodFromName(f.name);
                  return (
                    <li key={f.name}>
                      {f.name} {p ? `· ${fmtDay(p.from)}–${fmtDay(p.to)}/${p.to.slice(0, 4)}` : ''}
                    </li>
                  );
                })}
              </ul>
            )}
            <label className="block">
              <span className="text-xs text-slate-500">{T('Tỷ giá USD → VND (file tính bằng USD)', '美元汇率 USD → VND（文件为美元时）')}</span>
              <input
                inputMode="decimal"
                value={upload.rate}
                onChange={e => setUpload(u => (u ? { ...u, rate: e.target.value } : u))}
                placeholder="VD 26300"
                className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
              />
            </label>
            {busy && <p className="text-sm text-[#1d6ae5]">{busy}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setUpload(null)} disabled={!!busy} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
                {T('Hủy', '取消')}
              </button>
              <button onClick={runUpload} disabled={!!busy || !upload.files.length || !upload.storeId} className="px-5 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50">
                {T('Tải lên', '上传')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
