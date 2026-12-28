import { Product } from '../types';

/*
 * Product families: a single product and its combos ("COMBO 3 CHAI TẨY BẾP … (油污净)") belong together,
 * and a mixed combo ("COMBO DẦU GỘI (洗发水) + DẦU XẢ (护发素)") belongs to each product in it.
 * The Chinese name in brackets is the product's identity in the catalog; without one, the Vietnamese name is used.
 */

const plain = (s: string) =>
  (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();

/** Chinese names in brackets: "(洗发水)", "（马桶清洁剂）", "(乌木玫瑰香氛清洁液" (closing bracket missing). */
const zhTerms = (name: string) =>
  ((name || '').match(/[（(]\s*([^()（）]*[\u4e00-\u9fff][^()（）]*)\s*[)）]?/g) || [])
    .map(t => t.replace(/[（()）\s]/g, ''))
    .filter(Boolean);

export const isCombo = (p: { name?: string; sku?: string }) => /^\s*combo\b/i.test(plain(p.name || '')) || /[*x×]\s*\d+\s*$/i.test(p.sku || '');

/** Units in a combo of one product: "COMBO 3 CHAI …" or Seller SKU "…*3". Mixed combos count as 1 of each. */
export const comboCount = (p: { name?: string; sku?: string }) => {
  const s = (p.sku || '').match(/[*x×]\s*(\d+)\s*$/i);
  if (s) return Number(s[1]);
  const m = plain(p.name || '').match(/^\s*combo\s*(\d+)/);
  return m ? Number(m[1]) : 1;
};

/** Identity keys of a product (or a free-text product name typed by staff). */
export const familyKeys = (name: string): string[] => {
  const zh = zhTerms(name);
  if (zh.length) return [...new Set(zh)];
  const vi = plain(name)
    .replace(/^\s*combo\s*\d*\s*(chai|can|tui|goi|hop|binh|lo)?\s*/, '')
    .replace(/[^a-z0-9]/g, '');
  return vi ? [vi] : [];
};

export const sameFamily = (a: string, b: string) => {
  const ka = familyKeys(a);
  const kb = new Set(familyKeys(b));
  return ka.some(k => kb.has(k));
};

/**
 * Cost of one catalog product. A product (or combo) without its own cost takes it from the single product
 * of the same family: combo of n → n × unit cost; mixed combo → sum of its products.
 */
export const makeCostOf = (products: Product[]) => {
  const unit = new Map<string, number>();
  products.forEach(p => {
    const keys = familyKeys(p.name);
    if (isCombo(p) || keys.length !== 1 || !(Number(p.costPrice) > 0)) return;
    unit.set(keys[0], Math.max(unit.get(keys[0]) || 0, Number(p.costPrice)));
  });
  const cache = new Map<string, { cost: number; derived: boolean }>();
  return (productId?: string): { cost: number; derived: boolean } => {
    if (!productId) return { cost: 0, derived: false };
    if (cache.has(productId)) return cache.get(productId)!;
    const p = products.find(x => x.id === productId);
    let r = { cost: 0, derived: false };
    if (p && Number(p.costPrice) > 0) r = { cost: Number(p.costPrice), derived: false };
    else if (p) {
      const keys = familyKeys(p.name);
      const parts = keys.map(k => unit.get(k) || 0);
      if (parts.length && parts.every(c => c > 0)) r = { cost: comboCount(p) * parts.reduce((s, c) => s + c, 0), derived: true };
    }
    cache.set(productId, r);
    return r;
  };
};
