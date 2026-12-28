import React, { useMemo, useState } from 'react';
import { fetchSettlements, saveFixedCosts, saveSettlement, saveSkuMap, saveSkuPack } from '../services/dataService';
import { exportToExcel } from '../utils/excelUtils';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { isAdmin } from '../utils/permissionUtils';
import { FixedItem, useProfitLoss, ymNow } from '../utils/profitLoss';
import { mergeSettlement, parseSettlementText, periodFromSettlementText, Settlement, SETTLEMENT_FIELDS, SettlementKey, SettlementPart, settlementParts, settlementTotals } from '../utils/settlement';

/*
 * Lãi lỗ tháng (toàn công ty):
 *   Doanh thu thực = file đơn hàng (sau hủy/hoàn) + báo cáo live của cửa hàng chưa có file + bán sỉ (trước VAT)
 *   − Giá vốn      = số lượng bán theo SKU (file đơn hàng) × giá vốn danh mục; live: sản phẩm nhân viên nhập; sỉ: giá vốn lúc nhập
 *   − Chi phí bán hàng = quảng cáo (file TikTok Ads, không có file thì số nhân viên nhập) + hoa hồng affiliate + phí sàn + booking KOC
 *   − Nhân công (lương tháng ở Nhân sự) − Chi phí cố định (nhập theo tháng)
 */

const newId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;


export const ProfitLoss: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };

  const [month, setMonth] = useState(ymNow());
  const [saving, setSaving] = useState(false);
  const [showSku, setShowSku] = useState(false);
  const [showSalary, setShowSalary] = useState(false);
  const [stDlg, setStDlg] = useState<{ storeId: string; data: Settlement; paste: string; from: string; to: string; editKey?: string; editMonth?: string } | null>(null);
  const {
    pl,
    loading,
    busy,
    stores,
    products,
    skuMap,
    setSkuMap,
    setSkuPack,
    skuTitles,
    settlements,
    setSettlements,
    fixed,
    setFixed,
    feePct,
    setFeePct,
    fixedSaved,
    setFixedSaved,
    fixedFromPrev,
    setFixedFromPrev,
    storeName,
    costOf,
    skuSeller,
  } = useProfitLoss(month);
  const num = (v: unknown) => Number(v) || 0;

  const pctOf = (v: number) => (pl.revenue > 0 ? `${((v / pl.revenue) * 100).toFixed(1)}%` : '–');

  /* ---------------- actions ---------------- */
  const saveFixed = async () => {
    setSaving(true);
    try {
      const items: Record<string, { name: string; amount: number }> = {};
      fixed.filter(f => f.name.trim() || f.amount).forEach(f => (items[f.id] = { name: f.name.trim(), amount: num(f.amount) }));
      await saveFixedCosts(month, { items, feePct: num(feePct) });
      setFixedSaved(true);
      setFixedFromPrev(false);
    } catch (e: any) {
      alert(e?.message || 'Lỗi');
    } finally {
      setSaving(false);
    }
  };
  const setItem = (id: string, patch: Partial<FixedItem>) => {
    setFixed(list => list.map(f => (f.id === id ? { ...f, ...patch } : f)));
    setFixedSaved(false);
  };
  const monthRange = (m: string) => {
    const [y, mo] = m.split('-').map(Number);
    return { from: `${m}-01`, to: `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}` };
  };
  const newSt = (storeId: string) => setStDlg({ storeId, data: {}, paste: '', ...monthRange(month) });
  /** Saves one settlement period (day / week / month). Periods of the store in that month overlapping it are replaced. */
  const saveSt = async () => {
    if (!stDlg?.storeId || !stDlg.from || !stDlg.to || stDlg.from > stDlg.to) return;
    setSaving(true);
    try {
      const data: SettlementPart = { from: stDlg.from, to: stDlg.to };
      SETTLEMENT_FIELDS.forEach(f => {
        const n = Math.abs(num(stDlg.data[f.key]));
        if (n) data[f.key] = n;
      });
      data.at = new Date().toISOString();
      data.by = localStorage.getItem('currentUser') || '';
      const target = stDlg.to.slice(0, 7);
      // Edited period moved out of its month: take it out there first
      if (stDlg.editKey && stDlg.editMonth && stDlg.editMonth !== target) {
        const src = stDlg.editMonth === month ? settlements : await fetchSettlements(stDlg.editMonth).catch(() => ({}));
        const rest = settlementParts((src as any)[stDlg.storeId], stDlg.editMonth).filter(p => p.key !== stDlg.editKey);
        await saveSettlement(stDlg.editMonth, stDlg.storeId, rest.length ? { periods: Object.fromEntries(rest.map(({ key, ...p }) => [key, p])) } : null);
      }
      const cur = target === month ? settlements : await fetchSettlements(target).catch(() => ({}));
      const keep = settlementParts((cur as any)[stDlg.storeId], target).filter(p => p.key !== stDlg.editKey && !(p.from <= data.to && data.from <= p.to));
      const replaced = settlementParts((cur as any)[stDlg.storeId], target).length - keep.length - (stDlg.editKey && stDlg.editMonth === target ? 1 : 0);
      const record = { periods: { ...Object.fromEntries(keep.map(({ key, ...p }) => [key, p])), [`${data.from}_${data.to}`]: data } };
      await saveSettlement(target, stDlg.storeId, record);
      if (target !== month) {
        if (stDlg.editMonth === month) {
          const rest = settlementParts(settlements[stDlg.storeId], month).filter(p => p.key !== stDlg.editKey);
          setSettlements(x => {
            const y = { ...x };
            if (rest.length) y[stDlg.storeId] = { periods: Object.fromEntries(rest.map(({ key, ...p }) => [key, p])) };
            else delete y[stDlg.storeId];
            return y;
          });
        }
        setStDlg(null);
        alert(T(`Đã lưu vào tháng ${target.slice(5)}/${target.slice(0, 4)}.`, `已保存到 ${target}。`));
        return;
      }
      const next = { ...settlements, [stDlg.storeId]: record };
      setSettlements(next);
      if (replaced > 0) alert(T(`Đã thay ${replaced} kỳ quyết toán cũ trùng ngày.`, `已替换 ${replaced} 个日期重叠的旧结算。`));
      const nextStore = !stDlg.editKey && stores.find(st => !next[st.id]);
      if (nextStore && confirm(T(`Đã lưu ${storeName(stDlg.storeId)}. Nhập tiếp ${nextStore.name}?`, `已保存 ${storeName(stDlg.storeId)}。继续录入 ${nextStore.name}？`))) newSt(nextStore.id);
      else setStDlg(null);
    } catch (e: any) {
      alert(e?.message || 'Lỗi');
    } finally {
      setSaving(false);
    }
  };
  const removeSt = async (id: string, key?: string) => {
    const parts = settlementParts(settlements[id], month);
    const p = parts.find(x => x.key === key);
    const what = p ? `${fmtD(p.from)}–${fmtD(p.to)}` : T(`tháng ${month.slice(5)}/${month.slice(0, 4)}`, month);
    if (!confirm(T(`Xóa quyết toán ${what} của ${storeName(id)}?`, `删除 ${storeName(id)} ${what} 的结算？`))) return;
    const rest = key ? parts.filter(x => x.key !== key) : [];
    const record = rest.length ? { periods: Object.fromEntries(rest.map(({ key: k, ...q }) => [k, q])) } : null;
    await saveSettlement(month, id, record);
    setSettlements(x => {
      const y = { ...x };
      if (record) y[id] = record;
      else delete y[id];
      return y;
    });
  };
  const fmtD = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

  const savePack = async (sku: string, n: number) => {
    setSkuPack(m => ({ ...m, [sku]: n }));
    await saveSkuPack({ [sku]: n }).catch(() => alert(T('Không lưu được', '保存失败')));
  };
  const mapSku = async (sku: string, productId: string) => {
    setSkuMap(m => ({ ...m, [sku]: productId }));
    await saveSkuMap({ [sku]: productId || null }).catch(() => alert(T('Không lưu được', '保存失败')));
  };

  const exportExcel = () =>
    exportToExcel(
      [
        { [T('Khoản mục', '项目')]: T('Doanh thu thực', '实际销售额'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.revenue) },
        { [T('Khoản mục', '项目')]: T('Giá vốn hàng bán', '销售成本'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.cogs) },
        { [T('Khoản mục', '项目')]: T('Giá vốn ước tính (SKU chưa ghép)', '估算成本（未匹配SKU）'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.cogsEst) },
        { [T('Khoản mục', '项目')]: T('Lãi gộp', '毛利'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.gross) },
        { [T('Khoản mục', '项目')]: T('Chi phí quảng cáo', '广告费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.ads) },
        { [T('Khoản mục', '项目')]: T('Hoa hồng affiliate', '达人佣金'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.com) },
        { [T('Khoản mục', '项目')]: T('Phí sàn', '平台费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.fee) },
        { [T('Khoản mục', '项目')]: T('Phí vận chuyển người bán trả', '商家运费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.ship) },
        { [T('Khoản mục', '项目')]: T('Bồi thường / điều chỉnh của sàn', '平台赔付/调整'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.adj) },
        { [T('Khoản mục', '项目')]: T('Phí booking KOC', '达人坑位费'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.booking) },
        { [T('Khoản mục', '项目')]: T('Lương nhân sự', '人员工资'), [T('Số tiền (₫)', '金额 (₫)')]: -Math.round(pl.salary) },
        ...fixed.map(f => ({ [T('Khoản mục', '项目')]: f.name, [T('Số tiền (₫)', '金额 (₫)')]: -Math.round((num(f.amount) * pl.elapsed) / pl.daysInMonth) })),
        { [T('Khoản mục', '项目')]: T('Lãi / lỗ', '利润/亏损'), [T('Số tiền (₫)', '金额 (₫)')]: Math.round(pl.profit) },
      ],
      `lai-lo-${month}`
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

  const Card = 'bg-white border border-slate-200 rounded-lg p-5 md:p-6';
  const prorate = pl.isCur ? T(` (tạm tính ${pl.elapsed}/${pl.daysInMonth} ngày)`, `（按 ${pl.elapsed}/${pl.daysInMonth} 天折算）`) : '';
  const Line = ({ label, value, sub, minus, strong, onClick }: { label: string; value: number; sub?: string; minus?: boolean; strong?: boolean; onClick?: () => void }) => (
    <div className={`grid grid-cols-[1fr_auto_70px] items-baseline gap-3 py-2 ${strong ? 'border-t border-slate-200 font-semibold text-slate-900' : 'text-slate-700'}`}>
      <span>
        {onClick ? (
          <button onClick={onClick} className="text-left hover:text-[#1d6ae5]">
            {label} ▾
          </button>
        ) : (
          label
        )}
        {sub && <span className="block text-xs font-normal text-slate-400">{sub}</span>}
      </span>
      <span className={`text-right tabular-nums ${strong && value < 0 ? 'text-rose-700' : ''}`}>
        {minus && value ? '− ' : ''}
        {formatCurrency(Math.round(value))}
      </span>
      <span className="text-right text-xs tabular-nums text-slate-400">{pctOf(value)}</span>
    </div>
  );

  if (!isAdmin()) return <p className="text-sm text-slate-500">{T('Chỉ admin xem được trang này.', '仅管理员可查看此页。')}</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{T('Lãi lỗ', '损益')}</h1>
          <p className="text-sm text-slate-500">{T('Toàn công ty, theo tháng', '全公司 · 按月')}</p>
        </div>
        <div className="flex items-end gap-2">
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
          <button onClick={() => exportExcel()} className="rounded-md px-3 py-2 text-sm border border-slate-300 bg-white hover:bg-slate-50">
            {T('Xuất Excel', '导出 Excel')}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải…', '加载中…')}</p>
      ) : (
        <>
          {/* Tiles */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className={`rounded-lg p-5 text-white ${pl.profit < 0 ? 'bg-rose-600' : 'bg-[#1d6ae5]'}`}>
              <p className="text-sm text-white/80">{pl.profit < 0 ? T('Lỗ', '亏损') : T('Lãi', '利润')}{pl.isCur ? T(' (đến hôm nay)', '（截至今天）') : ''}</p>
              <p className="text-3xl font-semibold tabular-nums mt-1">{sm(pl.profit)} ₫</p>
              <p className="text-xs text-white/80 mt-2">
                {T('Tỷ suất', '利润率')} {pctOf(pl.profit)}
              </p>
            </div>
            {[
              { vi: 'Doanh thu thực', zh: '实际销售额', v: pl.revenue },
              { vi: 'Lãi gộp', zh: '毛利', v: pl.gross },
              { vi: 'Tổng chi phí', zh: '总费用', v: pl.selling + pl.salary + pl.fixedCost },
            ].map(x => (
              <div key={x.vi} className="rounded-lg border border-slate-200 bg-white p-5">
                <p className="text-sm text-slate-600">{T(x.vi, x.zh)}</p>
                <p className="text-2xl font-semibold tabular-nums text-slate-900 mt-1">{sm(x.v)} ₫</p>
                <p className="text-xs text-slate-500 mt-1 tabular-nums">{x.vi === 'Doanh thu thực' ? formatCurrency(Math.round(x.v)) : `${pctOf(x.v)} ${T('doanh thu', '销售额')}`}</p>
              </div>
            ))}
          </div>
          {pl.settledNoFile > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {T(
                `Tháng ${month.slice(5)}/${month.slice(0, 4)} có ${pl.settledNoFile} cửa hàng đã nhập quyết toán nhưng chưa tải file đơn hàng (Tổng kết tháng), nên giá vốn của các cửa hàng này đang tạm tính theo tỷ lệ. Tải file đơn hàng tháng này để có giá vốn thực tế theo từng SKU. Nếu số quyết toán là của tháng khác, bấm vào kỳ (ngày) dưới tên cửa hàng ở bảng Quyết toán sàn để sửa ngày cho đúng.`,
                `${month} 有 ${pl.settledNoFile} 个店铺已录入结算但未上传订单文件，成本暂按比例估算。请上传本月订单文件；若结算属于其他月份，请在结算表点“编辑”改到正确月份。`
              )}
            </div>
          )}
          {busy && <p className="text-sm text-[#1d6ae5]">{T('Đang tính lại số lượng bán theo SKU từ file đơn hàng…', '正在根据订单文件重新计算各SKU销量…')}</p>}

          <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
            {/* Statement */}
            <div className={`${Card} xl:col-span-3`}>
              <h2 className="font-semibold text-slate-900 mb-2">{T(`Báo cáo lãi lỗ tháng ${month.slice(5)}/${month.slice(0, 4)}`, `${month.slice(0, 4)}年${Number(month.slice(5))}月损益表`)}</h2>
              <div className="text-sm">
                <Line
                  label={T('Doanh thu thực', '实际销售额')}
                  value={pl.revenue}
                  sub={T(
                    `Sàn (sau hủy/hoàn) ${sm(pl.revenue - pl.wsRevenue)} ₫${pl.wsRevenue ? ` · Bán sỉ trước VAT ${sm(pl.wsRevenue)} ₫` : ''}`,
                    `平台（扣除取消/退款）${sm(pl.revenue - pl.wsRevenue)} ₫${pl.wsRevenue ? ` · 批发（不含税）${sm(pl.wsRevenue)} ₫` : ''}`
                  )}
                />
                <Line
                  label={T('Giá vốn hàng bán', '销售成本')}
                  value={pl.cogs}
                  minus
                  sub={T('Theo từng đơn: số lượng bán mỗi SKU × số sản phẩm trong SKU × giá vốn. Bấm để kiểm tra từng SKU', '按订单：各SKU销量 × 每SKU件数 × 成本价。点击核对')}
                  onClick={() => setShowSku(v => !v)}
                />
                {pl.cogsEst > 0 && (
                  <Line
                    label={T('Giá vốn ước tính', '估算成本')}
                    value={pl.cogsEst}
                    minus
                    sub={T(
                      `Tạm tính ${(pl.ratio * 100).toFixed(1)}% doanh thu (tỷ lệ giá vốn thực tế${pl.ratioFrom && pl.ratioFrom !== month ? ` tháng ${pl.ratioFrom.slice(5)}/${pl.ratioFrom.slice(0, 4)}` : ' tháng này'}) cho: ${[
                        pl.settledNoFile ? `${pl.settledNoFile} cửa hàng chưa tải file đơn hàng` : '',
                        pl.unmapped.length ? `${pl.unmapped.length} SKU chưa có giá vốn` : '',
                        pl.staffNoItems ? `${pl.staffNoItems} phiên live chưa nhập sản phẩm` : '',
                      ]
                        .filter(Boolean)
                        .join(', ')}`,
                      `按销售额 ${(pl.ratio * 100).toFixed(1)}% 估算（${pl.ratioFrom || ''} 实际成本率）`
                    )}
                    onClick={() => setShowSku(v => !v)}
                  />
                )}
                <Line label={T('Lãi gộp', '毛利')} value={pl.gross} strong />
                <Line label={T('Chi phí quảng cáo', '广告费')} value={pl.ads} minus sub={T('File TikTok Ads; cửa hàng chưa có file lấy số nhân viên nhập ở báo cáo live', 'TikTok Ads 文件；无文件的店铺取直播报告录入数')} />
                <Line
                  label={T('Hoa hồng affiliate', '达人佣金')}
                  value={pl.com}
                  minus
                  sub={pl.settledCount ? T('Theo quyết toán sàn (gồm hoa hồng quảng cáo cửa hàng)', '按平台结算（含联盟店铺广告佣金）') : T('Hoa hồng dự kiến trong file affiliate', '联盟文件中的预计佣金')}
                />
                <Line
                  label={T('Phí sàn', '平台费')}
                  value={pl.fee}
                  minus
                  sub={
                    pl.settledCount
                      ? T(
                          `Theo quyết toán ${pl.settledCount} cửa hàng: giao dịch, hoa hồng TikTok, xử lý đơn, hoàn xu, voucher Xtra${pl.unsettledFile ? ` · ${pl.unsettledFile} cửa hàng chưa nhập quyết toán tính ${feePct || 0}%` : ''}`,
                          `按 ${pl.settledCount} 个店铺的结算：交易手续费、佣金、订单处理、返现、Xtra 券${pl.unsettledFile ? ` · ${pl.unsettledFile} 个店铺未录入结算，按 ${feePct || 0}%` : ''}`
                        )
                      : T(`${feePct || 0}% doanh thu sàn (chưa nhập quyết toán)`, `平台销售额的 ${feePct || 0}%（未录入结算）`)
                  }
                />
                {pl.ship > 0 && <Line label={T('Phí vận chuyển người bán trả', '商家运费')} value={pl.ship} minus />}
                {pl.adj !== 0 && <Line label={T('Bồi thường / điều chỉnh của sàn', '平台赔付/调整')} value={pl.adj} sub={T('Cộng vào lãi', '计入利润')} />}
                {pl.booking > 0 && <Line label={T('Phí booking KOC', '达人坑位费')} value={pl.booking} minus sub={T('Giá booking nhân viên BD nhập', 'BD 录入的坑位费')} />}
                <Line label={T('Lương nhân sự', '人员工资') + prorate} value={pl.salary} minus sub={T(`${pl.salaryRows.length} người · cả tháng ${sm(pl.salaryMonth)} ₫`, `${pl.salaryRows.length} 人 · 全月 ${sm(pl.salaryMonth)} ₫`)} onClick={() => setShowSalary(v => !v)} />
                {showSalary && (
                  <div className="ml-4 mb-2 text-xs text-slate-600 max-h-60 overflow-y-auto">
                    {Object.entries(
                      pl.salaryRows.reduce((g: Record<string, { n: number; a: number }>, p) => {
                        const x = (g[p.dept || '—'] ||= { n: 0, a: 0 });
                        x.n += 1;
                        x.a += p.amount;
                        return g;
                      }, {})
                    )
                      .sort((a, b) => b[1].a - a[1].a)
                      .map(([d, x]) => (
                        <div key={d} className="flex justify-between py-0.5">
                          <span>
                            {d} ({x.n})
                          </span>
                          <span className="tabular-nums">{formatCurrency(x.a)}</span>
                        </div>
                      ))}
                  </div>
                )}
                <Line label={T('Chi phí cố định', '固定费用') + prorate} value={pl.fixedCost} minus sub={T(`Cả tháng ${sm(pl.fixedMonth)} ₫`, `全月 ${sm(pl.fixedMonth)} ₫`)} />
                <Line label={pl.profit < 0 ? T('Lỗ', '亏损') : T('Lãi', '利润')} value={pl.profit} strong />
              </div>
              {pl.noQty > 0 && (
                <div className="mt-3 text-xs text-[#b7791f] space-y-1">
                  {pl.noQty > 0 && <p>{T(`${sm(pl.noQty)} ₫ doanh thu chưa có số lượng theo SKU (đang tính lại), giá vốn phần này chưa có.`, `${sm(pl.noQty)} ₫ 销售额尚无SKU销量（正在重算），该部分成本暂缺。`)}</p>}

                </div>
              )}
            </div>

            {/* Fixed costs */}
            <div className={`${Card} xl:col-span-2`}>
              <div className="flex items-center justify-between mb-2">
                <h2 className="font-semibold text-slate-900">{T('Chi phí cố định hàng tháng', '每月固定费用')}</h2>
                {fixedFromPrev && <span className="text-xs text-amber-600">{T('Đang lấy theo tháng trước', '沿用上月')}</span>}
              </div>
              <div className="space-y-2">
                {fixed.map(f => (
                  <div key={f.id} className="flex gap-2">
                    <input value={f.name} onChange={e => setItem(f.id, { name: e.target.value })} placeholder={T('Tên khoản (VD Thuê mặt bằng)', '项目名称（如房租）')} className="flex-1 min-w-0 border border-slate-300 rounded-md px-2 py-1.5 text-sm" />
                    <input
                      value={f.amount ? f.amount.toLocaleString('vi-VN') : ''}
                      onChange={e => setItem(f.id, { amount: Number(e.target.value.replace(/\D/g, '')) || 0 })}
                      inputMode="numeric"
                      placeholder="0"
                      className="w-36 border border-slate-300 rounded-md px-2 py-1.5 text-sm text-right tabular-nums"
                    />
                    <button
                      onClick={() => {
                        setFixed(list => list.filter(x => x.id !== f.id));
                        setFixedSaved(false);
                      }}
                      className="px-2 text-slate-400 hover:text-rose-600"
                      title={T('Bỏ dòng', '删除')}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  onClick={() => {
                    setFixed(list => [...list, { id: newId(), name: '', amount: 0 }]);
                    setFixedSaved(false);
                  }}
                  className="text-sm text-[#1d6ae5] hover:underline"
                >
                  + {T('Thêm khoản chi phí', '添加费用')}
                </button>
              </div>
              <label className="flex items-center justify-between gap-3 mt-4 pt-4 border-t border-slate-100 text-sm">
                <span className="text-slate-600">{T('Phí sàn (% doanh thu sàn)', '平台费（占平台销售额 %）')}</span>
                <input
                  value={feePct || ''}
                  onChange={e => {
                    setFeePct(Number(e.target.value.replace(',', '.').replace(/[^\d.]/g, '')) || 0);
                    setFixedSaved(false);
                  }}
                  inputMode="decimal"
                  placeholder="0"
                  className="w-24 border border-slate-300 rounded-md px-2 py-1.5 text-right tabular-nums"
                />
              </label>
              <div className="flex items-center justify-between mt-4">
                <span className="text-sm text-slate-600">
                  {T('Tổng cố định', '固定费用合计')}: <b className="tabular-nums">{formatCurrency(pl.fixedMonth)}</b>
                </span>
                <button onClick={saveFixed} disabled={saving || fixedSaved} className="px-4 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50">
                  {saving ? T('Đang lưu…', '保存中…') : fixedSaved ? T('Đã lưu', '已保存') : T(`Lưu cho tháng ${month.slice(5)}`, `保存 ${Number(month.slice(5))} 月`)}
                </button>
              </div>
            </div>
          </div>

          {/* Platform settlement */}
          <div className={Card}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="font-semibold text-slate-900">{T('Quyết toán sàn (结算金额)', '平台结算（结算金额）')}</h2>
                <p className="text-sm text-slate-500">{T('Số tiền TikTok Shop thực trả theo từng cửa hàng: dùng thay cho phí sàn % và hoa hồng ước tính.', 'TikTok Shop 按店铺实际结算金额，替代平台费比例与预计佣金。')}</p>
              </div>
              <button onClick={() => newSt('')} className="rounded-md px-3 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
                {T('Nhập quyết toán', '录入结算')}
              </button>
            </div>
            {(() => {
              const missing = stores.filter(st => !settlements[st.id]);
              return missing.length > 0 ? (
                <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-slate-500">
                    {T(`Đã nhập ${Object.keys(settlements).length}/${stores.length} cửa hàng · Chưa nhập:`, `已录入 ${Object.keys(settlements).length}/${stores.length} 个店铺 · 未录入：`)}
                  </span>
                  {missing.map(st => (
                    <button key={st.id} onClick={() => newSt(st.id)} className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs text-amber-800 hover:bg-amber-100">
                      + {st.name}
                    </button>
                  ))}
                </div>
              ) : null;
            })()}
            {Object.keys(settlements).length === 0 ? null : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-500 border-b">
                      <th className="py-2 px-2">{T('Cửa hàng', '店铺')}</th>
                      <th className="py-2 px-2 text-right">{T('Tổng giao dịch', '总成交额')}</th>
                      <th className="py-2 px-2 text-right">{T('Phí sàn', '平台费')}</th>
                      <th className="py-2 px-2 text-right">{T('Vận chuyển', '运费')}</th>
                      <th className="py-2 px-2 text-right">{T('Hoa hồng affiliate', '联盟佣金')}</th>
                      <th className="py-2 px-2 text-right">{T('Điều chỉnh', '调整')}</th>
                      <th className="py-2 px-2 text-right">{T('Thực nhận', '结算金额')}</th>
                      <th className="py-2 px-2 text-right">{T('Phí / doanh thu', '费用占比')}</th>
                      <th className="py-2 px-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(settlements).map(([id, st]) => {
                      const x = settlementTotals(mergeSettlement(st, month));
                      const parts = settlementParts(st, month).sort((a, b) => a.from.localeCompare(b.from));
                      return (
                        <tr key={id} className="border-b border-slate-100 align-top">
                          <td className="py-2 px-2">
                            <p className="font-medium text-slate-800">{storeName(id)}</p>
                            <div className="flex flex-wrap gap-1 mt-1">
                              {parts.map(p => (
                                <span key={p.key} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600">
                                  <button
                                    onClick={() => setStDlg({ storeId: id, data: { ...p }, paste: '', from: p.from, to: p.to, editKey: p.key, editMonth: month })}
                                    className="hover:text-[#1d6ae5]"
                                    title={T('Sửa kỳ này', '编辑此期')}
                                  >
                                    {fmtD(p.from)}–{fmtD(p.to)}
                                  </button>
                                  <button onClick={() => removeSt(id, p.key)} className="text-slate-400 hover:text-rose-600" title={T('Xóa kỳ này', '删除此期')}>
                                    ✕
                                  </button>
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.revenue)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.fee)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.ship)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.aff)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(x.adj)}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-medium">{formatCurrency(x.total)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{x.revenue ? `${((x.costs / x.revenue) * 100).toFixed(1)}%` : '–'}</td>
                          <td className="py-2 px-2 text-right whitespace-nowrap">
                            <button onClick={() => newSt(id)} className="text-xs text-[#1d6ae5] hover:underline mr-3">
                              + {T('Thêm kỳ', '添加一期')}
                            </button>
                            <button onClick={() => removeSt(id)} className="text-xs text-rose-600 hover:underline">
                              {T('Xóa hết', '全部删除')}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {Object.keys(settlements).length > 1 &&
                    (() => {
                      const all = Object.values(settlements).map(st => settlementTotals(mergeSettlement(st, month)));
                      const t = (k: 'revenue' | 'fee' | 'ship' | 'aff' | 'adj' | 'total' | 'costs') => all.reduce((a, x) => a + x[k], 0);
                      return (
                        <tfoot>
                          <tr className="font-semibold text-slate-900">
                            <td className="py-2 px-2">{T(`Tổng ${all.length} cửa hàng`, `${all.length} 个店铺合计`)}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(t('revenue'))}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(t('fee'))}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(t('ship'))}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(t('aff'))}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(t('adj'))}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(t('total'))}</td>
                            <td className="py-2 px-2 text-right tabular-nums">{t('revenue') ? `${((t('costs') / t('revenue')) * 100).toFixed(1)}%` : '–'}</td>
                            <td />
                          </tr>
                        </tfoot>
                      );
                    })()}
                </table>
              </div>
            )}
          </div>

          {/* Cost of goods by SKU */}
          {showSku && (
            <div className={Card}>
              <h2 className="font-semibold text-slate-900">{T('Kiểm tra giá vốn theo SKU (từ file đơn hàng)', '按SKU核对成本（订单文件）')}</h2>
              <p className="text-sm text-slate-500 mb-3">
                {T(
                  'Một SKU trên sàn có thể là combo nhiều sản phẩm (VD 12kg – 2 bình). Ô "SP/SKU" là số sản phẩm trong danh mục có trong 1 SKU: app lấy theo tên SKU nếu có số lượng, không có thì để 1; ô viền cam là chưa xác nhận. Cột % giá vốn chữ đỏ (dưới 15% hoặc trên 90%) là SKU cần kiểm tra lại sản phẩm, số SP/SKU hoặc giá vốn. Sửa ô nào là lưu luôn.',
                  '平台一个SKU可能是多件组合（如 12kg – 2 瓶）。“件/SKU”为每个SKU包含的目录商品件数：系统按名称中的数量取值，否则为 1；橙框为未确认。成本率红字（低于15%或高于90%）需核对商品、件数或成本。修改即保存。'
                )}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-500 border-b">
                      <th className="py-2 px-2">{T('SKU trên sàn', '平台SKU')}</th>
                      <th className="py-2 px-2">{T('Sản phẩm (giá vốn 1 SP)', '商品（单件成本）')}</th>
                      <th className="py-2 px-2 text-right">{T('SP/SKU', '件/SKU')}</th>
                      <th className="py-2 px-2 text-right">{T('SL bán', '销量')}</th>
                      <th className="py-2 px-2 text-right">{T('Giá bán TB/SKU', '均价/SKU')}</th>
                      <th className="py-2 px-2 text-right">{T('Giá vốn/SKU', '成本/SKU')}</th>
                      <th className="py-2 px-2 text-right">{T('Doanh thu', '销售额')}</th>
                      <th className="py-2 px-2 text-right">{T('Giá vốn', '成本')}</th>
                      <th className="py-2 px-2 text-right">{T('% giá vốn', '成本率')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pl.skuRows.slice(0, 120).map(u => {
                      const unit = u.pack * u.cost;
                      const avg = u.q ? u.a / u.q : 0;
                      const pctv = u.a > 0 && unit > 0 ? ((u.q * unit) / u.a) * 100 : 0;
                      const odd = unit > 0 && (pctv < 15 || pctv > 90);
                      return (
                        <tr key={u.sku} className="border-b border-slate-100 align-top">
                          <td className="py-1.5 px-2 max-w-[300px]">
                            <p className="truncate text-slate-800" title={u.title}>
                              {u.title || '–'}
                            </p>
                            <p className="font-mono text-[11px] text-slate-400">
                              {skuSeller[u.sku] ? <b className="text-slate-600">{skuSeller[u.sku]}</b> : null} {u.sku || '—'}
                            </p>
                          </td>
                          <td className="py-1.5 px-2">
                            <select value={u.pid} onChange={e => mapSku(u.sku, e.target.value)} disabled={!u.sku} className={`border rounded-md px-2 py-1 bg-white max-w-[240px] ${u.pid ? 'border-slate-300' : 'border-amber-400'}`}>
                              <option value="">{T('— chọn sản phẩm —', '— 选择商品 —')}</option>
                              {products.map(p => (
                                <option key={p.id} value={p.id}>
                                  {p.sku ? `[${p.sku}] ` : ''}
                                  {p.name} ({formatCurrency(costOf(p.id))})
                                </option>
                              ))}
                            </select>
                            {u.pid && !u.cost && <p className="text-[11px] text-rose-600 mt-0.5">{T('Sản phẩm chưa có giá vốn', '商品未填成本')}</p>}
                            {u.pid && u.cost > 0 && u.costDerived && <p className="text-[11px] text-slate-500 mt-0.5">{T('Giá vốn tính từ sản phẩm lẻ cùng loại', '成本按同款单品计算')}</p>}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            <input
                              key={`${u.sku}-${u.pack}`}
                              defaultValue={u.pack}
                              inputMode="numeric"
                              onBlur={e => {
                                const n = Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1);
                                if (n !== u.pack || u.how !== 'saved') savePack(u.sku, n);
                              }}
                              className={`w-14 border rounded-md px-2 py-1 text-right tabular-nums ${u.how === 'saved' ? 'border-slate-300' : 'border-amber-400 text-amber-700'}`}
                              title={u.how === 'title' ? T('Đoán theo tên SKU', '按名称推测') : u.how === 'default' ? T('Mặc định 1', '默认 1') : ''}
                            />
                          </td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{u.q.toLocaleString('vi-VN')}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{formatCurrency(Math.round(avg))}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{unit ? formatCurrency(unit) : '–'}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{formatCurrency(u.a)}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums">{unit ? formatCurrency(u.q * unit) : <span className="text-slate-400">{T('ước tính', '估算')}</span>}</td>
                          <td className={`py-1.5 px-2 text-right tabular-nums ${odd ? 'text-rose-600 font-medium' : ''}`}>{unit ? `${pctv.toFixed(0)}%` : '–'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* By store */}
          <div className={Card}>
            <h2 className="font-semibold text-slate-900 mb-3">{T('Theo cửa hàng (trước lương và chi phí cố định)', '按店铺（未扣工资及固定费用）')}</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500 border-b">
                    <th className="py-2 px-2">{T('Cửa hàng', '店铺')}</th>
                    <th className="py-2 px-2 text-right">{T('Doanh thu thực', '实际销售额')}</th>
                    <th className="py-2 px-2 text-right">{T('Giá vốn', '成本')}</th>
                    <th className="py-2 px-2 text-right">{T('Quảng cáo', '广告费')}</th>
                    <th className="py-2 px-2 text-right">{T('Phí sàn, hoa hồng, vận chuyển', '平台费、佣金、运费')}</th>
                    <th className="py-2 px-2 text-right">{T('Lãi cửa hàng', '店铺利润')}</th>
                    <th className="py-2 px-2 text-right">%</th>
                  </tr>
                </thead>
                <tbody>
                  {pl.list.map(r => {
                    const p = r.revenue - r.cogs - r.cogsEst - r.ads - r.com - r.fee - r.ship + r.adj;
                    return (
                      <tr key={r.id} className="border-b border-slate-100">
                        <td className="py-2 px-2">
                          <span className="font-medium text-slate-800">{r.name}</span>
                          {r.settled ? (
                            <span className="ml-2 text-xs text-emerald-700">{r.partial ? T('phí theo tỷ lệ quyết toán các kỳ đã nhập', '费用按已录结算比例') : T('theo quyết toán', '按结算')}</span>
                          ) : (
                            r.source === 'staff' && <span className="ml-2 text-xs text-slate-400">{T('theo báo cáo live', '按直播报告')}</span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.revenue))}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.cogs + r.cogsEst))}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.ads))}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(r.com + r.fee + r.ship - r.adj))}</td>
                        <td className={`py-2 px-2 text-right tabular-nums font-medium ${p < 0 ? 'text-rose-700' : 'text-slate-900'}`}>{formatCurrency(Math.round(p))}</td>
                        <td className="py-2 px-2 text-right tabular-nums text-slate-500">{r.revenue > 0 ? `${((p / r.revenue) * 100).toFixed(1)}%` : '–'}</td>
                      </tr>
                    );
                  })}
                  {pl.wsCount > 0 && (
                    <tr className="border-b border-slate-100">
                      <td className="py-2 px-2 font-medium text-slate-800">{T('Bán sỉ', '批发')}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(pl.wsRevenue))}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(Math.round(pl.wsCogs))}</td>
                      <td className="py-2 px-2 text-right">–</td>
                      <td className="py-2 px-2 text-right">–</td>
                      <td className="py-2 px-2 text-right tabular-nums font-medium">{formatCurrency(Math.round(pl.wsRevenue - pl.wsCogs))}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{pl.wsRevenue > 0 ? `${(((pl.wsRevenue - pl.wsCogs) / pl.wsRevenue) * 100).toFixed(1)}%` : '–'}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
      {stDlg && (() => {
        const x = settlementTotals(stDlg.data);
        const setV = (k: SettlementKey, val: string) => setStDlg(d => (d ? { ...d, data: { ...d.data, [k]: Number(val.replace(/\D/g, '')) || 0 } } : d));
        return (
          <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center p-4" onClick={() => !saving && setStDlg(null)}>
            <div className="bg-white rounded-lg w-full max-w-2xl p-6 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-semibold text-slate-900">{T('Nhập quyết toán sàn', '录入平台结算')}</h3>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-slate-500">{T('Từ ngày', '开始日期')} *</span>
                  <input type="date" value={stDlg.from} onChange={e => setStDlg(d => (d ? { ...d, from: e.target.value } : d))} className="mt-1 w-full border border-slate-300 rounded-md px-2 py-2 text-sm" />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-500">{T('Đến ngày', '结束日期')} *</span>
                  <input type="date" value={stDlg.to} onChange={e => setStDlg(d => (d ? { ...d, to: e.target.value } : d))} className="mt-1 w-full border border-slate-300 rounded-md px-2 py-2 text-sm" />
                </label>
                <p className="col-span-2 text-[11px] text-slate-500 -mt-1">
                  {T('Nhập theo ngày, tuần hay cả tháng đều được; các kỳ khác ngày được cộng dồn, kỳ trùng ngày với kỳ cũ sẽ thay kỳ cũ. Khi dán, app tự lấy ngày trong số liệu.', '按天、按周或按月录入均可；不同日期累加，与旧期重叠则替换。粘贴时自动识别日期。')}
                </p>
              </div>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Cửa hàng', '店铺')} *</span>
                <select value={stDlg.storeId} onChange={e => setStDlg(d => (d ? { ...d, storeId: e.target.value } : d))} className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
                  <option value="">—</option>
                  {stores.map(st => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-slate-500">{T('Dán số liệu: trên Seller Center → Tài chính, bôi đen khối 结算金额, Ctrl+C rồi dán vào đây', '粘贴数据：在卖家中心 → 财务，选中“结算金额”区域，Ctrl+C 后粘贴到此处')}</span>
                <textarea
                  value={stDlg.paste}
                  onChange={e => {
                    const text = e.target.value;
                    const parsed = parseSettlementText(text);
                    const pp = periodFromSettlementText(text);
                    setStDlg(d => (d ? { ...d, paste: text, data: { ...d.data, ...parsed }, ...(pp || {}) } : d));
                  }}
                  rows={3}
                  className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2">
                {SETTLEMENT_FIELDS.map(f => (
                  <label key={f.key} className="flex items-center justify-between gap-2 text-sm">
                    <span className={`min-w-0 ${f.group === 'total' ? 'font-semibold text-slate-900' : 'text-slate-600'}`}>
                      {f.group === 'adj' ? '+ ' : f.group === 'rev' || f.group === 'total' ? '' : '− '}
                      {lang === 'zh' ? f.zh : f.vi}
                      <span className="block text-[11px] text-slate-400">{lang === 'zh' ? f.vi : f.zh}</span>
                    </span>
                    <input
                      value={stDlg.data[f.key] ? Number(stDlg.data[f.key]).toLocaleString('vi-VN') : ''}
                      onChange={e => setV(f.key, e.target.value)}
                      inputMode="numeric"
                      placeholder="0"
                      className="w-40 shrink-0 border border-slate-300 rounded-md px-2 py-1.5 text-right tabular-nums"
                    />
                  </label>
                ))}
              </div>
              <div className="rounded-md bg-slate-50 px-4 py-3 text-sm space-y-1">
                <div className="flex justify-between">
                  <span>{T('Tổng giao dịch (总成交额)', '总成交额')}</span>
                  <b className="tabular-nums">{formatCurrency(x.revenue)}</b>
                </div>
                <div className="flex justify-between">
                  <span>{T('Tổng phí (总费用)', '总费用')}</span>
                  <b className="tabular-nums">− {formatCurrency(x.costs)}</b>
                </div>
                <div className="flex justify-between">
                  <span>{T('Điều chỉnh (调整)', '调整')}</span>
                  <b className="tabular-nums">{formatCurrency(x.adj)}</b>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1">
                  <span>{T('Thực nhận tính ra', '计算结算金额')}</span>
                  <b className="tabular-nums">{formatCurrency(x.computed)}</b>
                </div>
                {!!stDlg.data.total && (
                  <p className={x.diff === 0 ? 'text-emerald-700' : 'text-rose-600'}>
                    {x.diff === 0 ? T('Khớp với số tiền quyết toán trên sàn.', '与平台结算金额一致。') : T(`Lệch ${formatCurrency(x.diff)} so với số quyết toán trên sàn, kiểm tra lại các ô.`, `与平台结算金额相差 ${formatCurrency(x.diff)}，请核对。`)}
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setStDlg(null)} disabled={saving} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
                  {T('Hủy', '取消')}
                </button>
                <button onClick={saveSt} disabled={saving || !stDlg.storeId || !x.revenue || !stDlg.from || !stDlg.to || stDlg.from > stDlg.to} className="px-5 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50">
                  {saving ? T('Đang lưu…', '保存中…') : T('Lưu', '保存')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
