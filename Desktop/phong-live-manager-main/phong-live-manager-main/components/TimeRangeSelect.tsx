import React, { useEffect, useMemo, useState } from 'react';
import { pick, splitLabel, useLang } from '../utils/i18n';

// Local-date string (toISOString() is UTC and shifts the day before 7am in Vietnam).
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export interface TimePreset {
  key: string;
  vi: string;
  zh: string;
  range: () => { from: string; to: string };
}

const weekStart = (offsetWeeks: number) => {
  const d = new Date();
  const day = d.getDay() || 7; // Monday = 1 … Sunday = 7
  d.setDate(d.getDate() - day + 1 + offsetWeeks * 7);
  return d;
};

export const TIME_PRESETS: TimePreset[] = [
  { key: 'today', vi: 'Hôm nay', zh: '今天', range: () => ({ from: ymd(new Date()), to: ymd(new Date()) }) },
  {
    key: 'yesterday',
    vi: 'Hôm qua',
    zh: '昨天',
    range: () => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return { from: ymd(d), to: ymd(d) };
    },
  },
  {
    key: 'thisWeek',
    vi: 'Tuần này',
    zh: '本周',
    range: () => {
      const s = weekStart(0);
      const e = new Date(s);
      e.setDate(e.getDate() + 6);
      return { from: ymd(s), to: ymd(e) };
    },
  },
  {
    key: 'lastWeek',
    vi: 'Tuần trước',
    zh: '上周',
    range: () => {
      const s = weekStart(-1);
      const e = new Date(s);
      e.setDate(e.getDate() + 6);
      return { from: ymd(s), to: ymd(e) };
    },
  },
  {
    key: 'thisMonth',
    vi: 'Tháng này',
    zh: '本月',
    range: () => {
      const t = new Date();
      return { from: ymd(new Date(t.getFullYear(), t.getMonth(), 1)), to: ymd(new Date(t.getFullYear(), t.getMonth() + 1, 0)) };
    },
  },
  {
    key: 'lastMonth',
    vi: 'Tháng trước',
    zh: '上月',
    range: () => {
      const t = new Date();
      return { from: ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: ymd(new Date(t.getFullYear(), t.getMonth(), 0)) };
    },
  },
  {
    key: 'last30',
    vi: '30 ngày qua',
    zh: '近30天',
    range: () => {
      const s = new Date();
      s.setDate(s.getDate() - 29);
      return { from: ymd(s), to: ymd(new Date()) };
    },
  },
];

interface Props {
  dateFrom: string;
  dateTo: string;
  onChange: (from: string, to: string) => void;
  /** Extra presets a page adds; labels may be written "Tiếng Việt (中文)". */
  extra?: { label: string; getDateRange: () => { from: string; to: string } }[];
  className?: string;
}

const fmt = (s: string) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');

/** One dropdown "Thời gian": pick a preset, or "Tùy chọn" to show two date boxes. */
export const TimeRangeSelect: React.FC<Props> = ({ dateFrom, dateTo, onChange, extra = [], className }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);

  const presets = useMemo(
    () => [
      ...TIME_PRESETS.map(p => ({ key: p.key, label: pick(lang, p.vi, p.zh), range: p.range })),
      ...extra.map((e, i) => ({ key: `extra${i}`, label: splitLabel(e.label, lang), range: e.getDateRange })),
    ],
    [lang, extra]
  );

  // Which preset matches the current dates (re-checked when dates change from outside).
  const matched = useMemo(() => {
    if (!dateFrom && !dateTo) return 'all';
    const hit = presets.find(p => {
      const r = p.range();
      return r.from === dateFrom && r.to === dateTo;
    });
    return hit ? hit.key : 'custom';
  }, [presets, dateFrom, dateTo]);

  const [mode, setMode] = useState(matched);
  useEffect(() => {
    if (mode !== 'custom' || matched !== 'custom') setMode(matched);
  }, [matched]);

  const choose = (key: string) => {
    setMode(key);
    if (key === 'all') return onChange('', '');
    if (key === 'custom') return;
    const p = presets.find(x => x.key === key);
    if (p) {
      const r = p.range();
      onChange(r.from, r.to);
    }
  };

  const selectCls =
    'border border-slate-300 rounded-md pl-3 pr-8 py-2 text-sm bg-white text-slate-700 focus:outline-none focus:border-[#1d6ae5]';
  const dateCls =
    'border border-slate-300 rounded-md px-2 py-2 text-sm bg-white text-slate-700 focus:outline-none focus:border-[#1d6ae5]';

  return (
    <div className={`flex flex-wrap items-end gap-2 ${className || ''}`}>
      <label className="block">
        <span className="block text-xs text-slate-500 mb-1">{T('Thời gian', '时间')}</span>
        <select value={mode} onChange={e => choose(e.target.value)} className={selectCls}>
          <option value="all">{T('Tất cả thời gian', '全部时间')}</option>
          {presets.map(p => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
          <option value="custom">{T('Tùy chọn ngày…', '自定义日期…')}</option>
        </select>
      </label>
      {mode === 'custom' ? (
        <div className="flex items-center gap-2">
          <input type="date" value={dateFrom} onChange={e => onChange(e.target.value, dateTo)} className={dateCls} />
          <span className="text-slate-400 text-sm">→</span>
          <input type="date" value={dateTo} onChange={e => onChange(dateFrom, e.target.value)} className={dateCls} />
        </div>
      ) : (
        mode !== 'all' &&
        dateFrom && (
          <span className="text-sm text-slate-500 pb-2 tabular-nums">
            {dateFrom === dateTo ? fmt(dateFrom) : `${fmt(dateFrom)} – ${fmt(dateTo)}`}
          </span>
        )
      )}
    </div>
  );
};
