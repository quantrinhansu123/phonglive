/*
 * TikTok Shop settlement (结算金额) of one store for one month, as shown in Seller Center → Tài chính.
 * Stored at settlements/{YYYY-MM}/{storeId}. Amounts in VND; fees and deductions are stored as positive numbers.
 */

export type SettlementKey =
  | 'sub'
  | 'refund'
  | 'tx'
  | 'comm'
  | 'ship'
  | 'aff'
  | 'affAds'
  | 'bonus'
  | 'xtra'
  | 'proc'
  | 'other'
  | 'logi'
  | 'exp'
  | 'penalty'
  | 'adjOther'
  | 'total';

export type Settlement = Partial<Record<SettlementKey, number>> & { at?: string; by?: string };

/** group: rev = revenue part, fee = platform fee, ship, aff = affiliate commission, adj = adjustment (+), ded = deduction (−) */
export const SETTLEMENT_FIELDS: { key: SettlementKey; zh: string; vi: string; group: 'rev' | 'refund' | 'fee' | 'ship' | 'aff' | 'adj' | 'ded' | 'total'; alias?: string[] }[] = [
  { key: 'sub', zh: '享受商家折扣后小计', vi: 'Tiền hàng sau giảm giá của shop', group: 'rev' },
  { key: 'refund', zh: '享受商家折扣后的退款小计', vi: 'Tiền hoàn sau giảm giá của shop', group: 'refund' },
  { key: 'tx', zh: '交易手续费', vi: 'Phí giao dịch', group: 'fee' },
  { key: 'comm', zh: 'TikTok Shop 佣金费', vi: 'Phí hoa hồng TikTok Shop', group: 'fee', alias: ['TikTok Shop佣金费', '佣金费'] },
  { key: 'proc', zh: '订单处理手续费', vi: 'Phí xử lý đơn hàng', group: 'fee' },
  { key: 'bonus', zh: '奖金返现服务费', vi: 'Phí dịch vụ hoàn xu / thưởng', group: 'fee' },
  { key: 'xtra', zh: 'Xtra 优惠券服务费', vi: 'Phí dịch vụ voucher Xtra', group: 'fee', alias: ['Xtra优惠券服务费'] },
  { key: 'other', zh: '其他费用', vi: 'Phí khác', group: 'fee' },
  { key: 'ship', zh: '商家运费', vi: 'Phí vận chuyển người bán trả', group: 'ship' },
  { key: 'aff', zh: '联盟佣金', vi: 'Hoa hồng affiliate', group: 'aff' },
  { key: 'affAds', zh: '联盟店铺广告佣金', vi: 'Hoa hồng quảng cáo cửa hàng affiliate', group: 'aff' },
  { key: 'logi', zh: '物流赔付', vi: 'Bồi thường vận chuyển', group: 'adj' },
  { key: 'exp', zh: '体验赔付', vi: 'Bồi thường trải nghiệm', group: 'adj' },
  { key: 'adjOther', zh: '其他调整', vi: 'Điều chỉnh khác', group: 'adj' },
  { key: 'penalty', zh: '商责扣款', vi: 'Khấu trừ lỗi người bán', group: 'ded' },
  { key: 'total', zh: '结算金额', vi: 'Số tiền quyết toán', group: 'total' },
];

const v = (s: Settlement, k: SettlementKey) => Math.abs(Number(s[k]) || 0);

export const settlementTotals = (s: Settlement) => {
  const sum = (g: string) => SETTLEMENT_FIELDS.filter(f => f.group === g).reduce((a, f) => a + v(s, f.key), 0);
  const revenue = v(s, 'sub') - v(s, 'refund'); // 总成交额
  const fee = sum('fee');
  const ship = sum('ship');
  const aff = sum('aff');
  const adj = sum('adj') - sum('ded');
  const computed = revenue - fee - ship - aff + adj;
  const total = s.total ? Number(s.total) : computed;
  return { revenue, fee, ship, aff, adj, costs: fee + ship + aff, computed, total, diff: total - computed };
};

/** Numbers like "-614.815.898₫", "15,864,620,064 ₫" or "−50.000" → number (VND has no decimals). */
const toNumber = (raw: string) => {
  const neg = /^[\s]*[-−–]/.test(raw);
  const n = Number(raw.replace(/[^\d]/g, ''));
  return neg ? -n : n;
};

/**
 * Reads the text copied from the settlement page (select the block, Ctrl+C, paste):
 * each label is followed by its amount on the same or the next line.
 */
export const parseSettlementText = (text: string): Settlement => {
  const out: Settlement = {};
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  // Longest labels first so "享受商家折扣后的退款小计" is not taken as "享受商家折扣后小计".
  const labels = SETTLEMENT_FIELDS.flatMap(f => [f.zh, f.vi, ...(f.alias || [])].map(l => ({ key: f.key, l: norm(l) }))).sort((a, b) => b.l.length - a.l.length);
  const numRe = /[-−–]?\s*\d{1,3}(?:[.,\s]\d{3})+|[-−–]?\s*\d{4,}/;
  lines.forEach((line, i) => {
    const n = norm(line);
    const hit = labels.find(x => n.startsWith(x.l));
    if (!hit || out[hit.key] !== undefined) return;
    const same = n.slice(hit.l.length).match(numRe);
    const next = lines[i + 1]?.match(numRe);
    const m = same || next;
    if (m) out[hit.key] = Math.abs(toNumber(m[0]));
  });
  return out;
};

/** Month of the settlement period in the pasted text ("2026年11月1日 - 2026年11月30日", "01/11/2026 - 30/11/2026"), as YYYY-MM. */
export const monthFromSettlementText = (text: string): string | null => {
  let m = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}`;
  m = text.match(/\b(\d{4})-(\d{2})-\d{2}\b/);
  if (m) return `${m[1]}-${m[2]}`;
  return null;
};
