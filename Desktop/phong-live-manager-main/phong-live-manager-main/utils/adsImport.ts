import * as XLSX from 'xlsx';

/*
 * TikTok Ads (GMV Max) exports:
 *  - "Campaign overview data_YYYYMMDD - YYYYMMDD": one row per day (By Day, Cost, SKU orders, Gross revenue, ROI, Currency)
 *  - "Live campaign data_YYYY-MM-DD - YYYY-MM-DD" / product campaign data: one row per campaign
 *    (Campaign ID, Campaign name, Cost, Net Cost, Gross revenue, ROI, SKU orders, LIVE views, Currency)
 * Money is converted to VND with the exchange rate given at upload when the file is in USD.
 */

export interface AdDay {
  d: string; // YYYY-MM-DD
  cost: number; // VND
  gross: number; // VND
  orders: number;
}
export interface AdCampaign {
  id: string;
  name: string;
  type: 'live' | 'product';
  cost: number; // VND
  gross: number; // VND
  orders: number;
  views: number;
  target: string; // KOC handle or shop name read from the campaign name
  from: string;
  to: string;
}
export interface ParsedAds {
  kind: 'daily' | 'campaigns';
  currency: string;
  days: AdDay[];
  campaigns: AdCampaign[];
  from: string;
  to: string;
  costOriginal: number; // total cost in the file's currency
}

const num = (v: unknown) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/,/g, '').trim();
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
};

/** Period in the file name: 2026-11-01 - 2026-11-30 or 20261101 - 20261130. */
export const adPeriodFromName = (name: string) => {
  let m = name.match(/(\d{4})-(\d{2})-(\d{2})\s*[-_~]\s*(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { from: `${m[1]}-${m[2]}-${m[3]}`, to: `${m[4]}-${m[5]}-${m[6]}` };
  m = name.match(/(\d{4})(\d{2})(\d{2})\s*[-_~]\s*(\d{4})(\d{2})(\d{2})/);
  if (m) return { from: `${m[1]}-${m[2]}-${m[3]}`, to: `${m[4]}-${m[5]}-${m[6]}` };
  return null;
};

/** Who the campaign promotes: "GMV Max live KOC Huemenhacua" → huemenhacua; "…_Gross revenue_mebongbaoreview" → mebongbaoreview;
 *  "…_Tidy Home Daily Essentials_20261125143935" → Tidy Home Daily Essentials. */
export const campaignTarget = (name: string) => {
  const koc = name.match(/\bKOC\s+@?([\w.]+)/i);
  if (koc) return koc[1].toLowerCase();
  const parts = name.split('_').map(p => p.trim()).filter(Boolean);
  while (parts.length && /^\d{8,}$/.test(parts[parts.length - 1])) parts.pop();
  const last = parts[parts.length - 1] || '';
  if (/gross revenue|gmv max|roi/i.test(last)) return '';
  return /\s/.test(last) ? last : last.replace(/^@/, '').toLowerCase();
};

export const parseAdsFile = async (file: File, rate: number, fallback: { from: string; to: string }): Promise<ParsedAds> => {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  const header = (rows[0] || []).map(h => String(h).trim().toLowerCase());
  const col = (...names: string[]) => {
    for (const n of names) {
      const i = header.indexOf(n.toLowerCase());
      if (i >= 0) return i;
    }
    for (const n of names) {
      const i = header.findIndex(h => h.startsWith(n.toLowerCase()));
      if (i >= 0) return i;
    }
    return -1;
  };
  const cur = col('Currency');
  const currency = String((rows[1] || [])[cur] || 'VND').trim().toUpperCase() || 'VND';
  const k = currency === 'VND' ? 1 : rate;
  if (currency !== 'VND' && !(rate > 0)) throw new Error(`File tính bằng ${currency}, cần nhập tỷ giá đổi sang VND.`);
  const period = adPeriodFromName(file.name) || fallback;

  const day = col('By Day', 'Date', 'Ngày');
  if (day >= 0) {
    const c = { cost: col('Cost', 'Chi phí'), orders: col('SKU orders (Current shop)', 'SKU orders'), gross: col('Gross revenue (Current shop)', 'Gross revenue') };
    const days: AdDay[] = [];
    let costOriginal = 0;
    rows.slice(1).forEach(r => {
      const d = String(r[day] ?? '').trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return; // skips the total row ("-")
      costOriginal += num(r[c.cost]);
      days.push({ d, cost: Math.round(num(r[c.cost]) * k), gross: Math.round(num(r[c.gross]) * k), orders: Math.round(num(r[c.orders])) });
    });
    if (!days.length) throw new Error('Không thấy dòng ngày nào trong file.');
    const ds = days.map(x => x.d).sort();
    return { kind: 'daily', currency, days, campaigns: [], from: ds[0], to: ds[ds.length - 1], costOriginal };
  }

  const id = col('Campaign ID');
  const name = col('Campaign name');
  if (id < 0 || name < 0) throw new Error('Không nhận ra file quảng cáo. App đọc được file "Campaign overview" (theo ngày) hoặc file chiến dịch (có cột Campaign ID).');
  const c = {
    cost: col('Cost'),
    net: col('Net Cost'),
    gross: col('Gross revenue'),
    orders: col('SKU orders', 'Orders'),
    views: col('LIVE views', 'Video views', 'Views'),
  };
  const isLive = /live/i.test(file.name) || c.views >= 0 && header[c.views].includes('live');
  let costOriginal = 0;
  const campaigns: AdCampaign[] = rows
    .slice(1)
    .filter(r => String(r[id] ?? '').trim())
    .map(r => {
      const cost = num(r[c.net >= 0 ? c.net : c.cost]);
      costOriginal += cost;
      const nm = String(r[name] ?? '').trim();
      return {
        id: String(r[id]).trim(),
        name: nm,
        type: (isLive || /live/i.test(nm) ? 'live' : 'product') as 'live' | 'product',
        cost: Math.round(cost * k),
        gross: Math.round(num(r[c.gross]) * k),
        orders: Math.round(num(r[c.orders])),
        views: c.views >= 0 ? Math.round(num(r[c.views])) : 0,
        target: campaignTarget(nm),
        from: period.from,
        to: period.to,
      };
    });
  return { kind: 'campaigns', currency, days: [], campaigns, from: period.from, to: period.to, costOriginal };
};
