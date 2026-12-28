import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAffiliateVideos,
  fetchShopSummary,
  saveShopSummary,
  fetchKolCollabs,
  fetchLiveReports,
  fetchShopOrders,
  fetchShopProducts,
  fetchShopUploads,
  fetchStores,
  logShopUpload,
  replaceAffiliatePeriod,
  saveShopOrders,
  saveShopProducts,
  fetchProducts,
  saveSkuMap,
  saveSkuPack,
  saveSkuSeller,
} from '../services/dataService';
import { KolCollab, LiveReport, Store } from '../types';
import { formatCurrency } from '../utils/formatUtils';
import { pick, useLang } from '../utils/i18n';
import {
  AffiliateVideo,
  byMonth,
  exportSheets,
  parseOrdersFile,
  parseVideoFile,
  periodFromName,
  monthPeriod,
  ShopOrderLine,
  matchSellerSkus,
} from '../utils/shopImport';
import { computeDuplicates, reportDay } from './BDKol';
import { isCurrent, summarizeLines } from '../utils/shopSummary';

/* ------------------------------------------------------------------ */

const ymNow = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const fmtDay = (s?: string) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '');
const handle = (s?: string) => (s || '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, '');
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);
const diffPct = (staff: number, shop: number) => (shop > 0 ? ((staff - shop) / shop) * 100 : staff > 0 ? null : 0);

type Match = 'ok' | 'warn' | 'bad' | 'nodata';
const matchOf = (staff: number, shop: number, hasShop: boolean): Match => {
  if (!hasShop) return 'nodata';
  const d = diffPct(staff, shop);
  if (d === null) return 'bad';
  const a = Math.abs(d);
  return a <= 5 ? 'ok' : a <= 15 ? 'warn' : 'bad';
};

const CHANNELS: { key: ShopOrderLine['ch']; vi: string; zh: string }[] = [
  { key: 'live', vi: 'Live', zh: '直播' },
  { key: 'video', vi: 'Video', zh: '视频' },
  { key: 'card', vi: 'Thẻ sản phẩm', zh: '商品卡' },
  { key: 'other', vi: 'Khác', zh: '其他' },
];

type Upload = { kind: 'orders' | 'videos'; file: File | null; storeId: string; from: string; to: string };

/* ------------------------------------------------------------------ */

export const MonthlySummary: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const money = (v: number) => formatCurrency(v);
  const short = (v: number) => {
    const a = Math.abs(v);
    const t = (x: number, d: number) => x.toFixed(d).replace(/\.?0+$/, '');
    if (lang === 'zh') return a >= 1e8 ? `${t(v / 1e8, 2)}亿` : a >= 1e4 ? `${t(v / 1e4, 0)}万` : `${Math.round(v)}`;
    return a >= 1e9 ? `${t(v / 1e9, 2)} tỷ` : a >= 1e6 ? `${t(v / 1e6, 1)} tr` : `${Math.round(v).toLocaleString('vi-VN')}`;
  };

  const [month, setMonth] = useState(ymNow());
  const [storeFilter, setStoreFilter] = useState('all');
  const [stores, setStores] = useState<Store[]>([]);
  const [orders, setOrders] = useState<Record<string, Record<string, ShopOrderLine>>>({});
  const [videos, setVideos] = useState<Record<string, Record<string, AffiliateVideo>>>({});
  const [products, setProducts] = useState<Record<string, string>>({});
  const [reports, setReports] = useState<LiveReport[]>([]);
  const [kols, setKols] = useState<KolCollab[]>([]);
  const [uploads, setUploads] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [upload, setUpload] = useState<Upload | null>(null);
  const [busy, setBusy] = useState('');
  const [liveStoreOpen, setLiveStoreOpen] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const autoMonthDone = useRef(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [st, o, v, pr, rp, k, up] = await Promise.all([
        fetchStores().catch(() => [] as Store[]),
        fetchShopOrders(month, storeFilter !== 'all' ? storeFilter : undefined).catch(() => ({})),
        fetchAffiliateVideos(month, storeFilter !== 'all' ? storeFilter : undefined).catch(() => ({})),
        fetchShopProducts().catch(() => ({})),
        fetchLiveReports().catch(() => [] as LiveReport[]),
        fetchKolCollabs().catch(() => [] as KolCollab[]),
        fetchShopUploads().catch(() => []),
      ]);
      setStores(st.filter(s => s.id !== 'all'));
      setOrders(o as any);
      // Keep the Dashboard's monthly totals in step with the order lines just loaded.
      fetchShopSummary(month)
        .catch(() => ({}))
        .then(sum => {
          Object.entries(o as Record<string, Record<string, ShopOrderLine>>).forEach(([sid, recs]) => {
            const list = Object.values(recs || {});
            if (!list.length || ((sum as any)[sid]?.lines === list.length && isCurrent((sum as any)[sid]))) return;
            saveShopSummary(month, sid, summarizeLines(list)).catch(() => {});
          });
        });
      setVideos(v as any);
      setProducts(pr);
      setReports(rp);
      setKols(k);
      setUploads(up);
      // First visit: if this month has no uploaded file yet, open the latest month that has one.
      if (!autoMonthDone.current) {
        autoMonthDone.current = true;
        const has = (m: string) => up.some((u: any) => (u.to || '').slice(0, 7) === m || (u.from || '').slice(0, 7) === m);
        if (!has(month)) {
          const latest = up.map((u: any) => (u.to || '').slice(0, 7)).filter(Boolean).sort().pop();
          if (latest && latest !== month) setMonth(latest);
        }
      }
    } catch (e: any) {
      setError(e?.message || 'Error');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, [month, storeFilter]);

  const storeName = (id: string) => stores.find(s => s.id === id)?.name || id;
  const storeIds = useMemo(() => {
    const ids = new Set<string>([...Object.keys(orders), ...Object.keys(videos)]);
    return storeFilter === 'all' ? [...ids] : [...ids].filter(i => i === storeFilter);
  }, [orders, videos, storeFilter]);

  /* ---------------- shop orders: totals, channels, cancellations ---------------- */

  const lines = useMemo(() => {
    const out: (ShopOrderLine & { store: string })[] = [];
    storeIds.forEach(sid => Object.values(orders[sid] || {}).forEach(l => out.push({ ...l, store: sid })));
    return out;
  }, [orders, storeIds]);

  const summary = useMemo(() => {
    const ordersAll = new Set<string>();
    const ordersCancel = new Set<string>();
    const ordersReturn = new Set<string>();
    let gross = 0;
    let cancelAmt = 0;
    let returnRefund = 0;
    const ch: Record<string, { orders: Set<string>; gross: number; cancel: number; cancelOrders: Set<string>; refund: number; returnOrders: Set<string> }> = {};
    const days = new Set<string>();
    lines.forEach(l => {
      ordersAll.add(l.o);
      gross += l.a;
      days.add(l.d);
      const c = (ch[l.ch] ||= { orders: new Set(), gross: 0, cancel: 0, cancelOrders: new Set(), refund: 0, returnOrders: new Set() });
      c.orders.add(l.o);
      c.gross += l.a;
      if (l.x === 'cancel') {
        ordersCancel.add(l.o);
        cancelAmt += l.a;
        c.cancel += l.a;
        c.cancelOrders.add(l.o);
      } else if (l.x === 'return' || l.ra > 0) {
        if (l.x === 'return') {
          ordersReturn.add(l.o);
          c.returnOrders.add(l.o);
        }
        returnRefund += l.ra;
        c.refund += l.ra;
      }
    });
    const sortedDays = [...days].sort();
    return {
      orders: ordersAll.size,
      gross,
      cancelOrders: ordersCancel.size,
      cancelAmt,
      returnOrders: ordersReturn.size,
      returnRefund,
      net: gross - cancelAmt - returnRefund,
      from: sortedDays[0] || '',
      to: sortedDays[sortedDays.length - 1] || '',
      days: sortedDays.length,
      channels: CHANNELS.map(c => {
        const x = ch[c.key];
        return {
          ...c,
          orders: x?.orders.size || 0,
          gross: x?.gross || 0,
          cancel: x?.cancel || 0,
          cancelOrders: x?.cancelOrders.size || 0,
          refund: x?.refund || 0,
          returnOrders: x?.returnOrders.size || 0,
          net: (x?.gross || 0) - (x?.cancel || 0) - (x?.refund || 0),
        };
      }).filter(c => c.orders > 0),
    };
  }, [lines]);

  const productCancel = useMemo(() => {
    const m: Record<string, { sku: string; orders: Set<string>; cancel: Set<string>; ret: Set<string>; gross: number }> = {};
    lines.forEach(l => {
      const x = (m[l.sku] ||= { sku: l.sku, orders: new Set(), cancel: new Set(), ret: new Set(), gross: 0 });
      x.orders.add(l.o);
      x.gross += l.a;
      if (l.x === 'cancel') x.cancel.add(l.o);
      if (l.x === 'return') x.ret.add(l.o);
    });
    return Object.values(m)
      .map(x => ({
        sku: x.sku,
        name: products[x.sku.replace(/[.#$\[\]\/]/g, '_')] || x.sku,
        orders: x.orders.size,
        cancel: x.cancel.size,
        ret: x.ret.size,
        gross: x.gross,
        rate: pct(x.cancel.size + x.ret.size, x.orders.size),
      }))
      .filter(x => x.orders >= 10)
      .sort((a, b) => b.rate - a.rate)
      .slice(0, 10);
  }, [lines, products]);

  const reasons = useMemo(() => {
    const m: Record<string, Set<string>> = {};
    lines.forEach(l => {
      if (l.x !== 'cancel') return;
      const r = (l.rs || T('Không ghi lý do', '未注明原因')).trim();
      (m[r] ||= new Set()).add(l.o);
    });
    return Object.entries(m)
      .map(([reason, s]) => ({ reason, n: s.size }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 8);
  }, [lines, lang]);

  /* ---------------- comparison 1: live GMV entered vs LIVE orders ---------------- */

  const liveCompare = useMemo(() => {
    return storeIds
      .filter(sid => orders[sid])
      .map(sid => {
        const shopLines = Object.values(orders[sid]).filter(l => l.ch === 'live');
        const covered = new Set(Object.values(orders[sid]).map(l => l.d)); // days present in uploaded files
        const byDay: Record<string, { staff: number; shop: number; shopNet: number; sessions: number }> = {};
        covered.forEach(d => (byDay[d] = { staff: 0, shop: 0, shopNet: 0, sessions: 0 }));
        shopLines.forEach(l => {
          byDay[l.d].shop += l.a;
          if (l.x !== 'cancel') byDay[l.d].shopNet += l.a - l.ra;
        });
        reports.forEach(r => {
          if (r.channelId === sid && byDay[r.date]) {
            byDay[r.date].staff += Number(r.gmv) || 0;
            byDay[r.date].sessions += 1;
          }
        });
        const days = Object.entries(byDay)
          .map(([d, v]) => ({ d, ...v, diff: diffPct(v.staff, v.shop), match: matchOf(v.staff, v.shop, true) }))
          .sort((a, b) => a.d.localeCompare(b.d));
        const staff = days.reduce((s, x) => s + x.staff, 0);
        const shop = days.reduce((s, x) => s + x.shop, 0);
        const shopNet = days.reduce((s, x) => s + x.shopNet, 0);
        return {
          sid,
          name: storeName(sid),
          staff,
          shop,
          shopNet,
          badDays: days.filter(x => x.match !== 'ok').length,
          diff: diffPct(staff, shop),
          match: matchOf(staff, shop, true),
          days,
          from: days[0]?.d,
          to: days[days.length - 1]?.d,
        };
      });
  }, [orders, reports, storeIds, stores]);

  /* ---------------- comparison 2: KOL/KOC GMV entered vs affiliate video file ---------------- */

  const kolCompare = useMemo(() => {
    // Stores that have an affiliate video file this month
    const storesWithFile = new Set(storeIds.filter(sid => Object.keys(videos[sid] || {}).length > 0));
    // From the affiliate video files of the month
    const file: Record<string, { name: string; gmv: number; orders: number; refund: number; videos: number; stores: Set<string> }> = {};
    storeIds.forEach(sid => {
      // If a store has a creator summary file for the month, use it alone (it already includes every video),
      // so a video list uploaded for the same month is not counted twice.
      const all = Object.values(videos[sid] || {});
      const useCreators = all.some(v => v.kind === 'creator');
      all.filter(v => (useCreators ? v.kind === 'creator' : v.kind !== 'creator')).forEach(v => {
        const h = handle(v.cr);
        const x = (file[h] ||= { name: v.cr, gmv: 0, orders: 0, refund: 0, videos: 0, stores: new Set() });
        x.gmv += v.gmv;
        x.orders += v.ord;
        x.refund += v.ref;
        x.videos += v.kind === 'creator' ? v.nv || 0 : 1;
        x.stores.add(sid);
      });
    });
    // From the orders files: video-channel orders by creator handle (gross, before cancellations)
    const ord: Record<string, { gross: number; net: number }> = {};
    lines.forEach(l => {
      if (l.ch !== 'video' || !l.cr) return;
      const x = (ord[handle(l.cr)] ||= { gross: 0, net: 0 });
      x.gross += l.a;
      if (l.x !== 'cancel') x.net += l.a - l.ra;
    });
    // Entered by Team BD this month (duplicates in red are left out)
    const dup = computeDuplicates(kols);
    const staff: Record<string, { gmv: number; orders: number; staff: Set<string>; name: string; covered: boolean }> = {};
    kols.forEach(k => {
      if (!k.id || dup.get(k.id)?.level === 'red') return;
      if (storeFilter !== 'all' && k.storeId !== storeFilter) return;
      if (reportDay(k).slice(0, 7) !== month) return;
      const h = handle(k.creatorId);
      if (!h) return;
      const x = (staff[h] ||= { gmv: 0, orders: 0, staff: new Set(), name: k.creatorName, covered: false } as any);
      if (k.storeId && storesWithFile.has(k.storeId)) (x as any).covered = true;
      x.gmv += Number(k.gmv) || 0;
      x.orders += Number(k.orders) || 0;
      x.staff.add(k.staffName);
    });
    const hasFile = Object.keys(file).length > 0;
    const rows = Object.entries(staff)
      .map(([h, s]) => {
        const f = file[h];
        return {
          handle: h,
          name: s.name,
          staff: [...s.staff].join(', '),
          staffGmv: s.gmv,
          staffOrders: s.orders,
          fileGmv: f?.gmv || 0,
          fileOrders: f?.orders || 0,
          fileRefund: f?.refund || 0,
          videos: f?.videos || 0,
          orderGross: ord[h]?.gross || 0,
          diff: diffPct(s.gmv, f?.gmv || 0),
          match: f ? matchOf(s.gmv, f.gmv, true) : !s.covered ? ('nodata' as Match) : ('bad' as Match),
        };
      })
      .filter(r => r.staffGmv > 0 || r.fileGmv > 0)
      .sort((a, b) => b.staffGmv - a.staffGmv);
    const unclaimed = Object.entries(file)
      .filter(([h]) => !staff[h])
      .map(([h, f]) => ({ handle: h, name: f.name, gmv: f.gmv, orders: f.orders, videos: f.videos, refund: f.refund }))
      .sort((a, b) => b.gmv - a.gmv);
    const fileTotal = Object.values(file).reduce((s, f) => s + f.gmv, 0);
    const fileRefund = Object.values(file).reduce((s, f) => s + f.refund, 0);
    return { rows, unclaimed, hasFile, fileTotal, fileRefund, creators: Object.keys(file).length };
  }, [videos, lines, kols, storeIds, storeFilter, month]);

  /* ---------------- upload ---------------- */

  const openUpload = (kind: Upload['kind']) =>
    setUpload({ kind, file: null, storeId: storeFilter !== 'all' ? storeFilter : '', from: '', to: '' });

  const runUpload = async () => {
    if (!upload?.file || !upload.storeId) return;
    try {
      if (upload.kind === 'orders') {
        setBusy(T('Đang đọc file đơn hàng…', '正在读取订单文件…'));
        const parsed = await parseOrdersFile(upload.file);
        const months = byMonth(parsed.lines, l => l.d);
        for (const [m, recs] of Object.entries(months)) {
          setBusy(T(`Đang lưu ${Object.keys(recs).length} dòng tháng ${m}…`, `正在保存 ${m} 的 ${Object.keys(recs).length} 行…`));
          await saveShopOrders(m, upload.storeId, recs);
        }
        await saveShopProducts(parsed.products);
        // Seller SKU in the file = SKU code in the product list: link them (and combo units) automatically
        let linked = 0;
        if (Object.keys(parsed.sellerSkus).length) {
          const prods = await fetchProducts().catch(() => []);
          const { map, pack } = matchSellerSkus(parsed.sellerSkus, prods as { id: string; sku?: string }[]);
          linked = Object.keys(map).length;
          if (linked) {
            await saveSkuMap(map);
            await saveSkuPack(pack);
          }
          await saveSkuSeller(parsed.sellerSkus);
        }
        await logShopUpload({
          kind: 'orders',
          storeId: upload.storeId,
          file: upload.file.name,
          from: parsed.from,
          to: parsed.to,
          rows: parsed.rows,
          orders: parsed.orders,
          by: localStorage.getItem('currentUser') || '',
        });
        const skuCount = Object.keys(parsed.sellerSkus).length;
        alert(
          T(
            `Đã cập nhật ${parsed.orders} đơn (${fmtDay(parsed.from)}–${fmtDay(parsed.to)}).${skuCount ? ` Đã ghép ${linked}/${skuCount} SKU với danh mục sản phẩm theo mã SKU người bán.` : ''}`,
            `已更新 ${parsed.orders} 个订单（${fmtDay(parsed.from)}–${fmtDay(parsed.to)}）。${skuCount ? `已按卖家SKU匹配 ${linked}/${skuCount} 个SKU。` : ''}`
          )
        );
        if (parsed.from && parsed.from.slice(0, 7) !== month) setMonth(parsed.from.slice(0, 7));
      } else {
        const period = upload.from && upload.to ? { from: upload.from, to: upload.to } : periodFromName(upload.file.name);
        if (!period) throw new Error(T('Chọn khoảng ngày của file video.', '请选择视频文件的日期范围。'));
        setBusy(T('Đang đọc file video affiliate…', '正在读取达人视频文件…'));
        const parsed = await parseVideoFile(upload.file, period);
        const m = period.to.slice(0, 7);
        const unit = parsed.kind === 'creator' ? T('nhà sáng tạo', '位达人') : T('video', '条视频');
        setBusy(T(`Đang lưu ${parsed.rows} ${unit}…`, `正在保存 ${parsed.rows} ${unit}…`));
        const replaced = await replaceAffiliatePeriod(m, upload.storeId, period, parsed.kind === 'creator' ? 'creator' : 'video', parsed.videos);
        await logShopUpload({
          kind: 'videos',
          storeId: upload.storeId,
          file: upload.file.name,
          from: period.from,
          to: period.to,
          rows: parsed.rows,
          by: localStorage.getItem('currentUser') || '',
        });
        const gmvTotal = Object.values(parsed.videos).reduce((a, v) => a + (v.gmv || 0), 0);
        alert(
          T(
            `Đã cập nhật ${parsed.rows} ${unit} (${fmtDay(period.from)}–${fmtDay(period.to)}), tổng GMV ${gmvTotal.toLocaleString('vi-VN')} ₫.${replaced ? ` Thay ${replaced} dòng của file cũ trùng ngày.` : ''}`,
            `已更新 ${parsed.rows} ${unit}（${fmtDay(period.from)}–${fmtDay(period.to)}），GMV 合计 ${gmvTotal.toLocaleString('vi-VN')} ₫。`
          )
        );
        if (m !== month) setMonth(m);
      }
      setUpload(null);
      await load();
    } catch (e: any) {
      alert(e?.message || T('Tải file không thành công', '上传失败'));
    } finally {
      setBusy('');
    }
  };

  /* ---------------- export ---------------- */

  const exportCompare = () => {
    const matchText = (m: Match) =>
      m === 'ok' ? T('Khớp', '一致') : m === 'warn' ? T('Lệch ít', '小幅偏差') : m === 'bad' ? T('Lệch nhiều', '偏差较大') : T('Chưa có file', '无文件');
    exportSheets(
      [
        {
          name: T('Tong ket', '汇总'),
          rows: [
            { [T('Chỉ tiêu', '指标')]: T('Tổng tiền hàng', '订单总额'), [T('Giá trị', '数值')]: summary.gross },
            { [T('Chỉ tiêu', '指标')]: T('Số đơn', '订单数'), [T('Giá trị', '数值')]: summary.orders },
            { [T('Chỉ tiêu', '指标')]: T('Đơn hủy', '取消订单'), [T('Giá trị', '数值')]: summary.cancelOrders },
            { [T('Chỉ tiêu', '指标')]: T('Tiền hàng bị hủy', '取消金额'), [T('Giá trị', '数值')]: summary.cancelAmt },
            { [T('Chỉ tiêu', '指标')]: T('Đơn hoàn/trả', '退货退款订单'), [T('Giá trị', '数值')]: summary.returnOrders },
            { [T('Chỉ tiêu', '指标')]: T('Tiền hoàn', '退款金额'), [T('Giá trị', '数值')]: summary.returnRefund },
            { [T('Chỉ tiêu', '指标')]: T('Doanh thu thực', '实际销售额'), [T('Giá trị', '数值')]: summary.net },
          ],
        },
        {
          name: T('Huy hoan theo kenh', '分渠道取消退款'),
          rows: summary.channels.map(c => ({
            [T('Kênh', '渠道')]: T(c.vi, c.zh),
            [T('Số đơn', '订单数')]: c.orders,
            [T('Tổng tiền hàng', '订单总额')]: c.gross,
            [T('Đơn hủy', '取消订单')]: c.cancelOrders,
            [T('Tiền hủy', '取消金额')]: c.cancel,
            [T('Đơn hoàn', '退货订单')]: c.returnOrders,
            [T('Tiền hoàn', '退款金额')]: c.refund,
            [T('Doanh thu thực', '实际销售额')]: c.net,
          })),
        },
        {
          name: T('Doi chieu Live', '直播对账'),
          rows: liveCompare.flatMap(s =>
            s.days.map(d => ({
              [T('Cửa hàng', '店铺')]: s.name,
              [T('Ngày', '日期')]: d.d,
              [T('Số phiên nhân viên nhập', '员工录入场次')]: d.sessions,
              [T('GMV nhân viên nhập', '员工录入GMV')]: d.staff,
              [T('GMV đơn LIVE (file cửa hàng)', '店铺直播订单GMV')]: d.shop,
              [T('Doanh thu LIVE thực (sau hủy/hoàn)', '直播实际销售额')]: Math.round(d.shopNet),
              [T('Chênh lệch %', '偏差%')]: d.diff === null ? '' : Number(d.diff.toFixed(1)),
              [T('Kết quả', '结果')]: matchText(d.match),
            }))
          ),
        },
        {
          name: T('Doi chieu KOL', '达人对账'),
          rows: kolCompare.rows.map(r => ({
            [T('ID KOC/KOL', '达人ID')]: r.handle,
            [T('Tên', '名称')]: r.name,
            [T('Nhân viên BD', 'BD员工')]: r.staff,
            [T('GMV team nhập', '团队录入GMV')]: r.staffGmv,
            [T('GMV file video affiliate', '达人视频文件GMV')]: r.fileGmv,
            [T('Số đơn file', '文件订单数')]: r.fileOrders,
            [T('Tiền hoàn file', '文件退款金额')]: r.fileRefund,
            [T('GMV đơn Video (file đơn hàng)', '订单文件视频GMV')]: r.orderGross,
            [T('Chênh lệch %', '偏差%')]: r.diff === null ? '' : Number(r.diff.toFixed(1)),
            [T('Kết quả', '结果')]: matchText(r.match),
          })),
        },
        {
          name: T('KOC chua nhap', '未录入达人'),
          rows: kolCompare.unclaimed.map(u => ({
            [T('ID KOC/KOL', '达人ID')]: u.handle,
            [T('GMV file', '文件GMV')]: u.gmv,
            [T('Số đơn', '订单数')]: u.orders,
            [T('Số video', '视频数')]: u.videos,
            [T('Tiền hoàn', '退款金额')]: u.refund,
          })),
        },
      ],
      `doi-chieu-so-lieu-${month}.xlsx`
    );
  };

  /* ---------------- UI helpers ---------------- */

  const MatchBadge: React.FC<{ m: Match; d: number | null }> = ({ m, d }) => {
    const cls =
      m === 'ok'
        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
        : m === 'warn'
          ? 'bg-amber-50 text-amber-700 border-amber-200'
          : m === 'bad'
            ? 'bg-rose-50 text-rose-700 border-rose-200'
            : 'bg-slate-50 text-slate-500 border-slate-200';
    const label =
      m === 'ok' ? T('Khớp', '一致') : m === 'warn' ? T('Lệch ít', '小幅偏差') : m === 'bad' ? T('Lệch nhiều', '偏差较大') : T('Chưa có file', '无文件');
    return (
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-xs font-medium whitespace-nowrap ${cls}`}>
        {label}
        {d !== null && m !== 'nodata' && <span className="tabular-nums">{`${d > 0 ? '+' : ''}${d.toFixed(1)}%`}</span>}
      </span>
    );
  };

  const card = 'bg-white border border-slate-200 rounded-lg p-6';
  const th = 'py-2 px-2 text-[11px] text-slate-500 uppercase tracking-[0.06em] font-medium';

  const monthUploads = uploads.filter(u => (u.to || '').slice(0, 7) === month || (u.from || '').slice(0, 7) === month);

  return (
    <div data-no-translate className="p-4 md:p-8 bg-[#f4f7fc] min-h-screen space-y-6 text-slate-800">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.2em] text-[#1d6ae5] font-semibold">{T('Báo cáo tháng', '月度报告')}</p>
          <h2 className="text-[26px] font-semibold text-slate-900 tracking-tight mt-1">
            {T('Tổng kết tháng & đối chiếu số liệu', '月度汇总与数据对账')}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {summary.from
              ? T(
                  `Dữ liệu cửa hàng có từ ${fmtDay(summary.from)} đến ${fmtDay(summary.to)} (${summary.days} ngày)`,
                  `店铺数据覆盖 ${fmtDay(summary.from)}–${fmtDay(summary.to)}（${summary.days} 天）`
                )
              : T('Chưa có file đơn hàng cho tháng này.', '本月尚未上传订单文件。')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={month}
            onChange={e => setMonth(e.target.value)}
            className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white font-medium"
          >
            {[...new Set([month, ymNow(), ...uploads.flatMap((u: any) => [(u.from || '').slice(0, 7), (u.to || '').slice(0, 7)]).filter(Boolean)])]
              .sort()
              .reverse()
              .map(m => {
                const n = uploads.filter((u: any) => (u.to || '').slice(0, 7) === m || (u.from || '').slice(0, 7) === m).length;
                return (
                  <option key={m} value={m}>
                    {lang === 'zh' ? `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月` : `Tháng ${m.slice(5, 7)}/${m.slice(0, 4)}`}
                    {n ? T(` · ${n} file`, ` · ${n} 个文件`) : T(' · chưa có file', ' · 无文件')}
                  </option>
                );
              })}
          </select>
          <select value={storeFilter} onChange={e => setStoreFilter(e.target.value)} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white">
            <option value="all">{T('Tất cả cửa hàng', '所有店铺')}</option>
            {stores.map(s => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {/* Anyone given the "Tổng kết tháng" menu can upload the weekly files. */}
          {(
            <>
              <button onClick={() => openUpload('orders')} className="rounded-md px-3 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
                ⬆ {T('File đơn hàng', '订单文件')}
              </button>
              <button onClick={() => openUpload('videos')} className="rounded-md px-3 py-2 text-sm bg-[#1d6ae5] text-white hover:bg-[#1659c4]">
                ⬆ {T('File video affiliate', '达人视频文件')}
              </button>
            </>
          )}
          <button onClick={exportCompare} className="border border-slate-300 rounded-md px-3 py-2 text-sm bg-white hover:bg-slate-50">
            {T('Xuất file so sánh', '导出对账文件')}
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-slate-500">{T('Đang tải...', '加载中...')}</p>
      ) : error ? (
        <p className="text-sm text-rose-700">{error}</p>
      ) : (
        <>
          {/* Totals */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: T('Tổng tiền hàng', '订单总额'), value: `${short(summary.gross)} ₫`, sub: T(`${summary.orders.toLocaleString('vi-VN')} đơn`, `${summary.orders} 单`) },
              {
                label: T('Đã hủy', '已取消'),
                value: `${short(summary.cancelAmt)} ₫`,
                sub: T(`${summary.cancelOrders} đơn · ${pct(summary.cancelOrders, summary.orders).toFixed(1)}%`, `${summary.cancelOrders} 单 · ${pct(summary.cancelOrders, summary.orders).toFixed(1)}%`),
                bad: true,
              },
              {
                label: T('Hoàn / trả hàng', '退货退款'),
                value: `${short(summary.returnRefund)} ₫`,
                sub: T(`${summary.returnOrders} đơn · ${pct(summary.returnOrders, summary.orders).toFixed(1)}%`, `${summary.returnOrders} 单 · ${pct(summary.returnOrders, summary.orders).toFixed(1)}%`),
                bad: true,
              },
              { label: T('Doanh thu thực', '实际销售额'), value: `${short(summary.net)} ₫`, sub: T(`${pct(summary.net, summary.gross).toFixed(1)}% tổng tiền hàng`, `占订单总额 ${pct(summary.net, summary.gross).toFixed(1)}%`), strong: true },
              {
                label: T('GMV affiliate (KOC)', '达人带货GMV'),
                value: `${short(kolCompare.fileTotal)} ₫`,
                sub: T(`${kolCompare.creators} KOC · hoàn ${short(kolCompare.fileRefund)}`, `${kolCompare.creators} 位达人 · 退款 ${short(kolCompare.fileRefund)}`),
              },
            ].map(c => (
              <div key={c.label} className={`bg-white border rounded-lg p-4 ${c.strong ? 'border-[#1d6ae5]' : 'border-slate-200'}`}>
                <p className="text-[11px] text-slate-500 uppercase tracking-[0.08em]">{c.label}</p>
                <p className={`text-2xl font-semibold tabular-nums mt-1 ${c.bad ? 'text-rose-700' : 'text-slate-900'}`}>{c.value}</p>
                <p className="text-xs text-slate-500 mt-1 tabular-nums">{c.sub}</p>
              </div>
            ))}
          </div>

          {/* Channels + cancellations */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className={`${card} xl:col-span-2`}>
              <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Hoàn hủy theo kênh bán', '各渠道取消与退款')}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm tabular-nums">
                  <thead>
                    <tr className="text-left border-b border-slate-200">
                      <th className={th}>{T('Kênh', '渠道')}</th>
                      <th className={`${th} text-right`}>{T('Đơn', '订单')}</th>
                      <th className={`${th} text-right`}>{T('Tiền hàng', '订单额')}</th>
                      <th className={`${th} text-right`}>{T('Hủy', '取消')}</th>
                      <th className={`${th} text-right`}>{T('Hoàn', '退款')}</th>
                      <th className={`${th} text-right`}>{T('Doanh thu thực', '实际销售额')}</th>
                      <th className={`${th} text-right`}>{T('Tỷ trọng', '占比')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.channels.map(c => (
                      <tr key={c.key} className="border-b border-slate-100 last:border-0">
                        <td className="py-2 px-2 font-medium">{T(c.vi, c.zh)}</td>
                        <td className="py-2 px-2 text-right">{c.orders.toLocaleString('vi-VN')}</td>
                        <td className="py-2 px-2 text-right">{short(c.gross)}</td>
                        <td className="py-2 px-2 text-right text-rose-700">
                          {short(c.cancel)} <span className="text-slate-400 text-xs">({pct(c.cancelOrders, c.orders).toFixed(1)}%)</span>
                        </td>
                        <td className="py-2 px-2 text-right text-rose-700">
                          {short(c.refund)} <span className="text-slate-400 text-xs">({pct(c.returnOrders, c.orders).toFixed(1)}%)</span>
                        </td>
                        <td className="py-2 px-2 text-right font-semibold">{short(c.net)}</td>
                        <td className="py-2 px-2 text-right">{pct(c.gross, summary.gross).toFixed(1)}%</td>
                      </tr>
                    ))}
                    {summary.channels.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-6 text-center text-slate-400">
                          {T('Chưa có dữ liệu. Tải file đơn hàng để bắt đầu.', '暂无数据，请上传订单文件。')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div className={card}>
              <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Lý do hủy nhiều nhất', '主要取消原因')}</h3>
              {reasons.length === 0 ? (
                <p className="text-sm text-slate-500">{T('Không có đơn hủy.', '无取消订单。')}</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {reasons.map(r => (
                    <li key={r.reason}>
                      <div className="flex justify-between gap-2">
                        <span className="truncate text-slate-700" title={r.reason}>
                          {r.reason}
                        </span>
                        <span className="tabular-nums text-slate-900 font-medium">{r.n}</span>
                      </div>
                      <div className="h-1 bg-slate-100 rounded mt-1">
                        <div className="h-1 bg-rose-500 rounded" style={{ width: `${pct(r.n, summary.cancelOrders)}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Product cancellations */}
          {productCancel.length > 0 && (
            <div className={card}>
              <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('Sản phẩm có tỷ lệ hủy/hoàn cao', '取消/退货率较高的商品')}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm tabular-nums">
                  <thead>
                    <tr className="text-left border-b border-slate-200">
                      <th className={th}>{T('Sản phẩm', '商品')}</th>
                      <th className={`${th} text-right`}>{T('Đơn', '订单')}</th>
                      <th className={`${th} text-right`}>{T('Hủy', '取消')}</th>
                      <th className={`${th} text-right`}>{T('Hoàn', '退货')}</th>
                      <th className={`${th} text-right`}>{T('Tỷ lệ hủy + hoàn', '取消+退货率')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productCancel.map(p => (
                      <tr key={p.sku} className="border-b border-slate-100 last:border-0">
                        <td className="py-2 px-2 max-w-[520px] truncate" title={p.name}>
                          {p.name}
                        </td>
                        <td className="py-2 px-2 text-right">{p.orders}</td>
                        <td className="py-2 px-2 text-right">{p.cancel}</td>
                        <td className="py-2 px-2 text-right">{p.ret}</td>
                        <td className={`py-2 px-2 text-right font-semibold ${p.rate >= 15 ? 'text-rose-700' : 'text-slate-900'}`}>{p.rate.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Comparison: live */}
          <div className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
              <h3 className="text-[15px] font-semibold text-slate-900">
                {T('Đối chiếu Live: nhân viên nhập vs file cửa hàng', '直播对账：员工录入 vs 店铺文件')}
              </h3>
              <span className="text-xs text-slate-500">
                {T('Khớp ≤5% · Lệch ít ≤15% · Lệch nhiều >15% · Chỉ so các ngày đã có file', '一致 ≤5% · 小幅偏差 ≤15% · 偏差较大 >15% · 仅比较已上传文件的日期')}
              </span>
            </div>
            <div className="overflow-x-auto mt-3">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left border-b border-slate-200">
                    <th className={th}>{T('Cửa hàng', '店铺')}</th>
                    <th className={th}>{T('Khoảng ngày', '日期')}</th>
                    <th className={`${th} text-right`}>{T('GMV nhân viên nhập', '员工录入GMV')}</th>
                    <th className={`${th} text-right`}>{T('GMV đơn LIVE (file)', '店铺直播订单GMV')}</th>
                    <th className={`${th} text-right`}>{T('Thực nhận sau hủy/hoàn', '扣除取消退款后')}</th>
                    <th className={th}>{T('Kết quả', '结果')}</th>
                    <th className={`${th} text-right`}>{T('Số ngày lệch', '偏差天数')}</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody>
                  {liveCompare.map(s => (
                    <React.Fragment key={s.sid}>
                      <tr className="border-b border-slate-100">
                        <td className="py-2 px-2 font-medium">{s.name}</td>
                        <td className="py-2 px-2 text-slate-500">
                          {fmtDay(s.from)}–{fmtDay(s.to)}
                        </td>
                        <td className="py-2 px-2 text-right">{money(s.staff)}</td>
                        <td className="py-2 px-2 text-right">{money(s.shop)}</td>
                        <td className="py-2 px-2 text-right text-slate-600">{money(Math.round(s.shopNet))}</td>
                        <td className="py-2 px-2">
                          <MatchBadge m={s.match} d={s.diff} />
                        </td>
                        <td className={`py-2 px-2 text-right ${s.badDays ? 'text-rose-700 font-semibold' : 'text-slate-500'}`}>
                          {s.badDays}/{s.days.length}
                        </td>
                        <td className="py-2 px-2 text-right">
                          <button onClick={() => setLiveStoreOpen(liveStoreOpen === s.sid ? null : s.sid)} className="text-xs text-[#1d6ae5] hover:underline">
                            {liveStoreOpen === s.sid ? T('Thu gọn', '收起') : T('Theo ngày', '按日')}
                          </button>
                        </td>
                      </tr>
                      {liveStoreOpen === s.sid &&
                        s.days.map(d => (
                          <tr key={d.d} className="border-b border-slate-100 bg-slate-50/60 text-[13px]">
                            <td className="py-1.5 px-2 pl-6 text-slate-500">{fmtDay(d.d)}</td>
                            <td className="py-1.5 px-2 text-slate-500">{T(`${d.sessions} phiên`, `${d.sessions} 场`)}</td>
                            <td className="py-1.5 px-2 text-right">{money(d.staff)}</td>
                            <td className="py-1.5 px-2 text-right">{money(d.shop)}</td>
                            <td className="py-1.5 px-2 text-right text-slate-600">{money(Math.round(d.shopNet))}</td>
                            <td className="py-1.5 px-2">
                              <MatchBadge m={d.match} d={d.diff} />
                            </td>
                            <td />
                            <td />
                          </tr>
                        ))}
                    </React.Fragment>
                  ))}
                  {liveCompare.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-400">
                        {T('Chưa có file đơn hàng của cửa hàng nào trong tháng này.', '本月尚无店铺订单文件。')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Comparison: KOL/KOC */}
          <div className={card}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
              <h3 className="text-[15px] font-semibold text-slate-900">
                {T('Đối chiếu KOL/KOC: Team BD nhập vs file video affiliate', '达人对账：BD团队录入 vs 达人视频文件')}
              </h3>
              <span className="text-xs text-slate-500">
                {T('Theo ID KOC/KOL · bản ghi cập nhật trong tháng · bỏ dòng trùng đỏ', '按达人ID · 本月更新的记录 · 不含红色重复记录')}
              </span>
            </div>
            <div className="overflow-x-auto mt-3">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left border-b border-slate-200">
                    <th className={th}>{T('KOC/KOL', '达人')}</th>
                    <th className={th}>{T('Nhân viên BD', 'BD员工')}</th>
                    <th className={`${th} text-right`}>{T('GMV team nhập', '团队录入GMV')}</th>
                    <th className={`${th} text-right`}>{T('GMV file video', '视频文件GMV')}</th>
                    <th className={`${th} text-right`}>{T('Đơn · hoàn (file)', '订单 · 退款')}</th>
                    <th className={`${th} text-right`}>{T('GMV đơn Video (file đơn)', '订单文件视频GMV')}</th>
                    <th className={th}>{T('Kết quả', '结果')}</th>
                  </tr>
                </thead>
                <tbody>
                  {kolCompare.rows.map(r => (
                    <tr key={r.handle} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 px-2">
                        <div className="font-medium">{r.name || r.handle}</div>
                        <div className="text-xs text-slate-500">@{r.handle}</div>
                      </td>
                      <td className="py-2 px-2 text-slate-600">{r.staff}</td>
                      <td className="py-2 px-2 text-right">{money(r.staffGmv)}</td>
                      <td className="py-2 px-2 text-right">{r.fileGmv ? money(r.fileGmv) : '—'}</td>
                      <td className="py-2 px-2 text-right text-slate-600">
                        {r.fileOrders || '—'}
                        {r.fileRefund ? <span className="text-rose-700"> · {short(r.fileRefund)}</span> : ''}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-600">{r.orderGross ? money(r.orderGross) : '—'}</td>
                      <td className="py-2 px-2">
                        <MatchBadge m={r.match} d={r.match === 'bad' && !r.fileGmv ? null : r.diff} />
                        {r.match === 'bad' && !r.fileGmv && kolCompare.hasFile && (
                          <div className="text-[11px] text-rose-700 mt-0.5">{T('Không có trong file', '文件中无此达人')}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {kolCompare.rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-400">
                        {T('Team BD chưa nhập GMV KOL/KOC nào trong tháng này.', '本月BD团队尚未录入达人GMV。')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {kolCompare.unclaimed.length > 0 && (
              <div className="mt-6">
                <h4 className="text-sm font-semibold text-slate-900">
                  {T(
                    `KOC có doanh thu trong file nhưng team chưa nhập (${kolCompare.unclaimed.length})`,
                    `文件中有销售额但团队未录入的达人（${kolCompare.unclaimed.length}）`
                  )}
                </h4>
                <div className="overflow-x-auto mt-2">
                  <table className="w-full text-sm tabular-nums">
                    <thead>
                      <tr className="text-left border-b border-slate-200">
                        <th className={th}>{T('KOC/KOL', '达人')}</th>
                        <th className={`${th} text-right`}>{T('GMV file', '文件GMV')}</th>
                        <th className={`${th} text-right`}>{T('Đơn', '订单')}</th>
                        <th className={`${th} text-right`}>{T('Video', '视频')}</th>
                        <th className={`${th} text-right`}>{T('Tiền hoàn', '退款')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {kolCompare.unclaimed.slice(0, 15).map(u => (
                        <tr key={u.handle} className="border-b border-slate-100 last:border-0">
                          <td className="py-1.5 px-2">@{u.handle}</td>
                          <td className="py-1.5 px-2 text-right">{money(u.gmv)}</td>
                          <td className="py-1.5 px-2 text-right">{u.orders}</td>
                          <td className="py-1.5 px-2 text-right">{u.videos}</td>
                          <td className={`py-1.5 px-2 text-right ${u.refund ? 'text-rose-700' : 'text-slate-400'}`}>{u.refund ? short(u.refund) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {kolCompare.unclaimed.length > 15 && (
                    <p className="text-xs text-slate-500 mt-2">
                      {T(`Xem đủ ${kolCompare.unclaimed.length} KOC trong file so sánh xuất ra.`, `完整 ${kolCompare.unclaimed.length} 位达人见导出文件。`)}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Upload history */}
          <div className={card}>
            <h3 className="text-[15px] font-semibold text-slate-900 mb-3">{T('File đã tải lên trong tháng', '本月已上传文件')}</h3>
            {monthUploads.length === 0 ? (
              <p className="text-sm text-slate-500">{T('Chưa có file nào.', '暂无文件。')}</p>
            ) : (
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-left border-b border-slate-200">
                    <th className={th}>{T('Loại', '类型')}</th>
                    <th className={th}>{T('Cửa hàng', '店铺')}</th>
                    <th className={th}>{T('Khoảng ngày', '日期')}</th>
                    <th className={`${th} text-right`}>{T('Số dòng', '行数')}</th>
                    <th className={th}>{T('Người tải · lúc', '上传人 · 时间')}</th>
                  </tr>
                </thead>
                <tbody>
                  {monthUploads.map(u => (
                    <tr key={u.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-1.5 px-2">{u.kind === 'orders' ? T('Đơn hàng', '订单') : u.kind === 'ads' ? T('Chi phí quảng cáo', '广告费') : T('Video affiliate', '达人视频')}</td>
                      <td className="py-1.5 px-2">{storeName(u.storeId)}</td>
                      <td className="py-1.5 px-2">
                        {fmtDay(u.from)}–{fmtDay(u.to)}
                      </td>
                      <td className="py-1.5 px-2 text-right">{(u.rows || 0).toLocaleString('vi-VN')}</td>
                      <td className="py-1.5 px-2 text-slate-500">
                        {u.by} · {(u.at || '').slice(0, 16).replace('T', ' ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* Upload dialog */}
      {upload && (
        <div className="fixed inset-0 bg-black/30 z-[60] flex items-center justify-center p-4" onClick={() => !busy && setUpload(null)}>
          <div className="bg-white rounded-lg w-full max-w-md p-6 space-y-4 shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-slate-900">
              {upload.kind === 'orders' ? T('Tải file đơn hàng', '上传订单文件') : T('Tải file video affiliate', '上传达人视频文件')}
            </h3>
            <p className="text-sm text-slate-500">
              {upload.kind === 'orders'
                ? T(
                    'File xuất từ Seller Center (Đơn hàng → Xuất). Tải theo ngày, theo tuần hay cả tháng đều được: đơn nào có rồi thì cập nhật trạng thái hủy/hoàn mới nhất, đơn mới thì cộng thêm, đơn nằm ở tháng nào tính vào tháng đó. Thông tin người mua không được lưu.',
                    '从卖家中心导出的订单文件。按天、按周或按月上传均可：已有订单更新最新取消/退款状态，新订单累加，按订单日期计入对应月份。不保存买家信息。'
                  )
                : T(
                    'File từ Affiliate Center: danh sách video (Video Analysis) hoặc danh sách nhà sáng tạo (达人名称, 达人归因 GMV…). Tải theo ngày, tuần hay tháng đều được. Khoảng ngày lấy theo tên file (…_20261213-20261219 hoặc …_t11), không có thì lấy tháng đang xem, kiểm tra lại bên dưới. Các khoảng ngày khác nhau được cộng dồn; file mới trùng ngày với file cũ thì thay file cũ.',
                    '联盟中心文件：视频列表（视频分析）或达人列表（达人名称、达人归因 GMV…）。可按天、按周或按月上传。日期范围取自文件名（…_20261213-20261219 或 …_t11），否则取当前查看的月份，请在下方核对。不同日期范围累加；与旧文件日期重叠时替换旧文件。'
                  )}
            </p>
            <label className="block">
              <span className="text-xs text-slate-500">{T('Cửa hàng', '店铺')} *</span>
              <select
                value={upload.storeId}
                onChange={e => setUpload(u => (u ? { ...u, storeId: e.target.value } : u))}
                className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm bg-white"
              >
                <option value="">—</option>
                {stores.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={e => {
                  const f = e.target.files?.[0] || null;
                  // Period from the file name; otherwise the month being viewed (change it below if needed).
                  const p = f ? periodFromName(f.name) || (upload.kind === 'videos' ? monthPeriod(month) : null) : null;
                  setUpload(u => (u ? { ...u, file: f, from: p?.from || u.from, to: p?.to || u.to } : u));
                }}
                className="block w-full text-sm"
              />
            </div>
            {upload.kind === 'videos' && (
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-slate-500">{T('Từ ngày', '开始日期')}</span>
                  <input type="date" value={upload.from} onChange={e => setUpload(u => (u ? { ...u, from: e.target.value } : u))} className="mt-1 w-full border border-slate-300 rounded-md px-2 py-2 text-sm" />
                </label>
                <label className="block">
                  <span className="text-xs text-slate-500">{T('Đến ngày', '结束日期')}</span>
                  <input type="date" value={upload.to} onChange={e => setUpload(u => (u ? { ...u, to: e.target.value } : u))} className="mt-1 w-full border border-slate-300 rounded-md px-2 py-2 text-sm" />
                </label>
              </div>
            )}
            {busy && <p className="text-sm text-[#1d6ae5]">{busy}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setUpload(null)} disabled={!!busy} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
                {T('Hủy', '取消')}
              </button>
              <button
                onClick={runUpload}
                disabled={!!busy || !upload.file || !upload.storeId || (upload.kind === 'videos' && !(upload.from && upload.to))}
                className="px-5 py-2 text-sm bg-[#1d6ae5] text-white rounded-md disabled:opacity-50"
              >
                {T('Tải lên', '上传')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
