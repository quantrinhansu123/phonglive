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

export interface StoreMonthSummary {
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
  at: string;
}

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
