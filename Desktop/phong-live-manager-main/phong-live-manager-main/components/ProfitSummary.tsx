import React from 'react';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import { useProfitLoss } from '../utils/profitLoss';

/** Dashboard part 4: the month's profit and loss, same figures as the "Lãi lỗ" page (admin only: contains salaries). */
export const ProfitSummary: React.FC<{ month: string }> = ({ month }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const sm = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : Math.round(v).toLocaleString('vi-VN');
  };
  const { pl, loading, busy, settlements, stores } = useProfitLoss(month);
  const pct = (v: number) => (pl.revenue > 0 ? `${((v / pl.revenue) * 100).toFixed(1)}%` : '–');
  const settled = Object.keys(settlements).length;

  const rows = [
    { vi: 'Doanh thu thực', zh: '实际销售额', v: pl.revenue, src: T('Quyết toán sàn / file đơn hàng tháng / báo cáo live + bán sỉ', '平台结算 / 月度订单文件 / 直播报告 + 批发'), color: '#1d6ae5', minus: false },
    { vi: 'Giá vốn', zh: '销售成本', v: pl.cogs + pl.cogsEst, src: T('Số lượng bán theo SKU × giá vốn danh mục', '各SKU销量 × 目录成本'), color: '#94a3b8', minus: true },
    { vi: 'Chi phí quảng cáo', zh: '广告费', v: pl.ads, src: T('File TikTok Ads (trang Chi phí quảng cáo)', 'TikTok Ads 文件'), color: '#e11d48', minus: true },
    {
      vi: 'Phí sàn, hoa hồng, vận chuyển',
      zh: '平台费、佣金、运费',
      v: pl.fee + pl.com + pl.ship - pl.adj,
      src: settled ? T(`Quyết toán sàn ${settled}/${stores.length} cửa hàng`, `${settled}/${stores.length} 个店铺按平台结算`) : T('Phí sàn % + hoa hồng file affiliate (chưa nhập quyết toán)', '平台费比例 + 联盟佣金（未录入结算）'),
      color: '#f59e0b',
      minus: true,
    },
    { vi: 'Booking KOC', zh: '达人坑位费', v: pl.booking, src: T('Team BD', 'BD'), color: '#8b5cf6', minus: true },
    { vi: 'Lương nhân sự', zh: '人员工资', v: pl.salary, src: T('Nhân sự', '人事'), color: '#64748b', minus: true },
    { vi: 'Chi phí cố định', zh: '固定费用', v: pl.fixedCost, src: T('Nhập ở trang Lãi lỗ', '在损益页录入'), color: '#cbd5e1', minus: true },
  ];

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 md:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
        <h3 className="text-base font-semibold text-slate-900">
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#1d6ae5] text-white text-xs mr-2">4</span>
          {T(`Lãi lỗ tháng ${month.slice(5)}/${month.slice(0, 4)}`, `${month.slice(0, 4)}年${Number(month.slice(5))}月损益`)}
          {pl.isCur && <span className="ml-2 text-xs font-normal text-slate-500">{T(`tính đến ngày ${pl.elapsed}/${pl.daysInMonth}`, `截至第 ${pl.elapsed}/${pl.daysInMonth} 天`)}</span>}
        </h3>
        <a href="#/lai-lo" className="text-sm text-[#1d6ae5] hover:underline">
          {T('Xem chi tiết lãi lỗ →', '查看损益详情 →')}
        </a>
      </div>
      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tính…', '计算中…')}</p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <div className="lg:col-span-3 space-y-2.5">
            {rows.map(r => (
              <div key={r.vi} className="grid grid-cols-[minmax(0,190px)_1fr_130px] items-center gap-3 text-sm">
                <span className="text-slate-700">
                  {T(r.vi, r.zh)}
                  <span className="block text-[11px] text-slate-400 truncate" title={r.src}>
                    {r.src}
                  </span>
                </span>
                <div className="h-2 bg-slate-100 rounded-full">
                  <div className="h-2 rounded-full" style={{ background: r.color, width: `${pl.revenue > 0 ? Math.min(100, Math.max(0, (r.v / pl.revenue) * 100)) : 0}%` }} />
                </div>
                <span className="text-right tabular-nums font-medium text-slate-900">
                  {r.minus && r.v ? '− ' : ''}
                  {sm(r.v)} ₫
                </span>
              </div>
            ))}
          </div>
          <div className="lg:col-span-2 grid grid-cols-2 gap-4 content-start">
            <div className={`col-span-2 rounded-lg p-5 text-white ${pl.profit < 0 ? 'bg-rose-600' : 'bg-emerald-600'}`}>
              <p className="text-sm text-white/80">{pl.profit < 0 ? T('Lỗ', '亏损') : T('Lãi', '利润')}</p>
              <p className="text-3xl font-semibold tabular-nums mt-1">{sm(pl.profit)} ₫</p>
              <p className="text-xs text-white/80 mt-1 tabular-nums">{formatCurrency(Math.round(pl.profit))}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">{T('Tỷ suất lãi', '利润率')}</p>
              <p className="text-xl font-semibold tabular-nums">{pct(pl.profit)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">{T('Lãi gộp', '毛利')}</p>
              <p className="text-xl font-semibold tabular-nums">{sm(pl.gross)} ₫</p>
            </div>
            {busy && <p className="col-span-2 text-xs text-[#1d6ae5]">{T('Đang tính lại số lượng bán theo SKU…', '正在重算SKU销量…')}</p>}
          </div>
        </div>
      )}
    </div>
  );
};
