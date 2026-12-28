/*
 * How many catalog units one TikTok SKU contains (combo / set / 2 bình …).
 * Saved per SKU in sku_pack/{sku}; until someone confirms it, it is guessed from the SKU title,
 * otherwise 1.
 */

const UNIT = '(?:túi|tui|bình|binh|chai|hộp|hop|gói|goi|lọ|lo|can|thùng|thung|bịch|bich|tuýp|tuyp|hũ|hu|lốc|loc|袋|瓶|盒|罐|桶)';

export const packFromTitle = (title?: string): number | null => {
  if (!title) return null;
  // The variant part 【…】 describes the SKU; the rest is the product name.
  const variant = (title.match(/【([^】]*)】/) || [])[1] || '';
  for (const t of [variant, title]) {
    if (!t) continue;
    let m = t.match(new RegExp(`(\\d+)\\s*${UNIT}(?![a-zà-ỹđ])`, 'i'));
    if (m) return Math.max(1, Number(m[1]));
    m = t.match(/(?:combo|set|bộ|x)\s*(\d+)\b(?!\s*(?:cái|cai|tờ|to|kg|ml|g|l)\b)/i);
    if (m) return Math.max(1, Number(m[1]));
  }
  return null;
};

/**
 * Units per SKU until someone confirms it: the count in the SKU title (2 bình, combo 3…), otherwise 1.
 * Not guessed from the price: the catalog price is the invoice price, not the shop's selling price.
 */
export const guessPack = (title: string | undefined, productName?: string): { pack: number; how: 'title' | 'default' } => {
  const t = packFromTitle(title);
  if (t) return { pack: t, how: 'title' };
  // Pieces: SKU "Gói 200 cái" of a catalog product "… 100C" = 2 units
  const pcs = (title || '').match(/(\d+)\s*(?:cái|cai|tờ|to|pcs)(?![a-zà-ỹđ])/i);
  const per = (productName || '').match(/(\d+)\s*(?:c|cái|cai|tờ|pcs)(?![a-zà-ỹđ])/i);
  if (pcs && per && Number(per[1]) > 0) {
    const r = Number(pcs[1]) / Number(per[1]);
    if (r >= 1 && Number.isInteger(r)) return { pack: r, how: 'title' };
  }
  return { pack: 1, how: 'default' };
};
