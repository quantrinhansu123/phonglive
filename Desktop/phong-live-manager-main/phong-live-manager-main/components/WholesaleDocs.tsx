import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchWholesaleFile, saveWholesaleFile } from '../services/dataService';
import { pick, useLang } from '../utils/i18n';
import { readDocFile } from '../utils/imageFile';

/* Photos / PDFs of wholesale documents (đơn đặt hàng, VAT, hóa đơn): upload, thumbnails and a full-size viewer. */

type Doc = { data: string; name: string; type: string };
const cache = new Map<string, Promise<Doc | null>>();
const load = (id: string) => {
  if (!cache.has(id)) cache.set(id, fetchWholesaleFile(id).catch(() => null));
  return cache.get(id)!;
};

const Viewer: React.FC<{ doc: Doc; onClose: () => void }> = ({ doc, onClose }) =>
  createPortal(
    <div className="fixed inset-0 z-[90] bg-black/80 flex flex-col items-center justify-center p-4" onClick={onClose}>
      <div className="max-w-5xl w-full max-h-[85vh] flex items-center justify-center" onClick={e => e.stopPropagation()}>
        {doc.type === 'application/pdf' ? (
          <iframe title={doc.name} src={doc.data} className="w-full h-[80vh] bg-white rounded" />
        ) : (
          <img src={doc.data} alt={doc.name} className="max-w-full max-h-[85vh] rounded shadow-lg" />
        )}
      </div>
      <div className="mt-3 flex gap-3" onClick={e => e.stopPropagation()}>
        <a href={doc.data} download={doc.name} className="rounded-md bg-white px-4 py-2 text-sm font-medium text-slate-800">
          ⬇ {doc.name}
        </a>
        <button onClick={onClose} className="rounded-md bg-white/20 px-4 py-2 text-sm text-white">
          ✕
        </button>
      </div>
    </div>,
    document.body
  );

const Thumb: React.FC<{ id: string; onRemove?: () => void; size?: number }> = ({ id, onRemove, size = 56 }) => {
  const [doc, setDoc] = useState<Doc | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    load(id).then(d => alive && setDoc(d));
    return () => {
      alive = false;
    };
  }, [id]);
  return (
    <span className="relative inline-block">
      <button
        type="button"
        onClick={() => doc && setOpen(true)}
        className="block rounded border border-slate-200 overflow-hidden bg-slate-50 hover:ring-2 hover:ring-[#1d6ae5]"
        style={{ width: size, height: size }}
        title={doc?.name}
      >
        {doc === undefined ? (
          <span className="text-[10px] text-slate-400">…</span>
        ) : doc === null ? (
          <span className="text-[10px] text-rose-500">✕</span>
        ) : doc.type === 'application/pdf' ? (
          <span className="flex h-full items-center justify-center text-[11px] font-semibold text-rose-600">PDF</span>
        ) : (
          <img src={doc.data} alt="" className="w-full h-full object-cover" />
        )}
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-600 text-white text-xs leading-5 text-center"
          aria-label="remove"
        >
          ×
        </button>
      )}
      {open && doc && <Viewer doc={doc} onClose={() => setOpen(false)} />}
    </span>
  );
};

export const DocThumbs: React.FC<{ ids?: string[]; size?: number }> = ({ ids, size = 36 }) => (
  <span className="inline-flex flex-wrap gap-1">
    {(ids || []).map(id => (
      <Thumb key={id} id={id} size={size} />
    ))}
  </span>
);

export const DocUploader: React.FC<{ label: string; ids?: string[]; onChange: (ids: string[]) => void; onAdded?: (id: string) => void }> = ({
  label,
  ids = [],
  onChange,
  onAdded,
}) => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const add = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    setBusy(true);
    setErr('');
    const next = [...ids];
    for (const f of Array.from(files)) {
      try {
        const doc = await readDocFile(f);
        const id = await saveWholesaleFile(doc);
        cache.set(id, Promise.resolve(doc));
        next.push(id);
        onAdded?.(id);
        onChange([...next]);
      } catch (e: any) {
        setErr(e?.message || T('Tải lên không thành công', '上传失败'));
      }
    }
    setBusy(false);
  };
  // Paste a copied picture (Ctrl+V / long-press → Dán) or drop files onto the box.
  const onPaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files || []).filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (files.length) {
      e.preventDefault();
      add(files);
    }
  };
  const pasteButton = async () => {
    try {
      const items = await (navigator.clipboard as any).read();
      const files: File[] = [];
      for (const it of items) {
        const t = it.types.find((x: string) => x.startsWith('image/'));
        if (t) {
          const b = await it.getType(t);
          files.push(new File([b], `anh-dan-${Date.now()}.${t.split('/')[1] || 'png'}`, { type: t }));
        }
      }
      if (files.length) add(files);
      else setErr(T('Chưa có ảnh nào được copy. Copy ảnh rồi bấm lại.', '剪贴板中没有图片，请先复制图片。'));
    } catch {
      setErr(T('Bấm vào khung này rồi nhấn Ctrl+V để dán ảnh.', '请点击此框后按 Ctrl+V 粘贴图片。'));
    }
  };
  return (
    <div
      tabIndex={0}
      onPaste={onPaste}
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault();
        add(Array.from(e.dataTransfer.files || []));
      }}
      className="rounded-lg border border-slate-200 p-2 focus:outline-none focus:ring-2 focus:ring-[#1d6ae5]"
    >
      <span className="text-xs text-slate-500">{label}</span>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {ids.map(id => (
          <Thumb key={id} id={id} onRemove={() => onChange(ids.filter(x => x !== id))} />
        ))}
        <label className={`flex h-14 w-14 cursor-pointer flex-col items-center justify-center rounded border border-dashed border-slate-300 text-slate-500 hover:border-[#1d6ae5] hover:text-[#1d6ae5] ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
          <span className="text-lg leading-none">{busy ? '…' : '+'}</span>
          <span className="text-[10px]">{T('Ảnh', '图片')}</span>
          <input type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={e => { add(e.target.files); e.target.value = ''; }} />
        </label>
        <button
          type="button"
          onClick={pasteButton}
          className="flex h-14 w-14 flex-col items-center justify-center rounded border border-dashed border-slate-300 text-slate-500 hover:border-[#1d6ae5] hover:text-[#1d6ae5]"
        >
          <span className="text-base leading-none">📋</span>
          <span className="text-[10px]">{T('Dán', '粘贴')}</span>
        </button>
      </div>
      <p className="text-[10px] text-slate-400 mt-1">{T('Copy ảnh rồi bấm vào khung, nhấn Ctrl+V (hoặc nút Dán). Kéo thả file cũng được.', '复制图片后点击此框按 Ctrl+V（或点“粘贴”），也可拖放文件。')}</p>
      {err && <p className="text-[11px] text-rose-600 mt-1">{err}</p>}
    </div>
  );
};
