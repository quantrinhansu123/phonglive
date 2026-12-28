import * as XLSX from 'xlsx';

/*
 * Reads the files downloaded from TikTok Shop Seller Center, in the browser.
 *  - Orders export ("全部_订单…xlsx" / OrderSKUList): one row per order × SKU.
 *  - Affiliate video analysis ("Video_Analysis_Video_List_YYYYMMDD-YYYYMMDD.xlsx").
 * Buyer details (username, recipient, phone, address) are never read or stored.
 */

// ---------- shared helpers ----------
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

const findCol = (header: unknown[], names: string[]) => {
  const h = header.map(norm);
  for (const n of names) {
    const i = h.indexOf(norm(n));
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = h.findIndex(x => x.includes(norm(n)));
    if (i >= 0) return i;
  }
  return -1;
};

/** "149.947.056₫", "1,234,567", 348333 → number (VND has no decimals) */
export const money = (v: unknown): number => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/[^\d-]/g, '');
  return s ? Number(s) : 0;
};
const int = (v: unknown) => Math.round(money(v));

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** "19/12/2026 23:57" (day first) → "2026-12-19" */
const dateDMY = (v: unknown) => {
  const m = String(v ?? '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return ymd(+m[3], +m[2], +m[1]);
  const iso = String(v ?? '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : '';
};
/** "10/25/2026 06:45" (month first) → "2026-10-25" */
const dateMDY = (v: unknown) => {
  const m = String(v ?? '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return ymd(+m[3], +m[1], +m[2]);
  const iso = String(v ?? '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : '';
};

const readSheet = async (file: File): Promise<unknown[][]> => {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', dense: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: null }) as unknown[][];
};

const fbKey = (s: string) => s.replace(/[.#$\[\]\/]/g, '_');

// ---------- orders ----------
export type OrderChannel = 'live' | 'video' | 'card' | 'other';

/** Compact order line kept in the database (no buyer data). */
export interface ShopOrderLine {
  o: string; // order id
  d: string; // created date YYYY-MM-DD
  st: string; // order status as exported
  x: 'cancel' | 'return' | ''; // cancelled / returned-refunded / normal
  sku: string;
  ss?: string; // Seller SKU (mã SKU người bán), links the line to the product catalog
  q: number; // quantity
  rq: number; // returned quantity
  a: number; // SKU subtotal after discount (GMV of this line)
  ra: number; // order refund amount (on the first line of each order only)
  ch: OrderChannel;
  cr: string; // creator handle
  rs: string; // cancel reason
}

const channelOf = (v: unknown): OrderChannel => {
  const s = norm(v);
  if (s.includes('live') || s.includes('直播')) return 'live';
  if (s.includes('video') || s.includes('视频')) return 'video';
  if (s.includes('card') || s.includes('商品卡')) return 'card';
  return 'other';
};

export interface ParsedOrders {
  lines: Record<string, ShopOrderLine>; // key = orderId_skuId
  products: Record<string, string>; // sku → product name
  sellerSkus: Record<string, string>; // sku id → Seller SKU
  from: string;
  to: string;
  orders: number;
  rows: number;
}

export const parseOrdersFile = async (file: File): Promise<ParsedOrders> => {
  const rows = await readSheet(file);
  const header = rows[0] || [];
  const c = {
    order: findCol(header, ['Order ID', '订单号', 'Mã đơn hàng']),
    status: findCol(header, ['Order Status', '订单状态', 'Trạng thái đơn hàng']),
    ctype: findCol(header, ['Cancelation/Return Type', '取消/退货类型']),
    sku: findCol(header, ['SKU ID']),
    seller: findCol(header, ['Seller SKU', '卖家 SKU', '卖家SKU', 'SKU người bán']),
    variation: findCol(header, ['Variation', '规格', 'Phân loại']),
    product: findCol(header, ['Product Name', '商品名称', 'Tên sản phẩm']),
    qty: findCol(header, ['Quantity', '数量', 'Số lượng']),
    rqty: findCol(header, ['Sku Quantity of return']),
    sub: findCol(header, ['SKU Subtotal After Discount']),
    refund: findCol(header, ['Order Refund Amount']),
    created: findCol(header, ['Created Time', '创建时间']),
    reason: findCol(header, ['Cancel Reason']),
    channel: findCol(header, ['Order Channel']),
    creator: findCol(header, ['Creator Handle']),
  };
  if (c.order < 0 || c.sub < 0 || c.created < 0) {
    throw new Error('Không nhận ra file đơn hàng (thiếu cột Order ID / SKU Subtotal After Discount / Created Time).');
  }
  const lines: Record<string, ShopOrderLine> = {};
  const products: Record<string, string> = {};
  const sellerSkus: Record<string, string> = {};
  const seenOrder = new Set<string>();
  let from = '';
  let to = '';
  // Row 2 of the export is a description row: skip anything without a real order id.
  for (const r of rows.slice(1)) {
    const o = String(r[c.order] ?? '').trim();
    if (!/^\d{6,}$/.test(o)) continue;
    const d = dateDMY(r[c.created]);
    if (!d) continue;
    const ctype = norm(r[c.ctype]);
    const status = String(r[c.status] ?? '');
    const cancelled = ctype.includes('cancel') || /取消|cancel/i.test(status);
    const returned = ctype.includes('return') || ctype.includes('refund') || /退货|退款/.test(status);
    const sku = String(r[c.sku] ?? '').trim() || 'na';
    const first = !seenOrder.has(o);
    seenOrder.add(o);
    lines[fbKey(`${o}_${sku}`)] = {
      o,
      d,
      st: status,
      x: cancelled ? 'cancel' : returned ? 'return' : '',
      sku,
      ...(c.seller >= 0 && String(r[c.seller] ?? '').trim() ? { ss: String(r[c.seller]).trim() } : {}),
      q: int(r[c.qty]),
      rq: c.rqty >= 0 ? int(r[c.rqty]) : 0,
      a: money(r[c.sub]),
      ra: first && c.refund >= 0 ? money(r[c.refund]) : 0,
      ch: channelOf(r[c.channel]),
      cr: String(r[c.creator] ?? '').trim(),
      rs: c.reason >= 0 ? String(r[c.reason] ?? '').slice(0, 80) : '',
    };
    if (!products[fbKey(sku)]) {
      // Product name with the variation in front ("【6kg‑1 túi】…"), so combos can be told apart
      const variation = c.variation >= 0 ? String(r[c.variation] ?? '').trim() : '';
      const name = String(r[c.product] ?? '').trim();
      products[fbKey(sku)] = (variation && !name.includes(variation) ? `${/[【\[]/.test(variation) ? variation : `【${variation}】`} ${name}` : name).slice(0, 110);
    }
    if (c.seller >= 0 && String(r[c.seller] ?? '').trim()) sellerSkus[fbKey(sku)] = String(r[c.seller]).trim();
    if (!from || d < from) from = d;
    if (!to || d > to) to = d;
  }
  return { lines, products, sellerSkus, from, to, orders: seenOrder.size, rows: Object.keys(lines).length };
};

// ---------- affiliate videos ----------
export interface AffiliateVideo {
  v: string; // video id
  cr: string; // creator name / handle
  pd: string; // publish date
  pid: string; // product id
  gmv: number; // affiliate attributed GMV
  ord: number; // attributed orders
  qty: number; // items sold
  ref: number; // refund amount
  refq: number; // refunded items
  com: number; // estimated commission
  from: string; // report period
  to: string;
  // Creator summary files (达人 list) only: one record per creator, no video id
  kind?: 'creator';
  nv?: number; // videos
  nl?: number; // lives
  lg?: number; // live GMV
  vg?: number; // video GMV
  cg?: number; // product card GMV
}

export interface ParsedVideos {
  videos: Record<string, AffiliateVideo>; // key = period_videoId, or cr_<creator> for creator files
  from: string;
  to: string;
  rows: number;
  kind?: 'creator';
}

/** Period from a file name like "…_20261213-20261219.xlsx" */
/** Whole month as a period. */
export const monthPeriod = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
};

/** Period from the file name: "…_20261213-20261219", or a month such as "warm_t11", "tháng 11", "T11-2026". */
export const periodFromName = (name: string): { from: string; to: string } | null => {
  const m = name.match(/(\d{4})(\d{2})(\d{2})\s*[-_~]\s*(\d{4})(\d{2})(\d{2})/);
  if (m) return { from: `${m[1]}-${m[2]}-${m[3]}`, to: `${m[4]}-${m[5]}-${m[6]}` };
  const plainName = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const t = plainName.match(/(?:^|[^a-z])(?:t|thang|th)\s*[._-]?\s*(\d{1,2})(?:\s*[._/-]\s*(\d{4}))?(?!\d)/);
  if (t) {
    const mo = Number(t[1]);
    if (mo >= 1 && mo <= 12) {
      const now = new Date();
      // Without a year: this year, or last year if that month has not come yet.
      const y = t[2] ? Number(t[2]) : mo > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear();
      return monthPeriod(`${y}-${String(mo).padStart(2, '0')}`);
    }
  }
  return null;
};

export const parseVideoFile = async (file: File, period: { from: string; to: string }): Promise<ParsedVideos> => {
  const rows = await readSheet(file);
  const header = rows[0] || [];
  const c = {
    id: findCol(header, ['视频 ID', 'Video ID', 'ID video']),
    creator: findCol(header, ['达人名称', 'Creator name', 'Creator', 'Tên nhà sáng tạo']),
    date: findCol(header, ['发布日期', 'Post date', 'Ngày đăng']),
    product: findCol(header, ['商品 ID', 'Product ID']),
    gmv: findCol(header, ['联盟视频归因 GMV', 'Affiliate video attributed GMV', 'GMV']),
    orders: findCol(header, ['归因于视频的订单数', 'Video attributed orders', 'Orders']),
    qty: findCol(header, ['视频归因成交件数', 'Items sold']),
    refund: findCol(header, ['退款金额', 'Refund amount']),
    refq: findCol(header, ['已退款的商品件数', 'Refunded items']),
    com: findCol(header, ['预计佣金', 'Estimated commission']),
  };
  // Creator summary file (Affiliate Center → 达人 list): one row per creator, no video id.
  const total = findCol(header, ['达人归因 GMV', 'Creator attributed GMV', 'Affiliate GMV']);
  if (c.id < 0 && c.creator >= 0 && total >= 0) {
    const cc = {
      live: findCol(header, ['达人直播归因 GMV', 'Live attributed GMV']),
      video: findCol(header, ['联盟视频归因 GMV', 'Affiliate video attributed GMV']),
      card: findCol(header, ['联盟商品卡归因 GMV', 'Product card attributed GMV']),
      orders: findCol(header, ['归因订单数', 'Attributed orders']),
      qty: findCol(header, ['达人归因成交件数', 'Items sold']),
      refund: findCol(header, ['退款金额', 'Refund amount']),
      refq: findCol(header, ['已退款的商品件数', 'Refunded items']),
      com: findCol(header, ['预计佣金', 'Estimated commission']),
      nv: findCol(header, ['视频数', 'Videos']),
      nl: findCol(header, ['直播数', 'LIVEs', 'Lives']),
    };
    const out: Record<string, AffiliateVideo> = {};
    for (const r of rows.slice(1)) {
      const cr = String(r[c.creator] ?? '').trim();
      if (!cr) continue; // skips the description row
      const key = fbKey(`cr_${period.from}_${period.to}_${cr.toLowerCase().replace(/^@/, '')}`); // one record per creator and per file period (daily / weekly / monthly files)
      const rec: AffiliateVideo = {
        kind: 'creator',
        v: '',
        cr,
        pd: '',
        pid: '',
        gmv: money(r[total]),
        ord: cc.orders >= 0 ? int(r[cc.orders]) : 0,
        qty: cc.qty >= 0 ? int(r[cc.qty]) : 0,
        ref: cc.refund >= 0 ? money(r[cc.refund]) : 0,
        refq: cc.refq >= 0 ? int(r[cc.refq]) : 0,
        com: cc.com >= 0 ? money(r[cc.com]) : 0,
        nv: cc.nv >= 0 ? int(r[cc.nv]) : 0,
        nl: cc.nl >= 0 ? int(r[cc.nl]) : 0,
        lg: cc.live >= 0 ? money(r[cc.live]) : 0,
        vg: cc.video >= 0 ? money(r[cc.video]) : 0,
        cg: cc.card >= 0 ? money(r[cc.card]) : 0,
        from: period.from,
        to: period.to,
      };
      // Same creator twice in a file: add up.
      const prev = out[key];
      if (prev) {
        (['gmv', 'ord', 'qty', 'ref', 'refq', 'com', 'nv', 'nl', 'lg', 'vg', 'cg'] as const).forEach(f => ((prev as any)[f] = ((prev as any)[f] || 0) + ((rec as any)[f] || 0)));
      } else out[key] = rec;
    }
    return { videos: out, from: period.from, to: period.to, rows: Object.keys(out).length, kind: 'creator' };
  }
  if (c.id < 0 || c.creator < 0 || c.gmv < 0) {
    throw new Error(
      'Không nhận ra file affiliate. App đọc được 2 loại: danh sách video (có cột 视频 ID) hoặc danh sách nhà sáng tạo (có cột 达人名称 và 达人归因 GMV).'
    );
  }
  const videos: Record<string, AffiliateVideo> = {};
  for (const r of rows.slice(1)) {
    const v = String(r[c.id] ?? '').trim();
    if (!/^\d{6,}$/.test(v)) continue; // skips the description row
    const pid = c.product >= 0 ? String(r[c.product] ?? '').trim() : '';
    videos[fbKey(`${period.from}_${period.to}_${v}_${pid}`)] = {
      v,
      cr: String(r[c.creator] ?? '').trim(),
      pd: c.date >= 0 ? dateMDY(r[c.date]) : '',
      pid,
      gmv: money(r[c.gmv]),
      ord: c.orders >= 0 ? int(r[c.orders]) : 0,
      qty: c.qty >= 0 ? int(r[c.qty]) : 0,
      ref: c.refund >= 0 ? money(r[c.refund]) : 0,
      refq: c.refq >= 0 ? int(r[c.refq]) : 0,
      com: c.com >= 0 ? money(r[c.com]) : 0,
      from: period.from,
      to: period.to,
    };
  }
  return { videos, from: period.from, to: period.to, rows: Object.keys(videos).length };
};

/** Split records by month (YYYY-MM) using a date getter. */
export const byMonth = <T,>(recs: Record<string, T>, dateOf: (r: T) => string) => {
  const out: Record<string, Record<string, T>> = {};
  for (const [k, r] of Object.entries(recs)) {
    const m = dateOf(r).slice(0, 7);
    if (!m) continue;
    (out[m] ||= {})[k] = r;
  }
  return out;
};

/** Workbook with several sheets, downloaded in the browser. */
export const exportSheets = (sheets: { name: string; rows: Record<string, unknown>[] }[], filename: string) => {
  const wb = XLSX.utils.book_new();
  sheets.forEach(s => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s.rows.length ? s.rows : [{}]), s.name.slice(0, 31)));
  XLSX.writeFile(wb, filename);
};

/**
 * Links TikTok SKU ids to catalog products by Seller SKU (the code in the product list):
 *   exact code → that product, 1 unit; "CODE*3" without its own catalog entry → product CODE, 3 units.
 */
export const matchSellerSkus = (sellerSkus: Record<string, string>, products: { id: string; sku?: string }[]) => {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');
  const byCode = new Map<string, string>();
  products.forEach(p => p.sku && byCode.set(norm(p.sku), p.id));
  const map: Record<string, string> = {};
  const pack: Record<string, number> = {};
  Object.entries(sellerSkus).forEach(([skuId, code]) => {
    const c = norm(code);
    if (byCode.has(c)) {
      map[skuId] = byCode.get(c)!;
      pack[skuId] = 1;
      return;
    }
    const m = c.match(/^(.+?)\s*[*x×]\s*(\d+)$/);
    if (m && byCode.has(m[1])) {
      map[skuId] = byCode.get(m[1])!;
      pack[skuId] = Number(m[2]);
    }
  });
  return { map, pack };
};
