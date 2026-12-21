import { useSyncExternalStore } from 'react';

// Interface language: 'vi' (Tiếng Việt) or 'zh' (中文). Saved in localStorage so the choice is kept.
export type Lang = 'vi' | 'zh';

const KEY = 'appLang';
const EVENT = 'app-lang-change';

const readLang = (): Lang => {
  try {
    return localStorage.getItem(KEY) === 'zh' ? 'zh' : 'vi';
  } catch {
    return 'vi';
  }
};

export const getLang = (): Lang => readLang();

export const setLang = (lang: Lang) => {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
  window.dispatchEvent(new Event(EVENT));
};

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener('storage', cb);
  };
};

/** Current language; re-renders the component when it changes. */
export const useLang = (): Lang => useSyncExternalStore(subscribe, readLang, () => 'vi');

/** Pick the text for the current language. */
export const pick = (lang: Lang, vi: string, zh: string) => (lang === 'zh' ? zh : vi);

/**
 * Many existing labels are written as "Tiếng Việt (中文)".
 * Returns only the part for the chosen language.
 */
export const splitLabel = (text: string, lang: Lang): string => {
  const m = text.match(/^(.*?)\s*\(([^()]*[\u4e00-\u9fff][^()]*)\)\s*$/);
  if (!m) return text;
  return lang === 'zh' ? m[2] : m[1];
};

export const APP_NAME = { vi: 'Quản lý số liệu KIMEX', zh: 'KIMEX 数据管理' };
