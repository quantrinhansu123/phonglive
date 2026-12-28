import type { ShopOrderLine } from './shopImport';

/*
 * Small monthly totals of a store's order file, saved next to the order lines
 * (shop_summary/{YYYY-MM}/{storeId}) so the Dashboard does not have to download every order line.
 * Built from the same lines and the same rules as the "Tổng kết tháng" page.
 */

export interface ChannelTotals {
  orders: number;
  gross: number; // tiền hàng trước hủy/hoàn
  cancel: number;
  refund: number;
  net: number; // gross − cancel − refund
}

/** Version of the stored totals; older ones are rebuilt from the order lines. */
export const SUMMARY_VERSION = 3;

/** Revenue of one creator account for one SKU: [creator, sku, gross, net, orders, channel] */
export type CreatorSku = [string, string, number, number, number, string];

/** Per SKU: [sku, quantity sold (not cancelled, minus returned), revenue of those lines] */
export type SkuQty = [string, number, number];

export interface StoreMonthSummary {
  v?: number;
  lines: number; // number of order lines it was built from (rebuilt when this changes)
  orders: number;
  gross: number;
  cancel: number;
  cancelOrders: number;
  refund: number;
  returnOrders: number;
  net: number;
  from: string;
  to: string;
  ch: Record<'live' | 'video' | 'card' | 'other', ChannelTotals>;
  cs?: CreatorSku[]; // per creator account (达人) and SKU: who sold what
  sq?: SkuQty[]; // per SKU: quantity kept by buyers and its revenue (for cost of goods)
  at: string;
}

export const isCurrent = (s?: StoreMonthSummary | null) => !!s && (s.v || 0) >= SUMMARY_VERSION;

export const summarizeLines = (lines: ShopOrderLine[]): StoreMonthSummary => {
  const all = new Set<string>();
  const cancelOrders = new Set<string>();
  const returnOrders = new Set<string>();
  const chOrders: Record<string, Set<string>> = {};
  const ch: StoreMonthSummary['ch'] = {
    live: { orders: 0, gross: 0, cancel: 0, refund: 0, net: 0 },
    video: { orders: 0, gross: 0, cancel: 0, refund: 0, net: 0 },
    card: { orders: 0, gross: 0, cancel: 0, refund: 0, net: 0 },
    other: { orders: 0, gross: 0, cancel: 0, refund: 0, net: 0 },
  };
  const cs = new Map<string, { cr: string; sku: string; g: number; n: number; o: Set<string>; ch: string }>();
  const sq = new Map<string, { q: number; a: number }>();
  let gross = 0;
  let cancel = 0;
  let refund = 0;
  let from = '';
  let to = '';
  lines.forEach(l => {
    const key = (ch[l.ch as keyof typeof ch] ? l.ch : 'other') as keyof typeof ch;
    const c = ch[key];
    all.add(l.o);
    (chOrders[key] ||= new Set()).add(l.o);
    gross += l.a;
    c.gross += l.a;
    if (l.d && (!from || l.d < from)) from = l.d;
    if (l.d && (!to || l.d > to)) to = l.d;
    if (l.cr) {
      const k = `${l.cr}\u0000${l.sku}`;
      const c = cs.get(k) || { cr: l.cr, sku: l.sku || '', g: 0, n: 0, o: new Set<string>(), ch: l.ch };
      c.g += l.a;
      if (l.x !== 'cancel') c.n += l.a - (l.ra || 0);
      c.o.add(l.o);
      cs.set(k, c);
    }
    if (l.x !== 'cancel') {
      const k = l.sku || '';
      const v = sq.get(k) || { q: 0, a: 0 };
      v.q += Math.max(0, (Number(l.q) || 0) - (Number(l.rq) || 0));
      v.a += l.a;
      sq.set(k, v);
    }
    if (l.x === 'cancel') {
      cancelOrders.add(l.o);
      cancel += l.a;
      c.cancel += l.a;
    } else if (l.x === 'return' || l.ra > 0) {
      if (l.x === 'return') returnOrders.add(l.o);
      refund += l.ra;
      c.refund += l.ra;
    }
  });
  (Object.keys(ch) as (keyof typeof ch)[]).forEach(k => {
    ch[k].orders = chOrders[k]?.size || 0;
    ch[k].net = ch[k].gross - ch[k].cancel - ch[k].refund;
  });
  return {
    v: SUMMARY_VERSION,
    cs: [...cs.values()].map(c => [c.cr, c.sku, Math.round(c.g), Math.round(c.n), c.o.size, c.ch] as CreatorSku),
    sq: [...sq.entries()].map(([k, v]) => [k, v.q, Math.round(v.a)] as SkuQty),
    lines: lines.length,
    orders: all.size,
    gross,
    cancel,
    cancelOrders: cancelOrders.size,
    refund,
    returnOrders: returnOrders.size,
    net: gross - cancel - refund,
    from,
    to,
    ch,
    at: new Date().toISOString(),
  };
};
