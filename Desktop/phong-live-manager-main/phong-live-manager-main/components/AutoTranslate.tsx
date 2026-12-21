import { useEffect } from 'react';
import { Lang, useLang } from '../utils/i18n';

/*
 * Most screens were written with bilingual labels such as "Tổng GMV (总GMV)".
 * This component shows only the chosen language everywhere, without touching each page:
 *   Tiếng Việt → "Tổng GMV"      中文 → "总GMV"
 * It rewrites text nodes and the placeholder / title / aria-label attributes, keeps the
 * original text so switching back works, and follows React's updates with a MutationObserver.
 * Inputs, textareas and anything inside [data-no-translate] are left alone.
 */

const CJK = /[\u3400-\u9fff]/;
// "Việt (中文)" with optional trailing ":" "*" "≥" …
const FULL = /^(\s*)([\s\S]*?)\s*\(([^()]*[\u3400-\u9fff][^()]*)\)([\s:：*≥≤<>=%]*)$/;
// any "(中文)" group inside a longer text
const GROUP = /\s*\(([^()]*[\u3400-\u9fff][^()]*)\)/g;

// Chinese-only buttons used in a few tables.
const ZH_ONLY: Record<string, string> = {
  查看: 'Xem',
  编辑: 'Sửa',
  删除: 'Xóa',
  保存: 'Lưu',
  取消: 'Hủy',
  确定: 'Đồng ý',
  搜索: 'Tìm kiếm',
  导出: 'Xuất',
  导入: 'Nhập',
};

// Vietnamese-only labels (mostly filter names and shift values) shown in Chinese mode.
const VI_ONLY: Record<string, string> = {
  'Cửa hàng': '店铺',
  Host: '主播',
  Ca: '班次',
  Sáng: '早班',
  Chiều: '中班',
  Tối: '晚班',
  'Trạng thái': '状态',
  'Nhóm KH': '客户群',
  'Người báo cáo': '报告人',
  'Nguồn tới': '来源',
  'NV sale': '销售员',
  'Lần gọi': '通话次数',
  'Phòng ban': '部门',
  'Vị trí': '职位',
  'Vai trò': '角色',
  'Tất cả': '全部',
  'Chọn tất cả': '全选',
  'Bỏ chọn': '清除',
  'Thời gian': '时间',
  'Gõ để tìm...': '输入搜索...',
};

export const translateText = (text: string, lang: Lang): string => {
  if (lang === 'zh' && text) {
    const t = text.trim().replace(/:$/, '');
    if (VI_ONLY[t]) return text.replace(t, VI_ONLY[t]);
  }
  if (!text || !CJK.test(text)) return text;
  const trimmed = text.trim();
  if (lang === 'vi') {
    if (ZH_ONLY[trimmed]) return text.replace(trimmed, ZH_ONLY[trimmed]);
    const out = text.replace(GROUP, '');
    return out.trim() ? out : text;
  }
  const groups = [...text.matchAll(GROUP)].map(g => g[1].trim());
  if (groups.length > 1) {
    // "A (甲) - B (乙)" → "甲 - 乙"
    const tail = text.match(/([\s:：*≥≤<>=%]*)$/)?.[1] || '';
    const lead = text.match(/^\s*/)?.[0] || '';
    return lead + groups.join(' - ') + tail;
  }
  const m = text.match(FULL);
  if (m) {
    const [, lead, , zh, tail] = m;
    return lead + zh + tail;
  }
  // Text continues after the Chinese part: keep it as written.
  return text;
};

const ATTRS = ['placeholder', 'title', 'aria-label'];
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'CODE', 'PRE']);

type Rec = { orig: string; written: string };
const textRecs = new WeakMap<Node, Rec>();
const attrRecs = new WeakMap<Element, Record<string, Rec>>();

const skipped = (el: Element | null): boolean => {
  for (let e = el; e; e = e.parentElement) {
    if (SKIP_TAGS.has(e.tagName) || e.hasAttribute('data-no-translate') || (e as HTMLElement).isContentEditable) return true;
  }
  return false;
};

const doText = (node: Text, lang: Lang) => {
  const cur = node.nodeValue ?? '';
  let rec = textRecs.get(node);
  if (!rec || cur !== rec.written) rec = { orig: cur, written: cur };
  if (!CJK.test(rec.orig) && !VI_ONLY[rec.orig.trim().replace(/:$/, '')]) {
    textRecs.set(node, rec);
    return;
  }
  if (skipped(node.parentElement)) return;
  const out = translateText(rec.orig, lang);
  rec.written = out;
  textRecs.set(node, rec);
  if (out !== cur) node.nodeValue = out;
};

const doAttrs = (el: Element, lang: Lang) => {
  if (skipped(el.parentElement) && !(el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
  const recs = attrRecs.get(el) || {};
  for (const a of ATTRS) {
    const cur = el.getAttribute(a);
    if (cur == null) continue;
    let rec = recs[a];
    if (!rec || cur !== rec.written) rec = { orig: cur, written: cur };
    const out = translateText(rec.orig, lang);
    rec.written = out;
    recs[a] = rec;
    if (out !== cur) el.setAttribute(a, out);
  }
  attrRecs.set(el, recs);
};

const walk = (root: Node, lang: Lang) => {
  if (root.nodeType === Node.TEXT_NODE) return doText(root as Text, lang);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  doAttrs(root as Element, lang);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) doText(n as Text, lang);
    else doAttrs(n as Element, lang);
  }
};

export const AutoTranslate: React.FC = () => {
  const lang = useLang();

  useEffect(() => {
    walk(document.body, lang);
    const obs = new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') doText(m.target as Text, lang);
        else if (m.type === 'attributes') doAttrs(m.target as Element, lang);
        else m.addedNodes.forEach(n => walk(n, lang));
      }
    });
    obs.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });
    return () => obs.disconnect();
  }, [lang]);

  return null;
};
