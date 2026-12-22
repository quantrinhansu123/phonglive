import React, { useEffect, useMemo, useState } from 'react';
import {
  createWholesale,
  createWholesaleBulk,
  deleteWholesaleBulk,
  deleteWholesaleFiles,
  fetchPersonnel,
  fetchProducts,
  fetchWholesale,
  updateWholesale,
} from '../services/dataService';
import { Personnel, Product, WholesaleOrder, WholesaleOrderStatus, WholesalePayStatus } from '../types';
import { exportToExcel } from '../utils/excelUtils';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { getCurrentUserName } from '../utils/permissionUtils';
import { downloadWholesaleTemplate, parseWholesaleFile, plainText } from '../utils/wholesaleImport';
import { DocThumbs, DocUploader } from '../components/WholesaleDocs';
import { MultiSelectDropdown } from '../components/MultiSelectDropdown';

/* Báo cáo sỉ (批发报告): wholesale orders, one row per product line, same columns as the team's sheet. */

const num = (v: unknown) => Number(v) || 0;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDay = (s?: string) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—');

const ORDER_ST: { key: WholesaleOrderStatus; vi: string; zh: string; cls: string }[] = [
  { key: 'pending', vi: 'Chưa gửi hàng', zh: '未发货', cls: 'bg-slate-100 text-slate-700' },
  { key: 'shipped', vi: 'Đã gửi hàng', zh: '已发货', cls: 'bg-blue-50 text-[#1d6ae5]' },
  { key: 'delivered', vi: 'Khách đã nhận', zh: '已签收', cls: 'bg-emerald-50 text-emerald-700' },
  { key: 'cancelled', vi: 'Đã hủy', zh: '已取消', cls: 'bg-rose-50 text-rose-700' },
];
const PAY_ST: { key: WholesalePayStatus; vi: string; zh: string; cls: string }[] = [
  { key: 'paid', vi: 'Đã thanh toán đủ', zh: '已付清', cls: 'bg-emerald-100 text-emerald-700' },
  { key: 'deposit', vi: 'Đã cọc', zh: '已付定金', cls: 'bg-amber-100 text-amber-800' },
  { key: 'unpaid', vi: 'Chưa thanh toán', zh: '未付款', cls: 'bg-rose-100 text-rose-700' },
];
const PAY_METHODS = ['公户-TK CÔNG TY', '私户-TK CÁ NHÂN', '现金-TIỀN MẶT', 'COD'];

const emptyRow = (owner: string): WholesaleOrder => ({
  date: ymd(new Date()),
  customer: '',
  contact: '',
  owner,
  warehouse: '',
  productName: '',
  quantity: 0,
  price: 0,
  amount: 0,
  vatRate: 8,
  vat: 0,
  totalWithVat: 0,
  paymentMethod: PAY_METHODS[0],
  invoice: true,
  orderStatus: 'pending',
  payStatus: 'unpaid',
  deposit: 0,
  remaining: 0,
  orderLink: '',
  vatLink: '',
  invoiceLink: '',
  notes: '',
});

/** One product line in the order form. */
type Item = { id?: string; productId?: string; productName: string; quantity: number; price: number; unitCost?: number };
/** The form is one order: shared details + several product lines (saved as one row per product). */
type WsForm = WholesaleOrder & { items: Item[]; groupIds: string[] };

/** Order amount, VAT, total and amount still owed, from the product lines, VAT % and payment. */
const recalc = (f: WsForm): WsForm => {
  const amount = f.items.reduce((a, i) => a + Math.round(num(i.quantity) * num(i.price)), 0);
  const vat = Math.round((amount * num(f.vatRate)) / 100);
  const total = amount + vat;
  const remaining = f.payStatus === 'paid' ? 0 : f.payStatus === 'deposit' ? Math.max(0, total - num(f.deposit)) : total;
  return { ...f, amount, vat, totalWithVat: total, remaining };
};

export const Wholesale: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };
  const me = getCurrentUserName() || '';

  const [rows, setRows] = useState<WholesaleOrder[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [personnel, setPersonnel] = useState<Personnel[]>([]);
  const [loading, setLoading] = useState(true);
  const [month, setMonth] = useState(ymd(new Date()).slice(0, 7));
  const [owner, setOwner] = useState('all');
  const [pay, setPay] = useState<'all' | WholesalePayStatus>('all');
  const [q, setQ] = useState('');
  const [form, setForm] = useState<WsForm | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newFiles, setNewFiles] = useState<string[]>([]); // uploaded while the form is open (removed again if it is cancelled)
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState('');
  const [imp, setImp] = useState<{ file: string; rows: WholesaleOrder[]; skipped: number[]; dup: number } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [w, p, ps] = await Promise.all([fetchWholesale(), fetchProducts().catch(() => []), fetchPersonnel().catch(() => [])]);
      setRows(w);
      setProducts(p);
      setPersonnel(ps);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const monthOptions = useMemo(() => {
    const set = new Set<string>([ymd(new Date()).slice(0, 7), month]);
    rows.forEach(r => r.date && set.add(r.date.slice(0, 7)));
    return [...set].sort().reverse();
  }, [rows, month]);
  const owners = useMemo(() => [...new Set(rows.map(r => r.owner).filter(Boolean))].sort(), [rows]);

  const shown = useMemo(() => {
    const s = plainText(q);
    return rows
      .filter(r => month === 'all' || (r.date || '').slice(0, 7) === month)
      .filter(r => owner === 'all' || r.owner === owner)
      .filter(r => pay === 'all' || r.payStatus === pay)
      .filter(r => !s || [r.customer, r.productName, r.contact, r.warehouse].some(v => plainText(v).includes(s)))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [rows, month, owner, pay, q]);

  const live = shown.filter(r => r.orderStatus !== 'cancelled');
  const tot = useMemo(() => {
    const t = { amount: 0, vat: 0, total: 0, remaining: 0, qty: 0, cost: 0, costed: 0, customers: new Set<string>() };
    live.forEach(r => {
      t.amount += num(r.amount);
      t.vat += num(r.vat);
      t.total += num(r.totalWithVat);
      t.remaining += num(r.remaining);
      t.qty += num(r.quantity);
      t.customers.add(plainText(r.customer));
      const unit = num(r.unitCost) || num(products.find(p => p.id === r.productId)?.costPrice);
      if (unit > 0) {
        t.cost += unit * num(r.quantity);
        t.costed += num(r.amount);
      }
    });
    return t;
  }, [live, products]);

  const topBy = (key: (r: WholesaleOrder) => string) => {
    const m: Record<string, number> = {};
    live.forEach(r => (m[key(r) || '—'] = (m[key(r) || '—'] || 0) + num(r.amount)));
    return Object.entries(m)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
  };
  const topCustomers = topBy(r => r.customer.trim());
  const topProducts = topBy(r => r.productName.trim());

  /* ---- actions ---- */
  const openNew = () => {
    setForm({ ...emptyRow(me), items: [], groupIds: [] });
    setEditingId(null);
    setNewFiles([]);
  };
  const closeForm = () => {
    if (newFiles.length) deleteWholesaleFiles(newFiles).catch(() => {});
    setNewFiles([]);
    setForm(null);
  };
  const docIds = (r: WholesaleOrder) => [...(r.orderImgs || []), ...(r.transferImgs || []), ...(r.invoiceImgs || [])];
  const set = (patch: Partial<WsForm>) => setForm(f => (f ? recalc({ ...f, ...patch }) : f));
  const setItem = (i: number, patch: Partial<Item>) =>
    setForm(f => (f ? recalc({ ...f, items: f.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) }) : f));
  /** Products picked from the catalog: keep lines already filled in, add new ones at the catalog sale price. */
  const pickProducts = (ids: string[]) =>
    setForm(f => {
      if (!f) return f;
      const custom = f.items.filter(i => !i.productId);
      const kept = f.items.filter(i => i.productId && ids.includes(i.productId));
      const added = ids
        .filter(id => !kept.some(i => i.productId === id))
        .map(id => {
          const p = products.find(x => x.id === id);
          return { productId: id, productName: p?.name || '', quantity: 0, price: num(p?.salePrice), unitCost: num(p?.costPrice) } as Item;
        });
      return recalc({ ...f, items: [...kept, ...added, ...custom] });
    });
  const openEdit = (r: WholesaleOrder) => {
    const group = r.orderGroup ? rows.filter(x => x.orderGroup === r.orderGroup) : [r];
    const { id, createdAt, updatedAt, ...rest } = r;
    setForm(
      recalc({
        ...emptyRow(r.owner),
        ...rest,
        deposit: group.reduce((a, x) => a + num(x.deposit), 0),
        items: group.map(x => ({ id: x.id, productId: x.productId, productName: x.productName, quantity: num(x.quantity), price: num(x.price), unitCost: x.unitCost })),
        groupIds: group.map(x => x.id!).filter(Boolean),
      })
    );
    setEditingId(id || null);
    setNewFiles([]);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const items = form.items.filter(i => i.productName.trim() && num(i.quantity) > 0);
    if (!items.length) {
      alert(T('Chọn ít nhất 1 sản phẩm và nhập số lượng.', '请至少选择 1 个产品并填写数量。'));
      return;
    }
    setSaving(true);
    try {
      const { items: _i, groupIds, ...head } = form;
      const group = items.length > 1 ? form.orderGroup || `g${Date.now().toString(36)}` : form.orderGroup;
      const lineTotal = (i: Item) => {
        const amount = Math.round(num(i.quantity) * num(i.price));
        return amount + Math.round((amount * num(form.vatRate)) / 100);
      };
      const sumTotal = items.reduce((a, i) => a + lineTotal(i), 0);
      // One row per product; the deposit is shared out in proportion to each line's value.
      const lines: WholesaleOrder[] = items.map(i => {
        const amount = Math.round(num(i.quantity) * num(i.price));
        const vat = Math.round((amount * num(form.vatRate)) / 100);
        const total = amount + vat;
        const dep = form.payStatus === 'deposit' && sumTotal > 0 ? Math.round((num(form.deposit) * total) / sumTotal) : 0;
        const p = products.find(x => x.id === i.productId);
        return {
          ...head,
          id: i.id,
          orderGroup: group,
          productId: i.productId,
          productName: i.productName.trim(),
          quantity: num(i.quantity),
          price: num(i.price),
          amount,
          vat,
          totalWithVat: total,
          unitCost: p ? num(p.costPrice) : i.unitCost,
          deposit: dep,
          remaining: form.payStatus === 'paid' ? 0 : form.payStatus === 'deposit' ? Math.max(0, total - dep) : total,
        };
      });
      for (const l of lines) {
        const { id: lid, ...rest } = l;
        if (lid) await updateWholesale(lid, rest);
        else await createWholesale(rest);
      }
      // Lines removed from an order being edited
      const removed = groupIds.filter(id => !lines.some(l => l.id === id));
      if (removed.length) await deleteWholesaleBulk(removed);
      // Pictures no longer used by any row are deleted from storage.
      const before = rows.filter(r => groupIds.includes(r.id!)).flatMap(docIds);
      const after = new Set(docIds(form));
      const gone = [...before, ...newFiles].filter(id => !after.has(id));
      if (gone.length) deleteWholesaleFiles([...new Set(gone)]).catch(() => {});
      setNewFiles([]);
      setForm(null);
      await load();
    } catch (err: any) {
      alert(err?.message || T('Lưu không thành công', '保存失败'));
    } finally {
      setSaving(false);
    }
  };
  const removeRows = async (list: WholesaleOrder[]) => {
    const ids = list.map(r => r.id!).filter(Boolean);
    if (!ids.length) return;
    if (!confirm(T(`Xóa vĩnh viễn ${ids.length} dòng? App sẽ tải về 1 file Excel sao lưu trước khi xóa.`, `确定永久删除 ${ids.length} 行？删除前会先下载 Excel 备份。`))) return;
    exportRows(list, `sao-luu-bao-cao-si-${ids.length}-dong.xlsx`);
    await deleteWholesaleBulk(ids);
    const still = new Set(rows.filter(r => !ids.includes(r.id!)).flatMap(docIds));
    deleteWholesaleFiles(list.flatMap(docIds).filter(id => !still.has(id))).catch(() => {});
    setSelected(new Set());
    setMsg(T(`Đã xóa ${ids.length} dòng. File sao lưu đã tải về máy.`, `已删除 ${ids.length} 行，备份已下载。`));
    await load();
  };

  const exportRows = (list: WholesaleOrder[], file: string) =>
    exportToExcel(
      list.map(r => ({
        '日期 NGÀY THÁNG': fmtDay(r.date),
        '客户 KHÁCH HÀNG': r.customer,
        '联系方式 PHƯƠNG THỨC LIÊN HỆ': r.contact || '',
        '负责人 NGƯỜI PHỤ TRÁCH': r.owner,
        'KHO GỬI HÀNG 发货仓库': r.warehouse || '',
        '产品 SẢN PHẨM': r.productName,
        '数量 SỐ LƯỢNG': num(r.quantity),
        '价格 GIÁ': num(r.price),
        '订单总金额 TỔNG GIÁ TRỊ ĐƠN HÀNG': num(r.amount),
        VAT: num(r.vat),
        '含税金额 GIÁ TRỊ SAU VAT': num(r.totalWithVat),
        '付款方式 PHƯƠNG THỨC THANH TOÁN': r.paymentMethod || '',
        '开票 XUẤT HÓA ĐƠN': r.invoice ? '开票- XUẤT HĐ' : '',
        '订单状态 TRẠNG THÁI ĐƠN HÀNG': ORDER_ST.find(x => x.key === r.orderStatus)?.vi || '',
        '付款状态 TRẠNG THÁI THANH TOÁN': PAY_ST.find(x => x.key === r.payStatus)?.vi || '',
        '押金额 SỐ TIỀN CỌC': num(r.deposit),
        '剩余欠款 KHOẢN CẦN THANH TOÁN': num(r.remaining),
        '订单 ĐƠN ĐẶT HÀNG': r.orderImgs?.length ? `${r.orderImgs.length} ảnh` : r.orderLink || '',
        vat: r.vatLink || '',
        '转账 ẢNH CHUYỂN KHOẢN': r.transferImgs?.length ? `${r.transferImgs.length} ảnh` : '',
        '发票': r.invoiceImgs?.length ? `${r.invoiceImgs.length} ảnh` : r.invoiceLink || '',
        '备注 GHI CHÚ': r.notes || '',
      })),
      file
    );

  const onFile = async (f?: File | null) => {
    if (!f) return;
    try {
      const res = parseWholesaleFile(await f.arrayBuffer(), products, f.name);
      const key = (r: WholesaleOrder) => [r.date, plainText(r.customer), plainText(r.productName), num(r.quantity), num(r.amount)].join('|');
      const have = new Set(rows.map(key));
      const fresh = res.rows.filter(r => !have.has(key(r)));
      setImp({ file: f.name, rows: fresh, skipped: res.skipped, dup: res.rows.length - fresh.length });
    } catch (e: any) {
      alert(e?.message || T('Không đọc được file', '无法读取文件'));
    }
  };
  const saveImport = async () => {
    if (!imp || !imp.rows.length) return;
    setSaving(true);
    try {
      const n = await createWholesaleBulk(imp.rows);
      setImp(null);
      setMsg(T(`Đã thêm ${n} dòng từ file.`, `已从文件新增 ${n} 行。`));
      const months = imp.rows.map(r => r.date.slice(0, 7)).sort();
      if (months.length && !months.includes(month)) setMonth(months[months.length - 1]);
      await load();
    } catch (e: any) {
      alert(e?.message || T('Lưu không thành công', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm bg-white';
  const card = 'bg-white border border-slate-200 rounded-lg p-5';
  const allShown = shown.length > 0 && shown.every(r => r.id && selected.has(r.id));
  const monthName = (m: string) => (m === 'all' ? T('Tất cả thời gian', '全部时间') : lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `Tháng ${m.slice(5, 7)}/${m.slice(0, 4)}`);
  const ownerOptions = [...new Set([...personnel.map(p => p.fullName).filter(Boolean), ...owners, me].filter(Boolean))].sort();

  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen space-y-6 text-slate-800">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">{T('Bán sỉ', '批发')}</p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">{T('Báo cáo sỉ', '批发报告')}</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => exportRows(shown, `bao-cao-si-${month}.xlsx`)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            {T('Xuất Excel', '导出Excel')}
          </button>
          <label className="border border-[#1d6ae5] text-[#1d6ae5] rounded-md px-3 py-2 text-sm bg-white hover:bg-blue-50 cursor-pointer">
            {T('Tải file lên', '上传文件')}
            <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <button onClick={downloadWholesaleTemplate} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            {T('File mẫu', '模板')}
          </button>
          <button onClick={openNew} className="rounded-md px-4 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
            + {T('Thêm đơn sỉ', '新增批发订单')}
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <select value={month} onChange={e => setMonth(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white font-medium">
          {monthOptions.map(m => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
          <option value="all">{T('Tất cả thời gian', '全部时间')}</option>
        </select>
        <select value={owner} onChange={e => setOwner(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
          <option value="all">{T('Tất cả người phụ trách', '所有负责人')}</option>
          {owners.map(o => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <select value={pay} onChange={e => setPay(e.target.value as any)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
          <option value="all">{T('Mọi trạng thái thanh toán', '所有付款状态')}</option>
          {PAY_ST.map(p => (
            <option key={p.key} value={p.key}>
              {T(p.vi, p.zh)}
            </option>
          ))}
        </select>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={T('Tìm khách hàng, sản phẩm…', '搜索客户、产品…')} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white w-60" />
      </div>

      {msg && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span>{msg}</span>
          <button onClick={() => setMsg('')} className="text-lg leading-none px-1">×</button>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải…', '加载中…')}</p>
      ) : (
        <>
          {/* Totals */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              { label: T('Doanh thu sỉ (trước VAT)', '批发销售额（不含税）'), value: `${sm(tot.amount)} ₫`, sub: T(`${live.length} dòng · ${tot.customers.size} khách`, `${live.length} 行 · ${tot.customers.size} 位客户`), big: true },
              { label: 'VAT', value: `${sm(tot.vat)} ₫`, sub: '' },
              { label: T('Giá trị sau VAT', '含税金额'), value: `${sm(tot.total)} ₫`, sub: '' },
              { label: T('Số lượng hàng', '数量'), value: tot.qty.toLocaleString('vi-VN'), sub: '' },
              {
                label: T('Lãi gộp (theo giá vốn)', '毛利（按成本价）'),
                value: tot.costed > 0 ? `${sm(tot.costed - tot.cost)} ₫` : '—',
                sub: tot.costed > 0 ? T(`trên ${sm(tot.costed)} ₫ có giá vốn`, `基于 ${sm(tot.costed)} ₫ 有成本价`) : T('Chọn sản phẩm trong danh mục để tính', '选择目录中的产品以计算'),
              },
              { label: T('Công nợ còn phải thu', '应收欠款'), value: `${sm(tot.remaining)} ₫`, sub: T(`${live.filter(r => num(r.remaining) > 0).length} dòng chưa thu đủ`, `${live.filter(r => num(r.remaining) > 0).length} 行未收清`), tone: tot.remaining > 0 ? 'text-rose-700' : 'text-emerald-700' },
            ].map(t => (
              <div key={t.label} className={`rounded-lg p-4 ${(t as any).big ? 'bg-[#1d6ae5] text-white' : 'bg-white border border-slate-200'}`}>
                <p className={`text-[11px] ${(t as any).big ? 'text-white/80' : 'text-slate-500'}`}>{t.label}</p>
                <p className={`text-xl font-semibold tabular-nums mt-1 ${(t as any).big ? '' : (t as any).tone || 'text-slate-900'}`}>{t.value}</p>
                <p className={`text-[11px] mt-0.5 ${(t as any).big ? 'text-white/80' : 'text-slate-400'}`}>{t.sub}</p>
              </div>
            ))}
          </div>

          {/* Top customers / products */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[
              { title: T('Khách hàng mua nhiều nhất', '采购最多的客户'), list: topCustomers, color: '#1d6ae5' },
              { title: T('Sản phẩm bán sỉ nhiều nhất', '批发最多的产品'), list: topProducts, color: '#10b981' },
            ].map(b => (
              <div key={b.title} className={card}>
                <p className="text-sm font-semibold text-slate-900 mb-3">{b.title}</p>
                {b.list.length === 0 ? (
                  <p className="text-sm text-slate-400">{T('Chưa có số liệu', '暂无数据')}</p>
                ) : (
                  <ul className="space-y-2.5">
                    {b.list.map(([name, v]) => (
                      <li key={name}>
                        <div className="flex justify-between gap-2 text-sm">
                          <span className="truncate text-slate-700">{name}</span>
                          <span className="tabular-nums font-medium text-slate-900">
                            {sm(v)} ₫ <span className="text-slate-400 text-xs">{tot.amount > 0 ? `${((v / tot.amount) * 100).toFixed(1)}%` : ''}</span>
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 mt-1 overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${tot.amount > 0 ? (v / tot.amount) * 100 : 0}%`, background: b.color }} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>

          {/* Detail */}
          <div className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-[15px] font-semibold text-slate-900">
                {T('Chi tiết đơn sỉ', '批发订单明细')} <span className="text-xs text-slate-500">{shown.length}</span>
              </h3>
              {selected.size > 0 && (
                <div className="flex items-center gap-2 text-sm">
                  <span>{T(`Đã chọn ${selected.size} dòng`, `已选 ${selected.size} 行`)}</span>
                  <button onClick={() => setSelected(new Set())} className="border border-slate-300 rounded-md px-3 py-1.5 bg-white">{T('Bỏ chọn', '取消选择')}</button>
                  <button onClick={() => removeRows(rows.filter(r => r.id && selected.has(r.id)))} className="rounded-md px-3 py-1.5 bg-rose-600 text-white">
                    {T(`Xóa ${selected.size} dòng`, `删除 ${selected.size} 行`)}
                  </button>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-[0.05em] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-2 w-8">
                      <input
                        type="checkbox"
                        checked={allShown}
                        onChange={() =>
                          setSelected(s => {
                            const n = new Set(s);
                            shown.forEach(r => r.id && (allShown ? n.delete(r.id) : n.add(r.id)));
                            return n;
                          })
                        }
                        className="h-4 w-4 accent-[#1d6ae5]"
                      />
                    </th>
                    <th className="py-2 pr-3">{T('Ngày', '日期')}</th>
                    <th className="py-2 px-3">{T('Khách hàng', '客户')}</th>
                    <th className="py-2 px-3">{T('Phụ trách · Kho', '负责人 · 仓库')}</th>
                    <th className="py-2 px-3">{T('Sản phẩm', '产品')}</th>
                    <th className="py-2 px-3 text-right">{T('SL × Giá', '数量 × 单价')}</th>
                    <th className="py-2 px-3 text-right">{T('Thành tiền', '金额')}</th>
                    <th className="py-2 px-3 text-right">VAT</th>
                    <th className="py-2 px-3 text-right">{T('Sau VAT', '含税')}</th>
                    <th className="py-2 px-3">{T('Thanh toán', '付款')}</th>
                    <th className="py-2 px-3">{T('Đơn hàng', '订单')}</th>
                    <th className="py-2 px-3 text-right">{T('Còn phải thu', '欠款')}</th>
                    <th className="py-2 px-3">{T('Chứng từ', '单据')}</th>
                    <th className="py-2 pl-3" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map(r => {
                    const os = ORDER_ST.find(x => x.key === r.orderStatus);
                    const ps = PAY_ST.find(x => x.key === r.payStatus);
                    return (
                      <tr key={r.id} className={`border-b border-slate-100 last:border-0 align-top ${r.orderStatus === 'cancelled' ? 'opacity-50' : ''}`}>
                        <td className="py-3 pr-2">
                          <input
                            type="checkbox"
                            checked={!!r.id && selected.has(r.id)}
                            onChange={() =>
                              setSelected(s => {
                                const n = new Set(s);
                                r.id && (n.has(r.id) ? n.delete(r.id) : n.add(r.id));
                                return n;
                              })
                            }
                            className="h-4 w-4 accent-[#1d6ae5]"
                          />
                        </td>
                        <td className="py-3 pr-3 whitespace-nowrap text-slate-500">{fmtDay(r.date)}</td>
                        <td className="py-3 px-3">
                          <p className="font-medium text-slate-900">{r.customer}</p>
                          {r.contact && <p className="text-[11px] text-slate-500">{r.contact}</p>}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <p>{r.owner || '—'}</p>
                          <p className="text-[11px] text-slate-500">{r.warehouse || ''}</p>
                        </td>
                        <td className="py-3 px-3 min-w-[140px]">{r.productName}</td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          {num(r.quantity).toLocaleString('vi-VN')} × {num(r.price).toLocaleString('vi-VN')}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap font-medium text-slate-900">{formatCurrency(num(r.amount))}</td>
                        <td className="py-3 px-3 text-right whitespace-nowrap text-slate-600">{num(r.vat) ? num(r.vat).toLocaleString('vi-VN') : '—'}</td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">{num(r.totalWithVat) ? num(r.totalWithVat).toLocaleString('vi-VN') : '—'}</td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {ps && <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${ps.cls}`}>{T(ps.vi, ps.zh)}</span>}
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {r.paymentMethod || ''}
                            {r.invoice ? ` · ${T('Xuất HĐ', '开票')}` : ''}
                          </p>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {os && <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${os.cls}`}>{T(os.vi, os.zh)}</span>}
                        </td>
                        <td className={`py-3 px-3 text-right whitespace-nowrap ${num(r.remaining) > 0 ? 'text-rose-700 font-medium' : 'text-slate-400'}`}>
                          {num(r.remaining) > 0 ? num(r.remaining).toLocaleString('vi-VN') : '0'}
                          {num(r.deposit) > 0 && <p className="text-[11px] text-slate-500">{T('Cọc', '定金')} {num(r.deposit).toLocaleString('vi-VN')}</p>}
                        </td>
                        <td className="py-3 px-3 text-xs">
                          {docIds(r).length > 0 && <DocThumbs ids={docIds(r)} />}
                          {[
                            [r.orderLink, T('Đơn', '订单')],
                            [r.vatLink, 'VAT'],
                            [r.invoiceLink, T('HĐ', '发票')],
                          ]
                            .filter(([l]) => l)
                            .map(([l, n]) => (
                              <a key={n} href={l} target="_blank" rel="noopener noreferrer" className="text-[#1d6ae5] hover:underline mr-2">
                                {n}
                              </a>
                            ))}
                        </td>
                        <td className="py-3 pl-3 text-right whitespace-nowrap">
                          <button
                            onClick={() => openEdit(r)}
                            className="text-[#1d6ae5] hover:underline mr-3"
                          >
                            {T('Sửa', '编辑')}
                          </button>
                          <button onClick={() => removeRows([r])} className="text-slate-400 hover:text-rose-700">
                            {T('Xóa', '删除')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={14} className="py-8 text-center text-slate-500">
                        {T('Chưa có đơn sỉ trong kỳ này.', '本期暂无批发订单。')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Import preview */}
      {imp && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" onClick={() => setImp(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 space-y-4 text-sm" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-slate-900">{T('Tải file báo cáo sỉ', '上传批发报告')}</h3>
            <p className="text-slate-600">{imp.file}</p>
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg border border-[#1d6ae5] bg-blue-50 p-3">
                <p className="text-[11px] text-slate-500">{T('Sẽ thêm', '将新增')}</p>
                <p className="text-xl font-semibold text-[#1d6ae5]">{imp.rows.length}</p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">{T('Đã có, bỏ qua', '已存在')}</p>
                <p className="text-xl font-semibold">{imp.dup}</p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="text-[11px] text-slate-500">{T('Doanh thu', '销售额')}</p>
                <p className="text-xl font-semibold">{sm(imp.rows.reduce((a, r) => a + num(r.amount), 0))}</p>
              </div>
            </div>
            {imp.rows.length > 0 && (
              <p className="text-slate-600">
                {T('Từ', '从')} {fmtDay(imp.rows.map(r => r.date).sort()[0])} {T('đến', '至')} {fmtDay(imp.rows.map(r => r.date).sort().pop())} ·{' '}
                {T('sau VAT', '含税')} {sm(imp.rows.reduce((a, r) => a + num(r.totalWithVat), 0))} ₫ · {T('còn phải thu', '欠款')} {sm(imp.rows.reduce((a, r) => a + num(r.remaining), 0))} ₫
              </p>
            )}
            <p className="text-xs text-slate-500">
              {T(
                'Ngày hoặc khách hàng để trống thì lấy theo dòng phía trên. Ảnh dán trong ô Excel không đọc được; sau khi nhập, bấm Sửa ở từng đơn để tải hoặc dán ảnh chứng từ.',
                '日期或客户为空时取上一行。Excel单元格中的图片无法读取，导入后请在“编辑”中上传或粘贴单据图片。'
              )}
              {imp.skipped.length > 0 && ` ${T('Bỏ qua dòng', '跳过行')}: ${imp.skipped.join(', ')}.`}
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setImp(null)} className="border border-slate-300 rounded-md px-4 py-2">{T('Hủy', '取消')}</button>
              <button disabled={!imp.rows.length || saving} onClick={saveImport} className="rounded-md px-4 py-2 bg-[#1d6ae5] text-white disabled:bg-slate-300">
                {saving ? T('Đang lưu…', '保存中…') : T(`Thêm ${imp.rows.length} dòng`, `新增 ${imp.rows.length} 行`)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Form */}
      {form && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center overflow-y-auto p-3 md:p-8" onClick={closeForm}>
          <form onSubmit={save} className="bg-white rounded-xl shadow-xl w-full max-w-3xl my-4 p-6 space-y-5" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-slate-900">{editingId ? T('Sửa đơn sỉ', '编辑批发订单') : T('Thêm đơn sỉ', '新增批发订单')}</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <label className="block">
                <span className="text-xs text-slate-500">{T('Ngày', '日期')} *</span>
                <input type="date" required value={form.date} onChange={e => set({ date: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Khách hàng', '客户')} *</span>
                <input required list="ws-customers" value={form.customer} onChange={e => set({ customer: e.target.value })} className={inputCls} />
                <datalist id="ws-customers">
                  {[...new Set(rows.map(r => r.customer.trim()))].map(c => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Phương thức liên hệ', '联系方式')}</span>
                <input value={form.contact || ''} onChange={e => set({ contact: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Người phụ trách', '负责人')} *</span>
                <input required list="ws-owners" value={form.owner} onChange={e => set({ owner: e.target.value })} className={inputCls} />
                <datalist id="ws-owners">
                  {ownerOptions.map(o => (
                    <option key={o} value={o} />
                  ))}
                </datalist>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Kho gửi hàng', '发货仓库')}</span>
                <input list="ws-wh" value={form.warehouse || ''} onChange={e => set({ warehouse: e.target.value })} className={inputCls} />
                <datalist id="ws-wh">
                  {[...new Set(rows.map(r => r.warehouse || '').filter(Boolean))].map(w => (
                    <option key={w} value={w} />
                  ))}
                </datalist>
              </label>
            </div>

            {/* Products: several per order, picked from the product catalog */}
            <div className="border-t border-slate-100 pt-4 space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <MultiSelectDropdown
                  label="Chọn sản phẩm (选择产品)"
                  options={products.filter(p => p.active !== false).map(p => ({ value: p.id!, label: p.name }))}
                  selected={form.items.filter(i => i.productId).map(i => i.productId!)}
                  onChange={pickProducts}
                  emptyText={T('— Chọn sản phẩm —', '— 选择产品 —')}
                  wide
                />
                <button
                  type="button"
                  onClick={() => set({ items: [...form.items, { productName: '', quantity: 0, price: 0 }] })}
                  className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50"
                >
                  + {T('Sản phẩm ngoài danh mục', '目录外产品')}
                </button>
              </div>
              {form.items.length === 0 ? (
                <p className="text-sm text-slate-400">{T('Chưa chọn sản phẩm. Danh sách lấy từ mục Sản phẩm & Giá vốn.', '尚未选择产品，列表来自“商品与成本”。')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[11px] uppercase text-slate-500">
                        <th className="py-1 pr-2">{T('Sản phẩm', '产品')}</th>
                        <th className="py-1 px-2 w-24">{T('Số lượng', '数量')}</th>
                        <th className="py-1 px-2 w-32">{T('Giá (₫)', '单价 (₫)')}</th>
                        <th className="py-1 px-2 text-right">{T('Thành tiền', '金额')}</th>
                        <th className="w-6" />
                      </tr>
                    </thead>
                    <tbody>
                      {form.items.map((it, k) => (
                        <tr key={k} className="border-t border-slate-100">
                          <td className="py-1.5 pr-2">
                            {it.productId ? (
                              <span className="text-slate-800">{it.productName}</span>
                            ) : (
                              <input
                                value={it.productName}
                                onChange={e => setItem(k, { productName: e.target.value })}
                                placeholder={T('Tên sản phẩm', '产品名称')}
                                className="w-full border border-slate-300 rounded-md px-2 py-1.5 text-sm"
                              />
                            )}
                          </td>
                          <td className="py-1.5 px-2">
                            <input type="number" min="0" value={it.quantity} onChange={e => setItem(k, { quantity: num(e.target.value) })} className="w-full border border-slate-300 rounded-md px-2 py-1.5 text-sm" />
                          </td>
                          <td className="py-1.5 px-2">
                            <input type="number" min="0" value={it.price} onChange={e => setItem(k, { price: num(e.target.value) })} className="w-full border border-slate-300 rounded-md px-2 py-1.5 text-sm" />
                          </td>
                          <td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{Math.round(num(it.quantity) * num(it.price)).toLocaleString('vi-VN')}</td>
                          <td className="py-1.5 text-right">
                            <button type="button" onClick={() => set({ items: form.items.filter((_, x) => x !== k) })} className="text-slate-400 hover:text-rose-600 text-lg leading-none">
                              ×
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 border-t border-slate-100 pt-4">
              <label className="block">
                <span className="text-xs text-slate-500">VAT %</span>
                <input type="number" min="0" step="0.5" value={form.vatRate ?? 0} onChange={e => set({ vatRate: num(e.target.value) })} className={inputCls} />
              </label>
              <div className="rounded-md bg-slate-50 px-3 py-2 text-sm">
                <p className="text-[11px] text-slate-500">{T('Thành tiền · VAT · Sau VAT', '金额 · 税 · 含税')}</p>
                <p className="tabular-nums font-medium">{num(form.amount).toLocaleString('vi-VN')}</p>
                <p className="tabular-nums text-xs text-slate-600">
                  + {num(form.vat).toLocaleString('vi-VN')} = <b>{num(form.totalWithVat).toLocaleString('vi-VN')}</b>
                </p>
              </div>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Phương thức thanh toán', '付款方式')}</span>
                <input list="ws-pm" value={form.paymentMethod || ''} onChange={e => set({ paymentMethod: e.target.value })} className={inputCls} />
                <datalist id="ws-pm">
                  {PAY_METHODS.map(p => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </label>
              <label className="flex items-center gap-2 text-sm md:pt-6">
                <input type="checkbox" checked={!!form.invoice} onChange={e => set({ invoice: e.target.checked })} className="h-4 w-4 accent-[#1d6ae5]" />
                {T('Xuất hóa đơn', '开票')}
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Trạng thái đơn hàng', '订单状态')}</span>
                <select value={form.orderStatus} onChange={e => set({ orderStatus: e.target.value as WholesaleOrderStatus })} className={inputCls}>
                  {ORDER_ST.map(o => (
                    <option key={o.key} value={o.key}>
                      {T(o.vi, o.zh)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Trạng thái thanh toán', '付款状态')}</span>
                <select value={form.payStatus} onChange={e => set({ payStatus: e.target.value as WholesalePayStatus })} className={inputCls}>
                  {PAY_ST.map(o => (
                    <option key={o.key} value={o.key}>
                      {T(o.vi, o.zh)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Số tiền cọc (₫)', '定金 (₫)')}</span>
                <input type="number" min="0" disabled={form.payStatus !== 'deposit'} value={form.deposit || 0} onChange={e => set({ deposit: num(e.target.value) })} className={`${inputCls} disabled:bg-slate-50`} />
              </label>
              <div className="rounded-md bg-slate-50 px-3 py-2 text-sm md:col-span-1">
                <p className="text-[11px] text-slate-500">{T('Còn phải thu', '欠款')}</p>
                <p className={`tabular-nums font-semibold ${num(form.remaining) > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{num(form.remaining).toLocaleString('vi-VN')} ₫</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-100 pt-4">
              {(
                [
                  ['orderImgs', T('Ảnh đơn đặt hàng (订单)', '订单图片')],
                  ['transferImgs', T('Ảnh chuyển khoản (转账)', '转账截图')],
                  ['invoiceImgs', T('Ảnh hóa đơn (发票)', '发票图片')],
                ] as const
              ).map(([k, label]) => (
                <DocUploader
                  key={k}
                  label={label}
                  ids={(form as any)[k] || []}
                  onChange={ids => setForm(f => (f ? { ...f, [k]: ids } : f))}
                  onAdded={id => setNewFiles(x => [...x, id])}
                />
              ))}
              <label className="block md:col-span-3">
                <span className="text-xs text-slate-500">{T('Ghi chú', '备注')}</span>
                <textarea rows={2} value={form.notes || ''} onChange={e => set({ notes: e.target.value })} className={inputCls} />
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={closeForm} className="border border-slate-300 rounded-md px-4 py-2 text-sm">
                {T('Hủy', '取消')}
              </button>
              <button type="submit" disabled={saving} className="rounded-md px-5 py-2 text-sm bg-[#1d6ae5] text-white disabled:bg-slate-300">
                {saving ? T('Đang lưu…', '保存中…') : T('Lưu', '保存')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
