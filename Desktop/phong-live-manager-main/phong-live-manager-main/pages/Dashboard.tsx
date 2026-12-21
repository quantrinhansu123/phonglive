import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fetchKolCollabs, fetchLiveReports, fetchPersonnel, fetchStores, fetchVideoMetrics } from '../services/dataService';
import { KolCollab, LiveReport, Personnel, Store, VideoMetric } from '../types';
import { computeDuplicates } from './BDKol';
import { formatCurrency, matchNames } from '../utils/formatUtils';
import { Lang, pick, useLang } from '../utils/i18n';
import {
  getCurrentUserName,
  getPartnerId,
  isAdmin,
  isPartner,
  isRegularEmployee,
  isTrungKhong,
} from '../utils/permissionUtils';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

type PeriodKey = 'today' | 'yesterday' | '7d' | '30d' | 'thisMonth' | 'lastMonth' | 'custom';

const PERIODS: { key: PeriodKey; vi: string; zh: string }[] = [
  { key: 'today', vi: 'Hôm nay', zh: '今天' },
  { key: 'yesterday', vi: 'Hôm qua', zh: '昨天' },
  { key: '7d', vi: '7 ngày', zh: '近7天' },
  { key: '30d', vi: '30 ngày', zh: '近30天' },
  { key: 'thisMonth', vi: 'Tháng này', zh: '本月' },
  { key: 'lastMonth', vi: 'Tháng trước', zh: '上月' },
  { key: 'custom', vi: 'Tùy chọn', zh: '自定义' },
];

// Local-date string (YYYY-MM-DD). toISOString() uses UTC and shifts the day before 7am in Vietnam.
const ymd = (d: Date): string => {
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};
const parseYmd = (s: string): Date => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
const addDays = (s: string, n: number): string => {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const daysBetween = (from: string, to: string): number =>
  Math.round((parseYmd(to).getTime() - parseYmd(from).getTime()) / 86400000) + 1;

const rangeFor = (key: PeriodKey, custom: { from: string; to: string }) => {
  const today = ymd(new Date());
  const now = new Date();
  switch (key) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case '7d':
      return { from: addDays(today, -6), to: today };
    case '30d':
      return { from: addDays(today, -29), to: today };
    case 'thisMonth':
      return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case 'lastMonth':
      return {
        from: ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        to: ymd(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
    default:
      return custom;
  }
};

const num = (v: unknown) => Number(v) || 0;

// Live hours of one session: from start/end time, falling back to the "duration" text ("2h", "1h30", "90p").
const sessionHours = (r: LiveReport): number => {
  const toMin = (t?: string) => {
    if (!t || !/^\d{1,2}:\d{2}/.test(t)) return null;
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };
  const s = toMin(r.startTime);
  const e = toMin(r.endTime);
  if (s !== null && e !== null) {
    let diff = e - s;
    if (diff < 0) diff += 24 * 60;
    if (diff > 0) return diff / 60;
  }
  const d = (r.duration || '').toString().toLowerCase().replace(/\s/g, '');
  const h = d.match(/(\d+(?:[.,]\d+)?)h/);
  const m = d.match(/(\d+)(?:p|m|phút)/);
  const hm = d.match(/^(\d{1,2}):(\d{2})$/);
  if (hm) return Number(hm[1]) + Number(hm[2]) / 60;
  if (h || m) return (h ? Number(h[1].replace(',', '.')) : 0) + (m ? Number(m[1]) / 60 : 0);
  return 0;
};

// Short money: "7.35 tỷ" / "820 tr" in Vietnamese, "73.5亿" / "820万" in Chinese.
const shortMoney = (v: number, lang: Lang = 'vi'): string => {
  const a = Math.abs(v);
  const trim = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
  if (lang === 'zh') {
    if (a >= 1e8) return `${trim(v / 1e8, 2)}亿`;
    if (a >= 1e4) return `${trim(v / 1e4, a >= 1e6 ? 0 : 1)}万`;
    return `${Math.round(v)}`;
  }
  if (a >= 1e9) return `${trim(v / 1e9, 2)} tỷ`;
  if (a >= 1e6) return `${trim(v / 1e6, 1)} tr`;
  if (a >= 1e3) return `${Math.round(v / 1e3)}k`;
  return `${Math.round(v)}`;
};

const pctChange = (cur: number, prev: number): number | null => {
  if (!prev) return cur ? null : 0;
  return ((cur - prev) / Math.abs(prev)) * 100;
};

const fmtDay = (s: string) => {
  const d = parseYmd(s);
  return `${`${d.getDate()}`.padStart(2, '0')}/${`${d.getMonth() + 1}`.padStart(2, '0')}`;
};

interface Agg {
  gmv: number;
  adCost: number;
  orders: number;
  views: number;
  hours: number;
  sessions: number;
}
const emptyAgg = (): Agg => ({ gmv: 0, adCost: 0, orders: 0, views: 0, hours: 0, sessions: 0 });
const addTo = (a: Agg, r: LiveReport) => {
  a.gmv += num(r.gmv);
  a.adCost += num(r.adCost);
  a.orders += num(r.orders);
  a.views += num(r.totalViews);
  a.hours += sessionHours(r);
  a.sessions += 1;
};
const sumAgg = (rows: LiveReport[]): Agg => {
  const a = emptyAgg();
  rows.forEach(r => addTo(a, r));
  return a;
};
const roiOf = (a: Agg) => (a.adCost > 0 ? a.gmv / a.adCost : 0);

// Palette: bright corporate blue as the main colour, soft greys, a warm gold accent.
const BLUE = '#1d6ae5';
const BLUE_SOFT = '#9cc0f5';
const GOLD = '#e0a526';

// ROI thresholds used for colours across the page.
const ROI_LOSS = 1;
const roiColor = (roi: number, hasCost: boolean) => {
  if (!hasCost) return 'text-slate-400';
  if (roi < ROI_LOSS) return 'text-rose-700';
  return 'text-slate-900';
};

/* ------------------------------------------------------------------ */
/* Small UI pieces                                                     */
/* ------------------------------------------------------------------ */

// Label in the chosen interface language only (Vietnamese or Chinese, never both).
const Bi: React.FC<{ vi: React.ReactNode; zh: string; stacked?: boolean; className?: string }> = ({
  vi,
  zh,
  className,
}) => {
  const lang = useLang();
  return <span className={className}>{lang === 'zh' ? zh : vi}</span>;
};

const Delta: React.FC<{ value: number | null; inverse?: boolean }> = ({ value, inverse }) => {
  if (value === null) return <span className="text-xs text-slate-400">—</span>;
  if (Math.abs(value) < 0.5) return <span className="text-xs text-slate-400">0%</span>;
  const up = value > 0;
  const good = inverse ? !up : up;
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-xs font-medium tabular-nums ${
        good ? 'text-emerald-700' : 'text-rose-700'
      }`}
    >
      {up ? '▲' : '▼'} {Math.abs(value).toFixed(Math.abs(value) >= 10 ? 0 : 1)}%
    </span>
  );
};

const KpiCard: React.FC<{
  title: React.ReactNode;
  value: string;
  sub?: React.ReactNode;
  delta: number | null;
  inverse?: boolean;
  spark: { v: number }[];
  color: string;
  valueClass?: string;
}> = ({ title, value, sub, delta, inverse, spark, color, valueClass }) => (
  <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
    <div className="flex items-start justify-between gap-2">
      <p className="text-[11px] font-medium text-slate-500 uppercase tracking-[0.12em]">{title}</p>
      <Delta value={delta} inverse={inverse} />
    </div>
    <p className={`text-[28px] font-semibold mt-3 leading-none tracking-tight tabular-nums ${valueClass || 'text-slate-900'}`}>
      {value}
    </p>
    {sub && <div className="text-xs text-slate-500 mt-2 tabular-nums">{sub}</div>}
    <div className="h-9 mt-3 -mx-1">
      {spark.length > 1 && (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={spark} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={`g-${color.replace('#', '')}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.12} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            <Area
              type="monotone"
              dataKey="v"
              stroke={color}
              strokeWidth={1.5}
              fill={`url(#g-${color.replace('#', '')})`}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </div>
  </div>
);

const Bar100: React.FC<{ pct: number; marker?: number; color: string }> = ({ pct, marker, color }) => (
  <div className="relative h-1.5 bg-slate-100 rounded-full overflow-visible">
    <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    {marker !== undefined && (
      <div
        className="absolute -top-1 h-3.5 w-px bg-[#e0a526]"
        style={{ left: `${Math.min(100, Math.max(0, marker))}%` }}
        title={pick(getLangSafe(), 'Tiến độ cần đạt hôm nay', '今日应达进度')}
      />
    )}
  </div>
);

// On track: blue. Slightly behind: gold. Clearly behind (< 70% of expected pace): rose.
const getLangSafe = (): Lang => {
  try {
    return localStorage.getItem('appLang') === 'zh' ? 'zh' : 'vi';
  } catch {
    return 'vi';
  }
};

const paceColor = (ratio: number) =>
  ratio >= 0.85 ? 'bg-[#1d6ae5]' : ratio >= 0.7 ? 'bg-[#e0a526]' : 'bg-rose-500';
const paceText = (ratio: number) =>
  ratio >= 0.85 ? 'text-slate-900' : ratio >= 0.7 ? 'text-[#b7791f]' : 'text-rose-700';

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export const Dashboard: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => shortMoney(v, lang);
  const [stores, setStores] = useState<Store[]>([]);
  const [reports, setReports] = useState<LiveReport[]>([]);
  const [kols, setKols] = useState<KolCollab[]>([]);
  const [videos, setVideos] = useState<VideoMetric[]>([]);
  const [personnel, setPersonnel] = useState<Personnel[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  const [period, setPeriod] = useState<PeriodKey>('thisMonth');
  const [custom, setCustom] = useState(() => ({ from: addDays(ymd(new Date()), -29), to: ymd(new Date()) }));
  const [selectedStore, setSelectedStore] = useState<string>('all');
  const [showAllStores, setShowAllStores] = useState(false);
  const [showAllHosts, setShowAllHosts] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [storeData, reportData, personnelData] = await Promise.all([
        fetchStores(),
        fetchLiveReports(),
        fetchPersonnel().catch(() => [] as Personnel[]),
      ]);

      let filteredStores = storeData;
      let filteredReports = reportData;
      let filteredPersonnel = personnelData;

      // Same visibility rules as before: partners see their stores, regular employees see their own sessions.
      if (isPartner() && !isAdmin()) {
        const partnerId = getPartnerId();
        if (partnerId) {
          filteredStores = storeData.filter(s => s.partnerId === partnerId);
          const allowed = filteredStores.map(s => s.id);
          filteredReports = reportData.filter(r => allowed.includes(r.channelId));
          filteredPersonnel = [];
        }
      } else if (isRegularEmployee() && !isTrungKhong()) {
        const me = getCurrentUserName();
        if (me) {
          filteredReports = reportData.filter(r => matchNames(r.hostName, me));
          filteredPersonnel = personnelData.filter(p => matchNames(p.fullName, me));
        }
      }

      setStores(filteredStores.filter(s => s.id !== 'all'));
      setReports(filteredReports.filter(r => r && r.date));
      setPersonnel(filteredPersonnel);
      // Revenue by team (admin only): KOL/KOC entries from Team BD and video sales from Team Media.
      if (isAdmin()) {
        const [k, v] = await Promise.all([
          fetchKolCollabs().catch(() => [] as KolCollab[]),
          fetchVideoMetrics().catch(() => [] as VideoMetric[]),
        ]);
        setKols(k);
        setVideos(v);
      }
      setLoadedAt(new Date());
    } catch (error) {
      console.error('Error loading data:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const range = useMemo(() => rangeFor(period, custom), [period, custom]);
  // Comparison period: same days of the previous month for month views, otherwise the period just before.
  const prevRange = useMemo(() => {
    if (period === 'thisMonth' || period === 'lastMonth') {
      const start = parseYmd(range.from);
      const prevStart = new Date(start.getFullYear(), start.getMonth() - 1, 1);
      const prevEndOfMonth = new Date(start.getFullYear(), start.getMonth(), 0);
      const dayCount = period === 'lastMonth' ? prevEndOfMonth.getDate() : parseYmd(range.to).getDate();
      const prevEnd = new Date(prevStart.getFullYear(), prevStart.getMonth(), Math.min(dayCount, prevEndOfMonth.getDate()));
      return { from: ymd(prevStart), to: ymd(prevEnd) };
    }
    const len = daysBetween(range.from, range.to);
    return { from: addDays(range.from, -len), to: addDays(range.from, -1) };
  }, [range, period]);

  const storeName = useMemo(() => {
    const m: Record<string, string> = {};
    stores.forEach(s => (m[s.id] = s.name));
    return (id: string) => m[id] || id || pick(lang, 'Không rõ', '未知');
  }, [stores, lang]);

  const byStore = useMemo(
    () => reports.filter(r => selectedStore === 'all' || r.channelId === selectedStore),
    [reports, selectedStore]
  );
  const inRange = (r: LiveReport, rg: { from: string; to: string }) => r.date >= rg.from && r.date <= rg.to;
  const cur = useMemo(() => byStore.filter(r => inRange(r, range)), [byStore, range]);
  const prev = useMemo(() => byStore.filter(r => inRange(r, prevRange)), [byStore, prevRange]);

  const curAgg = useMemo(() => sumAgg(cur), [cur]);

  // ---- Revenue by team ----
  // Live comes from all live sessions; BD from KOL/KOC entries
  // (red duplicates excluded, dated by last update); Media from video sales (upload date).
  const teamRevenue = useMemo(() => {
    const kolDup = computeDuplicates(kols);
    const storeOk = (id?: string) => selectedStore === 'all' || id === selectedStore;
    const sumFor = (rg: { from: string; to: string }) => {
      const t = { live: 0, bd: 0, media: 0 };
      reports.forEach(r => {
        if (storeOk(r.channelId) && inRange(r, rg)) t.live += num(r.gmv);
      });
      kols.forEach(k => {
        if (!k.id || kolDup.get(k.id)?.level === 'red' || !storeOk(k.storeId)) return;
        const d = (k.updatedAt || k.createdAt || '').slice(0, 10);
        if (d >= rg.from && d <= rg.to) t.bd += num(k.gmv);
      });
      videos.forEach(v => {
        const d = (v.uploadDate || '').slice(0, 10);
        if (storeOk(v.storeId) && d >= rg.from && d <= rg.to) t.media += num(v.sales);
      });
      return t;
    };
    const c = sumFor(range);
    const p = sumFor(prevRange);
    const total = c.live + c.bd + c.media;
    const rows = [
      { key: 'live', vi: 'Team Live', zh: '直播团队', color: '#1d6ae5', cur: c.live, prev: p.live },
      { key: 'bd', vi: 'Team BD (KOL/KOC)', zh: 'BD团队（达人）', color: '#e0a526', cur: c.bd, prev: p.bd },
      { key: 'media', vi: 'Team Media (Video)', zh: '媒体团队（视频）', color: '#0f9f8f', cur: c.media, prev: p.media },
    ].map(x => ({ ...x, pct: total > 0 ? (x.cur / total) * 100 : 0 }));
    return { rows, total };
  }, [reports, kols, videos, selectedStore, range, prevRange]);
  const prevAgg = useMemo(() => sumAgg(prev), [prev]);

  // Daily series for the selected period (every day present, even with no sessions).
  const daily = useMemo(() => {
    const map: Record<string, Agg> = {};
    const len = Math.min(daysBetween(range.from, range.to), 400);
    for (let i = 0; i < len; i++) map[addDays(range.from, i)] = emptyAgg();
    cur.forEach(r => map[r.date] && addTo(map[r.date], r));
    return Object.entries(map).map(([date, a]) => ({
      date,
      gmv: a.gmv,
      adCost: a.adCost,
      orders: a.orders,
      roi: a.adCost > 0 ? Number((a.gmv / a.adCost).toFixed(2)) : null,
    }));
  }, [cur, range]);

  // For "today"/"yesterday" a one-point sparkline is useless: show the last 14 days instead.
  const sparkSource = useMemo(() => {
    if (daily.length > 1) return daily;
    const from = addDays(range.to, -13);
    const map: Record<string, Agg> = {};
    for (let i = 0; i < 14; i++) map[addDays(from, i)] = emptyAgg();
    byStore.forEach(r => map[r.date] && addTo(map[r.date], r));
    return Object.entries(map).map(([date, a]) => ({
      date,
      gmv: a.gmv,
      adCost: a.adCost,
      orders: a.orders,
      roi: a.adCost > 0 ? a.gmv / a.adCost : null,
    }));
  }, [daily, byStore, range]);

  // ---- Stores table ----
  const storeRows = useMemo(() => {
    const curM: Record<string, Agg> = {};
    const prevM: Record<string, Agg> = {};
    const lastDay: Record<string, string> = {};
    cur.forEach(r => addTo((curM[r.channelId] ||= emptyAgg()), r));
    prev.forEach(r => addTo((prevM[r.channelId] ||= emptyAgg()), r));
    byStore.forEach(r => {
      if (!lastDay[r.channelId] || r.date > lastDay[r.channelId]) lastDay[r.channelId] = r.date;
    });
    const ids = new Set([...Object.keys(curM), ...Object.keys(prevM)]);
    return [...ids]
      .map(id => {
        const a = curM[id] || emptyAgg();
        const p = prevM[id] || emptyAgg();
        return {
          id,
          name: storeName(id),
          ...a,
          roi: roiOf(a),
          delta: pctChange(a.gmv, p.gmv),
          prevGmv: p.gmv,
          lastDay: lastDay[id],
        };
      })
      .sort((x, y) => y.gmv - x.gmv);
  }, [cur, prev, byStore, storeName]);

  // ---- Monthly KPI (month of the period's end date) ----
  const kpi = useMemo(() => {
    const monthKey = range.to.slice(0, 7);
    const monthStart = `${monthKey}-01`;
    const end = parseYmd(range.to);
    const daysInMonth = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate();
    const today = ymd(new Date());
    const asOf = range.to > today ? today : range.to;
    const elapsed = asOf < monthStart ? 0 : parseYmd(asOf).getDate();
    const expectedPct = (elapsed / daysInMonth) * 100;

    const monthRows = byStore.filter(r => r.date >= monthStart && r.date <= asOf);

    const hosts = personnel
      .map(p => {
        const target = num(p.monthlyKPI?.[monthKey]) || num(p.monthlyKPITarget);
        const rows = monthRows.filter(r => matchNames(r.hostName, p.fullName));
        const a = sumAgg(rows);
        return { id: p.id || p.fullName, name: p.fullName, position: p.position, target, ...a, roi: roiOf(a) };
      })
      .filter(h => h.target > 0);

    const target = hosts.reduce((s, h) => s + h.target, 0);
    const actual = hosts.reduce((s, h) => s + h.gmv, 0);
    const pct = target > 0 ? (actual / target) * 100 : 0;
    const forecast = elapsed > 0 ? (actual / elapsed) * daysInMonth : 0;
    const ratio = expectedPct > 0 ? pct / expectedPct : 0;
    return { monthKey, daysInMonth, elapsed, expectedPct, hosts, target, actual, pct, forecast, ratio };
  }, [personnel, byStore, range]);

  // ---- Monthly profit & loss (admin only): GMV − cost of goods − ads − salaries ----
  const pnl = useMemo(() => {
    const monthKey = range.to.slice(0, 7);
    const monthStart = `${monthKey}-01`;
    const end = parseYmd(range.to);
    const daysInMonth = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate();
    const today = ymd(new Date());
    const asOf = range.to > today ? today : range.to;
    const lastDayOfMonth = `${monthKey}-${String(daysInMonth).padStart(2, '0')}`;
    const isFullMonth = asOf >= lastDayOfMonth;
    const elapsed = asOf < monthStart ? 0 : parseYmd(asOf).getDate();

    // Whole company (all stores the user can see), not the store filter: salaries are not split by store.
    const rows = reports.filter(r => r.date >= monthStart && r.date <= asOf);
    let revenue = 0;
    let ads = 0;
    let cogs = 0;
    let withItems = 0;
    let revenueWithItems = 0;
    rows.forEach(r => {
      revenue += num(r.gmv);
      ads += num(r.adCost);
      if (r.items && r.items.length) {
        withItems += 1;
        revenueWithItems += num(r.gmv);
        cogs += r.items.reduce((sum, it) => sum + num(it.quantity) * num(it.unitCost), 0);
      }
    });
    const monthSalary = personnel.reduce((sum, p) => sum + (num(p.monthlySalary?.[monthKey]) || num(p.baseSalary)), 0);
    // Current month: salary counted up to today so the figure matches revenue to date.
    const salary = isFullMonth ? monthSalary : (monthSalary * elapsed) / daysInMonth;
    const profit = revenue - cogs - ads - salary;
    return {
      monthKey,
      daysInMonth,
      elapsed,
      isFullMonth,
      revenue,
      cogs,
      ads,
      salary,
      monthSalary,
      profit,
      margin: revenue > 0 ? (profit / revenue) * 100 : 0,
      sessions: rows.length,
      withItems,
      revenueWithItems,
    };
  }, [reports, personnel, range]);

  // ---- Hosts table (period figures + month KPI progress) ----
  const hostRows = useMemo(() => {
    const m: Record<string, { name: string } & Agg> = {};
    cur.forEach(r => {
      const name = (r.hostName || pick(lang, 'Không rõ', '未知')).trim();
      const key = name.toLowerCase().replace(/\s+/g, ' ');
      if (!m[key]) m[key] = { name, ...emptyAgg() };
      addTo(m[key], r);
    });
    return Object.values(m)
      .map(h => {
        const k = kpi.hosts.find(x => matchNames(x.name, h.name));
        return {
          ...h,
          roi: roiOf(h),
          perHour: h.hours > 0 ? h.gmv / h.hours : 0,
          kpiPct: k && k.target > 0 ? (k.gmv / k.target) * 100 : null,
        };
      })
      .sort((a, b) => b.gmv - a.gmv);
  }, [cur, kpi.hosts, lang]);

  // ---- Alerts ----
  const alerts = useMemo(() => {
    const list: { level: 'red' | 'amber'; text: string }[] = [];
    const today = ymd(new Date());
    storeRows.forEach(s => {
      if (s.adCost > 0 && s.roi < ROI_LOSS)
        list.push({
          level: 'red',
          text: T(
            `${s.name}: ROI ${s.roi.toFixed(2)} – chi QC ${sm(s.adCost)} nhưng GMV chỉ ${sm(s.gmv)}`,
            `${s.name}：ROI ${s.roi.toFixed(2)}，广告费 ${sm(s.adCost)}，GMV 仅 ${sm(s.gmv)}`
          ),
        });
      if (s.prevGmv > 0 && s.delta !== null && s.delta <= -30)
        list.push({
          level: 'amber',
          text: T(
            `${s.name}: GMV giảm ${Math.abs(s.delta).toFixed(0)}% so với kỳ trước`,
            `${s.name}：GMV 环比下降 ${Math.abs(s.delta).toFixed(0)}%`
          ),
        });
      if (range.to >= today && s.lastDay && daysBetween(s.lastDay, today) - 1 >= 2)
        list.push({
          level: 'amber',
          text: T(
            `${s.name}: ${daysBetween(s.lastDay, today) - 1} ngày chưa có báo cáo live`,
            `${s.name}：已 ${daysBetween(s.lastDay, today) - 1} 天无直播报告`
          ),
        });
    });
    if (kpi.target > 0 && kpi.elapsed > 0) {
      kpi.hosts.forEach(h => {
        const r = h.gmv / h.target / (kpi.expectedPct / 100);
        if (r < 0.7)
          list.push({
            level: 'amber',
            text: T(
              `${h.name}: đạt ${((h.gmv / h.target) * 100).toFixed(0)}% KPI tháng, cần ~${kpi.expectedPct.toFixed(0)}%`,
              `${h.name}：月度KPI完成 ${((h.gmv / h.target) * 100).toFixed(0)}%，应达约 ${kpi.expectedPct.toFixed(0)}%`
            ),
          });
      });
    }
    return list.sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1));
  }, [storeRows, kpi, range, lang]);

  /* ---------------------------------------------------------------- */

  if (isLoading) {
    return (
      <div className="p-6 bg-slate-50 min-h-screen flex items-center justify-center">
        <div className="text-slate-500 text-center">
          <Bi stacked vi="Đang tải dữ liệu..." zh="正在加载数据..." />
        </div>
      </div>
    );
  }

  const curRoi = roiOf(curAgg);
  const prevRoi = roiOf(prevAgg);
  const costRatio = curAgg.gmv > 0 ? (curAgg.adCost / curAgg.gmv) * 100 : 0;
  const aov = curAgg.orders > 0 ? curAgg.gmv / curAgg.orders : 0;
  const rangeLabel =
    range.from === range.to ? fmtDay(range.from) : `${fmtDay(range.from)} – ${fmtDay(range.to)}/${range.to.slice(0, 4)}`;
  const prevLabel =
    prevRange.from === prevRange.to ? fmtDay(prevRange.from) : `${fmtDay(prevRange.from)} – ${fmtDay(prevRange.to)}`;

  const visibleStores = showAllStores ? storeRows : storeRows.slice(0, 8);
  const visibleHosts = showAllHosts ? hostRows : hostRows.slice(0, 8);

  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen font-sans space-y-6 text-slate-800">
      {/* ===== Header ===== */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">
            {T('Báo cáo điều hành', '经营报告')}
          </p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">
            <Bi vi="Tổng quan kinh doanh" zh="经营总览" />
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {T('Kỳ xem', '统计期间')}: <span className="font-medium text-slate-800">{rangeLabel}</span> ·{' '}
            {T('so với kỳ trước', '对比上期')} {prevLabel}
            {loadedAt && (
              <>
                {' '}
                · {T('cập nhật', '更新于')}{' '}
                {loadedAt.toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'vi-VN', { hour: '2-digit', minute: '2-digit' })}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white text-slate-700 focus:outline-none focus:border-slate-500"
            value={selectedStore}
            onChange={e => setSelectedStore(e.target.value)}
          >
            <option value="all">{T('Tất cả cửa hàng', '所有店铺')}</option>
            {stores.map(s => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            onClick={loadData}
            className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white text-slate-700 hover:bg-slate-50"
            title={T('Tải lại dữ liệu', '重新加载数据')}
          >
            ⟳ {T('Làm mới', '刷新')}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 pb-4">
        <div className="inline-flex flex-wrap rounded-md border border-slate-300 bg-white overflow-hidden">
        {PERIODS.map(p => (
          <button
            key={p.key}
            onClick={() => setPeriod(p.key)}
            className={`px-4 py-1.5 text-[13px] border-r border-slate-200 last:border-r-0 transition-colors ${
              period === p.key ? 'bg-[#1d6ae5] text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Bi stacked vi={p.vi} zh={p.zh} />
          </button>
        ))}
        </div>
        {period === 'custom' && (
          <div className="flex items-center gap-2 ml-1">
            <input
              type="date"
              value={custom.from}
              onChange={e => setCustom(c => ({ ...c, from: e.target.value }))}
              className="border border-slate-300 rounded-md px-2 py-1.5 text-sm bg-white text-slate-700"
            />
            <span className="text-slate-400 text-sm">→</span>
            <input
              type="date"
              value={custom.to}
              onChange={e => setCustom(c => ({ ...c, to: e.target.value }))}
              className="border border-slate-300 rounded-md px-2 py-1.5 text-sm bg-white text-slate-700"
            />
          </div>
        )}
      </div>

      {/* ===== KPI cards ===== */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          title={<Bi vi="Doanh số GMV" zh="销售额" />}
          value={`${sm(curAgg.gmv)} ₫`}
          sub={
            <>
              {formatCurrency(curAgg.gmv)} · {T('kỳ trước', '上期')} {sm(prevAgg.gmv)}
            </>
          }
          delta={pctChange(curAgg.gmv, prevAgg.gmv)}
          spark={sparkSource.map(d => ({ v: d.gmv }))}
          color={BLUE}
        />
        <KpiCard
          title={<Bi vi="Chi phí QC" zh="广告费" />}
          value={`${sm(curAgg.adCost)} ₫`}
          sub={
            <>
              {formatCurrency(curAgg.adCost)} · {T('chiếm', '占')} <b className={costRatio > 33 ? 'text-rose-700 font-medium' : 'text-slate-700 font-medium'}>{costRatio.toFixed(1)}%</b> GMV
            </>
          }
          delta={pctChange(curAgg.adCost, prevAgg.adCost)}
          inverse
          spark={sparkSource.map(d => ({ v: d.adCost }))}
          color={BLUE_SOFT}
        />
        <KpiCard
          title={<Bi vi="ROI" zh="投资回报率" />}
          value={curAgg.adCost > 0 ? curRoi.toFixed(2) : '—'}
          valueClass={roiColor(curRoi, curAgg.adCost > 0)}
          sub={
            <>
              {T('1đ quảng cáo thu về', '每1元广告带来')} {curAgg.adCost > 0 ? curRoi.toFixed(1) : '—'}
              {T('đ GMV', '元 GMV')}
            </>
          }
          delta={prevRoi > 0 ? pctChange(curRoi, prevRoi) : null}
          spark={sparkSource.map(d => ({ v: d.roi || 0 }))}
          color={GOLD}
        />
        <KpiCard
          title={<Bi vi="Đơn hàng" zh="订单" />}
          value={curAgg.orders.toLocaleString(lang === 'zh' ? 'zh-CN' : 'vi-VN')}
          sub={
            <>
              {T('Giá trị TB/đơn', '客单价')}: {formatCurrency(aov)} · {curAgg.sessions} {T('phiên live', '场直播')} ·{' '}
              {Math.round(curAgg.hours)} {T('giờ', '小时')}
            </>
          }
          delta={pctChange(curAgg.orders, prevAgg.orders)}
          spark={sparkSource.map(d => ({ v: d.orders }))}
          color={BLUE}
        />
      </div>

      {/* ===== Revenue by team (admin) ===== */}
      {isAdmin() && (
        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-slate-900">{T('Doanh thu theo team', '各团队销售额')}</h3>
            <span className="text-sm text-slate-500 tabular-nums">
              {T('Tổng', '合计')} <b className="text-slate-900 font-semibold">{formatCurrency(teamRevenue.total)}</b>
            </span>
          </div>
          {teamRevenue.total > 0 ? (
            <>
              <div className="flex h-3 rounded-full overflow-hidden bg-slate-100 mt-4">
                {teamRevenue.rows
                  .filter(x => x.pct > 0)
                  .map(x => (
                    <div key={x.key} style={{ width: `${x.pct}%`, background: x.color }} title={`${T(x.vi, x.zh)} ${x.pct.toFixed(1)}%`} />
                  ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-5">
                {teamRevenue.rows.map(x => (
                  <div key={x.key} className="border-l-2 pl-3" style={{ borderColor: x.color }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm text-slate-600">{T(x.vi, x.zh)}</span>
                      <Delta value={pctChange(x.cur, x.prev)} />
                    </div>
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="text-2xl font-semibold text-slate-900 tabular-nums">{x.pct.toFixed(1)}%</span>
                      <span className="text-sm text-slate-500 tabular-nums">{sm(x.cur)} ₫</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-500 mt-4">{T('Không có doanh thu trong kỳ này.', '本期暂无销售额。')}</p>
          )}
        </div>
      )}

      {/* ===== KPI progress + Alerts ===== */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-slate-900">
              <Bi
                vi={`Tiến độ KPI tháng ${kpi.monthKey.slice(5)}/${kpi.monthKey.slice(0, 4)}`}
                zh={`${kpi.monthKey.slice(0, 4)}年${Number(kpi.monthKey.slice(5))}月 KPI进度`}
              />
            </h3>
            {kpi.target > 0 && (
              <span className="text-xs text-slate-500">
                {T('Ngày', '第')} {kpi.elapsed}/{kpi.daysInMonth}
                {T('', '天')} · {T('cần đạt', '应达')} ~{kpi.expectedPct.toFixed(0)}%
              </span>
            )}
          </div>

          {kpi.target > 0 ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
                <div>
                  <p className="text-[11px] uppercase tracking-[0.12em] text-slate-500"><Bi vi="Đã đạt" zh="已完成" /></p>
                  <p className="text-xl font-semibold text-slate-900 tabular-nums mt-1">{sm(kpi.actual)} ₫</p>
                  <p className={`text-sm font-semibold ${paceText(kpi.ratio)}`}>{kpi.pct.toFixed(1)}% {T('mục tiêu', '目标')}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-[0.12em] text-slate-500"><Bi vi="Mục tiêu" zh="目标" /></p>
                  <p className="text-xl font-semibold text-slate-900 tabular-nums mt-1">{sm(kpi.target)} ₫</p>
                  <p className="text-sm text-slate-500">
                    {kpi.actual >= kpi.target
                      ? T('Đã vượt mục tiêu', '已超额完成')
                      : `${T('Còn thiếu', '尚差')} ${sm(kpi.target - kpi.actual)} ₫`}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-[0.12em] text-slate-500"><Bi vi="Dự báo cuối tháng" zh="月底预测" /></p>
                  <p className={`text-xl font-semibold tabular-nums mt-1 ${kpi.forecast >= kpi.target ? 'text-slate-900' : paceText(kpi.forecast / kpi.target)}`}>
                    {sm(kpi.forecast)} ₫
                  </p>
                  <p className="text-sm text-slate-500">
                    {T('≈', '约为目标的')} {kpi.target > 0 ? ((kpi.forecast / kpi.target) * 100).toFixed(0) : 0}%
                    {T(' mục tiêu nếu giữ nhịp hiện tại', '（按当前进度）')}
                  </p>
                </div>
              </div>
              <div className="mt-4">
                <Bar100 pct={kpi.pct} marker={kpi.expectedPct} color={paceColor(kpi.ratio)} />
              </div>

              <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3">
                {[...kpi.hosts]
                  .sort((a, b) => b.gmv / b.target - a.gmv / a.target)
                  .map(h => {
                    const pct = (h.gmv / h.target) * 100;
                    const r = kpi.expectedPct > 0 ? pct / kpi.expectedPct : 0;
                    return (
                      <div key={h.id}>
                        <div className="flex justify-between text-sm">
                          <span className="font-medium text-slate-800 truncate pr-2">{h.name}</span>
                          <span className={`font-semibold ${paceText(r)}`}>
                            {pct.toFixed(0)}%{' '}
                            <span className="text-slate-400 font-normal">
                              ({sm(h.gmv)}/{sm(h.target)})
                            </span>
                          </span>
                        </div>
                        <div className="mt-1">
                          <Bar100 pct={pct} marker={kpi.expectedPct} color={paceColor(r)} />
                        </div>
                      </div>
                    );
                  })}
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-500 mt-4">
              {T(
                'Chưa có mục tiêu KPI cho tháng này. Vào mục Nhân sự để giao KPI tháng cho từng người.',
                '本月尚未设置KPI目标。请在“人事”中为每位员工设置月度KPI。'
              )}
            </p>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <h3 className="text-[15px] font-semibold text-slate-900">
            <Bi vi="Cần chú ý" zh="需要关注" />{' '}
            {alerts.length > 0 && (
              <span className="ml-1 text-xs font-medium text-slate-500 tabular-nums">
                {alerts.length}
              </span>
            )}
          </h3>
          {alerts.length === 0 ? (
            <div className="mt-4 text-sm text-slate-500">
              ✓ {T('Không có điểm bất thường trong kỳ này.', '本期无异常。')}
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 max-h-[360px] overflow-y-auto pr-1">
              {alerts.map((a, i) => (
                <li key={i} className="flex gap-3 py-2.5 text-sm text-slate-700">
                  <span
                    className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${
                      a.level === 'red' ? 'bg-rose-700' : 'bg-[#e0a526]'
                    }`}
                  />
                  <span>{a.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* ===== Monthly profit & loss (admin only: contains salaries) ===== */}
      {isAdmin() && (
        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-slate-900">
              {T(
                `Lãi lỗ tháng ${pnl.monthKey.slice(5)}/${pnl.monthKey.slice(0, 4)}`,
                `${pnl.monthKey.slice(0, 4)}年${Number(pnl.monthKey.slice(5))}月 损益`
              )}
            </h3>
            <span className="text-xs text-slate-500">
              {pnl.isFullMonth
                ? T('Cả tháng · toàn công ty', '全月 · 全公司')
                : T(
                    `Tính đến ngày ${pnl.elapsed}/${pnl.daysInMonth} · toàn công ty`,
                    `截至第 ${pnl.elapsed}/${pnl.daysInMonth} 天 · 全公司`
                  )}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 mt-5">
            <div className="lg:col-span-3 space-y-3">
              {[
                { label: T('Doanh thu (GMV)', '销售额 (GMV)'), value: pnl.revenue, sign: '', color: 'bg-[#1d6ae5]' },
                { label: T('Giá vốn sản phẩm', '商品成本'), value: pnl.cogs, sign: '−', color: 'bg-slate-400' },
                { label: T('Chi phí quảng cáo', '广告费'), value: pnl.ads, sign: '−', color: 'bg-slate-300' },
                {
                  label: pnl.isFullMonth ? T('Lương nhân sự', '人员工资') : T('Lương nhân sự (tạm tính)', '人员工资（按天折算）'),
                  value: pnl.salary,
                  sign: '−',
                  color: 'bg-slate-200',
                },
              ].map(row => (
                <div key={row.label} className="grid grid-cols-[180px_1fr_130px] items-center gap-3 text-sm">
                  <span className="text-slate-600">{row.label}</span>
                  <div className="h-2 bg-slate-100 rounded-full">
                    <div
                      className={`h-2 rounded-full ${row.color}`}
                      style={{ width: `${pnl.revenue > 0 ? Math.min(100, (row.value / pnl.revenue) * 100) : 0}%` }}
                    />
                  </div>
                  <span className="text-right tabular-nums font-medium text-slate-900">
                    {row.sign} {formatCurrency(row.value)}
                  </span>
                </div>
              ))}
              <div className="grid grid-cols-[180px_1fr_130px] items-center gap-3 text-sm border-t border-slate-200 pt-3">
                <span className="font-semibold text-slate-900">{T('Lãi sau tất cả chi phí', '扣除全部费用后利润')}</span>
                <span />
                <span className={`text-right tabular-nums font-semibold ${pnl.profit < 0 ? 'text-rose-700' : 'text-slate-900'}`}>
                  {formatCurrency(pnl.profit)}
                </span>
              </div>
            </div>

            <div className="lg:col-span-2 grid grid-cols-2 gap-4 content-start">
              <div>
                <p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">{T('Lãi', '利润')}</p>
                <p className={`text-[28px] font-semibold tabular-nums mt-1 ${pnl.profit < 0 ? 'text-rose-700' : 'text-slate-900'}`}>
                  {sm(pnl.profit)} ₫
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">{T('Tỷ suất lãi', '利润率')}</p>
                <p className={`text-[28px] font-semibold tabular-nums mt-1 ${pnl.margin < 0 ? 'text-rose-700' : 'text-slate-900'}`}>
                  {pnl.margin.toFixed(1)}%
                </p>
              </div>
              <div className="col-span-2 text-sm text-slate-600">
                {T('Phiên đã nhập sản phẩm', '已录入商品的场次')}:{' '}
                <span className="font-medium text-slate-900 tabular-nums">
                  {pnl.withItems}/{pnl.sessions}
                </span>
                {pnl.sessions > 0 && pnl.withItems < pnl.sessions && (
                  <p className="text-[#b7791f] mt-1">
                    {T(
                      `Còn ${pnl.sessions - pnl.withItems} phiên chưa nhập sản phẩm nên giá vốn đang thiếu, lãi thực tế sẽ thấp hơn.`,
                      `还有 ${pnl.sessions - pnl.withItems} 场未录入商品，成本偏低，实际利润会更低。`
                    )}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== Trend chart ===== */}
      {daily.length > 1 && (
        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <h3 className="text-[15px] font-semibold text-slate-900 mb-3"><Bi vi="Diễn biến theo ngày" zh="每日趋势" /></h3>
          <ResponsiveContainer width="100%" height={320}>
            <ComposedChart data={daily} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#eef0f2" />
              <XAxis dataKey="date" tickFormatter={fmtDay} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} minTickGap={16} />
              <YAxis yAxisId="money" tickFormatter={(v: number) => sm(v)} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={56} />
              <YAxis
                yAxisId="roi"
                orientation="right"
                tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false}
                width={36}
                allowDecimals={false}
              />
              <Tooltip
                labelFormatter={l => `${T('Ngày', '日期')} ${fmtDay(String(l))}`}
                formatter={(v: number, name: string) => (name.startsWith('ROI') ? [v, name] : [formatCurrency(v), name])}
              />
              <Legend wrapperStyle={{ fontSize: 13 }} />
              <Bar yAxisId="money" dataKey="gmv" name={T('GMV', '销售额')} fill={BLUE} radius={[2, 2, 0, 0]} />
              <Bar yAxisId="money" dataKey="adCost" name={T('Chi phí QC', '广告费')} fill="#d5dde8" radius={[2, 2, 0, 0]} />
              <Line
                yAxisId="roi"
                type="monotone"
                dataKey="roi"
                name="ROI"
                stroke={GOLD}
                strokeWidth={2}
                dot={false}
                connectNulls
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* ===== Tables ===== */}
      <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4">
        {/* Stores */}
        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <h3 className="text-[15px] font-semibold text-slate-900 mb-3"><Bi vi="Hiệu quả theo cửa hàng" zh="店铺表现" /></h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.08em] border-b border-slate-200">
                  <th className="py-2 pr-2 align-bottom"><Bi stacked vi="Cửa hàng" zh="店铺" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="GMV" zh="销售额" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="±Kỳ trước" zh="环比" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="Chi QC" zh="广告费" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="ROI" zh="回报率" /></th>
                  <th className="py-2 pl-2 text-right align-bottom"><Bi stacked className="items-end" vi="Đơn" zh="订单" /></th>
                </tr>
              </thead>
              <tbody>
                {visibleStores.map(s => {
                  const share = curAgg.gmv > 0 ? (s.gmv / curAgg.gmv) * 100 : 0;
                  return (
                    <tr key={s.id} className="border-b last:border-0 hover:bg-slate-50/70">
                      <td className="py-2 pr-2">
                        <div className="font-medium text-slate-800">{s.name}</div>
                        <div className="h-0.5 bg-slate-100 rounded mt-1.5 w-full max-w-[160px]">
                          <div className="h-0.5 bg-[#1d6ae5] rounded" style={{ width: `${share}%` }} />
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right font-medium text-slate-900 whitespace-nowrap">{sm(s.gmv)}</td>
                      <td className="py-2 px-2 text-right">
                        <Delta value={s.delta} />
                      </td>
                      <td className="py-2 px-2 text-right text-slate-600 whitespace-nowrap">{sm(s.adCost)}</td>
                      <td className={`py-2 px-2 text-right font-semibold ${roiColor(s.roi, s.adCost > 0)}`}>
                        {s.adCost > 0 ? s.roi.toFixed(2) : '—'}
                      </td>
                      <td className="py-2 pl-2 text-right text-slate-700">{s.orders.toLocaleString(lang === 'zh' ? 'zh-CN' : 'vi-VN')}</td>
                    </tr>
                  );
                })}
                {storeRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-400">
                      {T('Không có dữ liệu trong kỳ này', '本期暂无数据')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {storeRows.length > 8 && (
            <button
              onClick={() => setShowAllStores(v => !v)}
              className="mt-4 text-[13px] text-slate-600 hover:text-slate-900 underline-offset-4 hover:underline"
            >
              {showAllStores
                ? T('Thu gọn', '收起')
                : T(`Xem tất cả ${storeRows.length} cửa hàng`, `查看全部 ${storeRows.length} 家店铺`)}
            </button>
          )}
        </div>

        {/* Hosts */}
        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <h3 className="text-[15px] font-semibold text-slate-900 mb-3"><Bi vi="Hiệu quả theo host" zh="主播表现" /></h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.08em] border-b border-slate-200">
                  <th className="py-2 pr-2 align-bottom">#</th>
                  <th className="py-2 pr-2 align-bottom"><Bi stacked vi="Host" zh="主播" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="GMV" zh="销售额" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="Giờ live" zh="直播时长" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="GMV/giờ" zh="每小时GMV" /></th>
                  <th className="py-2 px-2 text-right align-bottom"><Bi stacked className="items-end" vi="ROI" zh="回报率" /></th>
                  <th className="py-2 pl-2 text-right align-bottom"><Bi stacked className="items-end" vi="KPI tháng" zh="月度KPI" /></th>
                </tr>
              </thead>
              <tbody>
                {visibleHosts.map((h, i) => (
                  <tr key={h.name} className="border-b last:border-0 hover:bg-slate-50/70">
                    <td className="py-2 pr-2 text-slate-400">{i + 1}</td>
                    <td className="py-2 pr-2 font-medium text-slate-800">{h.name}</td>
                    <td className="py-2 px-2 text-right font-medium text-slate-900 whitespace-nowrap">{sm(h.gmv)}</td>
                    <td className="py-2 px-2 text-right text-slate-600">{h.hours.toFixed(h.hours < 10 ? 1 : 0)}</td>
                    <td className="py-2 px-2 text-right text-slate-700 whitespace-nowrap">{sm(h.perHour)}</td>
                    <td className={`py-2 px-2 text-right font-semibold ${roiColor(h.roi, h.adCost > 0)}`}>
                      {h.adCost > 0 ? h.roi.toFixed(2) : '—'}
                    </td>
                    <td className="py-2 pl-2 text-right">
                      {h.kpiPct === null ? (
                        <span className="text-slate-300">—</span>
                      ) : (
                        <span
                          className={`font-semibold ${paceText(
                            kpi.expectedPct > 0 ? h.kpiPct / kpi.expectedPct : 1
                          )}`}
                        >
                          {h.kpiPct.toFixed(0)}%
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
                {hostRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-slate-400">
                      {T('Không có dữ liệu trong kỳ này', '本期暂无数据')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {hostRows.length > 8 && (
            <button onClick={() => setShowAllHosts(v => !v)} className="mt-4 text-[13px] text-slate-600 hover:text-slate-900 underline-offset-4 hover:underline">
              {showAllHosts
                ? T('Thu gọn', '收起')
                : T(`Xem tất cả ${hostRows.length} host`, `查看全部 ${hostRows.length} 位主播`)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
