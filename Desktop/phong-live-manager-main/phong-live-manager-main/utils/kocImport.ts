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
}

export interface KocParseResult {
  rows: KocRow[];
  skippedNoId: number[]; // Excel row numbers without a KOC ID
  unknownStatus: string[]; // status texts that were not recognised (saved as "Đã liên hệ")
  hasStaffColumn: boolean;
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
    const header = grid[hIdx].map(plain);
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

    const rows: KocRow[] = [];
    const skippedNoId: number[] = [];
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
      rows.push({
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
      });
    }
    return { rows, skippedNoId, unknownStatus: [...unknown], hasStaffColumn: col.staff >= 0 };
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
