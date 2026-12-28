/*
 * How many catalog units one TikTok SKU contains (combo / set / 2 bình …).
 * Saved per SKU in sku_pack/{sku}; until someone confirms it, it is guessed from the SKU title,
 * otherwise 1.
 */

const UNIT = '(?:túi|tui|bình|binh|chai|hộp|hop|gói|goi|lọ|lo|can|thùng|thung|bịch|bich|cái|cai|cuộn|cuon|tuýp|tuyp|hũ|hu|bao|lốc|loc|pcs|pc|袋|瓶|盒|包|个|罐|桶)';

export const packFromTitle = (title?: string): number | null => {
  if (!title) return null;
  // The variant part 【…】 describes the SKU; the rest is the product name.
  const variant = (title.match(/【([^】]*)】/) || [])[1] || '';
  for (const t of [variant, title]) {
    if (!t) continue;
    let m = t.match(new RegExp(`(\\d+)\\s*${UNIT}`, 'i'));
    if (m) return Math.max(1, Number(m[1]));
    m = t.match(/(?:combo|set|bộ|bo|x)\s*(\d+)/i);
    if (m) return Math.max(1, Number(m[1]));
  }
  return null;
};

/**
 * Units per SKU until someone confirms it: the count in the SKU title (2 bình, combo 3…), otherwise 1.
 * Not guessed from the price: the catalog price is the invoice price, not the shop's selling price.
 */
export const guessPack = (title: string | undefined): { pack: number; how: 'title' | 'default' } => {
  const t = packFromTitle(title);
  return t ? { pack: t, how: 'title' } : { pack: 1, how: 'default' };
};
