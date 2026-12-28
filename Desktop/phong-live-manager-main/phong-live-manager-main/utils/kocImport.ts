import * as XLSX from 'xlsx';
import { CollabType, KolStatus } from '../types';

/*
 * Reads the Team BD KOC report sheet ("Báo cáo Koc.xlsx"):
 *   STT | NGÀY THÁNG | KOC ID | VIDEO/ LIVE | SẢN PHẨM | CỬA HÀNG | TIẾN ĐỘ
 * Optional extra columns are also read when present: NHÂN VIÊN, TÊN KOC, SỐ ĐƠN, DOANH THU, LINK, GHI CHÚ.
 * Merged cells (a date or KOC ID spanning several rows) are copied to every row they cover,
 * and a blank date takes the date of the row above.
 */

export interface KocRow {
  rowNo: number; // Excel row number, for error messages
  date: string; // YYYY-MM-DD ('' if the sheet has no date at all above it)
  creatorId: string;
  creatorName: string;
  collabType?: CollabType;
  productName: string;
  storeText: string; // shop name as written in the file
  statusText: string; // status as written in the file
  status: KolStatus;
  staffName: string; // '' when the file has no staff column
  orders: number;
  gmv: number;
  contentLink: string;
  notes: string;
  hasAds?: boolean;
  adCost: number;
  cancelRefund: number;
  weeks?: KocWeek[]; // weekly revenue columns to the right of the row (báo cáo theo tuần)
}

/** One week of a KOC's results in the weekly columns: Doanh thu VIDEO | Doanh thu LIVE | ĐƠN | HUỶ | NOTE */
export interface KocWeek {
  from: string; // YYYY-MM-DD
  to: string;
  label: string; // as written in the file ('' when the file has no date over that block)
  video: number;
  live: number;
  gmv: number; // revenue of a block that does not split video / live
  orders: number;
  cancel: number; // cancelled orders (count)
  note: string;
}

export interface KocParseResult {
  rows: KocRow[];
  skippedNoId: number[]; // Excel row numbers without a KOC ID
  unknownStatus: string[]; // status texts that were not recognised (saved as "Đã liên hệ")
  hasStaffColumn: boolean;
  weekBlocks: number; // weekly column blocks found
  weekLabels: { label: string; from: string; to: string; guessed: boolean }[];
}

/** Lowercase, no Vietnamese accents, single spaces. */
export const plain = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/[\s\u00a0·]+/g, ' ')
    .trim()
    .toLowerCase();

const STATUS_WORDS: [RegExp, KolStatus][] = [
  [/^da lien he|^lien he/, 'contacted'],
  [/gui mau/, 'sample_sent'],
  [/len video|ra video|len clip|ra clip|da dang|^video/, 'video_posted'],
  [/da live|^live/, 'live_done'],
  [/ra don/, 'has_orders'],
  [/qua han|overdue/, 'overdue'],
  [/paused|tam dung|pause/, 'paused'],
  [/khoa|banned|locked/, 'channel_locked'],
  [/cancel|huy|tu choi|reject/, 'rejected'],
];

export const statusFromText = (s: unknown): KolStatus | null => {
  const p = plain(s);
  if (!p) return null;
  for (const [re, k] of STATUS_WORDS) if (re.test(p)) return k;
  return null;
};

const findCol = (header: string[], tests: RegExp[]) => {
  for (const t of tests) {
    const i = header.findIndex(h => t.test(h));
    if (i >= 0) return i;
  }
  return -1;
};

const pad = (n: number) => String(n).padStart(2, '0');
/** Day-first (Vietnam) or month-first (Google Sheets / US) dates, decided once per file. */
type DateOrder = 'dmy' | 'mdy';
const detectOrder = (vals: unknown[]): DateOrder => {
  let dmy = 0;
  let mdy = 0;
  vals.forEach(v => {
    const m = String(v ?? '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (!m) return;
    if (+m[1] > 12) dmy++;
    else if (+m[2] > 12) mdy++;
  });
  return mdy > dmy ? 'mdy' : 'dmy';
};
const toYmd = (v: unknown, order: DateOrder = 'dmy'): string => {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  }
  const s = String(v).trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) {
    const [d, mo] = order === 'mdy' ? [+m[2], +m[1]] : [+m[1], +m[2]];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${m[3]}-${pad(mo)}-${pad(d)}`;
  }
  return '';
};
const money = (v: unknown) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/[^\d-]/g, '');
  return s ? Number(s) : 0;
};

/* ---------------- weekly revenue blocks ----------------
 * The weekly sheet keeps adding a block of columns per week to the right of the KOC columns:
 *   row 1: the week ("2-8/3", "1/11-8/11"), often merged over the block
 *   row 2: Doanh thu VIDEO | Doanh thu LIVE | ĐƠN | HUỶ | NOTE (older blocks have no row 2: same order by position)
 * Some blocks have the week label one column to the right of their "Doanh thu VIDEO" title; the numbers start under the label.
 */
type Role = 'video' | 'live' | 'gmv' | 'orders' | 'cancel' | 'note';
const roleOf = (v: unknown): Role | null => {
  const p = plain(v);
  if (!p) return null;
  if (/video/.test(p)) return 'video';
  if (/live/.test(p)) return 'live';
  if (/huy/.test(p)) return 'cancel';
  if (/\bdon\b|^sl$|so don|sl don/.test(p)) return 'orders';
  if (/note|ghi chu/.test(p)) return 'note';
  return null;
};
const isWeekLabel = (v: unknown) => /\d{1,2}\s*(\/\s*\d{1,2})?\s*[-–~]\s*\d{1,2}\s*\/\s*\d{1,2}/.test(String(v ?? ''));
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseWeekLabel = (label: string, year: number): { from: Date; to: Date } | null => {
  const m = label.replace(/\s+/g, '').match(/^(\d{1,2})(?:\/(\d{1,2}))?[-–~](\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const d1 = +m[1];
  const m2 = +m[4];
  const m1 = m[2] ? +m[2] : m2;
  const d2 = +m[3];
  if (m1 < 1 || m1 > 12 || m2 < 1 || m2 > 12 || d1 < 1 || d1 > 31 || d2 < 1 || d2 > 31) return null;
  const from = new Date(year, m1 - 1, d1);
  const to = new Date(m2 < m1 ? year + 1 : year, m2 - 1, d2);
  if (from.getDate() !== d1 || to.getDate() !== d2 || to < from || (to.getTime() - from.getTime()) / 864e5 > 31) return null;
  return { from, to };
};

interface Block {
  cols: number[];
  roles: Map<number, Role>;
  label: string;
  from: string;
  to: string;
  guessed: boolean;
}

const findWeekBlocks = (grid: unknown[][], hIdx: number, firstCol: number, year: number): Block[] => {
  const r1 = grid[hIdx] || [];
  const r2 = grid[hIdx + 1] || [];
  const width = Math.max(...grid.slice(hIdx, hIdx + 3).map(r => r.length), 0);
  const type: (Role | null)[] = [];
  for (let c = 0; c < width; c++) type[c] = c < firstCol ? null : roleOf(r2[c]) || (isWeekLabel(r1[c]) ? null : roleOf(r1[c]));
  const labelStart = (c: number) => isWeekLabel(r1[c]) && String(r1[c]).trim() !== String(r1[c - 1] ?? '').trim();
  const starts: number[] = [];
  for (let c = firstCol; c < width; c++) {
    if (labelStart(c)) starts.push(c);
    else if (type[c] === 'video' && !labelStart(c + 1) && !labelStart(c - 1) && !(isWeekLabel(r1[c]) && starts.length && String(r1[c]).trim() === String(r1[starts[starts.length - 1]]).trim() && c - starts[starts.length - 1] < 3))
      starts.push(c);
  }
  const blocks: Block[] = [];
  starts.forEach((s, i) => {
    const e = (i + 1 < starts.length ? starts[i + 1] : width) - 1;
    const cols: number[] = [];
    for (let c = s; c <= e; c++) cols.push(c);
    const roles = new Map<number, Role>();
    const shift = type[s] !== 'video' && type[s - 1] === 'video' ? 1 : 0; // title one column left of the numbers
    const used = new Set<Role>();
    if (cols.some(c => type[c - shift])) {
      cols.forEach(c => {
        const t = type[c - shift];
        if (t && !used.has(t)) {
          roles.set(c, t);
          used.add(t);
        }
      });
    } else {
      const pos: Role[] = cols.length <= 4 ? ['gmv', 'orders', 'cancel', 'note'] : ['video', 'live', 'orders', 'cancel', 'note'];
      cols.forEach((c, j) => j < pos.length && roles.set(c, pos[j]));
    }
    const prev = blocks.length ? blocks[blocks.length - 1].label : '';
    const label = cols.map(c => (isWeekLabel(r1[c]) ? String(r1[c]).trim() : '')).find(x => x && x !== prev) || '';
    blocks.push({ cols, roles, label, from: '', to: '', guessed: false });
  });

  // Dates: parse the labels (year from the date column, +1 when the months wrap), keep them only if they run in order,
  // and give blocks without a usable label the days between their neighbours.
  const parsed: ({ from: Date; to: Date } | null)[] = [];
  let y = year;
  let lastMonth = 0;
  blocks.forEach(b => {
    const p = b.label ? parseWeekLabel(b.label, y) : null;
    if (p && p.from.getMonth() + 1 < lastMonth - 6) {
      y += 1;
      parsed.push(parseWeekLabel(b.label, y));
    } else parsed.push(p);
    const q = parsed[parsed.length - 1];
    if (q) lastMonth = q.to.getMonth() + 1;
  });
  for (let i = 0; i < parsed.length; i++) {
    const p = parsed[i];
    if (!p) continue;
    const prev = parsed.slice(0, i).reverse().find(Boolean);
    const next = parsed.slice(i + 1).find(Boolean);
    if ((prev && p.from <= prev.from) || (next && p.to >= next.to && next.from > (prev?.to || new Date(0)))) parsed[i] = null;
  }
  for (let i = 0; i < parsed.length; ) {
    if (parsed[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < parsed.length && !parsed[j]) j++;
    const prev = i > 0 ? parsed[i - 1] : null;
    const next = j < parsed.length ? parsed[j] : null;
    const n = j - i;
    const start = prev ? new Date(prev.to.getTime() + 864e5) : next ? new Date(next.from.getTime() - n * 7 * 864e5) : null;
    const end = next ? new Date(next.from.getTime() - 864e5) : start ? new Date(start.getTime() + (n * 7 - 1) * 864e5) : null;
    if (start && end && end >= start) {
      const days = Math.round((end.getTime() - start.getTime()) / 864e5) + 1;
      for (let k = 0; k < n; k++) {
        const a = new Date(start.getTime() + Math.floor((days * k) / n) * 864e5);
        const b = new Date(start.getTime() + (Math.floor((days * (k + 1)) / n) - 1) * 864e5);
        parsed[i + k] = { from: a, to: b };
        blocks[i + k].guessed = true;
      }
    }
    i = j;
  }
  blocks.forEach((b, i) => {
    const p = parsed[i];
    if (p) {
      b.from = ymd(p.from);
      b.to = ymd(p.to);
    }
  });
  return blocks.filter(b => b.from);
};

export const parseKocFile = (data: ArrayBuffer): KocParseResult => {
  const wb = XLSX.read(data, { type: 'array' });
  // Use the first sheet that has a KOC ID column.
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) continue;

    // Copy merged values into every covered cell.
    (ws['!merges'] || []).forEach(m => {
      const top = ws[XLSX.utils.encode_cell(m.s)];
      if (!top) return;
      for (let r = m.s.r; r <= m.e.r; r++)
        for (let c = m.s.c; c <= m.e.c; c++) {
          const a = XLSX.utils.encode_cell({ r, c });
          if (a !== XLSX.utils.encode_cell(m.s)) ws[a] = { ...top };
        }
    });

    const grid: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    const hIdx = grid.slice(0, 15).findIndex(r => r.some(c => /\bid\b/.test(plain(c))) && r.some(c => /tien do|trang thai|san pham/.test(plain(c))));
    if (hIdx < 0) continue;
    const fullHeader = grid[hIdx].map(plain);
    // Weekly blocks start after the KOC columns (first week label, or first "Doanh thu VIDEO" title)
    const r2 = grid[hIdx + 1] || [];
    let firstWeekCol = grid[hIdx].findIndex(c => isWeekLabel(c));
    const firstTyped = r2.findIndex((c, i) => i > 3 && /doanh thu/.test(plain(c)));
    if (firstWeekCol < 0 || (firstTyped >= 0 && firstTyped < firstWeekCol)) firstWeekCol = firstTyped;
    const header = firstWeekCol > 0 ? fullHeader.map((h, i) => (i < firstWeekCol ? h : '')) : fullHeader;
    const col = {
      date: findCol(header, [/^ngay/, /ngay (bao cao|nhap|lien he|thang)/, /thoi gian/, /date/, /^thang/]),
      id: findCol(header, [/koc id|kol id|id koc|id kol/, /\bid\b/]),
      name: findCol(header, [/ten koc|ten kol|ten kenh/]),
      type: findCol(header, [/video ?\/ ?live|hinh thuc/]),
      product: findCol(header, [/san pham/]),
      store: findCol(header, [/cua hang|shop/]),
      status: findCol(header, [/tien do|trang thai/]),
      staff: findCol(header, [/nhan vien|nguoi phu trach|bd phu trach/]),
      orders: findCol(header, [/so don/]),
      gmv: findCol(header, [/doanh thu|gmv/]),
      link: findCol(header, [/link/]),
      notes: findCol(header, [/ghi chu|note/]),
      ads: findCol(header, [/^co (chay )?(qc|quang cao)/, /^quang cao$/, /^qc$/]),
      adCost: findCol(header, [/chi phi (qc|quang cao)/, /phi qc/, /ad cost/]),
      cancel: findCol(header, [/huy ?\/ ?hoan/, /tien huy/, /tien hoan/]),
    };
    const get = (r: unknown[], i: number) => (i >= 0 ? r[i] : '');

    // Year of the weekly labels: the most common year in the date column
    const years: Record<number, number> = {};
    if (col.date >= 0) grid.slice(hIdx + 1).forEach(r => { const d = toYmd(r[col.date]); if (d) years[+d.slice(0, 4)] = (years[+d.slice(0, 4)] || 0) + 1; });
    const year = +(Object.entries(years).sort((a, b) => b[1] - a[1])[0]?.[0] || new Date().getFullYear());
    const blocks = firstWeekCol > 0 ? findWeekBlocks(grid, hIdx, firstWeekCol, year) : [];
    const today = ymd(new Date());
    const weeksOf = (r: unknown[]): KocWeek[] =>
      blocks
        .map(b => {
          const w: KocWeek = { from: b.from, to: b.to > today ? today : b.to, label: b.label, video: 0, live: 0, gmv: 0, orders: 0, cancel: 0, note: '' };
          b.roles.forEach((role, c) => {
            if (role === 'note') w.note = String(r[c] ?? '').trim();
            else w[role] += money(r[c]);
          });
          w.video = Math.round(w.video);
          w.live = Math.round(w.live);
          w.gmv = Math.round(w.gmv);
          w.orders = Math.round(w.orders);
          w.cancel = Math.round(w.cancel);
          return w;
        })
        .filter(w => w.video > 0 || w.live > 0 || w.gmv > 0 || w.orders > 0);

    const rows: KocRow[] = [];
    const skippedNoId: number[] = [];
    let lastRow: KocRow | null = null;
    const unknown = new Set<string>();
    const order = col.date >= 0 ? detectOrder(grid.slice(hIdx + 1).map(r => r[col.date])) : 'dmy';
    let lastDate = '';
    for (let i = hIdx + 1; i < grid.length; i++) {
      const r = grid[i];
      const rowNo = i + 1;
      const d = toYmd(get(r, col.date), order);
      if (d) lastDate = d;
      const id = String(get(r, col.id) ?? '').trim().replace(/^@/, '');
      const product = String(get(r, col.product) ?? '').trim();
      const statusText = String(get(r, col.status) ?? '').trim();
      if (!id) {
        // Same KOC on the next line for another shop (KOC ID merged / left blank): keep the KOC of the line above
        const storeText = String(get(r, col.store) ?? '').trim();
        const weeks = blocks.length ? weeksOf(r) : [];
        if (lastRow && storeText && (weeks.length || product || statusText)) {
          const st2 = statusFromText(statusText);
          const row2: KocRow = {
            ...lastRow,
            rowNo,
            productName: product || lastRow.productName,
            storeText,
            statusText: statusText || lastRow.statusText,
            status: st2 || lastRow.status,
            orders: 0,
            gmv: 0,
            adCost: 0,
            cancelRefund: 0,
            contentLink: '',
            notes: '',
            weeks,
          };
          rows.push(row2);
          continue;
        }
        if (product || statusText) skippedNoId.push(rowNo);
        continue;
      }
      const st = statusFromText(statusText);
      if (!st && statusText) unknown.add(statusText);
      const status: KolStatus = st || 'contacted';
      const typeText = plain(get(r, col.type));
      const collabType: CollabType | undefined =
        /video/.test(typeText) && /live/.test(typeText) ? 'video_live' : /live/.test(typeText) ? 'live' : /video/.test(typeText) ? 'video' : status === 'live_done' ? 'live' : undefined;
      const noteBits = [String(get(r, col.notes) ?? '').trim()];
      if (!st && statusText) noteBits.push(`Tiến độ trong file: ${statusText}`);
      lastRow = {
        rowNo,
        date: lastDate,
        creatorId: id,
        creatorName: String(get(r, col.name) ?? '').trim(),
        collabType,
        productName: product,
        storeText: String(get(r, col.store) ?? '').trim(),
        statusText,
        status,
        staffName: String(get(r, col.staff) ?? '').trim(),
        orders: Math.round(money(get(r, col.orders))),
        gmv: Math.round(money(get(r, col.gmv))),
        contentLink: String(get(r, col.link) ?? '').trim(),
        notes: noteBits.filter(Boolean).join(' · '),
        adCost: Math.round(money(get(r, col.adCost))),
        cancelRefund: Math.round(money(get(r, col.cancel))),
        hasAds: (() => {
          const a = plain(get(r, col.ads));
          if (a) return /^(co|yes|x|1|true|c)/.test(a) && !/^khong/.test(a);
          return money(get(r, col.adCost)) > 0 ? true : undefined;
        })(),
        weeks: blocks.length ? weeksOf(r) : undefined,
      };
      rows.push(lastRow);
    }
    return {
      rows,
      skippedNoId,
      unknownStatus: [...unknown],
      hasStaffColumn: col.staff >= 0,
      weekBlocks: blocks.length,
      weekLabels: blocks.map(b => ({ label: b.label, from: b.from, to: b.to, guessed: b.guessed })),
    };
  }
  throw new Error('Không tìm thấy cột KOC ID trong file. Hãy dùng đúng mẫu báo cáo KOC.');
};

/** Blank template in the same layout as the team's report sheet. */
export const downloadKocTemplate = () => {
  const header = ['STT', 'NGÀY THÁNG', 'KOC ID', 'VIDEO/ LIVE', 'SẢN PHẨM', 'CỬA HÀNG', 'TIẾN ĐỘ', 'TÊN KOC', 'SỐ ĐƠN', 'DOANH THU', 'CÓ QUẢNG CÁO', 'CHI PHÍ QC', 'TIỀN HỦY/HOÀN', 'LINK', 'GHI CHÚ'];
  const example = [1, '22/12/2026', 'tenkenh123', 'live', 'Nước giặt FRAGRANCE', 'Nyaman home shop', 'ĐÃ LIVE', '', 35, 5200000, 'Có', 800000, 300000, '', ''];
  const guide = [
    ['Cách điền'],
    ['Mỗi dòng là 1 KOC + 1 sản phẩm + 1 cửa hàng. Dòng mẫu ở trang 1 có thể xóa.'],
    ['NGÀY THÁNG: ngày/tháng/năm. Để trống thì lấy ngày của dòng phía trên.'],
    ['TIẾN ĐỘ: ĐÃ LIÊN HỆ, ĐÃ GỬI MẪU, ĐÃ LÊN VIDEO, ĐÃ LIVE, ĐÃ RA ĐƠN, CANCEL, QUÁ HẠN, PAUSED, Kênh bị khóa.'],
    ['VIDEO/ LIVE: video, live hoặc video + live.'],
    ['CÓ QUẢNG CÁO: Có / Không. CHI PHÍ QC và TIỀN HỦY/HOÀN ghi bằng số tiền (₫); app tự tính ROI và tỷ lệ hủy/hoàn.'],
    ['TÊN KOC, SỐ ĐƠN, DOANH THU, QUẢNG CÁO, LINK, GHI CHÚ: không bắt buộc.'],
    ['Có thể thêm cột NHÂN VIÊN nếu 1 file gồm báo cáo của nhiều người.'],
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([header, example]);
  ws['!cols'] = header.map((h, i) => ({ wch: i === 4 ? 32 : i === 5 ? 26 : Math.max(10, h.length + 4) }));
  XLSX.utils.book_append_sheet(wb, ws, 'Bao cao KOC');
  const g = XLSX.utils.aoa_to_sheet(guide);
  g['!cols'] = [{ wch: 100 }];
  XLSX.utils.book_append_sheet(wb, g, 'Huong dan');
  XLSX.writeFile(wb, 'mau-bao-cao-koc.xlsx');
};
