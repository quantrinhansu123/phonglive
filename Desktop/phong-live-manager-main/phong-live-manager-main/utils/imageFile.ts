/** Reads a picked file for saving: photos are shrunk to at most 1600 px and saved as JPEG; PDFs are kept as they are (max 2 MB). */
export const readDocFile = (file: File): Promise<{ data: string; name: string; type: string }> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được file'));
    if (file.type === 'application/pdf') {
      if (file.size > 2 * 1024 * 1024) return reject(new Error('File PDF lớn hơn 2 MB, hãy chụp ảnh hoặc nén lại.'));
      reader.onload = () => resolve({ data: String(reader.result), name: file.name, type: file.type });
      reader.readAsDataURL(file);
      return;
    }
    if (!file.type.startsWith('image/')) return reject(new Error('Chỉ nhận ảnh hoặc PDF'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Không đọc được ảnh'));
      img.onload = () => {
        const max = 1600;
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        const ctx = c.getContext('2d');
        if (!ctx) return reject(new Error('Không xử lý được ảnh'));
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve({ data: c.toDataURL('image/jpeg', 0.75), name: file.name.replace(/\.\w+$/, '.jpg'), type: 'image/jpeg' });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
