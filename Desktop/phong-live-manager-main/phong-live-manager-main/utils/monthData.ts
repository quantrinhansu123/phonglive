import { useEffect, useState } from 'react';
import { fetchAffiliateVideos, fetchShopOrders, fetchShopSummary, fetchShopUploads, saveShopSummary } from '../services/dataService';
import type { AffiliateVideo, ShopOrderLine } from './shopImport';
import { isCurrent, StoreMonthSummary, summarizeLines } from './shopSummary';

/*
 * One place that reads a month's store files (order totals + affiliate) for the Dashboard and
 * Tổng quan cửa hàng, so both pages always show the same numbers.
 */

const num = (v: unknown) => Number(v) || 0;

export interface StoreRevenue {
  gross: number; // tổng tiền hàng (file đơn hàng)
  net: number; // thực nhận
  cancel: number;
  refund: number;
  orders: number;
  live: number; // shop's own LIVE channel (minus what KOCs sold live)
  video: number; // shop's own videos (minus KOC videos)
  card: number; // product card + other (minus KOC product card)
  aff: number; // KOC revenue
}

/** Affiliate records of one store to use: the creator file if there is one, otherwise the video list. */
export const affRecords = (recs?: Record<string, AffiliateVideo>) => {
  const all = Object.values(recs || {});
  const useCreators = all.some(v => v.kind === 'creator');
  return all.filter(v => (useCreators ? v.kind === 'creator' : v.kind !== 'creator'));
};

/** Revenue of one store for the month from its order file, split by source. */
export const storeRevenue = (s: StoreMonthSummary, recs?: Record<string, AffiliateVideo>): StoreRevenue => {
  const k = { live: 0, video: 0, card: 0 };
  affRecords(recs).forEach(v => {
    if (v.kind === 'creator') {
      k.live += num(v.lg);
      k.video += num(v.vg);
      k.card += num(v.cg);
    } else k.video += num(v.gmv);
  });
  const chLive = num(s.ch?.live?.gross);
  const chVideo = num(s.ch?.video?.gross);
  const chCard = num(s.ch?.card?.gross) + num(s.ch?.other?.gross);
  const live = Math.max(0, chLive - k.live);
  const video = Math.max(0, chVideo - k.video);
  const card = Math.max(0, chCard - k.card);
  const gross = num(s.gross);
  return {
    gross,
    net: num(s.net),
    cancel: num(s.cancel),
    refund: num(s.refund),
    orders: num(s.orders),
    live,
    video,
    card,
    aff: Math.max(0, gross - live - video - card),
  };
};

/** Total KOC revenue of a store from its affiliate file. */
export const affTotal = (recs?: Record<string, AffiliateVideo>) => affRecords(recs).reduce((a, v) => a + num(v.gmv), 0);

/**
 * Loads the month's order totals and affiliate files. Totals missing for an uploaded order file
 * (uploads made before totals were saved) are built once from that store's order lines and saved.
 */
export const useMonthStoreData = (month: string, enabled = true) => {
  const [summaries, setSummaries] = useState<Record<string, StoreMonthSummary>>({});
  const [affiliate, setAffiliate] = useState<Record<string, Record<string, AffiliateVideo>>>({});
  const [uploads, setUploads] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!enabled || !month) return;
    let stop = false;
    setLoaded(false);
    (async () => {
      const [sum, aff, up] = await Promise.all([
        fetchShopSummary(month).catch(() => ({})),
        fetchAffiliateVideos(month).catch(() => ({})),
        fetchShopUploads().catch(() => []),
      ]);
      if (stop) return;
      let s = (sum || {}) as Record<string, StoreMonthSummary>;
      setSummaries(s);
      setAffiliate((aff || {}) as any);
      setUploads(up);
      setLoaded(true);
      const need = new Set<string>();
      up.forEach((u: any) => {
        if (u.kind !== 'orders' || !u.storeId) return;
        if ((u.from || '').slice(0, 7) === month || (u.to || '').slice(0, 7) === month) need.add(u.storeId);
      });
      for (const sid of need) {
        if (stop) return;
        if (isCurrent(s[sid])) continue;
        setBusy(true);
        try {
          const o = await fetchShopOrders(month, sid);
          const list = Object.values(o[sid] || {}) as ShopOrderLine[];
          if (!list.length) continue;
          const one = summarizeLines(list);
          saveShopSummary(month, sid, one).catch(() => {});
          s = { ...s, [sid]: one };
          if (!stop) setSummaries(s);
        } catch {
          /* skip this store */
        }
      }
      if (!stop) setBusy(false);
    })();
    return () => {
      stop = true;
    };
  }, [month, enabled]);

  return { summaries, affiliate, uploads, busy, loaded };
};
