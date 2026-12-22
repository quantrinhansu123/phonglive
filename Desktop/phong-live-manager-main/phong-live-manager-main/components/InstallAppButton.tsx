import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { pick, useLang } from '../utils/i18n';

// "Cài app" button: puts KIMEX on the computer desktop / phone home screen.
// Chrome, Edge and Android show their own install prompt; iPhone/iPad need Share → Add to Home Screen.
let deferredPrompt: any = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e;
    listeners.forEach(l => l());
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    listeners.forEach(l => l());
  });
}

const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && (navigator as any).maxTouchPoints > 1);

export const InstallAppButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const [, force] = useState(0);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const l = () => force(x => x + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);

  if (isStandalone()) return null; // already opened as an app

  const onClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch { /* ignore */ }
      deferredPrompt = null;
      force(x => x + 1);
    } else {
      setHelp(true);
    }
  };

  const ios = isIOS();
  return (
    <>
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center justify-center gap-2 rounded-md border border-[#1d6ae5] text-[#1d6ae5] bg-white hover:bg-blue-50 text-xs font-semibold py-2 px-3 ${className}`}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" />
        </svg>
        {T('Cài app lên máy', '安装到设备')}
      </button>
      {help && createPortal(
        <div className="fixed inset-0 z-[80] bg-black/40 flex items-end sm:items-center justify-center p-4" onClick={() => setHelp(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-sm p-5 text-sm text-gray-700" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-gray-900 mb-3">{T('Cài KIMEX lên máy', '将 KIMEX 安装到设备')}</h3>
            {ios ? (
              <ol className="list-decimal pl-5 space-y-2">
                <li>{T('Mở trang này bằng Safari.', '用 Safari 打开本页面。')}</li>
                <li>{T('Bấm nút Chia sẻ (ô vuông có mũi tên lên) ở thanh dưới.', '点击底部的“分享”按钮（带向上箭头的方框）。')}</li>
                <li>{T('Chọn "Thêm vào MH chính", rồi bấm Thêm.', '选择“添加到主屏幕”，然后点“添加”。')}</li>
              </ol>
            ) : (
              <ol className="list-decimal pl-5 space-y-2">
                <li>{T('Điện thoại Android: mở bằng Chrome, bấm dấu ⋮ góc trên, chọn "Cài đặt ứng dụng" hoặc "Thêm vào màn hình chính".', '安卓手机：用 Chrome 打开，点右上角 ⋮，选择“安装应用”或“添加到主屏幕”。')}</li>
                <li>{T('Máy tính: mở bằng Chrome hoặc Edge, bấm biểu tượng cài đặt ở cuối thanh địa chỉ (hoặc menu ⋮ → Cài đặt KIMEX).', '电脑：用 Chrome 或 Edge 打开，点地址栏右侧的安装图标（或菜单 ⋮ → 安装 KIMEX）。')}</li>
              </ol>
            )}
            <p className="mt-3 text-xs text-gray-500">{T('Sau khi cài, biểu tượng KIMEX nằm trên màn hình, mở lên như một app riêng.', '安装后，KIMEX 图标会出现在桌面，像独立应用一样打开。')}</p>
            <button onClick={() => setHelp(false)} className="mt-4 w-full rounded-md bg-[#1d6ae5] text-white py-2 font-semibold">{T('Đã hiểu', '知道了')}</button>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};
