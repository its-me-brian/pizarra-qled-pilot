// Subida y colocación de imágenes. Los PDF se convierten a imagen con PDF.js:
// así el tablero compartido solo guarda una imagen pequeña por página.
import { openPdf } from './pdf.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(file);
  });
}

export async function uploadImage(dataUrl) {
  const response = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: dataUrl }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'No se pudo subir la imagen');
  return result.url;
}

function imageSize(dataUrl) {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => resolve({ width: 16, height: 9 });
    image.src = dataUrl;
  });
}

export async function insertImage(dataUrl, board, net, makeId, onStatus, options = {}) {
  const url = await uploadImage(dataUrl);
  const size = await imageSize(dataUrl);
  const aspect = size.width / Math.max(size.height, 1);
  const baseWidth = clamp(Number(options.width) || 0.55, 0.005, 100);
  const w = clamp(baseWidth, 0.001, 10000);
  const h = clamp(w * (board.width / Math.max(board.height, 1)) / aspect, 0.001, 10000);
  const id = makeId('i');
  net.send('image:add', {
    image: {
      id,
      src: url,
      x: Number.isFinite(options.x) ? options.x : board.camera.x - w / 2,
      y: Number.isFinite(options.y) ? options.y : board.camera.y - h / 2,
      w,
      h,
    },
  });
  onStatus?.('Imagen insertada en el centro de la vista');
  return { id, url };
}

export async function insertFile(file, board, net, makeId, onStatus, options = {}) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    onStatus?.('Abriendo PDF…');
    const document = await openPdf(file);
    try {
      const dataUrl = await document.renderPage(1, 2);
      return await insertImage(dataUrl, board, net, makeId, onStatus, options);
    } finally {
      await document.close();
    }
  }
  if (!/^image\//.test(file.type)) throw new Error('Formato no admitido: usa imagen o PDF');
  const dataUrl = await readFileAsDataUrl(file);
  return insertImage(dataUrl, board, net, makeId, onStatus, options);
}
