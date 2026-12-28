import React, { useEffect, useMemo, useState } from 'react';
import {
  fetchKolCollabs,
  fetchProducts,
  fetchShopAccounts,
  fetchShopProducts,
  fetchSkuMap,
  fetchStores,
  saveShopAccounts,
  saveSkuMap,
} from '../services/dataService';
import { KolCollab, Product, Store } from '../types';
import { exportToExcel } from '../utils/excelUtils';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { attributeKoc, handleOf } from '../utils/kocAttribution';
import { useMonthStoreData } from '../utils/monthData';
import { computeDuplicates, reportDay } from './BDKol';

/*
 * Đối soát doanh thu KOC: splits the KOC revenue in the store order files by BD staff,
 * order by order (creator account + SKU), see utils/kocAttribution.
 */

const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const plainWords = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter(w => w.length > 1);

export const KocRevenue: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };

  const [month, setMonth] = useState(ymNow());
  const [storeFilter, setStoreFilter] = useState('all');
  const [stores, setStores] = useState<Store[]>([]);
  const [kols, setKols] = useState<KolCollab[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [skuMap, setSkuMap] = useState<Record<string, string>>({});
  const [skuTitles, setSkuTitles] = useState<Record<string, string>>({});
  const [accounts, setAccounts] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [showSku, setShowSku] = useState(false);
  const [showAcc, setShowAcc] = useState(false);
  const [draftMap, setDraftMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [newAcc, setNewAcc] = useState<Record<string, string>>({});
  const { summaries, affiliate, uploads, busy } = useMonthStoreData(month, true);
  const [openStaff, setOpenStaff] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [st, k, p, m, t, a] = await Promise.all([
        fetchStores(),
        fetchKolCollabs(),
        fetchProducts().catch(() => []),
        fetchSkuMap().catch(() => ({})),
        fetchShopProducts().catch(() => ({})),
        fetchShopAccounts().catch(() => ({})),
      ]);
      setStores(st.filter(s => s.id !== 'all'));
      setKols(k);
      setProducts(p);
      setSkuMap(m);
      setSkuTitles(t || {});
      setAccounts(a);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  // Open the latest month that has an order file when this month has none
  const [autoDone, setAutoDone] = useState(false);
  useEffect(() => {
    if (autoDone || !uploads.length) return;
    setAutoDone(true);
    const has = uploads.some((u: any) => u.kind === 'orders' && (u.to || '').slice(0, 7) === month);
    const latest = uploads.filter((u: any) => u.kind === 'orders').map((u: any) => (u.to || '').slice(0, 7)).filter(Boolean).sort().pop();
    if (!has && latest) setMonth(latest);
  }, [uploads]);
  const monthOptions = useMemo(() => {
    const set = new Set<string>([ymNow(), month]);
    uploads.forEach((u: any) => u.kind === 'orders' && (u.to || '').slice(0, 7) && set.add((u.to || '').slice(0, 7)));
    return [...set].sort().reverse();
  }, [uploads, month]);

  const red = useMemo(() => {
    const d = computeDuplicates(kols);
    return new Set(kols.filter(k => k.id && d.get(k.id)?.level === 'red').map(k => k.id!));
  }, [kols]);

  const att = useMemo(
    () => attributeKoc(summaries, storeFilter === 'all' ? null : [storeFilter], kols, red, products, skuMap, accounts, skuTitles, affiliate),
    [summaries, storeFilter, kols, red, products, skuMap, accounts, skuTitles, affiliate]
  );

  // SKUs sold through creators this month, with revenue (for linking to the catalog)
  const skuRows = useMemo(() => {
    const m: Record<string, number> = {};
    Object.entries(summaries).forEach(([sid, s]) => {
      if (storeFilter !== 'all' && sid !== storeFilter) return;
      (s?.cs || []).forEach(([, sku, , net]) => (m[sku] = (m[sku] || 0) + net));
    });
    return Object.entries(m)
      .map(([sku, net]) => ({ sku, net, title: skuTitles[sku] || '' }))
      .sort((a, b) => b.net - a.net);
  }, [summaries, storeFilter, skuTitles]);
  const mappedNet = skuRows.filter(r => skuMap[r.sku]).reduce((a, r) => a + r.net, 0);
  const skuNet = skuRows.reduce((a, r) => a + r.net, 0);

  /** Catalog product whose words overlap most with the TikTok product title. */
  const suggest = (title: string) => {
    const words = new Set(plainWords(title));
    let best: { id?: string; score: number } = { score: 0 };
    products.forEach(p => {
      const pw = plainWords(p.name.replace(/[（(].*$/, ''));
      const score = pw.filter(w => words.has(w)).length / Math.max(3, pw.length);
      if (score > best.score) best = { id: p.id, score };
    });
    return best.score >= 0.34 ? best.id : undefined;
  };
  const openSku = () => {
    const d: Record<string, string> = {};
    skuRows.forEach(r => (d[r.sku] = skuMap[r.sku] || suggest(r.title) || ''));
    setDraftMap(d);
    setShowSku(true);
  };
  const saveSku = async () => {
    setSaving(true);
    try {
      const patch: Record<string, string | null> = {};
      Object.entries(draftMap).forEach(([sku, pid]) => {
        if ((skuMap[sku] || '') !== pid) patch[sku] = pid || null;
      });
      if (Object.keys(patch).length) await saveSkuMap(patch);
      setSkuMap(m => {
        const n = { ...m };
        Object.entries(patch).forEach(([k, v]) => (v ? (n[k] = v) : delete n[k]));
        return n;
      });
      setShowSku(false);
    } catch (e: any) {
      alert(e?.message || 'Error');
    } finally {
      setSaving(false);
    }
  };

  // Shop-account suggestions: creators whose name contains words of the store name
  const accSuggest = (sid: string) => {
    const s = stores.find(x => x.id === sid);
    if (!s) return [] as string[];
    const words = plainWords(s.name).filter(w => w.length > 3 && !['shop', 'store', 'home', 'daily', 'goods'].includes(w));
    const m: Record<string, number> = {};
    (summaries[sid]?.cs || []).forEach(([cr, , , net]) => (m[cr] = (m[cr] || 0) + net));
    return Object.keys(m)
      .filter(cr => words.some(w => handleOf(cr).includes(w)) && !(accounts[sid] || []).some(a => handleOf(a) === handleOf(cr)))
      .slice(0, 5);
  };
  const setAcc = async (sid: string, list: string[]) => {
    const clean = [...new Set(list.map(handleOf).filter(Boolean))];
    setAccounts(a => ({ ...a, [sid]: clean }));
    await saveShopAccounts(sid, clean).catch(() => alert(T('Lưu không thành công', '保存失败')));
  };

  /* What staff reported themselves in Team BD (non-red rows, report date in this month) */
  const reported = useMemo(() => {
    const m: Record<string, { gmv: number; orders: number; rows: number; byKoc: Record<string, { creator: string; gmv: number; orders: number; products: Set<string> }> }> = {};
    kols.forEach(k => {
      if (!k.id || red.has(k.id) || reportDay(k).slice(0, 7) !== month) return;
      if (storeFilter !== 'all' && k.storeId !== storeFilter) return;
      const r = (m[k.staffName || '—'] ||= { gmv: 0, orders: 0, rows: 0, byKoc: {} });
      r.gmv += Number(k.gmv) || 0;
      r.orders += Number(k.orders) || 0;
      r.rows += 1;
      const h = handleOf(k.creatorId);
      const b = (r.byKoc[h] ||= { creator: k.creatorId, gmv: 0, orders: 0, products: new Set() });
      b.gmv += Number(k.gmv) || 0;
      b.orders += Number(k.orders) || 0;
      if (k.productName) b.products.add(k.productName);
    });
    return m;
  }, [kols, red, month, storeFilter]);
  const recon = useMemo(() => {
    const names = new Set([...Object.keys(reported), ...Object.keys(att.staff)]);
    return [...names]
      .map(n => {
        const rep = reported[n]?.gmv || 0;
        const file = att.staff[n]?.net || 0;
        return { staff: n, rep, repOrders: reported[n]?.orders || 0, rows: reported[n]?.rows || 0, file, fileOrders: att.staff[n]?.orders || 0, diff: rep - file };
      })
      .sort((a, b) => b.file - a.file || b.rep - a.rep);
  }, [reported, att]);
  const flag = (rep: number, file: number) => {
    if (!rep && !file) return { t: '—', c: 'text-slate-400' };
    if (!rep) return { t: T('NV chưa báo doanh thu', '员工未报销售额'), c: 'text-amber-700' };
    if (!file) return { t: T('File không có đơn', '文件中无订单'), c: 'text-rose-700' };
    const d = (rep - file) / file;
    if (Math.abs(d) <= 0.1) return { t: T('Khớp', '一致'), c: 'text-emerald-700' };
    return d > 0 ? { t: T(`NV báo cao hơn ${(d * 100).toFixed(0)}%`, `员工多报 ${(d * 100).toFixed(0)}%`), c: 'text-rose-700' } : { t: T(`NV báo thấp hơn ${(-d * 100).toFixed(0)}%`, `员工少报 ${(-d * 100).toFixed(0)}%`), c: 'text-amber-700' };
  };
  const kocDetail = (staff: string) => {
    const a = att.staff[staff]?.byKoc || {};
    const r = reported[staff]?.byKoc || {};
    return [...new Set([...Object.keys(a), ...Object.keys(r)])]
      .map(h => ({ h, creator: a[h]?.creator || r[h]?.creator || h, rep: r[h]?.gmv || 0, file: a[h]?.net || 0, orders: a[h]?.orders || 0, products: [...(r[h]?.products || [])] }))
      .sort((x, y) => y.file - x.file || y.rep - x.rep);
  };

  const storeName = (id: string) => stores.find(s => s.id === id)?.name || id;
  const productName = (pid?: string) => products.find(p => p.id === pid)?.name || '';
  const staffRows = Object.values(att.staff).sort((a, b) => b.net - a.net);
  const staffTotal = staffRows.reduce((a, r) => a + r.net, 0);
  const noBdRows = Object.values(att.noBd).sort((a, b) => b.net - a.net);
  const pct = (v: number) => (att.totalNet > 0 ? `${((v / att.totalNet) * 100).toFixed(1)}%` : '—');
  const monthName = (m: string) => (lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `Tháng ${m.slice(5, 7)}/${m.slice(0, 4)}`);

  const exportAll = () =>
    exportToExcel(
      [
        ...staffRows.map(r => ({
          [T('Loại', '类型')]: T('Nhân viên BD', 'BD员工'),
          [T('Tên', '名称')]: r.staff,
          [T('Doanh thu thực', '实际销售额')]: r.net,
          [T('Số đơn', '订单数')]: r.orders,
          [T('Số KOC', '达人数')]: r.kocs.size,
          [T('Ghi chú', '备注')]: '',
        })),
        ...att.unclear.map(u => ({
          [T('Loại', '类型')]: T('Chưa xác định', '未确定'),
          [T('Tên', '名称')]: `@${u.creator}`,
          [T('Doanh thu thực', '实际销售额')]: u.net,
          [T('Số đơn', '订单数')]: u.orders,
          [T('Số KOC', '达人数')]: 1,
          [T('Ghi chú', '备注')]: `${storeName(u.storeId)} · ${productName(u.productId) || skuTitles[u.sku] || u.sku} · ${u.candidates.join(', ')}`,
        })),
        ...att.notInvited.map(u => ({
          [T('Loại', '类型')]: T('Sản phẩm BD không mời', 'BD未邀约商品'),
          [T('Tên', '名称')]: `@${u.creator}`,
          [T('Doanh thu thực', '实际销售额')]: u.net,
          [T('Số đơn', '订单数')]: u.orders,
          [T('Số KOC', '达人数')]: 1,
          [T('Ghi chú', '备注')]: `${storeName(u.storeId)} · ${productName(u.productId) || skuTitles[u.sku] || u.sku} · ${u.staff.join(', ')}`,
        })),
        ...noBdRows.map(r => ({
          [T('Loại', '类型')]: T('KOC chưa ai nhận', '无人负责的达人'),
          [T('Tên', '名称')]: `@${r.creator}`,
          [T('Doanh thu thực', '实际销售额')]: r.net,
          [T('Số đơn', '订单数')]: r.orders,
          [T('Số KOC', '达人数')]: 1,
          [T('Ghi chú', '备注')]: [...r.stores].map(storeName).join(', '),
        })),
      ],
      `doi-soat-doanh-thu-koc-${month}.xlsx`
    );

  const card = 'bg-white border border-slate-200 rounded-lg p-5';
  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen space-y-6 text-slate-800">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">Team BD</p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">{T('Đối soát doanh thu KOC', '达人销售额对账')}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {T(
              'Chia doanh thu theo từng đơn trong file đơn hàng: đơn của KOC nào, sản phẩm nào thì tính cho nhân viên BD đã nhập đúng KOC + sản phẩm đó. Tính theo thực nhận (trừ hủy, hoàn).',
              '按订单文件逐单分配：哪个达人、哪个商品的订单，计入录入该达人+商品的BD员工。按实收计算（扣除取消、退款）。'
            )}
            {busy && <span className="ml-2 text-[#1d6ae5]">{T('Đang tổng hợp file đơn hàng (chỉ lần đầu)…', '正在汇总订单文件（仅首次）…')}</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select value={month} onChange={e => setMonth(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white font-medium">
            {monthOptions.map(m => (
              <option key={m} value={m}>
                {monthName(m)}
              </option>
            ))}
          </select>
          <select value={storeFilter} onChange={e => setStoreFilter(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
            <option value="all">{T('Tất cả cửa hàng', '全部店铺')}</option>
            {stores.map(s => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button onClick={exportAll} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            {T('Xuất Excel', '导出Excel')}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải…', '加载中…')}</p>
      ) : !att.hasDetail ? (
        <div className={card}>
          <p className="text-sm text-slate-600">
            {busy
              ? T('Đang tổng hợp file đơn hàng của tháng này, vui lòng chờ…', '正在汇总本月订单文件，请稍候…')
              : T(`${monthName(month)} chưa có file đơn hàng. Tải file ở mục Tổng kết tháng.`, `${monthName(month)}尚无订单文件，请在月度汇总中上传。`)}
          </p>
        </div>
      ) : (
        <>
          {/* Setup checks */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className={card}>
              <p className="text-sm font-semibold text-slate-900">{T('1. Ghép mã SKU với Danh mục sản phẩm', '1. SKU 与商品目录匹配')}</p>
              <p className="text-sm text-slate-600 mt-1">
                {T(
                  `Đã ghép ${skuRows.filter(r => skuMap[r.sku]).length}/${skuRows.length} mã SKU, chiếm ${skuNet > 0 ? ((mappedNet / skuNet) * 100).toFixed(0) : 0}% doanh thu KOC. Cần ghép để biết đơn thuộc sản phẩm nào.`,
                  `已匹配 ${skuRows.filter(r => skuMap[r.sku]).length}/${skuRows.length} 个SKU，占达人销售额 ${skuNet > 0 ? ((mappedNet / skuNet) * 100).toFixed(0) : 0}%。需匹配才能知道订单属于哪个商品。`
                )}
              </p>
              <div className="h-2 rounded-full bg-slate-100 mt-2 overflow-hidden">
                <div className="h-full bg-[#1d6ae5]" style={{ width: `${skuNet > 0 ? (mappedNet / skuNet) * 100 : 0}%` }} />
              </div>
              <button onClick={openSku} className="mt-3 rounded-md px-3 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
                {T('Ghép mã SKU', '匹配SKU')}
              </button>
            </div>
            <div className={card}>
              <p className="text-sm font-semibold text-slate-900">{T('2. Tài khoản TikTok của shop', '2. 店铺自有TikTok账号')}</p>
              <p className="text-sm text-slate-600 mt-1">
                {T(
                  `Đơn từ tài khoản shop tự live / tự đăng video không tính cho KOC. Đã khai báo ${Object.values(accounts).reduce((a, l) => a + (l?.length || 0), 0)} tài khoản; doanh thu tài khoản shop tháng này ${sm(att.own)} ₫.`,
                  `店铺自播/自发视频的订单不计入达人。已登记 ${Object.values(accounts).reduce((a, l) => a + (l?.length || 0), 0)} 个账号；本月店铺账号销售额 ${sm(att.own)} ₫。`
                )}
              </p>
              <button onClick={() => setShowAcc(true)} className="mt-3 rounded-md px-3 py-2 text-sm border border-[#1d6ae5] text-[#1d6ae5] bg-white hover:bg-blue-50">
                {T('Khai báo tài khoản shop', '登记店铺账号')}
              </button>
            </div>
          </div>

          {/* Totals */}
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {[
              { label: T('Doanh thu đơn có tài khoản bán hộ', '有达人账号的订单销售额'), value: att.totalNet, sub: T('thực nhận', '实收'), big: true },
              { label: T('Đã chia cho nhân viên BD', '已分配给BD员工'), value: staffTotal, sub: pct(staffTotal), tone: 'text-emerald-700' },
              { label: T('KOC bán sản phẩm BD không mời', 'BD未邀约的商品'), value: att.notInvitedNet, sub: pct(att.notInvitedNet), tone: att.notInvitedNet > 0 ? 'text-slate-700' : '' },
              { label: T('Chưa xác định (nhiều NV, không khớp SP)', '未确定（多人负责，商品不匹配）'), value: att.unclearNet, sub: pct(att.unclearNet), tone: att.unclearNet > 0 ? 'text-amber-700' : '' },
              { label: T('KOC chưa ai nhập', '无人录入的达人'), value: att.noBdNet, sub: pct(att.noBdNet), tone: 'text-rose-700' },
              { label: T('Tài khoản của shop', '店铺自有账号'), value: att.own, sub: pct(att.own) },
            ].map(t => (
              <div key={t.label} className={`rounded-lg p-4 ${t.big ? 'bg-[#1d6ae5] text-white' : 'bg-white border border-slate-200'}`}>
                <p className={`text-[11px] ${t.big ? 'text-white/80' : 'text-slate-500'}`}>{t.label}</p>
                <p className={`text-xl font-semibold tabular-nums mt-1 ${t.big ? '' : t.tone || 'text-slate-900'}`}>{sm(t.value)} ₫</p>
                <p className={`text-[11px] mt-0.5 ${t.big ? 'text-white/80' : 'text-slate-400'}`}>{t.sub}</p>
              </div>
            ))}
          </div>

          {/* Data used */}
          <p className="text-xs text-slate-500">
            {T(
              `Dữ liệu đang dùng: file đơn hàng ${att.sources.orderStores.length} cửa hàng (${att.sources.orderStores.map(storeName).join(', ') || '—'})` +
                (att.sources.affiliateStores.length ? `, file affiliate ${att.sources.affiliateStores.length} cửa hàng chưa có file đơn hàng (${att.sources.affiliateStores.map(storeName).join(', ')})` : '') +
                `; báo cáo KOC Team BD tháng này: ${Object.values(reported).reduce((a, r) => a + r.rows, 0)} dòng.`,
              `使用数据：${att.sources.orderStores.length} 个店铺的订单文件` +
                (att.sources.affiliateStores.length ? `，${att.sources.affiliateStores.length} 个无订单文件店铺的达人文件` : '') +
                `；本月BD达人报告 ${Object.values(reported).reduce((a, r) => a + r.rows, 0)} 行。`
            )}
          </p>

          {/* Reconciliation: what staff reported vs the store files */}
          <div className={card}>
            <h3 className="text-[15px] font-semibold text-slate-900 mb-1">{T('Đối chiếu: nhân viên báo cáo và file cửa hàng', '对照：员工报告与店铺文件')}</h3>
            <p className="text-xs text-slate-500 mb-3">
              {T(
                'Cột "Nhân viên báo cáo" là doanh thu các bạn tự nhập ở Team BD (ngày báo cáo trong tháng). Cột "Theo file" là doanh thu thực từ file đơn hàng / affiliate chia cho bạn đó. Lệch trong ±10% tính là khớp. Bấm vào tên để xem từng KOC.',
                '“员工报告”为BD团队中自行填写的销售额（报告日期在本月）。“按文件”为订单/达人文件中分配给该员工的实际销售额。±10%以内视为一致。点击姓名查看每位达人。'
              )}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3">{T('Nhân viên', '员工')}</th>
                    <th className="py-2 px-3 text-right">{T('Nhân viên báo cáo', '员工报告')}</th>
                    <th className="py-2 px-3 text-right">{T('Theo file', '按文件')}</th>
                    <th className="py-2 px-3 text-right">{T('Chênh lệch', '差额')}</th>
                    <th className="py-2 pl-3">{T('Kết quả', '结果')}</th>
                  </tr>
                </thead>
                <tbody>
                  {recon.map(r => {
                    const f = flag(r.rep, r.file);
                    return (
                      <React.Fragment key={r.staff}>
                        <tr onClick={() => setOpenStaff(o => (o === r.staff ? null : r.staff))} className="border-b border-slate-100 cursor-pointer hover:bg-slate-50">
                          <td className="py-2.5 pr-3 font-medium text-slate-900">
                            <span className="text-slate-400 mr-1">{openStaff === r.staff ? '▾' : '▸'}</span>
                            {r.staff}
                            <span className="text-[11px] text-slate-400 ml-2">{r.rows} {T('dòng báo cáo', '行报告')}</span>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {formatCurrency(r.rep)}
                            <p className="text-[11px] text-slate-400">{r.repOrders.toLocaleString('vi-VN')} {T('đơn', '单')}</p>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap font-semibold">
                            {formatCurrency(r.file)}
                            <p className="text-[11px] text-slate-400 font-normal">{r.fileOrders.toLocaleString('vi-VN')} {T('đơn', '单')}</p>
                          </td>
                          <td className={`py-2.5 px-3 text-right whitespace-nowrap ${r.diff > 0 ? 'text-rose-700' : r.diff < 0 ? 'text-amber-700' : ''}`}>
                            {r.diff > 0 ? '+' : ''}
                            {formatCurrency(r.diff)}
                          </td>
                          <td className={`py-2.5 pl-3 text-sm font-medium ${f.c}`}>{f.t}</td>
                        </tr>
                        {openStaff === r.staff && (
                          <tr>
                            <td colSpan={5} className="bg-slate-50 px-3 py-2">
                              <table className="w-full text-xs tabular-nums">
                                <thead>
                                  <tr className="text-left text-slate-500">
                                    <th className="py-1 pr-2">KOC</th>
                                    <th className="py-1 px-2">{T('Sản phẩm nhân viên nhập', '员工录入的商品')}</th>
                                    <th className="py-1 px-2 text-right">{T('NV báo cáo', '员工报告')}</th>
                                    <th className="py-1 px-2 text-right">{T('Theo file', '按文件')}</th>
                                    <th className="py-1 pl-2">{T('Kết quả', '结果')}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {kocDetail(r.staff)
                                    .slice(0, 100)
                                    .map(k => {
                                      const kf = flag(k.rep, k.file);
                                      return (
                                        <tr key={k.h} className="border-t border-slate-200">
                                          <td className="py-1.5 pr-2 font-medium">@{k.creator}</td>
                                          <td className="py-1.5 px-2 text-slate-600">{k.products.join(', ') || '—'}</td>
                                          <td className="py-1.5 px-2 text-right">{k.rep ? formatCurrency(k.rep) : '—'}</td>
                                          <td className="py-1.5 px-2 text-right">{k.file ? formatCurrency(k.file) : '—'}</td>
                                          <td className={`py-1.5 pl-2 ${kf.c}`}>{kf.t}</td>
                                        </tr>
                                      );
                                    })}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* By staff */}
          <div className={card}>
            <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Doanh thu theo nhân viên BD', 'BD员工销售额')}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3">#</th>
                    <th className="py-2 pr-3">{T('Nhân viên', '员工')}</th>
                    <th className="py-2 px-3 text-right">{T('Doanh thu thực', '实际销售额')}</th>
                    <th className="py-2 px-3 w-48">{T('Tỷ trọng', '占比')}</th>
                    <th className="py-2 px-3 text-right">{T('Số đơn', '订单数')}</th>
                    <th className="py-2 px-3 text-right">{T('KOC có đơn', '出单达人')}</th>
                    <th className="py-2 pl-3 text-right">{T('Khớp theo sản phẩm', '按商品匹配')}</th>
                  </tr>
                </thead>
                <tbody>
                  {staffRows.map((r, i) => (
                    <tr key={r.staff} className="border-b border-slate-100 last:border-0">
                      <td className="py-2.5 pr-3 text-slate-400">{i + 1}</td>
                      <td className="py-2.5 pr-3 font-medium text-slate-900">{r.staff}</td>
                      <td className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">{formatCurrency(r.net)}</td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                            <div className="h-full rounded-full bg-[#f59e0b]" style={{ width: `${staffTotal > 0 ? (r.net / staffTotal) * 100 : 0}%` }} />
                          </div>
                          <span className="text-xs w-12 text-right">{staffTotal > 0 ? ((r.net / staffTotal) * 100).toFixed(1) : 0}%</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right">{r.orders.toLocaleString('vi-VN')}</td>
                      <td className="py-2.5 px-3 text-right">{r.kocs.size}</td>
                      <td className="py-2.5 pl-3 text-right text-slate-500">{r.net > 0 ? `${(((r.matchedByProduct + r.matchedByName) / r.net) * 100).toFixed(0)}%` : '—'}</td>
                    </tr>
                  ))}
                  {staffRows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">{T('Chưa có doanh thu nào khớp với KOC do BD nhập.', '暂无与BD录入达人匹配的销售额。')}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-500 mt-3">
              {T(
                '"Khớp theo sản phẩm": doanh thu chia theo đúng KOC + đúng sản phẩm bạn đó mời (combo tính theo sản phẩm trong combo; combo nhiều loại mà 2 bạn mời 2 loại thì chia đôi). Sản phẩm KOC bán mà không bạn nào mời thì không tính cho ai (bảng "KOC bán sản phẩm BD không mời"). Phần còn lại là đơn chưa ghép được SKU với danh mục, tạm tính cho bạn duy nhất phụ trách KOC đó.',
                '“按商品匹配”：达人与商品均匹配的部分。其余为该达人只有一位员工负责，全部计入该员工。'
              )}
            </p>
          </div>

          {/* Sold products nobody invited */}
          <div className={card}>
            <h3 className="text-[15px] font-semibold text-slate-900 mb-1">
              {T('KOC bán sản phẩm BD không mời', 'BD未邀约的商品')} <span className="text-xs text-slate-500">{att.notInvited.length}</span>
            </h3>
            <p className="text-xs text-slate-500 mb-3">
              {T(
                'KOC đã được nhân viên mời cho sản phẩm khác, nhưng đơn này là sản phẩm không ai mời. Doanh thu này không tính cho nhân viên nào. Nếu bạn nào có mời sản phẩm này, bổ sung sản phẩm cho KOC ở Team BD là doanh thu tự chia lại.',
                '该达人由员工邀约了其他商品，此订单商品无人邀约，不计入任何员工。如有员工邀约此商品，请在BD团队补充后自动重新分配。'
              )}
            </p>
            <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3">KOC</th>
                    <th className="py-2 px-3">{T('Sản phẩm trong đơn', '订单商品')}</th>
                    <th className="py-2 px-3">{T('Cửa hàng', '店铺')}</th>
                    <th className="py-2 px-3 text-right">{T('Doanh thu', '销售额')}</th>
                    <th className="py-2 pl-3">{T('Nhân viên đã mời KOC (sản phẩm khác)', '邀约该达人的员工（其他商品）')}</th>
                  </tr>
                </thead>
                <tbody>
                  {att.notInvited.slice(0, 200).map(u => (
                    <tr key={`${u.creator}|${u.sku}|${u.storeId}`} className="border-b border-slate-100 last:border-0 align-top">
                      <td className="py-2 pr-3 font-medium">@{u.creator}</td>
                      <td className="py-2 px-3">
                        {productName(u.productId)}
                        <p className="text-[11px] text-slate-400 line-clamp-1">{skuTitles[u.sku] || u.sku}</p>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">{storeName(u.storeId)}</td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">{formatCurrency(u.net)}</td>
                      <td className="py-2 pl-3 text-xs text-slate-600">{u.staff.join(', ')}</td>
                    </tr>
                  ))}
                  {att.notInvited.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-500">{T('Không có.', '无。')}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Not decided */}
          <div className={card}>
            <h3 className="text-[15px] font-semibold text-slate-900 mb-1">
              {T('Chưa xác định', '未确定')} <span className="text-xs text-slate-500">{att.unclear.length}</span>
            </h3>
            <p className="text-xs text-slate-500 mb-3">
              {T(
                'KOC có nhiều nhân viên nhập nhưng sản phẩm trong đơn không khớp sản phẩm của ai (hoặc mã SKU chưa ghép). Ghép mã SKU, hoặc nhân viên bổ sung sản phẩm cho KOC ở Team BD, thì doanh thu sẽ tự chia lại.',
                '该达人有多位员工录入，但订单商品与任何人的商品都不匹配（或SKU未匹配）。匹配SKU或在BD团队补充商品后会自动重新分配。'
              )}
            </p>
            <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3">KOC</th>
                    <th className="py-2 px-3">{T('Sản phẩm trong đơn', '订单商品')}</th>
                    <th className="py-2 px-3">{T('Cửa hàng', '店铺')}</th>
                    <th className="py-2 px-3 text-right">{T('Doanh thu', '销售额')}</th>
                    <th className="py-2 pl-3">{T('Nhân viên đang nhập KOC này', '录入该达人的员工')}</th>
                  </tr>
                </thead>
                <tbody>
                  {att.unclear.slice(0, 200).map(u => (
                    <tr key={`${u.creator}|${u.sku}|${u.storeId}`} className="border-b border-slate-100 last:border-0 align-top">
                      <td className="py-2 pr-3 font-medium">@{u.creator}</td>
                      <td className="py-2 px-3">
                        {productName(u.productId) || <span className="text-amber-700">{T('Chưa ghép SKU', 'SKU未匹配')}</span>}
                        <p className="text-[11px] text-slate-400 line-clamp-1">{skuTitles[u.sku] || u.sku}</p>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">{storeName(u.storeId)}</td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">{formatCurrency(u.net)}</td>
                      <td className="py-2 pl-3 text-xs text-slate-600">{u.candidates.join(', ')}</td>
                    </tr>
                  ))}
                  {att.unclear.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-500">{T('Không có đơn nào chưa xác định.', '没有未确定的订单。')}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* KOC nobody entered */}
          <div className={card}>
            <h3 className="text-[15px] font-semibold text-slate-900 mb-1">
              {T('KOC có doanh thu nhưng chưa nhân viên nào nhập', '有销售额但无员工录入的达人')} <span className="text-xs text-slate-500">{noBdRows.length}</span>
            </h3>
            <p className="text-xs text-slate-500 mb-3">{T('Top 50 theo doanh thu.', '按销售额前50。')}</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <tbody>
                  {noBdRows.slice(0, 50).map(r => (
                    <tr key={r.creator} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-medium">@{r.creator}</td>
                      <td className="py-2 px-3 text-xs text-slate-500">{[...r.stores].map(storeName).join(', ')}</td>
                      <td className="py-2 px-3 text-right">{r.orders.toLocaleString('vi-VN')} {T('đơn', '单')}</td>
                      <td className="py-2 pl-3 text-right font-medium whitespace-nowrap">{formatCurrency(r.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* SKU linking dialog */}
      {showSku && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center overflow-y-auto p-3 md:p-8" onClick={() => setShowSku(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-4xl my-4" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-lg font-semibold text-slate-900">{T('Ghép mã SKU của shop với Danh mục sản phẩm', 'SKU 与商品目录匹配')}</h3>
              <p className="text-xs text-slate-500 mt-1">
                {T(
                  'App đã tự gợi ý theo tên. Kiểm tra từng dòng, chọn lại nếu sai, rồi bấm Lưu. Chỉ cần làm một lần; mã mới sẽ xuất hiện ở đây khi có.',
                  '已按名称自动建议。请逐行检查，如有误请重新选择后保存。只需做一次，新SKU出现时会显示在这里。'
                )}
              </p>
            </div>
            <div className="max-h-[65vh] overflow-y-auto px-5 py-2">
              <table className="w-full text-sm">
                <tbody>
                  {skuRows.map(r => (
                    <tr key={r.sku} className={`border-b border-slate-100 ${!draftMap[r.sku] ? 'bg-amber-50/50' : ''}`}>
                      <td className="py-2 pr-3">
                        <p className="text-slate-800 line-clamp-2">{r.title || r.sku}</p>
                        <p className="text-[11px] text-slate-400">
                          SKU {r.sku} · {sm(r.net)} ₫
                        </p>
                      </td>
                      <td className="py-2 pl-3 w-[45%]">
                        <select
                          value={draftMap[r.sku] || ''}
                          onChange={e => setDraftMap(d => ({ ...d, [r.sku]: e.target.value }))}
                          className="w-full border border-slate-300 rounded-md px-2 py-1.5 text-sm bg-white"
                        >
                          <option value="">{T('— Chưa ghép —', '— 未匹配 —')}</option>
                          {products.map(p => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end gap-2 px-5 py-4 border-t border-slate-100">
              <button onClick={() => setShowSku(false)} className="border border-slate-300 rounded-md px-4 py-2 text-sm">{T('Hủy', '取消')}</button>
              <button onClick={saveSku} disabled={saving} className="rounded-md px-4 py-2 text-sm bg-[#1d6ae5] text-white disabled:bg-slate-300">
                {saving ? T('Đang lưu…', '保存中…') : T('Lưu', '保存')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shop accounts dialog */}
      {showAcc && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center overflow-y-auto p-3 md:p-8" onClick={() => setShowAcc(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl my-4" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-lg font-semibold text-slate-900">{T('Tài khoản TikTok của shop', '店铺自有TikTok账号')}</h3>
              <p className="text-xs text-slate-500 mt-1">
                {T('Nhập tên tài khoản (không cần @) mà shop dùng để tự live / tự đăng video. Bấm gợi ý để thêm nhanh.', '输入店铺自播/自发视频所用账号（无需@），可点击建议快速添加。')}
              </p>
            </div>
            <div className="max-h-[65vh] overflow-y-auto px-5 py-3 space-y-4">
              {stores.map(s => (
                <div key={s.id} className="border-b border-slate-100 pb-3">
                  <p className="text-sm font-medium text-slate-900">{s.name}</p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    {(accounts[s.id] || []).map(a => (
                      <span key={a} className="inline-flex items-center gap-1 rounded-full bg-blue-50 text-[#1d6ae5] px-2.5 py-1 text-xs">
                        @{a}
                        <button onClick={() => setAcc(s.id, (accounts[s.id] || []).filter(x => x !== a))} className="text-base leading-none">×</button>
                      </span>
                    ))}
                    {accSuggest(s.id).map(a => (
                      <button key={a} onClick={() => setAcc(s.id, [...(accounts[s.id] || []), a])} className="rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-xs text-slate-500 hover:border-[#1d6ae5] hover:text-[#1d6ae5]">
                        + @{a} <span className="text-[10px]">{T('(gợi ý)', '（建议）')}</span>
                      </button>
                    ))}
                    <input
                      value={newAcc[s.id] || ''}
                      onChange={e => setNewAcc(x => ({ ...x, [s.id]: e.target.value }))}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && (newAcc[s.id] || '').trim()) {
                          setAcc(s.id, [...(accounts[s.id] || []), newAcc[s.id]]);
                          setNewAcc(x => ({ ...x, [s.id]: '' }));
                        }
                      }}
                      placeholder={T('Thêm tài khoản, Enter', '添加账号，回车')}
                      className="border border-slate-300 rounded-md px-2 py-1 text-xs w-44"
                    />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end px-5 py-4 border-t border-slate-100">
              <button onClick={() => setShowAcc(false)} className="rounded-md px-4 py-2 text-sm bg-[#1d6ae5] text-white">{T('Xong', '完成')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
