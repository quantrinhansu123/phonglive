import { KolCollab, Product } from '../types';
import type { StoreMonthSummary } from './shopSummary';

/*
 * Splits KOC revenue from the store order files by BD staff, order by order:
 * every order line carries the creator account (达人) and the SKU. The revenue of a
 * (creator, SKU) goes to the BD person who entered that KOC for that product.
 *   1. Creator is one of the shop's own accounts → "shop's own" (not KOC).
 *   2. No BD entry for the creator → "KOC not taken by anyone".
 *   3. A BD entry for this creator and this product (same store first) → that person.
 *   4. Only one BD person has this creator → that person (product not matched but it is their KOC).
 *   5. Several people, none for this product → "not decided", listed for the admin to sort out.
 * Revenue is the net amount (cancelled orders and refunds taken off).
 */

export const handleOf = (s?: string) => (s || '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, '');
const key = (s: string) => s.toLowerCase().replace(/[\s()（）[\]【】,，.\-_/]/g, '');

/** Catalog product a BD entry refers to (entries made from the picker use the exact catalog name). */
export const productIdOfName = (name: string | undefined, products: Product[]) => {
  const t = key(name || '');
  if (!t) return undefined;
  const exact = products.find(p => key(p.name) === t);
  if (exact) return exact.id;
  const zhOf = (n: string) => (n.match(/[（(]([^()（）]*[\u4e00-\u9fff][^()（）]*)[)）]?/) || [])[1] || '';
  const hits = products.filter(p => {
    const zh = key(zhOf(p.name));
    const vi = key(p.name.replace(/[（(].*$/, ''));
    return (zh && (t.includes(zh) || zh.includes(t))) || (vi.length > 6 && (t.includes(vi) || vi.includes(t)));
  });
  return hits.length === 1 ? hits[0].id : undefined;
};

/** Words of a product text: Vietnamese without accents, Chinese as 2-character pieces. */
const STOP = new Set(['aokemeng', 'chai', 'tui', 'can', 'huong', 'hoa', 'ml', 'kg', 'nuoc', 'combo', 'set', 'loai', 'cho', 'va', 'the', 'cua']);
export const textWords = (t: string) => {
  const s = (t || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
  const out = new Set<string>();
  s.split(/[^a-z0-9]+/).forEach(w => w.length > 1 && !STOP.has(w) && out.add(w));
  ((s.match(/[\u4e00-\u9fff]+/g) || []) as string[]).forEach(run => {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  });
  return out;
};
const overlap = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  a.forEach(w => b.has(w) && n++);
  return n;
};

export interface StaffRow {
  staff: string;
  net: number;
  gross: number;
  orders: number;
  kocs: Set<string>;
  products: Set<string>;
  matchedByProduct: number; // revenue matched on product
  matchedByName: number; // revenue matched by comparing product names (no SKU link)
  byKoc: Record<string, { creator: string; net: number; orders: number }>; // revenue per creator handle
}
export interface UnclearRow {
  creator: string;
  sku: string;
  productId?: string;
  storeId: string;
  net: number;
  orders: number;
  candidates: string[];
}
export interface Attribution {
  totalNet: number; // all orders that carry a creator account
  own: number; // shop's own accounts
  staff: Record<string, StaffRow>;
  unclear: UnclearRow[];
  unclearNet: number;
  noBd: Record<string, { creator: string; net: number; orders: number; stores: Set<string> }>;
  noBdNet: number;
  unmappedSkuNet: number; // revenue whose SKU is not linked to a catalog product yet
  hasDetail: boolean; // the month's totals include per-creator detail
  sources: { orderStores: string[]; affiliateStores: string[] }; // which uploaded files were used
}

export const attributeKoc = (
  summaries: Record<string, StoreMonthSummary | undefined>,
  storeIds: string[] | null, // null = all
  kols: KolCollab[],
  redIds: Set<string>,
  products: Product[],
  skuMap: Record<string, string>,
  shopAccounts: Record<string, string[]>,
  skuTitles: Record<string, string> = {},
  affiliate: Record<string, Record<string, any>> = {} // affiliate files of the month, for stores without an order file
): Attribution => {
  const out: Attribution = {
    totalNet: 0,
    own: 0,
    staff: {},
    unclear: [],
    unclearNet: 0,
    noBd: {},
    noBdNet: 0,
    unmappedSkuNet: 0,
    hasDetail: false,
    sources: { orderStores: [], affiliateStores: [] },
  };

  // BD entries by creator, oldest first (the first person to enter a KOC + product keeps it)
  const byCreator = new Map<string, { staff: string; storeId: string; pid?: string; at: string; words: Set<string> }[]>();
  kols
    .filter(k => k.id && !redIds.has(k.id) && handleOf(k.creatorId))
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
    .forEach(k => {
      const h = handleOf(k.creatorId);
      const list = byCreator.get(h) || [];
      list.push({ staff: k.staffName || '—', storeId: k.storeId || '', pid: productIdOfName(k.productName, products), at: k.createdAt || '', words: textWords(k.productName || '') });
      byCreator.set(h, list);
    });
  const own = new Set<string>();
  Object.entries(shopAccounts || {}).forEach(([sid, list]) => (list || []).forEach(h => own.add(`${sid}|${handleOf(h)}`)));

  const unclear = new Map<string, UnclearRow>();
  // Per store: the order file (creator + SKU per order) when uploaded; otherwise the affiliate file
  // (creator totals, no SKU: split by creator only).
  const detail: Record<string, [string, string, number, number, number][]> = {};
  Object.entries(summaries).forEach(([sid, s]) => {
    if (!s?.cs || (storeIds && !storeIds.includes(sid))) return;
    detail[sid] = s.cs.map(([cr, sku, g, n, o]) => [cr, sku, g, n, o]);
    out.sources.orderStores.push(sid);
  });
  Object.entries(affiliate || {}).forEach(([sid, recs]) => {
    if (detail[sid] || (storeIds && !storeIds.includes(sid))) return;
    const all = Object.values(recs || {});
    if (!all.length) return;
    const useCreators = all.some((v: any) => v.kind === 'creator');
    detail[sid] = all
      .filter((v: any) => (useCreators ? v.kind === 'creator' : v.kind !== 'creator'))
      .map((v: any) => [v.cr || '', v.kind === 'creator' ? '' : v.pid || '', Number(v.gmv) || 0, (Number(v.gmv) || 0) - (Number(v.ref) || 0), Number(v.ord) || 0]);
    out.sources.affiliateStores.push(sid);
  });
  Object.entries(detail).forEach(([sid, rows]) => {
    out.hasDetail = true;
    rows.forEach(([cr, sku, gross, net, orders]) => {
      if (!cr) return;
      const h = handleOf(cr);
      out.totalNet += net;
      if (own.has(`${sid}|${h}`)) {
        out.own += net;
        return;
      }
      const pid = skuMap[sku];
      if (!pid) out.unmappedSkuNet += net;
      const entries = byCreator.get(h) || [];
      if (!entries.length) {
        const x = (out.noBd[h] ||= { creator: cr, net: 0, orders: 0, stores: new Set() });
        x.net += net;
        x.orders += orders;
        x.stores.add(sid);
        out.noBdNet += net;
        return;
      }
      const sameStore = entries.filter(e => e.storeId === sid);
      const pool = sameStore.length ? sameStore : entries;
      const byProduct = pid ? pool.find(e => e.pid === pid) || entries.find(e => e.pid === pid) : undefined;
      const people = [...new Set(entries.map(e => e.staff))];
      // Several people and no SKU link: compare each person's product text with the shop's product title.
      let byName: (typeof entries)[number] | undefined;
      if (!byProduct && people.length > 1) {
        const sw = textWords(`${skuTitles[sku] || ''} ${pid ? products.find(p => p.id === pid)?.name || '' : ''}`);
        if (sw.size) {
          const scored = people.map(staff => ({
            staff,
            score: Math.max(0, ...entries.filter(e => e.staff === staff).map(e => overlap(e.words, sw))),
          }));
          scored.sort((a, b) => b.score - a.score);
          if (scored[0].score >= 2 && scored[0].score > (scored[1]?.score || 0)) byName = entries.find(e => e.staff === scored[0].staff);
        }
      }
      const who = byProduct ? byProduct.staff : byName ? byName.staff : people.length === 1 ? people[0] : '';
      if (!who) {
        const k = `${h}|${sku}|${sid}`;
        const u = unclear.get(k) || { creator: cr, sku, productId: pid, storeId: sid, net: 0, orders: 0, candidates: people };
        u.net += net;
        u.orders += orders;
        unclear.set(k, u);
        out.unclearNet += net;
        return;
      }
      const r = (out.staff[who] ||= { staff: who, net: 0, gross: 0, orders: 0, kocs: new Set(), products: new Set(), matchedByProduct: 0, matchedByName: 0, byKoc: {} });
      const bk = (r.byKoc[h] ||= { creator: cr, net: 0, orders: 0 });
      bk.net += net;
      bk.orders += orders;
      r.net += net;
      r.gross += gross;
      r.orders += orders;
      r.kocs.add(h);
      if (pid) r.products.add(pid);
      if (byProduct) r.matchedByProduct += net;
      else if (byName) r.matchedByName += net;
    });
  });
  out.unclear = [...unclear.values()].sort((a, b) => b.net - a.net);
  return out;
};
