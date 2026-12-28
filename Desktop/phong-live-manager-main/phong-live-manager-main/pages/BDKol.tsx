import React, { useEffect, useMemo, useState } from 'react';
import {
  createKolCollab,
  deleteKolCollab,
  deleteKolCollabsBulk,
  setKolReportDates,
  fetchKolCollabs,
  fetchPersonnel,
  fetchProducts,
  fetchStores,
  updateKolCollab,
} from '../services/dataService';
import { CollabType, KolCollab, KolStatus, Personnel, Product, Store } from '../types';
import { exportToExcel } from '../utils/excelUtils';
import { KocImportDialog } from '../components/KocImportDialog';
import { MultiSelectDropdown } from '../components/MultiSelectDropdown';
import { formatCurrency, matchNames } from '../utils/formatUtils';
import { Lang, pick, useLang } from '../utils/i18n';
import { getCurrentUserName, isAdmin } from '../utils/permissionUtils';

/* ------------------------------------------------------------------ */

const STATUSES: { key: KolStatus; vi: string; zh: string; dot: string }[] = [
  { key: 'contacted', vi: 'Đã liên hệ', zh: '已联系', dot: 'bg-slate-400' },
  { key: 'sample_sent', vi: 'Đã gửi mẫu', zh: '已寄样', dot: 'bg-[#9cc0f5]' },
  { key: 'video_posted', vi: 'Đã lên video', zh: '已发布视频', dot: 'bg-[#1d6ae5]' },
  { key: 'live_done', vi: 'Đã live', zh: '已直播', dot: 'bg-indigo-500' },
  { key: 'has_orders', vi: 'Đã ra đơn', zh: '已出单', dot: 'bg-emerald-600' },
  { key: 'overdue', vi: 'Quá hạn', zh: '已逾期', dot: 'bg-amber-500' },
  { key: 'paused', vi: 'Tạm dừng', zh: '暂停', dot: 'bg-slate-300' },
  { key: 'channel_locked', vi: 'Kênh bị khóa', zh: '账号被封', dot: 'bg-slate-700' },
  { key: 'rejected', vi: 'Từ chối / Hủy', zh: '拒绝 / 取消', dot: 'bg-rose-500' },
];
const COLLAB_TYPES: { key: CollabType; vi: string; zh: string }[] = [
  { key: 'video', vi: 'Video', zh: '视频' },
  { key: 'live', vi: 'Live', zh: '直播' },
  { key: 'video_live', vi: 'Video + Live', zh: '视频 + 直播' },
];
const CONTACT_METHODS = [
  { vi: 'TikTok', zh: 'TikTok' },
  { vi: 'Zalo', zh: 'Zalo' },
  { vi: 'Điện thoại', zh: '电话' },
  { vi: 'Email', zh: '邮箱' },
  { vi: 'Facebook', zh: 'Facebook' },
  { vi: 'Khác', zh: '其他' },
];

const statusLabel = (k: KolStatus | undefined, lang: Lang) => {
  const s = STATUSES.find(x => x.key === k);
  return s ? pick(lang, s.vi, s.zh) : '—';
};
/** Video tab: video and video + live; Live tab: live and video + live. Old entries without a type count as video. */
const isVideoCollab = (i: { collabType?: CollabType }) => !i.collabType || i.collabType === 'video' || i.collabType === 'video_live';
const isLiveCollab = (i: { collabType?: CollabType }) => i.collabType === 'live' || i.collabType === 'video_live';
const roiOf = (gmv: number, ad: number) => (ad > 0 ? gmv / ad : null);
const cancelRateOf = (cancel: number, gmv: number) => (gmv > 0 ? (cancel / gmv) * 100 : null);
const collabLabel = (k: CollabType | undefined, lang: Lang) => {
  const c = COLLAB_TYPES.find(x => x.key === k);
  return c ? pick(lang, c.vi, c.zh) : '—';
};

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDay = (s?: string) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '—');
const num = (v: unknown) => Number(v) || 0;

// 'all' | 'today' | '7d' | a month 'YYYY-MM'
type Period = string;

/** Report day of an entry = the day it was entered (or the date in the uploaded file), in local time.
 *  Later status changes do not move an entry to another month. */
/** Rows uploaded from a file that had no date: the app only knows the upload time, not the report date.
 *  They return '' from reportDay, so they are not counted in any month until a report date is set. */
export const isUndatedImport = (i: { id?: string; importedFrom?: string; reportDate?: string; createdAt?: string }) => {
  if (!i.importedFrom || i.reportDate) return false;
  const m = (i.id || '').match(/^x([0-9a-z]+)_\d+$/);
  if (!m) return false;
  const uploadedAt = parseInt(m[1], 36);
  const created = new Date(i.createdAt || '').getTime();
  // Dated rows were saved at 09:00 of their report day; undated ones at the moment of upload.
  return Math.abs(created - uploadedAt) < 5 * 60 * 1000;
};

export const reportDay = (i: { id?: string; importedFrom?: string; reportDate?: string; createdAt?: string; updatedAt?: string }) => {
  if (i.reportDate && /^\d{4}-\d{2}-\d{2}$/.test(i.reportDate)) return i.reportDate;
  if (isUndatedImport(i)) return '';
  const iso = i.createdAt || i.updatedAt || '';
  const d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthLabel = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

// --- Duplicate check: KOC/KOL ID + store + product ---
// red   = same ID, same store and same product as an earlier entry → not counted (the first entry keeps the credit)
// green = same ID with the same store OR the same product (the third differs) → counted, flagged
export type DupLevel = 'red' | 'green';
export interface DupInfo {
  level: DupLevel;
  first?: KolCollab; // red: the earlier entry that keeps the credit
  reason?: 'store' | 'product' | 'both';
}
const norm = (v?: string) =>
  (v || '').toString().trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
const byEntryOrder = (a: KolCollab, b: KolCollab) =>
  (a.createdAt || '').localeCompare(b.createdAt || '') || (a.id || '').localeCompare(b.id || '');

export const computeDuplicates = (all: KolCollab[]): Map<string, DupInfo> => {
  const info = new Map<string, DupInfo>();
  const sorted = [...all].sort(byEntryOrder);
  const firstOf3 = new Map<string, KolCollab>();
  sorted.forEach(r => {
    const id = norm(r.creatorId);
    const st = r.storeId || '';
    const pr = norm(r.productName);
    if (!id || !st || !pr || !r.id || r.revenueOnly) return;
    const k = `${id}|${st}|${pr}`;
    const first = firstOf3.get(k);
    if (first) info.set(r.id, { level: 'red', first });
    else firstOf3.set(k, r);
  });
  // Green among the entries that are counted
  const productsByIdStore = new Map<string, Set<string>>();
  const storesByIdProduct = new Map<string, Set<string>>();
  const counted = sorted.filter(r => r.id && !r.revenueOnly && info.get(r.id)?.level !== 'red');
  counted.forEach(r => {
    const id = norm(r.creatorId);
    if (!id) return;
    if (r.storeId) {
      const k = `${id}|${r.storeId}`;
      if (!productsByIdStore.has(k)) productsByIdStore.set(k, new Set());
      productsByIdStore.get(k)!.add(norm(r.productName));
    }
    if (norm(r.productName)) {
      const k = `${id}|${norm(r.productName)}`;
      if (!storesByIdProduct.has(k)) storesByIdProduct.set(k, new Set());
      storesByIdProduct.get(k)!.add(r.storeId || '');
    }
  });
  counted.forEach(r => {
    const id = norm(r.creatorId);
    if (!id || !r.id) return;
    const sameStore = !!r.storeId && (productsByIdStore.get(`${id}|${r.storeId}`)?.size || 0) > 1;
    const sameProduct = !!norm(r.productName) && (storesByIdProduct.get(`${id}|${norm(r.productName)}`)?.size || 0) > 1;
    if (sameStore || sameProduct)
      info.set(r.id, { level: 'green', reason: sameStore && sameProduct ? 'both' : sameStore ? 'store' : 'product' });
  });
  return info;
};

const REPORTER_KEY = 'bdReporterName';

const emptyForm = (staff: string): Omit<KolCollab, 'id'> => ({
  reportDate: ymd(new Date()),
  staffName: staff,
  creatorId: '',
  creatorName: '',
  creatorType: 'KOC',
  contactMethod: 'TikTok',
  contactInfo: '',
  storeId: '',
  productName: '',
  status: 'contacted',
  needsNegotiation: false,
  price: 0,
  commissionRate: 0,
  creatorRequests: '',
  collabType: 'video',
  contentLink: '',
  orders: 0,
  gmv: 0,
  nextAction: '',
  nextActionDate: '',
  notes: '',
});

/* ------------------------------------------------------------------ */

export const BDKol: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const admin = isAdmin();
  const me = getCurrentUserName() || '';

  const [allItems, setAllItems] = useState<KolCollab[]>([]);
  // Who is filling in the report (must be chosen before adding). Remembered in this browser.
  const [reporter, setReporterState] = useState<string>(() => {
    try {
      return localStorage.getItem(REPORTER_KEY) || '';
    } catch {
      return '';
    }
  });
  const setReporter = (name: string) => {
    setReporterState(name);
    try {
      localStorage.setItem(REPORTER_KEY, name);
    } catch {
      /* ignore */
    }
  };
  const [stores, setStores] = useState<Store[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [personnel, setPersonnel] = useState<Personnel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [period, setPeriod] = useState<Period>(() => ymd(new Date()).slice(0, 7));
  const [staffFilter, setStaffFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | KolStatus | 'negotiate' | 'dup'>('all');
  const [collabTab, setCollabTab] = useState<'all' | 'video' | 'live'>('all');
  const [storeFilter, setStoreFilter] = useState('all');
  const [search, setSearch] = useState('');

  const [form, setForm] = useState<Omit<KolCollab, 'id'> | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importMsg, setImportMsg] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchesOpen, setBatchesOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [bulkDate, setBulkDate] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [k, st, pr, pe] = await Promise.all([
        fetchKolCollabs(),
        fetchStores().catch(() => [] as Store[]),
        fetchProducts().catch(() => [] as Product[]),
        fetchPersonnel().catch(() => [] as Personnel[]),
      ]);
      // Admin sees the whole team; a BD staff member sees the creators they handle.
      setAllItems(k);
      setStores(st.filter(s => s.id !== 'all'));
      setProducts(pr);
      setPersonnel(pe);
    } catch (e: any) {
      setError(e?.message || 'Error');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  // Duplicates are checked against everyone's entries, then each person sees their own (admin sees all).
  const dup = useMemo(() => computeDuplicates(allItems), [allItems]);
  const isRed = (i: KolCollab) => !!i.id && dup.get(i.id)?.level === 'red';
  const items = useMemo(
    () => (admin ? allItems : allItems.filter(x => matchNames(x.staffName, reporter || me))),
    [allItems, admin, reporter, me]
  );

  const storeName = (id?: string) => stores.find(s => s.id === id)?.name || '—';
  const today = ymd(new Date());

  const staffOptions = useMemo(() => {
    const names = new Set<string>();
    personnel.forEach(p => p.fullName && names.add(p.fullName.trim()));
    items.forEach(i => i.staffName && names.add(i.staffName.trim()));
    if (me) names.add(me);
    return [...names].sort((a, b) => a.localeCompare(b, 'vi'));
  }, [personnel, items, me]);

  const reporterOptions = useMemo(() => {
    const bd = personnel
      .filter(p => /\bBD\b|KOL|KOC/i.test(`${p.department || ''} ${p.position || ''}`))
      .map(p => p.fullName.trim())
      .filter(Boolean);
    return bd.length ? [...new Set(bd)].sort((a, b) => a.localeCompare(b, 'vi')) : staffOptions;
  }, [personnel, staffOptions]);

  // A name remembered from before that is not in the BD list (e.g. someone else used this browser) is cleared,
  // so the person has to pick their own name before entering anything.
  useEffect(() => {
    if (loading || !reporter) return;
    if (!reporterOptions.some(n => n === reporter)) setReporter('');
  }, [loading, reporterOptions, reporter]);

  const inPeriod = (i: KolCollab) => {
    if (period === 'all') return true;
    const d = reportDay(i);
    if (period === 'nodate') return !d;
    if (!d) return false;
    if (period === 'today') return d === today;
    if (period.startsWith('d:')) return d === period.slice(2); // one chosen day
    if (period.startsWith('r:')) {
      const [from, to] = period.slice(2).split('_');
      return (!from || d >= from) && (!to || d <= to);
    }
    if (period === '7d') {
      const from = new Date();
      from.setDate(from.getDate() - 6);
      return d >= ymd(from);
    }
    return d.slice(0, 7) === period;
  };

  // Staff / store filters only (all months) – used for the month-by-month table.
  const baseScoped = useMemo(
    () =>
      items.filter(
        i =>
          (staffFilter === 'all' || matchNames(i.staffName, staffFilter)) &&
          (storeFilter === 'all' || i.storeId === storeFilter) &&
          (collabTab === 'all' || (collabTab === 'video' ? isVideoCollab(i) : isLiveCollab(i)))
      ),
    [items, staffFilter, storeFilter, collabTab]
  );
  const scoped = useMemo(() => baseScoped.filter(inPeriod), [baseScoped, period]);

  const monthOptions = useMemo(() => {
    const set = new Set<string>([today.slice(0, 7)]);
    items.forEach(i => {
      const d = reportDay(i);
      if (d) set.add(d.slice(0, 7));
    });
    return [...set].sort().reverse();
  }, [items, today]);
  const undatedCount = useMemo(() => items.filter(i => !reportDay(i)).length, [items]);

  // Day by day inside the chosen month (or date range)
  const byDay = useMemo(() => {
    if (!/^\d{4}-\d{2}$/.test(period) && !period.startsWith('r:')) return [];
    const m: Record<string, { day: string; total: number; dup: number; gmv: number; orders: number; staff: Set<string> } & Record<string, any>> = {};
    scoped.forEach(i => {
      const d = reportDay(i);
      if (!d) return;
      const x = (m[d] ||= { day: d, total: 0, dup: 0, gmv: 0, orders: 0, staff: new Set() } as any);
      if (isRed(i)) {
        x.dup += 1;
        return;
      }
      if (!i.revenueOnly) {
        x.total += 1;
        x[i.status] = (x[i.status] || 0) + 1;
      }
      x.gmv += num(i.gmv);
      x.orders += num(i.orders);
      if (i.staffName) x.staff.add(i.staffName);
    });
    return Object.values(m).sort((a, b) => b.day.localeCompare(a.day));
  }, [scoped, period, dup]);

  const byMonth = useMemo(() => {
    const m: Record<string, { month: string; total: number; dup: number; gmv: number; orders: number } & Record<string, number>> = {};
    baseScoped.forEach(i => {
      const k = reportDay(i).slice(0, 7) || '—';
      if (!m[k]) {
        m[k] = { month: k, total: 0, dup: 0, gmv: 0, orders: 0 } as any;
        STATUSES.forEach(s => ((m[k] as any)[s.key] = 0));
      }
      if (isRed(i)) {
        m[k].dup += 1;
        return;
      }
      if (!i.revenueOnly) {
        m[k].total += 1;
        m[k][i.status] = (m[k][i.status] || 0) + 1;
      }
      m[k].gmv += num(i.gmv);
      m[k].orders += num(i.orders);
    });
    return Object.values(m).sort((a, b) => b.month.localeCompare(a.month));
  }, [baseScoped, dup]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scoped
      .filter(i =>
        statusFilter === 'all'
          ? true
          : statusFilter === 'negotiate'
            ? !!i.needsNegotiation && !isRed(i)
            : statusFilter === 'dup'
              ? isRed(i)
              : i.status === statusFilter && !isRed(i)
      )
      .filter(
        i =>
          !q ||
          [i.creatorId, i.creatorName, i.productName, i.staffName, i.contactInfo]
            .some(v => (v || '').toLowerCase().includes(q))
      )
      .sort((a, b) => reportDay(b).localeCompare(reportDay(a)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [scoped, statusFilter, search, dup]);

  // Everything below counts only valid entries: red duplicates are left out.
  const counted = useMemo(() => scoped.filter(i => !isRed(i)), [scoped, dup]);

  const counts = useMemo(() => {
    const collabs = counted.filter(i => !i.revenueOnly);
    const c: Record<string, number> = { total: collabs.length, negotiate: 0, dup: scoped.length - counted.length };
    STATUSES.forEach(s => (c[s.key] = 0));
    collabs.forEach(i => {
      c[i.status] = (c[i.status] || 0) + 1;
      if (i.needsNegotiation) c.negotiate += 1;
    });
    return c;
  }, [scoped, counted]);

  const totals = useMemo(
    () => ({
      orders: counted.reduce((s, i) => s + num(i.orders), 0),
      gmv: counted.reduce((s, i) => s + num(i.gmv), 0),
      cost: counted.reduce((s, i) => s + num(i.price), 0),
      adCost: counted.reduce((s, i) => s + (i.hasAds ? num(i.adCost) : 0), 0),
      adGmv: counted.reduce((s, i) => s + (i.hasAds && num(i.adCost) > 0 ? num(i.gmv) : 0), 0),
      withAds: counted.filter(i => i.hasAds && !i.revenueOnly).length,
      cancel: counted.reduce((s, i) => s + num(i.cancelRefund), 0),
      lives: counted.filter(i => !i.revenueOnly && isLiveCollab(i) && (num(i.gmv) > 0 || i.status === 'live_done' || i.status === 'has_orders')).length,
    }),
    [counted]
  );
  const tabCounts = useMemo(() => {
    const base = items.filter(
      i =>
        (staffFilter === 'all' || matchNames(i.staffName, staffFilter)) &&
        (storeFilter === 'all' || i.storeId === storeFilter) &&
        inPeriod(i) &&
        !isRed(i) &&
        !i.revenueOnly
    );
    return { all: base.length, video: base.filter(isVideoCollab).length, live: base.filter(isLiveCollab).length };
  }, [items, staffFilter, storeFilter, period, dup]);

  // Daily to-do: follow-ups due today or overdue, for creators still in progress.
  const todo = useMemo(
    () =>
      counted
        .filter(i => !i.revenueOnly && i.nextActionDate && i.nextActionDate <= today && !['rejected', 'channel_locked'].includes(i.status))
        .sort((a, b) => (a.nextActionDate || '').localeCompare(b.nextActionDate || '')),
    [counted, today]
  );

  const byStaff = useMemo(() => {
    const m: Record<string, { name: string; total: number; gmv: number; orders: number } & Record<KolStatus, number>> = {};
    counted.forEach(i => {
      const name = (i.staffName || '—').trim();
      if (!m[name]) {
        m[name] = { name, total: 0, gmv: 0, orders: 0 } as any;
        STATUSES.forEach(s => ((m[name] as any)[s.key] = 0));
      }
      if (!i.revenueOnly) {
        m[name].total += 1;
        m[name][i.status] = (m[name][i.status] || 0) + 1;
      }
      m[name].gmv += num(i.gmv);
      m[name].orders += num(i.orders);
    });
    return Object.values(m).sort((a, b) => b.total - a.total);
  }, [counted]);

  /* ---------------- actions ---------------- */

  const openNew = () => {
    if (!reporter) return;
    setForm({ ...emptyForm(reporter), collabType: collabTab === 'live' ? 'live' : 'video' });
    setEditingId(null);
    setPicked([]);
    setOtherProduct('');
  };

  // New entry: several products can be chosen; one row is saved per product.
  const [picked, setPicked] = useState<string[]>([]);
  const [otherProduct, setOtherProduct] = useState('');

  // Live duplicate check for the form: compare with entries made before this one.
  const checkDup = (productName: string): { level: DupLevel; other: KolCollab; reason?: string } | null => {
    if (!form) return null;
    const id = norm(form.creatorId);
    const st = form.storeId || '';
    const pr = norm(productName);
    if (!id) return null;
    const self = editingId ? allItems.find(x => x.id === editingId) : undefined;
    const earlier = allItems.filter(
      x => x.id !== editingId && (!self || byEntryOrder(x, self) < 0) && norm(x.creatorId) === id
    );
    const exact = st && pr ? earlier.find(x => x.storeId === st && norm(x.productName) === pr) : undefined;
    if (exact) return { level: 'red', other: exact };
    const others = allItems.filter(x => x.id !== editingId && norm(x.creatorId) === id && !isRed(x));
    const sameStore = st ? others.find(x => x.storeId === st) : undefined;
    if (sameStore) return { level: 'green', other: sameStore, reason: 'store' };
    const sameProduct = pr ? others.find(x => norm(x.productName) === pr) : undefined;
    if (sameProduct) return { level: 'green', other: sameProduct, reason: 'product' };
    return null;
  };
  const formDup = useMemo(() => (form && (editingId || picked.length <= 1) ? checkDup(editingId ? form.productName : picked[0] || form.productName) : null), [form, allItems, editingId, dup, picked]);
  // With several products: which of them are exact duplicates (red)
  const pickedRed = useMemo(
    () => (form && !editingId && picked.length > 1 ? picked.filter(p => checkDup(p)?.level === 'red') : []),
    [form, allItems, editingId, dup, picked]
  );
  const openEdit = (i: KolCollab) => {
    const { id, createdAt, updatedAt, ...rest } = i;
    setForm({ ...emptyForm(i.staffName), ...rest, reportDate: reportDay(i) });
    setEditingId(id || null);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    try {
      const data = {
        ...form,
        creatorId: form.creatorId.trim().replace(/^@/, ''),
        creatorName: form.creatorName.trim(),
        productName: (form.productName || '').trim(),
        reportDate: form.reportDate || ymd(new Date()),
      };
      if (editingId) await updateKolCollab(editingId, data);
      else {
        const names = picked.length ? picked : [data.productName];
        for (const name of names) await createKolCollab({ ...data, productName: name });
      }
      setPicked([]);
      setOtherProduct('');
      setForm(null);
      await load();
    } catch (err: any) {
      alert(err?.message || T('Lưu không thành công', '保存失败'));
    } finally {
      setSaving(false);
    }
  };
  const quickStatus = async (i: KolCollab, status: KolStatus) => {
    if (!i.id) return;
    setAllItems(list => list.map(x => (x.id === i.id ? { ...x, status, updatedAt: new Date().toISOString() } : x)));
    try {
      await updateKolCollab(i.id, { status });
    } catch {
      alert(T('Cập nhật trạng thái không thành công', '状态更新失败'));
      load();
    }
  };
  const remove = async (i: KolCollab) => {
    if (!i.id || !confirm(T(`Xóa ${i.creatorName || i.creatorId}?`, `确定删除 ${i.creatorName || i.creatorId}？`))) return;
    try {
      await deleteKolCollab(i.id);
      await load();
    } catch {
      alert(T('Xóa không thành công', '删除失败'));
    }
  };

  const exportExcel = (rows: KolCollab[] = filtered, file = `bao-cao-bd-kol-koc-${today}.xlsx`) =>
    exportToExcel(
      rows.map(i => ({
        [T('Ngày báo cáo', '报告日期')]: reportDay(i),
        [T('Nhân viên', '员工')]: i.staffName,
        [T('Kiểm tra trùng', '重复检查')]: isRed(i)
          ? T('Trùng 3/3 – không tính', '三项重复 – 不计入')
          : i.id && dup.get(i.id)?.level === 'green'
            ? T('Trùng 2/3', '两项重复')
            : '',
        [T('ID KOC/KOL', '达人ID')]: i.creatorId,
        [T('Tên KOC/KOL', '达人名称')]: i.creatorName,
        [T('Loại', '类型')]: i.creatorType || '',
        [T('Phương thức liên hệ', '联系方式')]: i.contactMethod || '',
        [T('Thông tin liên hệ', '联系信息')]: i.contactInfo || '',
        [T('Cửa hàng', '店铺')]: storeName(i.storeId),
        [T('Sản phẩm', '商品')]: i.productName || '',
        [T('Trạng thái', '状态')]: statusLabel(i.status, lang),
        [T('Cần thương lượng', '需谈判')]: i.needsNegotiation ? T('Có', '是') : '',
        [T('Giá', '价格')]: num(i.price),
        [T('Hoa hồng (%)', '佣金 (%)')]: num(i.commissionRate),
        [T('Yêu cầu của KOC/KOL', '达人要求')]: i.creatorRequests || '',
        [T('Hình thức hợp tác', '合作形式')]: collabLabel(i.collabType, lang),
        [T('Có quảng cáo', '投放广告')]: i.hasAds ? T('Có', '是') : T('Không', '否'),
        [T('Chi phí QC', '广告费')]: i.hasAds ? num(i.adCost) : 0,
        ROI: i.hasAds && num(i.adCost) > 0 ? Number((num(i.gmv) / num(i.adCost)).toFixed(2)) : '',
        [T('Tiền hủy/hoàn', '取消/退款金额')]: num(i.cancelRefund),
        [T('Tỷ lệ hủy/hoàn (%)', '取消/退款率 (%)')]: num(i.gmv) > 0 ? Number(((num(i.cancelRefund) / num(i.gmv)) * 100).toFixed(1)) : '',
        [T('Link video/live', '视频/直播链接')]: i.contentLink || '',
        [T('Số đơn', '订单数')]: num(i.orders),
        [T('Doanh thu', '销售额')]: num(i.gmv),
        [T('Việc cần làm', '待办')]: i.nextAction || '',
        [T('Hạn', '截止日期')]: i.nextActionDate || '',
        [T('Cập nhật', '更新时间')]: (i.updatedAt || '').slice(0, 10),
      })),
      file
    );

  /* ---- Bulk delete ---- */
  // Changing the view clears the selection, so only rows the person can see get deleted.
  useEffect(() => setSelected(new Set()), [period, staffFilter, storeFilter, statusFilter, search]);
  // Rows uploaded together share the id prefix "x<time>_" (see createKolCollabsBulk).
  const batches = useMemo(() => {
    const m = new Map<string, { key: string; file: string; staff: string; rows: KolCollab[] }>();
    items.forEach(i => {
      const mm = (i.id || '').match(/^(x[0-9a-z]+)_\d+$/);
      if (!mm) return;
      const b = m.get(mm[1]) || { key: mm[1], file: i.importedFrom || '', staff: i.staffName, rows: [] };
      b.rows.push(i);
      m.set(mm[1], b);
    });
    return [...m.values()]
      .map(b => {
        const days = b.rows.map(reportDay).sort();
        return { ...b, from: days[0], to: days[days.length - 1], uploadedAt: parseInt(b.key.slice(1), 36) };
      })
      .sort((a, b) => b.uploadedAt - a.uploadedAt);
  }, [items]);

  const toggleOne = (id?: string) =>
    id && setSelected(s => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const allShownSelected = filtered.length > 0 && filtered.every(i => i.id && selected.has(i.id));
  const toggleAllShown = () =>
    setSelected(s => {
      const n = new Set(s);
      if (allShownSelected) filtered.forEach(i => i.id && n.delete(i.id));
      else filtered.forEach(i => i.id && n.add(i.id));
      return n;
    });

  const bulkSetDate = async () => {
    const list = items.filter(i => i.id && selected.has(i.id));
    if (!list.length || !bulkDate) return;
    if (!confirm(T(`Đặt ngày báo cáo ${fmtDay(bulkDate)}/${bulkDate.slice(0, 4)} cho ${list.length} dòng?`, `将 ${list.length} 行的报告日期设为 ${bulkDate}？`))) return;
    setDeleting(true);
    try {
      await setKolReportDates(list.map(i => i.id!), bulkDate);
      setSelected(new Set());
      setImportMsg(T(`Đã đặt ngày báo cáo cho ${list.length} dòng. Các dòng này giờ tính vào tháng ${monthLabel(bulkDate.slice(0, 7))}.`, `已为 ${list.length} 行设置报告日期，计入 ${bulkDate.slice(0, 7)}。`));
      await load();
    } catch {
      alert(T('Cập nhật không thành công, hãy thử lại.', '更新失败，请重试。'));
    } finally {
      setDeleting(false);
    }
  };

  /** Deletes rows after confirmation; a backup Excel of exactly those rows is downloaded first. */
  const bulkDelete = async (rows: KolCollab[], what: string) => {
    const list = rows.filter(r => r.id);
    if (!list.length) return;
    const ok = confirm(
      T(
        `Xóa vĩnh viễn ${list.length} dòng (${what})?\n\nKhông khôi phục trong app được. Trước khi xóa, app sẽ tải về 1 file Excel sao lưu đúng các dòng này.`,
        `确定永久删除 ${list.length} 行（${what}）？\n\n删除后无法在系统中恢复。删除前会先下载这些行的 Excel 备份。`
      )
    );
    if (!ok) return;
    setDeleting(true);
    try {
      exportExcel(list, `sao-luu-truoc-khi-xoa-${today}-${list.length}-dong.xlsx`);
      await deleteKolCollabsBulk(list.map(r => r.id!));
      setSelected(new Set());
      setBatchesOpen(false);
      setImportMsg(T(`Đã xóa ${list.length} dòng. File sao lưu đã tải về máy.`, `已删除 ${list.length} 行，备份文件已下载。`));
      await load();
    } catch {
      alert(T('Xóa không thành công, hãy thử lại.', '删除失败，请重试。'));
      await load();
    } finally {
      setDeleting(false);
    }
  };

  /* ---------------- UI ---------------- */

  const inputCls = 'mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm bg-white';
  const set = (patch: Partial<KolCollab>) => setForm(f => (f ? { ...f, ...patch } : f));

  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen space-y-6 text-slate-800">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">{T('Team BD', 'BD团队')}</p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">
            {T('Hợp tác KOL / KOC', '达人合作 KOL / KOC')}
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => exportExcel()} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            {T('Xuất Excel', '导出Excel')}
          </button>
          <button
            onClick={() => reporter && setImportOpen(true)}
            disabled={!reporter}
            title={!reporter ? T('Chọn tên của bạn trước', '请先选择您的姓名') : undefined}
            className="border border-[#1d6ae5] text-[#1d6ae5] rounded-md px-3 py-2 text-sm bg-white hover:bg-blue-50 disabled:border-slate-300 disabled:text-slate-400 disabled:cursor-not-allowed"
          >
            {T('Tải file lên', '上传文件')}
          </button>
          {batches.length > 0 && (
            <button
              onClick={() => setBatchesOpen(true)}
              className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50"
            >
              {T('Các lần tải file', '上传记录')}
            </button>
          )}
          <button
            onClick={openNew}
            disabled={!reporter}
            title={!reporter ? T('Chọn tên của bạn trước', '请先选择您的姓名') : undefined}
            className="rounded-md px-4 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4] disabled:bg-slate-300 disabled:cursor-not-allowed"
          >
            + {T('Thêm KOL/KOC', '新增达人')}
          </button>
        </div>
      </div>

      {/* Reporter: must be chosen before entering data */}
      <div
        className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 ${
          reporter ? 'bg-white border-slate-200' : 'bg-amber-50 border-amber-300'
        }`}
      >
        <span className="text-sm font-medium text-slate-800">{T('Bạn là ai?', '您是谁？')}</span>
        <select
          value={reporter}
          onChange={e => setReporter(e.target.value)}
          className={`border rounded-md px-3 py-2 text-sm bg-white min-w-[220px] ${reporter ? 'border-slate-300' : 'border-amber-400'}`}
        >
          <option value="">{T('— Chọn tên của bạn —', '— 选择您的姓名 —')}</option>
          {reporterOptions.map(n => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <span className="text-sm text-slate-500">
          {reporter
            ? T(`Báo cáo bạn nhập sẽ ghi tên ${reporter}.`, `您录入的报告将记在 ${reporter} 名下。`)
            : T('Chọn tên trước khi nhập báo cáo.', '录入报告前请先选择姓名。')}
        </span>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-4">
        <select
          value={period}
          onChange={e => setPeriod(e.target.value)}
          className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white font-medium"
        >
          {monthOptions.map(m => (
            <option key={m} value={m}>
              {lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `Tháng ${monthLabel(m)}`}
              {m === today.slice(0, 7) ? T(' (tháng này)', '（本月）') : ''}
            </option>
          ))}
          <option value={`d:${period.startsWith('d:') ? period.slice(2) : today}`}>{T('Chọn ngày…', '选择日期…')}</option>
          <option value={period.startsWith('r:') ? period : `r:${today.slice(0, 8)}01_${today}`}>{T('Khoảng ngày…', '日期范围…')}</option>
          <option value="today">{T('Hôm nay', '今天')}</option>
          <option value="7d">{T('7 ngày qua', '近7天')}</option>
          <option value="all">{T('Tất cả thời gian', '全部时间')}</option>
          {undatedCount > 0 && (
            <option value="nodate">
              {T(`Chưa có ngày báo cáo (${undatedCount}) – không tính`, `无报告日期（${undatedCount}）– 不计入`)}
            </option>
          )}
        </select>
        {period.startsWith('d:') && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const d = new Date(`${period.slice(2)}T12:00:00`);
                d.setDate(d.getDate() - 1);
                setPeriod(`d:${ymd(d)}`);
              }}
              className="border border-slate-300 rounded-md px-2.5 py-2 text-sm bg-white hover:bg-slate-50"
              title={T('Ngày trước', '前一天')}
            >
              ‹
            </button>
            <input
              type="date"
              value={period.slice(2)}
              max={today}
              onChange={e => e.target.value && setPeriod(`d:${e.target.value}`)}
              className="border border-[#1d6ae5] rounded-md px-2 py-1.5 text-sm bg-white"
            />
            <button
              type="button"
              disabled={period.slice(2) >= today}
              onClick={() => {
                const d = new Date(`${period.slice(2)}T12:00:00`);
                d.setDate(d.getDate() + 1);
                setPeriod(`d:${ymd(d)}`);
              }}
              className="border border-slate-300 rounded-md px-2.5 py-2 text-sm bg-white hover:bg-slate-50 disabled:opacity-40"
              title={T('Ngày sau', '后一天')}
            >
              ›
            </button>
          </div>
        )}
        {period.startsWith('r:') && (
          <div className="flex items-center gap-1 text-sm">
            <input
              type="date"
              value={period.slice(2).split('_')[0]}
              max={today}
              onChange={e => setPeriod(`r:${e.target.value}_${period.slice(2).split('_')[1] || ''}`)}
              className="border border-[#1d6ae5] rounded-md px-2 py-1.5 bg-white"
            />
            <span className="text-slate-500">{T('đến', '至')}</span>
            <input
              type="date"
              value={period.slice(2).split('_')[1] || ''}
              max={today}
              onChange={e => setPeriod(`r:${period.slice(2).split('_')[0]}_${e.target.value}`)}
              className="border border-[#1d6ae5] rounded-md px-2 py-1.5 bg-white"
            />
          </div>
        )}
        {admin && (
          <select value={staffFilter} onChange={e => setStaffFilter(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
            <option value="all">{T('Tất cả nhân viên', '全部员工')}</option>
            {staffOptions.map(n => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
        <select value={storeFilter} onChange={e => setStoreFilter(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
          <option value="all">{T('Tất cả cửa hàng', '所有店铺')}</option>
          {stores.map(s => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={T('Tìm ID, tên KOL/KOC, sản phẩm…', '搜索达人ID、名称、商品…')}
          className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white w-64"
        />
      </div>

      {undatedCount > 0 && period !== 'nodate' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span>
            {T(
              `Có ${undatedCount} dòng tải từ file không có ngày, nên chưa được tính vào tháng nào. Cần đặt ngày báo cáo, hoặc xóa lần tải đó rồi tải lại file có cột NGÀY THÁNG.`,
              `有 ${undatedCount} 行从无日期的文件上传，尚未计入任何月份。请设置报告日期，或删除该次上传后重新上传带“日期”列的文件。`
            )}
          </span>
          <button onClick={() => setPeriod('nodate')} className="rounded-md px-3 py-1.5 bg-white border border-amber-300 hover:bg-amber-100 whitespace-nowrap">
            {T('Xem các dòng này', '查看这些行')}
          </button>
        </div>
      )}
      {importMsg && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span>{importMsg}</span>
          <button onClick={() => setImportMsg('')} className="text-emerald-700 text-lg leading-none px-1" aria-label="close">×</button>
        </div>
      )}
      {batchesOpen && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center overflow-y-auto p-3 md:p-8" onClick={() => setBatchesOpen(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl my-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h3 className="text-lg font-semibold text-slate-900">{T('Các lần tải file', '上传记录')}</h3>
              <button onClick={() => setBatchesOpen(false)} className="text-slate-400 hover:text-slate-700 text-2xl leading-none px-2" aria-label="close">×</button>
            </div>
            <div className="p-5 text-sm">
              <p className="text-slate-500 mb-3">
                {T(
                  'Tải nhầm file hoặc nhập sai thì xóa cả lần tải đó, sửa file rồi tải lại. Chỉ xóa các dòng của lần tải đó, dòng nhập tay không bị ảnh hưởng.',
                  '如上传错文件或填写有误，可删除整次上传，修改文件后重新上传。只删除该次上传的行，手动录入的数据不受影响。'
                )}
              </p>
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {batches.map(b => (
                  <div key={b.key} className="flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-3">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-slate-900 truncate">{b.file || T('(không rõ tên file)', '（文件名未知）')}</p>
                      <p className="text-xs text-slate-500">
                        {T('Tải lúc', '上传于')} {new Date(b.uploadedAt).toLocaleString('vi-VN')} · {b.staff} · <b>{b.rows.length}</b> {T('dòng', '行')} ·{' '}
                        {fmtDay(b.from)} – {fmtDay(b.to)}
                      </p>
                    </div>
                    <button
                      disabled={deleting}
                      onClick={() => bulkDelete(b.rows, T(`lần tải file ${b.file}`, `上传文件 ${b.file}`))}
                      className="rounded-md px-3 py-1.5 bg-rose-600 text-white hover:bg-rose-700 disabled:bg-slate-300 whitespace-nowrap"
                    >
                      {T('Xóa lần tải này', '删除此次上传')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {importOpen && (
        <KocImportDialog
          reporter={reporter}
          admin={admin}
          stores={stores}
          allItems={allItems}
          statusLabel={k => statusLabel(k, lang)}
          checkDuplicates={computeDuplicates}
          onClose={() => setImportOpen(false)}
          onDone={async n => {
            setImportOpen(false);
            setImportMsg(T(`Đã thêm ${n} dòng từ file. Dòng trùng đỏ hiện trong ô "Trùng – không tính".`, `已从文件新增 ${n} 行。红色重复行显示在“重复 – 不计入”中。`));
            await load();
          }}
        />
      )}

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải...', '加载中...')}</p>
      ) : error ? (
        <p className="text-sm text-rose-700">{error}</p>
      ) : (
        <>
          {/* Video / Live collaboration tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {([
              ['all', T('Tất cả', '全部'), tabCounts.all],
              ['video', T('Hợp tác video', '视频合作'), tabCounts.video],
              ['live', T('Hợp tác live', '直播合作'), tabCounts.live],
            ] as const).map(([k, label, n]) => (
              <button
                key={k}
                onClick={() => setCollabTab(k)}
                className={`rounded-full px-4 py-2 text-sm font-medium border transition-colors ${
                  collabTab === k ? 'bg-[#1d6ae5] text-white border-[#1d6ae5]' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {label} <span className={`ml-1 tabular-nums ${collabTab === k ? 'text-white/80' : 'text-slate-400'}`}>{n}</span>
              </button>
            ))}
          </div>

          {/* Results: revenue, ads, ROI, cancel/return */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {(() => {
              const sm = (v: number) => {
                const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
                if (lang === 'zh') return v >= 1e8 ? `${t(v / 1e8, 2)}亿` : v >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
                return v >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : v >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
              };
              const roi = roiOf(totals.adGmv, totals.adCost);
              const cr = cancelRateOf(totals.cancel, totals.gmv);
              const tiles = [
                { label: T('Doanh thu', '销售额'), value: `${sm(totals.gmv)} ₫`, sub: `${totals.orders.toLocaleString('vi-VN')} ${T('đơn', '单')}` },
                collabTab === 'live'
                  ? { label: T('Số phiên live có kết quả', '有成果的直播场次'), value: String(totals.lives), sub: T('Đã live / đã ra đơn', '已直播 / 已出单') }
                  : { label: T('KOC có doanh thu', '有销售额的达人'), value: String(new Set(counted.filter(i => num(i.gmv) > 0).map(i => norm(i.creatorId))).size), sub: T(`trên ${counts.total} KOC`, `共 ${counts.total} 位达人`) },
                { label: T('Có chạy quảng cáo', '投放广告'), value: String(totals.withAds), sub: T(`trên ${counts.total} dòng`, `共 ${counts.total} 行`) },
                { label: T('Chi phí quảng cáo', '广告费'), value: `${sm(totals.adCost)} ₫`, sub: totals.gmv > 0 ? T(`${((totals.adCost / totals.gmv) * 100).toFixed(1)}% doanh thu`, `占销售额 ${((totals.adCost / totals.gmv) * 100).toFixed(1)}%`) : '' },
                { label: 'ROI', value: roi === null ? '—' : roi.toFixed(2), sub: T('Doanh thu ÷ chi phí QC (dòng có QC)', '销售额 ÷ 广告费（有投放）'), tone: roi === null ? '' : roi >= 3 ? 'text-emerald-700' : roi >= 1 ? 'text-amber-700' : 'text-rose-700' },
                { label: T('Tỷ lệ hủy / hoàn', '取消/退款率'), value: cr === null ? '—' : `${cr.toFixed(1)}%`, sub: `${sm(totals.cancel)} ₫`, tone: cr !== null && cr > 15 ? 'text-rose-700' : '' },
              ];
              return tiles.map(t => (
                <div key={t.label} className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-[11px] text-slate-500">{t.label}</p>
                  <p className={`text-xl font-semibold tabular-nums mt-1 ${(t as any).tone || 'text-slate-900'}`}>{t.value}</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">{t.sub}</p>
                </div>
              ));
            })()}
          </div>

          {/* Status funnel */}
          <div className="grid grid-cols-2 md:grid-cols-5 xl:grid-cols-7 gap-3">
            {[
              { key: 'all', label: T('Tổng KOL/KOC', '达人总数'), value: counts.total, dot: 'bg-slate-800' },
              ...STATUSES.map(s => ({ key: s.key, label: pick(lang, s.vi, s.zh), value: counts[s.key] || 0, dot: s.dot })),
              { key: 'negotiate', label: T('Cần thương lượng', '需谈判'), value: counts.negotiate, dot: 'bg-[#e0a526]' },
              { key: 'dup', label: T('Trùng – không tính', '重复 – 不计入'), value: counts.dup, dot: 'bg-rose-600' },
            ].map(c => (
              <button
                key={c.key}
                onClick={() => setStatusFilter(c.key as any)}
                className={`text-left bg-white border rounded-lg p-4 transition-colors ${
                  statusFilter === c.key ? 'border-[#1d6ae5] ring-1 ring-[#1d6ae5]' : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 rounded-full ${c.dot}`} />
                  {c.label}
                </p>
                <p className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">{c.value}</p>
              </button>
            ))}
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-[11px] text-slate-500">{T('Doanh thu từ KOL/KOC', '达人带货销售额')}</p>
              <p className="text-xl font-semibold text-slate-900 tabular-nums mt-1 whitespace-nowrap" title={formatCurrency(totals.gmv)}>
                {(() => {
                  const v = totals.gmv;
                  const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
                  if (lang === 'zh') return v >= 1e8 ? `${t(v / 1e8, 2)}亿` : v >= 1e4 ? `${t(v / 1e4, 0)}万` : `${v}`;
                  return v >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : v >= 1e6 ? `${t(v / 1e6, 1)} tr` : formatCurrency(v);
                })()}
                {totals.gmv >= 1e4 ? ' ₫' : ''}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                {totals.orders.toLocaleString('vi-VN')} {T('đơn', '单')}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* To-do */}
            <div className="bg-white border border-slate-200 rounded-lg p-6">
              <h3 className="text-[15px] font-semibold text-slate-900">
                {T('Việc cần làm hôm nay', '今日待办')}{' '}
                <span className="text-xs font-medium text-slate-500 tabular-nums">{todo.length}</span>
              </h3>
              {todo.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">{T('Không có việc đến hạn.', '暂无到期待办。')}</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100 max-h-[320px] overflow-y-auto pr-1">
                  {todo.map(i => {
                    const overdue = (i.nextActionDate || '') < today;
                    return (
                      <li key={i.id} className="py-2.5 text-sm">
                        <button onClick={() => openEdit(i)} className="text-left w-full">
                          <div className="flex justify-between gap-2">
                            <span className="font-medium text-slate-900 truncate">{i.creatorName || i.creatorId}</span>
                            <span className={`text-xs tabular-nums ${overdue ? 'text-rose-700' : 'text-slate-500'}`}>
                              {overdue ? T('Quá hạn ', '已逾期 ') : ''}
                              {fmtDay(i.nextActionDate)}
                            </span>
                          </div>
                          <p className="text-slate-600">{i.nextAction || '—'}</p>
                          {admin && <p className="text-xs text-slate-400">{i.staffName}</p>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* By staff */}
            <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg p-6">
              <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Theo nhân viên', '按员工统计')}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm tabular-nums">
                  <thead>
                    <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.06em] border-b border-slate-200">
                      <th className="py-2 pr-2">{T('Nhân viên', '员工')}</th>
                      <th className="py-2 px-2 text-right">{T('Tổng', '总数')}</th>
                      {STATUSES.map(s => (
                        <th key={s.key} className="py-2 px-2 text-right">
                          {pick(lang, s.vi, s.zh)}
                        </th>
                      ))}
                      <th className="py-2 pl-2 text-right">{T('Doanh thu', '销售额')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byStaff.map(r => (
                      <tr key={r.name} className="border-b border-slate-100 last:border-0">
                        <td className="py-2 pr-2 font-medium text-slate-900">{r.name}</td>
                        <td className="py-2 px-2 text-right font-medium">{r.total}</td>
                        {STATUSES.map(s => (
                          <td key={s.key} className="py-2 px-2 text-right text-slate-600">
                            {r[s.key] || '·'}
                          </td>
                        ))}
                        <td className="py-2 pl-2 text-right whitespace-nowrap">{formatCurrency(r.gmv)}</td>
                      </tr>
                    ))}
                    {byStaff.length === 0 && (
                      <tr>
                        <td colSpan={STATUSES.length + 3} className="py-6 text-center text-slate-400">
                          {T('Chưa có dữ liệu', '暂无数据')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Day by day */}
          {byDay.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-6">
              <h3 className="text-[15px] font-semibold text-slate-900 mb-1">{T('Theo ngày', '按日统计')}</h3>
              <p className="text-xs text-slate-500 mb-3">{T('Bấm vào một ngày để xem chi tiết ngày đó.', '点击某一天查看当天明细。')}</p>
              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full text-sm tabular-nums">
                  <thead className="sticky top-0 bg-white">
                    <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.06em] border-b border-slate-200">
                      <th className="py-2 pr-2">{T('Ngày', '日期')}</th>
                      <th className="py-2 px-2 text-right">{T('Tổng', '总数')}</th>
                      {STATUSES.map(st => (
                        <th key={st.key} className="py-2 px-2 text-right">{pick(lang, st.vi, st.zh)}</th>
                      ))}
                      <th className="py-2 px-2 text-right">{T('Trùng đỏ', '红色重复')}</th>
                      <th className="py-2 px-2 text-right">{T('Doanh thu', '销售额')}</th>
                      <th className="py-2 pl-2">{T('Nhân viên nhập', '录入员工')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byDay.map(r => (
                      <tr key={r.day} onClick={() => setPeriod(`d:${r.day}`)} className="border-b border-slate-100 last:border-0 cursor-pointer hover:bg-blue-50">
                        <td className="py-2 pr-2 font-medium text-slate-900 whitespace-nowrap">
                          {fmtDay(r.day)}/{r.day.slice(0, 4)}
                        </td>
                        <td className="py-2 px-2 text-right font-semibold">{r.total}</td>
                        {STATUSES.map(st => (
                          <td key={st.key} className="py-2 px-2 text-right text-slate-600">{r[st.key] || '·'}</td>
                        ))}
                        <td className="py-2 px-2 text-right text-rose-700">{r.dup || '·'}</td>
                        <td className="py-2 px-2 text-right whitespace-nowrap">{r.gmv ? formatCurrency(r.gmv) : '·'}</td>
                        <td className="py-2 pl-2 text-xs text-slate-500">{[...r.staff].join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Month by month: each entry counts in the month of its report date */}
          <div className="bg-white border border-slate-200 rounded-lg p-6">
            <h3 className="text-[15px] font-semibold text-slate-900 mb-1">{T('Theo tháng', '按月统计')}</h3>
            <p className="text-xs text-slate-500 mb-3">
              {T(
                'Mỗi dòng tính vào tháng của ngày báo cáo. Đổi trạng thái sau đó không chuyển sang tháng khác. Bấm vào tháng để xem chi tiết.',
                '每条记录计入其报告日期所在月份，之后修改状态不会改变月份。点击月份查看明细。'
              )}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.06em] border-b border-slate-200">
                    <th className="py-2 pr-2">{T('Tháng', '月份')}</th>
                    <th className="py-2 px-2 text-right">{T('Tổng', '总数')}</th>
                    {STATUSES.map(s => (
                      <th key={s.key} className="py-2 px-2 text-right">{pick(lang, s.vi, s.zh)}</th>
                    ))}
                    <th className="py-2 px-2 text-right">{T('Trùng đỏ', '红色重复')}</th>
                    <th className="py-2 pl-2 text-right">{T('Doanh thu', '销售额')}</th>
                  </tr>
                </thead>
                <tbody>
                  {byMonth.map(r => (
                    <tr
                      key={r.month}
                      onClick={() => setPeriod(r.month === '—' ? 'nodate' : r.month)}
                      className={`border-b border-slate-100 last:border-0 cursor-pointer hover:bg-slate-50 ${period === r.month ? 'bg-blue-50' : ''}`}
                    >
                      <td className="py-2.5 pr-2 font-medium text-slate-900 whitespace-nowrap">
                        {r.month === '—' ? <span className="text-amber-700">{T('Chưa có ngày', '无日期')}</span> : monthLabel(r.month)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-semibold">{r.total}</td>
                      {STATUSES.map(s => (
                        <td key={s.key} className="py-2.5 px-2 text-right text-slate-600">{r[s.key] || '·'}</td>
                      ))}
                      <td className="py-2.5 px-2 text-right text-rose-700">{r.dup || '·'}</td>
                      <td className="py-2.5 pl-2 text-right whitespace-nowrap">{formatCurrency(r.gmv)}</td>
                    </tr>
                  ))}
                  {byMonth.length === 0 && (
                    <tr>
                      <td colSpan={STATUSES.length + 4} className="py-6 text-center text-slate-500">
                        {T('Chưa có dữ liệu', '暂无数据')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Detail table */}
          <div className="bg-white border border-slate-200 rounded-lg p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-[15px] font-semibold text-slate-900">
                {T('Chi tiết', '明细')} <span className="text-xs font-medium text-slate-500 tabular-nums">{filtered.length}</span>
              </h3>
              {selected.size > 0 && (
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-slate-600">
                    {T('Đã chọn', '已选')} <b className="tabular-nums">{selected.size}</b> {T('dòng', '行')}
                  </span>
                  <button onClick={() => setSelected(new Set())} className="border border-slate-300 rounded-md px-3 py-1.5 bg-white hover:bg-slate-50">
                    {T('Bỏ chọn', '取消选择')}
                  </button>
                  <input
                    type="date"
                    max={today}
                    value={bulkDate}
                    onChange={e => setBulkDate(e.target.value)}
                    className="border border-slate-300 rounded-md px-2 py-1 bg-white"
                    title={T('Ngày báo cáo', '报告日期')}
                  />
                  <button
                    disabled={deleting || !bulkDate}
                    onClick={bulkSetDate}
                    className="rounded-md px-3 py-1.5 border border-[#1d6ae5] text-[#1d6ae5] bg-white hover:bg-blue-50 disabled:border-slate-300 disabled:text-slate-400"
                  >
                    {T('Đặt ngày báo cáo', '设置报告日期')}
                  </button>
                  <button
                    disabled={deleting}
                    onClick={() => bulkDelete(items.filter(i => i.id && selected.has(i.id)), T('các dòng đã chọn', '已选行'))}
                    className="rounded-md px-3 py-1.5 bg-rose-600 text-white hover:bg-rose-700 disabled:bg-slate-300"
                  >
                    {deleting ? T('Đang xóa...', '删除中...') : T(`Xóa ${selected.size} dòng`, `删除 ${selected.size} 行`)}
                  </button>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.06em] border-b border-slate-200 whitespace-nowrap">
                    <th className="py-2 pr-2 w-8">
                      <input
                        type="checkbox"
                        checked={allShownSelected}
                        onChange={toggleAllShown}
                        title={T('Chọn tất cả dòng đang hiện', '选择当前显示的全部行')}
                        className="h-4 w-4 accent-[#1d6ae5]"
                      />
                    </th>
                    <th className="py-2 pr-3">{T('Ngày', '日期')}</th>
                    <th className="py-2 px-3">{T('Nhân viên', '员工')}</th>
                    <th className="py-2 px-3">{T('KOL/KOC', '达人')}</th>
                    <th className="py-2 px-3">{T('Liên hệ', '联系方式')}</th>
                    <th className="py-2 px-3">{T('Cửa hàng · Sản phẩm', '店铺 · 商品')}</th>
                    <th className="py-2 px-3">{T('Trạng thái', '状态')}</th>
                    <th className="py-2 px-3">{T('Đàm phán', '谈判')}</th>
                    <th className="py-2 px-3">{T('Yêu cầu của KOL/KOC', '达人要求')}</th>
                    <th className="py-2 px-3">{T('Hợp tác', '合作形式')}</th>
                    <th className="py-2 px-3 text-right">{T('Kết quả', '成果')}</th>
                    <th className="py-2 px-3">{T('Việc tiếp theo', '下一步')}</th>
                    <th className="py-2 pl-3" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(i => {
                    const d = i.id ? dup.get(i.id) : undefined;
                    return (
                    <tr
                      key={i.id}
                      className={`border-b border-slate-100 last:border-0 align-top ${
                        d?.level === 'red'
                          ? 'bg-rose-50 text-slate-500'
                          : d?.level === 'green'
                            ? 'bg-emerald-50/60 hover:bg-emerald-50'
                            : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-3 pr-2">
                        <input
                          type="checkbox"
                          checked={!!i.id && selected.has(i.id)}
                          onChange={() => toggleOne(i.id)}
                          className="h-4 w-4 accent-[#1d6ae5]"
                        />
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-slate-500">{fmtDay(reportDay(i))}</td>
                      <td className="py-3 px-3 whitespace-nowrap">{i.staffName || '—'}</td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-slate-900">{i.creatorName || '—'}</div>
                        <div className="text-xs text-slate-500">
                          @{i.creatorId || '—'}
                          {i.creatorType ? ` · ${i.creatorType}` : ''}
                        </div>
                        {d?.level === 'red' && (
                          <div className="mt-1 text-[11px] font-medium text-rose-700">
                            {T('Trùng ID + cửa hàng + SP · không tính', '达人ID+店铺+商品重复 · 不计入')}
                            <div className="font-normal text-rose-600">
                              {T('Đã có', '已由')} {d.first?.staffName} {T('nhập ngày', '录入于')} {fmtDay(d.first?.createdAt?.slice(0, 10))}
                            </div>
                          </div>
                        )}
                        {d?.level === 'green' && (
                          <div className="mt-1 text-[11px] font-medium text-emerald-700">
                            {d.reason === 'product'
                              ? T('Trùng ID + sản phẩm (khác cửa hàng)', '达人ID+商品重复（店铺不同）')
                              : d.reason === 'store'
                                ? T('Trùng ID + cửa hàng (khác SP)', '达人ID+店铺重复（商品不同）')
                                : T('Trùng 2/3 với dòng khác', '与其他记录两项重复')}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div>{i.contactMethod || '—'}</div>
                        <div className="text-xs text-slate-500 break-all max-w-[160px]">{i.contactInfo}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div>{storeName(i.storeId)}</div>
                        <div className="text-xs text-slate-500">{i.productName || '—'}</div>
                      </td>
                      <td className="py-3 px-3">
                        {i.revenueOnly ? (
                          <span className="inline-block rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-xs text-emerald-800 whitespace-nowrap">
                            {T('Doanh thu tuần', '周销售额')} {i.weekFrom ? `${i.weekFrom.slice(8)}/${i.weekFrom.slice(5, 7)}–` : ''}
                            {(i.reportDate || '').slice(8)}/{(i.reportDate || '').slice(5, 7)}
                          </span>
                        ) : (
                        <select
                          value={i.status}
                          onChange={e => quickStatus(i, e.target.value as KolStatus)}
                          className="border border-slate-200 rounded px-2 py-1 text-xs bg-white"
                        >
                          {STATUSES.map(s => (
                            <option key={s.key} value={s.key}>
                              {pick(lang, s.vi, s.zh)}
                            </option>
                          ))}
                        </select>
                        )}
                        {i.needsNegotiation && (
                          <div className="text-[11px] text-[#b7791f] mt-1">{T('Cần thương lượng', '需谈判')}</div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div>{num(i.price) ? formatCurrency(num(i.price)) : '—'}</div>
                        <div className="text-xs text-slate-500">
                          {T('Hoa hồng', '佣金')} {num(i.commissionRate) ? `${num(i.commissionRate)}%` : '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3 max-w-[220px] text-slate-600">{i.creatorRequests || '—'}</td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div>{collabLabel(i.collabType, lang)}</div>
                        {i.contentLink && (
                          <a href={i.contentLink} target="_blank" rel="noopener noreferrer" className="text-xs text-[#1d6ae5] hover:underline">
                            {T('Xem link', '查看链接')}
                          </a>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="font-medium text-slate-900">{num(i.gmv) ? formatCurrency(num(i.gmv)) : '—'}</div>
                        <div className="text-xs text-slate-500">{num(i.orders) ? `${num(i.orders)} ${T('đơn', '单')}` : ''}</div>
                        {(i.hasAds || num(i.cancelRefund) > 0) && (
                          <div className="text-[11px] text-slate-500">
                            {i.hasAds
                              ? `QC ${num(i.adCost).toLocaleString('vi-VN')}${roiOf(num(i.gmv), num(i.adCost)) !== null ? ` · ROI ${roiOf(num(i.gmv), num(i.adCost))!.toFixed(1)}` : ''}`
                              : T('Không QC', '无广告')}
                            {num(i.gmv) > 0 && num(i.cancelRefund) > 0 ? ` · ${T('hủy/hoàn', '取消/退款')} ${cancelRateOf(num(i.cancelRefund), num(i.gmv))!.toFixed(1)}%` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 max-w-[200px]">
                        <div className="text-slate-700">{i.nextAction || '—'}</div>
                        {i.nextActionDate && (
                          <div className={`text-xs ${i.nextActionDate < today && i.status !== 'rejected' ? 'text-rose-700' : 'text-slate-500'}`}>
                            {fmtDay(i.nextActionDate)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        <button onClick={() => openEdit(i)} className="text-[#1d6ae5] hover:underline mr-3">
                          {T('Sửa', '编辑')}
                        </button>
                        <button onClick={() => remove(i)} className="text-slate-400 hover:text-rose-700">
                          {T('Xóa', '删除')}
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={13} className="py-8 text-center text-slate-400">
                        {T('Chưa có dữ liệu. Bấm "+ Thêm KOL/KOC" để bắt đầu.', '暂无数据。点击“+ 新增达人”开始。')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Form */}
      {form && (
        <div className="fixed inset-0 bg-black/30 z-[60] flex items-start justify-center p-4 overflow-y-auto" onClick={() => setForm(null)}>
          <form onSubmit={save} onClick={e => e.stopPropagation()} className="bg-white rounded-lg w-full max-w-3xl p-6 my-8 space-y-5 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900">
              {editingId ? T('Sửa KOL/KOC', '编辑达人') : T('Thêm KOL/KOC', '新增达人')}
            </h3>
            {formDup && (
              <div
                className={`rounded-md border px-4 py-3 text-sm ${
                  formDup.level === 'red'
                    ? 'bg-rose-50 border-rose-300 text-rose-800'
                    : 'bg-emerald-50 border-emerald-300 text-emerald-800'
                }`}
              >
                {formDup.level === 'red' ? (
                  <>
                    <b>{T('Trùng ID + cửa hàng + sản phẩm.', '达人ID、店铺、商品均重复。')}</b>{' '}
                    {T(
                      `${formDup.other.staffName} đã nhập ngày ${fmtDay(formDup.other.createdAt?.slice(0, 10))}. Nếu lưu, dòng này sẽ hiện đỏ và không được tính.`,
                      `${formDup.other.staffName} 已于 ${fmtDay(formDup.other.createdAt?.slice(0, 10))} 录入。若保存，此记录将标红且不计入。`
                    )}
                  </>
                ) : (
                  <>
                    <b>
                      {formDup.reason === 'store'
                        ? T('Trùng ID + cửa hàng, khác sản phẩm.', '达人ID与店铺相同，商品不同。')
                        : T('Trùng ID + sản phẩm, khác cửa hàng.', '达人ID与商品相同，店铺不同。')}
                    </b>{' '}
                    {T(
                      `Vẫn được tính, sẽ hiện xanh (đã có ${formDup.other.staffName} nhập).`,
                      `仍计入，标为绿色（${formDup.other.staffName} 已录入）。`
                    )}
                  </>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="block">
                <span className="text-xs text-slate-500">{T('Ngày báo cáo', '报告日期')} *</span>
                <input
                  type="date"
                  required
                  max={ymd(new Date())}
                  value={form.reportDate || ''}
                  onChange={e => set({ reportDate: e.target.value })}
                  className={inputCls}
                />
                <span className="block mt-1 text-[11px] text-slate-400">
                  {T('Số liệu tính vào tháng của ngày này', '数据计入该日期所在月份')}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="block">
                <span className="text-xs text-slate-500">{T('Nhân viên BD', 'BD员工')} *</span>
                {admin ? (
                  <select required value={form.staffName} onChange={e => set({ staffName: e.target.value })} className={inputCls}>
                    <option value="">—</option>
                    {staffOptions.map(n => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input value={form.staffName} readOnly className={`${inputCls} bg-slate-50`} />
                )}
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('ID KOC/KOL', '达人ID')} *</span>
                <input required value={form.creatorId} onChange={e => set({ creatorId: e.target.value.replace(/^@/, '') })} placeholder="tiktok_id" className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Tên KOC/KOL', '达人名称')} *</span>
                <input required value={form.creatorName} onChange={e => set({ creatorName: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Loại', '类型')}</span>
                <select value={form.creatorType} onChange={e => set({ creatorType: e.target.value as 'KOL' | 'KOC' })} className={inputCls}>
                  <option value="KOC">KOC</option>
                  <option value="KOL">KOL</option>
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Phương thức liên hệ', '联系方式')}</span>
                <select value={form.contactMethod} onChange={e => set({ contactMethod: e.target.value })} className={inputCls}>
                  {CONTACT_METHODS.map(m => (
                    <option key={m.vi} value={m.vi}>
                      {pick(lang, m.vi, m.zh)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('SĐT / link / email', '电话 / 链接 / 邮箱')}</span>
                <input value={form.contactInfo} onChange={e => set({ contactInfo: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Cửa hàng', '店铺')}</span>
                <select value={form.storeId} onChange={e => set({ storeId: e.target.value })} className={inputCls}>
                  <option value="">—</option>
                  {stores.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              {editingId ? (
                <label className="block md:col-span-2">
                  <span className="text-xs text-slate-500">{T('Sản phẩm', '商品')}</span>
                  <input list="bd-products" value={form.productName} onChange={e => set({ productName: e.target.value })} className={inputCls} />
                  <datalist id="bd-products">
                    {products.map(p => (
                      <option key={p.id} value={p.name} />
                    ))}
                  </datalist>
                </label>
              ) : (
                <div className="md:col-span-2">
                  <span className="text-xs text-slate-500">
                    {T('Sản phẩm (chọn được nhiều, mỗi sản phẩm lưu thành 1 dòng)', '商品（可多选，每个商品保存为一行）')}
                  </span>
                  <div className="mt-1 flex flex-wrap items-start gap-2">
                    <MultiSelectDropdown
                      label=""
                      options={[...new Set([...products.filter(p => p.active !== false).map(p => p.name), ...picked])].map(n => ({ value: n, label: n }))}
                      selected={picked}
                      onChange={setPicked}
                      emptyText={T('— Chọn sản phẩm —', '— 选择商品 —')}
                      wide
                    />
                    <input
                      value={otherProduct}
                      onChange={e => setOtherProduct(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && otherProduct.trim()) {
                          e.preventDefault();
                          setPicked(x => [...new Set([...x, otherProduct.trim()])]);
                          setOtherProduct('');
                        }
                      }}
                      placeholder={T('Sản phẩm khác, gõ rồi Enter', '其他商品，输入后回车')}
                      className="flex-1 min-w-[180px] border border-slate-300 rounded-md px-3 py-2 text-sm"
                    />
                  </div>
                  {picked.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {picked.map(n => (
                        <span
                          key={n}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs ${
                            pickedRed.includes(n) ? 'bg-rose-100 text-rose-800' : 'bg-blue-50 text-[#1d6ae5]'
                          }`}
                        >
                          {n}
                          <button type="button" onClick={() => setPicked(x => x.filter(y => y !== n))} className="text-base leading-none opacity-70 hover:opacity-100">
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {pickedRed.length > 0 && (
                    <p className="text-xs text-rose-700 mt-1">
                      {T(
                        `${pickedRed.length} sản phẩm tô đỏ đã có người nhập trước (cùng KOC + cửa hàng + sản phẩm): lưu vẫn được nhưng sẽ hiện đỏ, không tính.`,
                        `${pickedRed.length} 个红色商品已有人先录入（达人+店铺+商品相同）：可保存但标红不计入。`
                      )}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-100 pt-4">
              <label className="block">
                <span className="text-xs text-slate-500">{T('Trạng thái', '状态')}</span>
                <select value={form.status} onChange={e => set({ status: e.target.value as KolStatus })} className={inputCls}>
                  {STATUSES.map(s => (
                    <option key={s.key} value={s.key}>
                      {pick(lang, s.vi, s.zh)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Hình thức hợp tác', '合作形式')}</span>
                <select value={form.collabType} onChange={e => set({ collabType: e.target.value as CollabType })} className={inputCls}>
                  {COLLAB_TYPES.map(c => (
                    <option key={c.key} value={c.key}>
                      {pick(lang, c.vi, c.zh)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 mt-6 text-sm">
                <input type="checkbox" checked={!!form.needsNegotiation} onChange={e => set({ needsNegotiation: e.target.checked })} />
                {T('Cần thương lượng', '需谈判')}
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Giá đàm phán (₫)', '谈判价格 (₫)')}</span>
                <input type="number" min="0" value={form.price} onChange={e => set({ price: num(e.target.value) })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Hoa hồng (%)', '佣金 (%)')}</span>
                <input type="number" min="0" step="0.1" value={form.commissionRate} onChange={e => set({ commissionRate: num(e.target.value) })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Link video / live', '视频 / 直播链接')}</span>
                <input value={form.contentLink} onChange={e => set({ contentLink: e.target.value })} className={inputCls} />
              </label>
              <label className="block md:col-span-3">
                <span className="text-xs text-slate-500">{T('Yêu cầu của KOC/KOL', '达人要求')}</span>
                <textarea rows={2} value={form.creatorRequests} onChange={e => set({ creatorRequests: e.target.value })} className={inputCls} />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-100 pt-4">
              <label className="block">
                <span className="text-xs text-slate-500">{T('Số đơn', '订单数')}</span>
                <input type="number" min="0" value={form.orders} onChange={e => set({ orders: num(e.target.value) })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Doanh thu (₫)', '销售额 (₫)')}</span>
                <input type="number" min="0" value={form.gmv} onChange={e => set({ gmv: num(e.target.value) })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Tiền hàng bị hủy / hoàn (₫)', '取消/退款金额 (₫)')}</span>
                <input type="number" min="0" value={form.cancelRefund || 0} onChange={e => set({ cancelRefund: num(e.target.value) })} className={inputCls} />
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-700 md:pt-6">
                <input
                  type="checkbox"
                  checked={!!form.hasAds}
                  onChange={e => set({ hasAds: e.target.checked, adCost: e.target.checked ? form.adCost || 0 : 0 })}
                  className="h-4 w-4 accent-[#1d6ae5]"
                />
                {T('Có chạy quảng cáo', '投放广告')}
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Chi phí quảng cáo (₫)', '广告费 (₫)')}</span>
                <input
                  type="number"
                  min="0"
                  disabled={!form.hasAds}
                  value={form.hasAds ? form.adCost || 0 : 0}
                  onChange={e => set({ adCost: num(e.target.value) })}
                  className={`${inputCls} disabled:bg-slate-50 disabled:text-slate-400`}
                />
              </label>
              <div className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700 md:mt-5">
                <span className="text-slate-500">ROI:</span>{' '}
                <b className="tabular-nums">
                  {form.hasAds && roiOf(num(form.gmv), num(form.adCost)) !== null ? roiOf(num(form.gmv), num(form.adCost))!.toFixed(2) : '—'}
                </b>
                <span className="text-slate-400 mx-2">·</span>
                <span className="text-slate-500">{T('Hủy/hoàn', '取消/退款')}:</span>{' '}
                <b className="tabular-nums">
                  {cancelRateOf(num(form.cancelRefund), num(form.gmv)) !== null ? `${cancelRateOf(num(form.cancelRefund), num(form.gmv))!.toFixed(1)}%` : '—'}
                </b>
              </div>
              <label className="block md:col-span-2">
                <span className="text-xs text-slate-500">{T('Việc cần làm tiếp', '下一步工作')}</span>
                <input value={form.nextAction} onChange={e => set({ nextAction: e.target.value })} placeholder={T('VD: Nhắc KOC lên video', '例：提醒达人发布视频')} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Hạn', '截止日期')}</span>
                <input type="date" value={form.nextActionDate} onChange={e => set({ nextActionDate: e.target.value })} className={inputCls} />
              </label>
              <label className="block md:col-span-3">
                <span className="text-xs text-slate-500">{T('Ghi chú', '备注')}</span>
                <textarea rows={2} value={form.notes} onChange={e => set({ notes: e.target.value })} className={inputCls} />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setForm(null)} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
                {T('Hủy', '取消')}
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50">
                {saving
                  ? T('Đang lưu...', '保存中...')
                  : !editingId && picked.length > 1
                    ? T(`Lưu ${picked.length} sản phẩm`, `保存 ${picked.length} 个商品`)
                    : T('Lưu', '保存')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
