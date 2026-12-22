import React, { useEffect, useMemo, useRef, useState } from 'react';
import { pick, splitLabel, useLang } from '../utils/i18n';

interface Props {
  label: string; // may be "Tiếng Việt (中文)"
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (values: string[]) => void;
  emptyText?: string; // text when nothing is chosen (default: "Tất cả")
  wide?: boolean; // wider list for long names
}

/** Dropdown button that opens a checklist. Nothing ticked = all. */
export const MultiSelectDropdown: React.FC<Props> = ({ label, options, selected, onChange, emptyText, wide }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? options.filter(o => o.label.toLowerCase().includes(s)) : options;
  }, [options, q]);

  const toggle = (v: string) =>
    onChange(selected.includes(v) ? selected.filter(x => x !== v) : [...selected, v]);

  const summary =
    selected.length === 0
      ? emptyText || T('Tất cả', '全部')
      : selected.length === 1
        ? options.find(o => o.value === selected[0])?.label || selected[0]
        : T(`${selected.length} đã chọn`, `已选 ${selected.length} 项`);

  return (
    <div ref={ref} className="relative">
      <span className="block text-xs text-slate-500 mb-1">{splitLabel(label, lang)}</span>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className={`min-w-[160px] max-w-[240px] flex items-center justify-between gap-2 border rounded-md px-3 py-2 text-sm bg-white ${
          selected.length ? 'border-[#1d6ae5] text-[#1d6ae5]' : 'border-slate-300 text-slate-700'
        }`}
      >
        <span className="truncate">{summary}</span>
        <span className="text-slate-400 text-xs">▾</span>
      </button>

      {open && (
        <div className={`absolute z-40 mt-1 ${wide ? 'w-[min(92vw,34rem)]' : 'w-64'} bg-white border border-slate-200 rounded-md shadow-lg`}>
          {options.length > 8 && (
            <div className="p-2 border-b border-slate-100">
              <input
                autoFocus
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder={T('Tìm…', '搜索…')}
                className="w-full border border-slate-300 rounded px-2 py-1.5 text-sm"
              />
            </div>
          )}
          <div className="max-h-64 overflow-y-auto py-1">
            {shown.map(o => (
              <label key={o.value} className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-slate-50 cursor-pointer">
                <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} />
                <span className="truncate">{o.label}</span>
              </label>
            ))}
            {shown.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">{T('Không có kết quả', '无结果')}</p>}
          </div>
          <div className="flex justify-between border-t border-slate-100 px-3 py-2 text-xs">
            <button type="button" onClick={() => onChange(options.map(o => o.value))} className="text-[#1d6ae5] hover:underline">
              {T('Chọn tất cả', '全选')}
            </button>
            <button type="button" onClick={() => onChange([])} className="text-slate-500 hover:underline">
              {T('Bỏ chọn', '清除')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
