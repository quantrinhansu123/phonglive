import * as XLSX from 'xlsx';
import { Product, WholesaleOrder, WholesaleOrderStatus, WholesalePayStatus } from '../types';

/*
 * Reads the wholesale report sheet (批发报表) in the team's format:
 * 日期 NGÀY THÁNG | 客户 KHÁCH HÀNG | 联系方式 | 负责人 | KHO GỬI HÀNG 发货仓库 | 产品 SẢN PHẨM | 数量 | 价格 |
 * 订单总金额 | VAT | 含税金额 | 付款方式 | 开票 | 订单状态 | 付款状态 | 押金额 | 剩余欠款 | 订单 | vat | 发票
 * A blank date or customer takes the value of the row above (continuation rows of the same order).
 * Pictures placed in cells (=DISPIMG) cannot be read; their columns are left empty.
 */

export const plainText = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const money = (v: unknown) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/\.00$/, '').replace(/[^\d-]/g, '');
  return s ? Number(s) : 0;
};
const pad = (n: number) => String(n).padStart(2, '0');
const toYmd = (v: unknown) => {
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  }
  const s = String(v ?? '').trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  return '';
};

export const orderStatusOf = (s: unknown): WholesaleOrderStatus | undefined => {
  const p = plainText(s);
  if (!String(s ?? '').trim()) return undefined;
  if (/取消|huy|cancel/.test(p)) return 'cancelled';
  if (/已收|签收|da nhan|da giao xong|delivered/.test(p)) return 'delivered';
  if (/已发|发货|da gui|da giao|shipped/.test(p)) return 'shipped';
  return 'pending';
};
export const payStatusOf = (s: unknown): WholesalePayStatus | undefined => {
  const p = plainText(s);
  if (!String(s ?? '').trim()) return undefined;
  if (/未付|chua thanh toan|unpaid/.test(p)) return 'unpaid';
  if (/定金|押金|coc|deposit|mot phan/.test(p)) return 'deposit';
  if (/已付|da thanh toan|paid/.test(p)) return 'paid';
  return 'unpaid';
};

/** Catalog product whose Chinese or Vietnamese name matches the text (spaces and brackets ignored). */
export const matchProduct = (text: string, products: Product[]) => {
  const key = (s: string) => s.toLowerCase().replace(/[\s()（）\[\]【】,，.-]/g, '');
  const t = key(text);
  if (!t) return undefined;
  return (
    products.find(p => key(p.name) === t) ||
    products.find(p => {
      const zh = (p.name.match(/[（(]([^()（）]*[\u4e00-\u9fff][^()（）]*)[)）]/) || [])[1] || '';
      return zh && key(zh) === t;
    }) ||
    (() => {
      // Partial match only when exactly one product fits (e.g. "洁厕液" alone could be red or green).
      const hits = products.filter(p => {
        const zh = (p.name.match(/[（(]([^()（）]*[\u4e00-\u9fff][^()（）]*)[)）]/) || [])[1] || '';
        return zh && (key(zh).includes(t) || t.includes(key(zh)));
      });
      return hits.length === 1 ? hits[0] : undefined;
    })()
  );
};

export interface WholesaleParse {
  rows: WholesaleOrder[];
  skipped: number[];
}

export const parseWholesaleFile = (data: ArrayBuffer, products: Product[], fileName: string): WholesaleParse => {
  const wb = XLSX.read(data, { type: 'array' });
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) continue;
    const grid: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    const hIdx = grid.slice(0, 10).findIndex(r => r.some(c => /客户|khach hang/.test(plainText(c))) && r.some(c => /产品|san pham/.test(plainText(c))));
    if (hIdx < 0) continue;
    const header = grid[hIdx].map(plainText);
    const col = (...res: RegExp[]) => {
      for (const re of res) {
        const i = header.findIndex(h => re.test(h));
        if (i >= 0) return i;
      }
      return -1;
    };
    const c = {
      date: col(/日期|ngay thang|ngay/),
      customer: col(/客户|khach hang/),
      contact: col(/联系方式|lien he/),
      owner: col(/负责人|phu trach/),
      warehouse: col(/发货仓库|kho/),
      product: col(/产品|san pham/),
      qty: col(/数量|so luong/),
      price: col(/^价格|^gia\b|价格/),
      amount: col(/订单总金额|tong gia tri/),
      vatRate: col(/税率|% ?vat|vat ?%/),
      vat: col(/^vat$/),
      total: col(/含税|sau ?vat/),
      payMethod: col(/付款方式|phuong thuc thanh toan/),
      invoice: col(/开票|xuat hoa don/),
      orderStatus: col(/订单状态|trang thai don/),
      payStatus: col(/付款状态|trang thai thanh toan/),
      deposit: col(/押金|tien coc/),
      remaining: col(/剩余|欠款|can thanh toan/),
      notes: col(/备注|ghi chu/),
    };
    const get = (r: unknown[], i: number) => (i >= 0 ? r[i] : '');
    const text = (v: unknown) => {
      const s = String(v ?? '').trim();
      return /^=?DISPIMG\(/i.test(s) ? '' : s;
    };

    const rows: WholesaleOrder[] = [];
    const skipped: number[] = [];
    let lastDate = '';
    let lastCustomer = '';
    let lastContact = '';
    let lastWarehouse = '';
    for (let i = hIdx + 1; i < grid.length; i++) {
      const r = grid[i];
      const product = text(get(r, c.product));
      const qty = money(get(r, c.qty));
      const d = toYmd(get(r, c.date));
      const cust = text(get(r, c.customer));
      if (d) lastDate = d;
      if (cust) {
        lastCustomer = cust;
        lastContact = text(get(r, c.contact));
        lastWarehouse = text(get(r, c.warehouse));
      }
      if (!product && !qty) continue;
      if (!lastDate || !(cust || lastCustomer)) {
        skipped.push(i + 1);
        continue;
      }
      const price = money(get(r, c.price));
      const amount = money(get(r, c.amount)) || Math.round(qty * price);
      const vat = money(get(r, c.vat));
      let total = money(get(r, c.total));
      if (!total) {
        // A continuation row without its own total is often already included in the row above's total.
        const prev = rows[rows.length - 1];
        const extra = prev ? prev.totalWithVat - prev.amount - prev.vat : 0;
        total = prev && !cust && extra >= amount * 0.99 ? 0 : amount + vat;
      }
      const p = matchProduct(product, products);
      const pay = payStatusOf(get(r, c.payStatus));
      const deposit = money(get(r, c.deposit));
      const remainingCell = money(get(r, c.remaining));
      const inv = plainText(get(r, c.invoice));
      rows.push({
        date: lastDate,
        customer: cust || lastCustomer,
        contact: text(get(r, c.contact)) || (cust ? '' : lastContact),
        owner: text(get(r, c.owner)),
        warehouse: text(get(r, c.warehouse)) || (cust ? '' : lastWarehouse),
        productId: p?.id,
        productName: product,
        quantity: qty,
        price,
        amount,
        vatRate: amount > 0 && vat > 0 ? Math.round((vat / amount) * 1000) / 10 : 0,
        vat,
        totalWithVat: total,
        unitCost: p ? Number(p.costPrice) || 0 : undefined,
        paymentMethod: text(get(r, c.payMethod)),
        invoice: !!inv && !/khong|不开|no/.test(inv),
        orderStatus: orderStatusOf(get(r, c.orderStatus)),
        payStatus: pay,
        deposit,
        remaining: remainingCell || (pay === 'paid' ? 0 : pay === 'deposit' ? Math.max(0, total - deposit) : pay === 'unpaid' ? total : 0),
        notes: text(get(r, c.notes)),
        importedFrom: fileName,
      });
    }
    return { rows, skipped };
  }
  throw new Error('Không tìm thấy cột KHÁCH HÀNG / SẢN PHẨM trong file. Hãy dùng đúng mẫu báo cáo sỉ.');
};

export const downloadWholesaleTemplate = () => {
  const header = [
    '日期 NGÀY THÁNG', '客户 KHÁCH HÀNG', '联系方式 PHƯƠNG THỨC LIÊN HỆ', '负责人 NGƯỜI PHỤ TRÁCH', 'KHO GỬI HÀNG 发货仓库',
    '产品 SẢN PHẨM', '数量 SỐ LƯỢNG', '价格 GIÁ', '订单总金额 TỔNG GIÁ TRỊ ĐƠN HÀNG', 'VAT', '含税金额 GIÁ TRỊ SAU VAT',
    '付款方式 PHƯƠNG THỨC THANH TOÁN', '开票 XUẤT HÓA ĐƠN', '订单状态 TRẠNG THÁI ĐƠN HÀNG', '付款状态 TRẠNG THÁI THANH TOÁN',
    '押金额 SỐ TIỀN CỌC', '剩余欠款 KHOẢN CẦN THANH TOÁN', '备注 GHI CHÚ',
  ];
  const ex = ['22/12/2026', 'BH MEDIA', '0982974198', 'Tên người phụ trách', '河内', '洗衣液5.2KG', 150, 73000, 10950000, 876000, 11826000, '公户-TK CÔNG TY', '开票- XUẤT HĐ', '已发货', '已付-ĐÃ THANH TOÁN ĐỦ', 0, 0, ''];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([header, ex]);
  ws['!cols'] = header.map(() => ({ wch: 18 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Bao cao si');
  XLSX.writeFile(wb, 'mau-bao-cao-si.xlsx');
};
