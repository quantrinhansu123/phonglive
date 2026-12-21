import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createProduct, deleteProduct, fetchProducts, updateProduct } from '../services/dataService';
import { Product } from '../types';
import { exportToExcel, importFromExcel } from '../utils/excelUtils';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { isAdmin } from '../utils/permissionUtils';

const emptyForm: Omit<Product, 'id'> = { name: '', sku: '', costPrice: 0, salePrice: 0, active: true };

const toNumber = (v: unknown) => {
  if (typeof v === 'number') return v;
  const n = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

export const Products: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const canEdit = isAdmin();

  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<Omit<Product, 'id'>>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setProducts(await fetchProducts());
    } catch (e: any) {
      setError(e?.message || 'Error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(p => p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q));
  }, [products, search]);

  const openNew = () => {
    setForm(emptyForm);
    setEditingId(null);
    setShowForm(true);
  };
  const openEdit = (p: Product) => {
    setForm({ name: p.name, sku: p.sku || '', costPrice: p.costPrice || 0, salePrice: p.salePrice || 0, active: p.active !== false });
    setEditingId(p.id || null);
    setShowForm(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    try {
      const data = { ...form, name: form.name.trim(), sku: (form.sku || '').trim() };
      if (editingId) await updateProduct(editingId, data);
      else await createProduct(data);
      setShowForm(false);
      await load();
    } catch (err: any) {
      alert(err?.message || T('Lưu không thành công', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (p: Product) => {
    if (!p.id) return;
    if (!confirm(T(`Xóa sản phẩm "${p.name}"?`, `确定删除商品“${p.name}”？`))) return;
    try {
      await deleteProduct(p.id);
      await load();
    } catch (err: any) {
      alert(err?.message || T('Xóa không thành công', '删除失败'));
    }
  };

  // Excel columns (same names for import and export)
  const COLS = { name: 'Tên sản phẩm', sku: 'Mã SP', cost: 'Giá vốn', sale: 'Giá bán' };

  const exportExcel = () => {
    const rows = (products.length ? products : [{ name: '', sku: '', costPrice: 0, salePrice: 0 } as Product]).map(p => ({
      [COLS.name]: p.name,
      [COLS.sku]: p.sku || '',
      [COLS.cost]: p.costPrice || 0,
      [COLS.sale]: p.salePrice || 0,
    }));
    exportToExcel(rows, 'danh-muc-san-pham-gia-von.xlsx');
  };

  // Import: update by SKU (or by exact name when there is no SKU), otherwise add new.
  const importExcel = async (file: File) => {
    try {
      const rows = await importFromExcel(file);
      let added = 0;
      let updated = 0;
      for (const row of rows) {
        const name = String(row[COLS.name] ?? row['Tên SP'] ?? row['name'] ?? '').trim();
        if (!name) continue;
        const sku = String(row[COLS.sku] ?? row['SKU'] ?? row['sku'] ?? '').trim();
        const costPrice = toNumber(row[COLS.cost] ?? row['costPrice']);
        const salePrice = toNumber(row[COLS.sale] ?? row['salePrice']);
        const existing = products.find(p =>
          sku ? (p.sku || '').toLowerCase() === sku.toLowerCase() : p.name.toLowerCase() === name.toLowerCase()
        );
        if (existing?.id) {
          await updateProduct(existing.id, { name, sku, costPrice, salePrice });
          updated++;
        } else {
          await createProduct({ name, sku, costPrice, salePrice, active: true });
          added++;
        }
      }
      alert(T(`Đã thêm ${added} và cập nhật ${updated} sản phẩm.`, `已新增 ${added} 个，更新 ${updated} 个商品。`));
      await load();
    } catch (err: any) {
      alert(T('Không đọc được file Excel', '无法读取Excel文件'));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const margin = (p: { costPrice: number; salePrice?: number }) =>
    p.salePrice && p.salePrice > 0 ? ((p.salePrice - p.costPrice) / p.salePrice) * 100 : null;

  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen space-y-6 text-slate-800">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">
            {T('Danh mục', '目录')}
          </p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">
            {T('Sản phẩm & Giá vốn', '商品与成本')}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {T(
              'Giá vốn ở đây được dùng để tính lãi cho từng phiên live và lãi lỗ tháng.',
              '此处的成本价用于计算每场直播利润和月度盈亏。'
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={T('Tìm tên hoặc mã SP', '搜索名称或编码')}
            className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white w-56"
          />
          <button onClick={exportExcel} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            {T('Xuất Excel', '导出Excel')}
          </button>
          {canEdit && (
            <>
              <button
                onClick={() => fileRef.current?.click()}
                className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50"
              >
                {T('Nhập từ Excel', '从Excel导入')}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={e => e.target.files?.[0] && importExcel(e.target.files[0])}
              />
              <button onClick={openNew} className="rounded-md px-4 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
                + {T('Thêm sản phẩm', '新增商品')}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-6">
        {loading ? (
          <p className="text-sm text-slate-500">{T('Đang tải...', '加载中...')}</p>
        ) : error ? (
          <p className="text-sm text-rose-700">{error}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 uppercase tracking-[0.08em] border-b border-slate-200">
                  <th className="py-2 pr-2">{T('Tên sản phẩm', '商品名称')}</th>
                  <th className="py-2 px-2">{T('Mã SP', '编码')}</th>
                  <th className="py-2 px-2 text-right">{T('Giá vốn', '成本价')}</th>
                  <th className="py-2 px-2 text-right">{T('Giá bán', '售价')}</th>
                  <th className="py-2 px-2 text-right">{T('Biên lãi gộp', '毛利率')}</th>
                  {canEdit && <th className="py-2 pl-2" />}
                </tr>
              </thead>
              <tbody>
                {filtered.map(p => {
                  const m = margin(p);
                  return (
                    <tr key={p.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70">
                      <td className="py-2.5 pr-2 font-medium text-slate-900">{p.name}</td>
                      <td className="py-2.5 px-2 text-slate-500">{p.sku || '—'}</td>
                      <td className="py-2.5 px-2 text-right font-medium">{formatCurrency(p.costPrice || 0)}</td>
                      <td className="py-2.5 px-2 text-right text-slate-600">
                        {p.salePrice ? formatCurrency(p.salePrice) : '—'}
                      </td>
                      <td className={`py-2.5 px-2 text-right ${m !== null && m < 0 ? 'text-rose-700' : 'text-slate-700'}`}>
                        {m === null ? '—' : `${m.toFixed(1)}%`}
                      </td>
                      {canEdit && (
                        <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                          <button onClick={() => openEdit(p)} className="text-[#1d6ae5] hover:underline mr-3">
                            {T('Sửa', '编辑')}
                          </button>
                          <button onClick={() => remove(p)} className="text-slate-400 hover:text-rose-700">
                            {T('Xóa', '删除')}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      {T(
                        'Chưa có sản phẩm. Bấm "Thêm sản phẩm" hoặc "Nhập từ Excel".',
                        '暂无商品。请点击“新增商品”或“从Excel导入”。'
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <form
            onSubmit={save}
            onClick={e => e.stopPropagation()}
            className="bg-white rounded-lg w-full max-w-md p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-lg font-semibold text-slate-900">
              {editingId ? T('Sửa sản phẩm', '编辑商品') : T('Thêm sản phẩm', '新增商品')}
            </h3>
            <label className="block">
              <span className="text-xs text-slate-500">{T('Tên sản phẩm', '商品名称')} *</span>
              <input
                required
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-500">{T('Mã SP', '编码')}</span>
              <input
                value={form.sku}
                onChange={e => setForm(f => ({ ...f, sku: e.target.value }))}
                className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs text-slate-500">{T('Giá vốn (₫)', '成本价 (₫)')} *</span>
                <input
                  required
                  type="number"
                  min="0"
                  value={form.costPrice}
                  onChange={e => setForm(f => ({ ...f, costPrice: toNumber(e.target.value) }))}
                  className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Giá bán (₫)', '售价 (₫)')}</span>
                <input
                  type="number"
                  min="0"
                  value={form.salePrice}
                  onChange={e => setForm(f => ({ ...f, salePrice: toNumber(e.target.value) }))}
                  className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
                {T('Hủy', '取消')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50"
              >
                {saving ? T('Đang lưu...', '保存中...') : T('Lưu', '保存')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
