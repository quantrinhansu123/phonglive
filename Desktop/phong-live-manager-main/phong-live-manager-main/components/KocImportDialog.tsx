import React, { useMemo, useState } from 'react';
import { createKolCollabsBulk } from '../services/dataService';
import { KolCollab, KolStatus, Store } from '../types';
import { pick, useLang } from '../utils/i18n';
import { downloadKocTemplate, KocParseResult, parseKocFile, plain } from '../utils/kocImport';

/*
 * Team BD: upload the KOC report sheet so old reports are added to the app.
 * Only adds new rows; nothing already in the app is changed or deleted.
 * Rows the same person already uploaded (same KOC ID, store, product and date) are skipped.
 */

const MAP_KEY = 'kocStoreMap';
const NONE = '__none';

const loadMap = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(MAP_KEY) || '{}') || {};
  } catch {
    return {};
  }
};
const saveMap = (m: Record<string, string>) => {
  try {
    localStorage.setItem(MAP_KEY, JSON.stringify(m));
  } catch {
    /* ignore */
  }
};

const localYmd = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface Props {
  reporter: string;
  admin: boolean;
  stores: Store[];
  allItems: KolCollab[];
  statusLabel: (k: KolStatus) => string;
  checkDuplicates: (all: KolCollab[]) => Map<string, { level: 'red' | 'green' }>;
  onClose: () => void;
  onDone: (added: number) => void;
}

export const KocImportDialog: React.FC<Props> = ({ reporter, admin, stores, allItems, statusLabel, checkDuplicates, onClose, onDone }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);

  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<KocParseResult | null>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [storeMap, setStoreMap] = useState<Record<string, string>>(loadMap);
  const [fallbackDate, setFallbackDate] = useState('');

  const onFile = async (f?: File | null) => {
    if (!f) return;
    setError('');
    setParsed(null);
    setReading(true);
    setFileName(f.name);
    try {
      const res = parseKocFile(await f.arrayBuffer());
      if (!res.rows.length) throw new Error(T('File không có dòng nào có KOC ID.', '文件中没有含达人ID的行。'));
      // Match the shop names in the file to the app's stores (saved choices first, then by name).
      const m = { ...storeMap };
      [...new Set(res.rows.map(r => plain(r.storeText)).filter(Boolean))].forEach(p => {
        if (m[p] && (m[p] === NONE || stores.some(s => s.id === m[p]))) return;
        const hit =
          stores.find(s => plain(s.name) === p) ||
          stores.find(s => plain(s.name).includes(p) || p.includes(plain(s.name)));
        m[p] = hit ? hit.id : '';
      });
      setStoreMap(m);
      setParsed(res);
    } catch (e: any) {
      setError(e?.message || T('Không đọc được file', '无法读取文件'));
    } finally {
      setReading(false);
    }
  };

  const shopNames = useMemo(() => {
    if (!parsed) return [] as { text: string; key: string; count: number }[];
    const c = new Map<string, { text: string; key: string; count: number }>();
    parsed.rows.forEach(r => {
      const key = plain(r.storeText);
      if (!key) return;
      const x = c.get(key) || { text: r.storeText, key, count: 0 };
      x.count += 1;
      c.set(key, x);
    });
    return [...c.values()].sort((a, b) => b.count - a.count);
  }, [parsed]);
  const unmapped = shopNames.filter(s => !storeMap[s.key]);

  // Build the records that would be added.
  const plan = useMemo(() => {
    if (!parsed) return null;
    // Already in the app: same person, KOC ID, store and product, on the same report date.
    // Rows without a date in the file are matched without the date, so uploading the same file again adds nothing.
    const existing = new Set<string>();
    allItems.forEach(i => {
      const base = [plain(i.staffName), plain(i.creatorId), i.storeId || '', plain(i.productName)].join('|');
      if (i.revenueOnly) {
        existing.add(`${base}|${i.reportDate}|rev|${i.collabType}`);
        return;
      }
      existing.add(`${base}|${i.reportDate || localYmd(i.createdAt)}`);
      if (i.importedFrom) existing.add(`${base}|`);
    });
    const seen = new Set<string>();
    const toAdd: KolCollab[] = [];
    let already = 0;
    let repeatInFile = 0;
    const nowIso = new Date().toISOString();
    const revenue: KolCollab[] = [];
    const revByKey = new Map<string, KolCollab>();
    let revAlready = 0;
    parsed.rows.forEach((r, idx) => {
      const staff = (admin && r.staffName) || reporter;
      const mapped = storeMap[plain(r.storeText)];
      const storeId = mapped && mapped !== NONE ? mapped : '';
      const base = [plain(staff), plain(r.creatorId), storeId, plain(r.productName)].join('|');
      // Weekly revenue columns: one revenue line per week and per kind (video / live), dated the last day of the week
      (r.weeks || []).forEach((w, wi) => {
        const rowType = r.collabType === 'live' ? 'live' : 'video';
        const parts: { type: 'video' | 'live'; gmv: number }[] = [];
        if (w.video > 0) parts.push({ type: 'video', gmv: w.video });
        if (w.live > 0) parts.push({ type: 'live', gmv: w.live });
        if (w.gmv > 0) parts.push({ type: rowType, gmv: w.gmv });
        if (!parts.length) parts.push({ type: rowType, gmv: 0 });
        const total = parts.reduce((s, x) => s + x.gmv, 0);
        let ordersLeft = w.orders;
        let cancelLeft = w.cancel;
        parts.forEach((x, pi) => {
          const last = pi === parts.length - 1;
          const share = total > 0 ? x.gmv / total : 1 / parts.length;
          const orders = last ? ordersLeft : Math.round(w.orders * share);
          const cancel = last ? cancelLeft : Math.round(w.cancel * share);
          ordersLeft -= orders;
          cancelLeft -= cancel;
          const k = `${base}|${w.to}|rev|${x.type}`;
          if (existing.has(k)) {
            revAlready += 1;
            return;
          }
          // Same KOC, shop, product and week on several lines of the file: add them up (the file's own totals do the same)
          const same = revByKey.get(k);
          if (same) {
            same.gmv = (same.gmv || 0) + x.gmv;
            same.orders = (same.orders || 0) + orders;
            same.cancelOrders = (same.cancelOrders || 0) + cancel;
            return;
          }
          const at = new Date(new Date(`${w.to}T18:00:00`).getTime() + (idx * 50 + wi * 2 + pi) * 1000).toISOString();
          const rec: KolCollab = {
            staffName: staff,
            creatorId: r.creatorId,
            creatorName: r.creatorName,
            creatorType: 'KOC',
            contactMethod: 'TikTok',
            contactInfo: '',
            storeId,
            productName: r.productName,
            status: 'has_orders',
            needsNegotiation: false,
            price: 0,
            commissionRate: 0,
            creatorRequests: '',
            collabType: x.type,
            contentLink: '',
            orders,
            gmv: x.gmv,
            hasAds: false,
            adCost: 0,
            cancelRefund: 0,
            cancelOrders: cancel,
            nextAction: '',
            nextActionDate: '',
            notes: [`Doanh thu tuần ${w.label || `${w.from.slice(8)}/${w.from.slice(5, 7)}–${w.to.slice(8)}/${w.to.slice(5, 7)}`}`, cancel ? `hủy ${cancel} đơn` : '', w.note].filter(Boolean).join(' · '),
            importedFrom: fileName,
            revenueOnly: true,
            weekFrom: w.from,
            reportDate: w.to,
            createdAt: at,
            updatedAt: at,
          };
          revByKey.set(k, rec);
          revenue.push(rec);
        });
      });

      const day = r.date || fallbackDate; // rows without a date take the date chosen below
      if (!day) return;
      const key = `${base}|${day}`;
      if (existing.has(key) || (!r.date && existing.has(`${base}|`))) {
        already += 1;
        return;
      }
      if (seen.has(key)) {
        repeatInFile += 1;
        return;
      }
      seen.add(key);
      // Keep the order of the file: each row one second after the previous one on its date.
      const at = new Date(new Date(`${day}T09:00:00`).getTime() + idx * 1000).toISOString();
      const rec: KolCollab = {
        staffName: staff,
        creatorId: r.creatorId,
        creatorName: r.creatorName,
        creatorType: 'KOC',
        contactMethod: 'TikTok',
        contactInfo: '',
        storeId,
        productName: r.productName,
        status: r.status,
        needsNegotiation: false,
        price: 0,
        commissionRate: 0,
        creatorRequests: '',
        collabType: r.collabType || 'video',
        contentLink: r.contentLink,
        orders: r.orders,
        gmv: r.gmv,
        hasAds: r.hasAds ?? false,
        adCost: r.adCost,
        cancelRefund: r.cancelRefund,
        nextAction: '',
        nextActionDate: '',
        notes: [r.notes, !storeId && r.storeText ? `Cửa hàng trong file: ${r.storeText}` : ''].filter(Boolean).join(' · '),
        importedFrom: fileName,
        reportDate: day,
        createdAt: at,
        updatedAt: at,
      };
      toAdd.push(rec);
    });
    // How many of the new rows the duplicate rule would mark red (not counted).
    const withIds = toAdd.map((x, i) => ({ ...x, id: `__new${i}` }));
    const dup = checkDuplicates([...allItems, ...withIds]);
    const red = withIds.filter(x => dup.get(x.id!)?.level === 'red').length;
    const byStatus = new Map<KolStatus, number>();
    toAdd.forEach(x => byStatus.set(x.status, (byStatus.get(x.status) || 0) + 1));
    const dates = toAdd.map(x => localYmd(x.createdAt)).sort();
    const staffSet = [...new Set(toAdd.map(x => x.staffName))];
    const undated = parsed.rows.filter(r => !r.date).length;
    revenue.forEach(x => {
      const parts = (x.notes || '').split(' · ').filter(t => !/^hủy \d+ đơn$/.test(t));
      if (x.cancelOrders) parts.splice(1, 0, `hủy ${x.cancelOrders} đơn`);
      x.notes = parts.join(' · ');
    });
    const revTotal = revenue.reduce((s, x) => s + (x.gmv || 0), 0);
    const revDays = revenue.map(x => x.reportDate || '').sort();
    const revByMonth: Record<string, number> = {};
    revenue.forEach(x => (revByMonth[(x.reportDate || '').slice(0, 7)] = (revByMonth[(x.reportDate || '').slice(0, 7)] || 0) + (x.gmv || 0)));
    return {
      toAdd: [...toAdd, ...revenue],
      newCollabs: toAdd.length,
      revenue: revenue.length,
      revTotal,
      revAlready,
      revFrom: revDays[0],
      revTo: revDays[revDays.length - 1],
      revByMonth,
      already,
      repeatInFile,
      red,
      byStatus,
      from: dates[0],
      to: dates[dates.length - 1],
      staffSet,
      undated,
    };
  }, [parsed, storeMap, allItems, reporter, admin, fileName, fallbackDate]);

  const save = async () => {
    if (!plan || !plan.toAdd.length) return;
    setSaving(true);
    setError('');
    try {
      saveMap(storeMap);
      const n = await createKolCollabsBulk(plan.toAdd);
      onDone(n);
    } catch (e: any) {
      setError(e?.message || T('Lưu không thành công', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const fmt = (d?: string) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—');

  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center overflow-y-auto p-3 md:p-8" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl my-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <h3 className="text-lg font-semibold text-slate-900">{T('Tải file báo cáo KOC', '上传达人报告文件')}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-2xl leading-none px-2" aria-label="close">×</button>
        </div>

        <div className="p-5 space-y-5 text-sm text-slate-700">
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-4 py-3 space-y-1">
            <p>
              {T('Báo cáo trong file sẽ ghi tên', '文件中的报告将记在')}{' '}
              <b className="text-slate-900">{reporter}</b>
              {admin ? T(' (nếu file có cột NHÂN VIÊN thì lấy tên ở cột đó).', '名下（如文件有“员工”列，则按该列记名）。') : T('.', '名下。')}
            </p>
            <p className="text-slate-500">
              {T(
                'Chỉ thêm dòng mới, không sửa hay xóa dữ liệu đang có. Dòng đã tải lên trước đó sẽ được bỏ qua.',
                '只新增数据，不会修改或删除已有数据。之前已上传的行会自动跳过。'
              )}
            </p>
            <button type="button" onClick={downloadKocTemplate} className="text-[#1d6ae5] font-medium hover:underline">
              {T('Tải file mẫu', '下载模板')}
            </button>
          </div>

          <label className="block">
            <span className="font-medium text-slate-800">{T('Chọn file Excel', '选择 Excel 文件')}</span>
            <input
              type="file"
              accept=".xlsx,.xls,.xlsm,.csv"
              onChange={e => onFile(e.target.files?.[0])}
              className="mt-1 block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-[#1d6ae5] file:text-white file:px-3 file:py-2 file:cursor-pointer"
            />
          </label>

          {reading && <p className="text-slate-500">{T('Đang đọc file...', '正在读取文件...')}</p>}
          {error && <p className="text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">{error}</p>}

          {parsed && plan && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="border border-slate-200 rounded-lg p-3">
                  <p className="text-[11px] text-slate-500">{T('Dòng đọc được', '读取行数')}</p>
                  <p className="text-xl font-semibold tabular-nums">{parsed.rows.length.toLocaleString('vi-VN')}</p>
                </div>
                <div className="border border-[#1d6ae5] rounded-lg p-3 bg-blue-50">
                  <p className="text-[11px] text-slate-500">{T('Sẽ thêm vào app', '将新增')}</p>
                  <p className="text-xl font-semibold tabular-nums text-[#1d6ae5]">{plan.toAdd.length.toLocaleString('vi-VN')}</p>
                </div>
                <div className="border border-slate-200 rounded-lg p-3">
                  <p className="text-[11px] text-slate-500">{T('Đã có, bỏ qua', '已存在，跳过')}</p>
                  <p className="text-xl font-semibold tabular-nums">{(plan.already + plan.repeatInFile).toLocaleString('vi-VN')}</p>
                </div>
                <div className="border border-rose-200 rounded-lg p-3 bg-rose-50">
                  <p className="text-[11px] text-slate-500">{T('Trùng đỏ, không tính', '红色重复，不计入')}</p>
                  <p className="text-xl font-semibold tabular-nums text-rose-700">{plan.red.toLocaleString('vi-VN')}</p>
                </div>
              </div>

              {parsed.weekBlocks > 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
                  <p className="font-medium text-slate-800">
                    {T(
                      `Doanh thu theo tuần: ${parsed.weekBlocks} tuần trong file, ${plan.revenue.toLocaleString('vi-VN')} dòng doanh thu mới · ${plan.revTotal.toLocaleString('vi-VN')} ₫`,
                      `按周销售额：文件中 ${parsed.weekBlocks} 周，新增 ${plan.revenue.toLocaleString('vi-VN')} 行销售额 · ${plan.revTotal.toLocaleString('vi-VN')} ₫`
                    )}
                    {plan.revAlready > 0 && <span className="text-slate-500 font-normal">{T(` · ${plan.revAlready} dòng đã có, bỏ qua`, ` · ${plan.revAlready} 行已存在，跳过`)}</span>}
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    {T(
                      'Mỗi tuần được tính vào ngày cuối tuần đó, tách doanh thu video và live. Dòng doanh thu chỉ cộng vào doanh thu, không tính thành KOC hợp tác mới và không bị tô đỏ trùng.',
                      '每周计入该周最后一天，视频与直播分开。销售额行只计入销售额，不算新合作，也不会标红重复。'
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {Object.entries(plan.revByMonth)
                      .sort()
                      .map(([m, v]) => (
                        <span key={m} className="rounded-full bg-white border border-emerald-200 px-3 py-0.5 text-xs tabular-nums">
                          {m.slice(5)}/{m.slice(0, 4)}: <b>{v.toLocaleString('vi-VN')} ₫</b>
                        </span>
                      ))}
                  </div>
                  {parsed.weekLabels.some(w => w.guessed) && (
                    <p className="text-xs text-amber-700 mt-2">
                      {T('Tuần không ghi ngày hoặc ghi sai, app tự xếp theo các tuần xung quanh: ', '未写日期或日期有误的周，按前后周推算：')}
                      {parsed.weekLabels
                        .filter(w => w.guessed)
                        .map(w => `${w.label ? `"${w.label}" → ` : ''}${fmt(w.from)}–${fmt(w.to)}`)
                        .join(', ')}
                    </p>
                  )}
                </div>
              )}

              <p className="text-slate-600">
                {T('Từ ngày', '日期')} <b>{fmt(plan.from)}</b> {T('đến', '至')} <b>{fmt(plan.to)}</b>
                {plan.staffSet.length > 0 && (
                  <>
                    {' · '}
                    {T('Nhân viên', '员工')}: <b>{plan.staffSet.join(', ')}</b>
                  </>
                )}
              </p>

              <div className="flex flex-wrap gap-2">
                {[...plan.byStatus.entries()]
                  .sort((a, b) => b[1] - a[1])
                  .map(([k, n]) => (
                    <span key={k} className="rounded-full bg-slate-100 px-3 py-1 text-xs">
                      {statusLabel(k)}: <b className="tabular-nums">{n}</b>
                    </span>
                  ))}
              </div>

              {plan.undated > 0 && (
                <div className={`rounded-lg border px-4 py-3 ${fallbackDate ? 'border-slate-200 bg-slate-50' : 'border-amber-300 bg-amber-50'}`}>
                  <p className="font-medium text-slate-800">
                    {T(`${plan.undated} dòng trong file không có ngày`, `文件中有 ${plan.undated} 行没有日期`)}
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    {T(
                      'Chọn ngày báo cáo cho các dòng này. Số liệu sẽ tính vào tháng của ngày đó. Nếu là báo cáo của nhiều tháng, hãy thêm cột NGÀY THÁNG vào file rồi tải lại.',
                      '请为这些行选择报告日期，数据将计入该日期所在月份。如包含多个月份的报告，请在文件中添加“日期”列后重新上传。'
                    )}
                  </p>
                  <input
                    type="date"
                    max={localYmd(new Date().toISOString())}
                    value={fallbackDate}
                    onChange={e => setFallbackDate(e.target.value)}
                    className="mt-2 border border-slate-300 rounded-md px-2 py-1.5 text-sm bg-white"
                  />
                </div>
              )}

              {/* Store matching */}
              <div>
                <p className="font-medium text-slate-800 mb-2">
                  {T('Cửa hàng trong file → cửa hàng trên app', '文件中的店铺 → 系统店铺')}
                </p>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {shopNames.map(s => (
                    <div key={s.key} className={`flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-2 ${!storeMap[s.key] ? 'bg-amber-50' : ''}`}>
                      <span className="flex-1">
                        {s.text} <span className="text-slate-400 text-xs">· {s.count} {T('dòng', '行')}</span>
                      </span>
                      <select
                        value={storeMap[s.key] || ''}
                        onChange={e => setStoreMap(m => ({ ...m, [s.key]: e.target.value }))}
                        className={`border rounded-md px-2 py-1.5 text-sm bg-white sm:w-64 ${!storeMap[s.key] ? 'border-amber-400' : 'border-slate-300'}`}
                      >
                        <option value="">{T('— Chọn cửa hàng —', '— 选择店铺 —')}</option>
                        {stores.map(st => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                        <option value={NONE}>{T('Không có trên app (để trống)', '系统中没有（留空）')}</option>
                      </select>
                    </div>
                  ))}
                </div>
                {unmapped.length > 0 && (
                  <p className="text-amber-700 text-xs mt-2">
                    {T(
                      `Còn ${unmapped.length} cửa hàng chưa chọn. Cửa hàng quyết định việc kiểm tra trùng, nên cần chọn đủ trước khi nhập.`,
                      `还有 ${unmapped.length} 个店铺未选择。店铺影响重复检查，请全部选择后再导入。`
                    )}
                  </p>
                )}
              </div>

              {(parsed.skippedNoId.length > 0 || parsed.unknownStatus.length > 0) && (
                <div className="text-xs text-slate-600 space-y-1 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                  {parsed.skippedNoId.length > 0 && (
                    <p>
                      {T('Bỏ qua dòng không có KOC ID', '跳过没有达人ID的行')}: {parsed.skippedNoId.slice(0, 15).join(', ')}
                      {parsed.skippedNoId.length > 15 ? ` … (${parsed.skippedNoId.length})` : ''}
                    </p>
                  )}
                  {parsed.unknownStatus.length > 0 && (
                    <p>
                      {T('Tiến độ chưa nhận ra, tạm ghi "Đã liên hệ"', '未识别的进度，暂记为“已联系”')}: {parsed.unknownStatus.join(', ')}
                    </p>
                  )}
                </div>
              )}

              {/* Preview */}
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="text-left px-3 py-2">{T('Ngày', '日期')}</th>
                      <th className="text-left px-3 py-2">KOC ID</th>
                      <th className="text-left px-3 py-2">{T('Sản phẩm', '商品')}</th>
                      <th className="text-left px-3 py-2">{T('Cửa hàng', '店铺')}</th>
                      <th className="text-left px-3 py-2">{T('Tiến độ', '进度')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {plan.toAdd.slice(0, 8).map((r, i) => (
                      <tr key={i}>
                        <td className="px-3 py-1.5 whitespace-nowrap">{fmt(localYmd(r.createdAt))}</td>
                        <td className="px-3 py-1.5">{r.creatorId}</td>
                        <td className="px-3 py-1.5">{r.productName}</td>
                        <td className="px-3 py-1.5">{stores.find(s => s.id === r.storeId)?.name || '—'}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">{statusLabel(r.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {plan.toAdd.length > 8 && (
                  <p className="px-3 py-2 text-xs text-slate-400">
                    {T(`… và ${plan.toAdd.length - 8} dòng khác`, `… 以及另外 ${plan.toAdd.length - 8} 行`)}
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-4 border-t border-slate-100">
          <button onClick={onClose} className="border border-slate-300 rounded-md px-4 py-2 text-sm bg-white hover:bg-slate-50">
            {T('Hủy', '取消')}
          </button>
          <button
            onClick={save}
            disabled={!plan || !plan.toAdd.length || unmapped.length > 0 || saving || (plan.undated > 0 && !fallbackDate)}
            className="rounded-md px-4 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4] disabled:bg-slate-300 disabled:cursor-not-allowed"
          >
            {saving
              ? T('Đang lưu...', '保存中...')
              : T(`Thêm ${plan?.toAdd.length || 0} dòng vào app`, `新增 ${plan?.toAdd.length || 0} 行`)}
          </button>
        </div>
      </div>
    </div>
  );
};
