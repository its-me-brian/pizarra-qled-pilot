// Prepara el modelo de OCR local. No se envía ninguna imagen a Internet.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'vendor', 'tesseract', 'eng.traineddata.gz');
const URLS = [
  'https://tessdata.projectnaptha.com/4.0.0/eng.traineddata.gz',
  'https://raw.githubusercontent.com/naptha/tessdata/gh-pages/4.0.0/eng.traineddata.gz',
];

try {
  const stat = await fs.stat(TARGET);
  if (stat.size > 100_000) {
    console.log('[ocr] Modelo inglés ya presente.');
    process.exit(0);
  }
} catch {
  // No existe todavía.
}

await fs.mkdir(path.dirname(TARGET), { recursive: true });
let lastError;
for (const url of URLS) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 100_000) throw new Error('Respuesta demasiado pequeña');
    await fs.writeFile(TARGET, buffer);
    console.log(`[ocr] Modelo descargado desde ${url} (${Math.round(buffer.length / 1024)} KB).`);
    process.exit(0);
  } catch (error) {
    lastError = error;
  }
}

console.warn(`[ocr] No se pudo descargar eng.traineddata.gz: ${lastError?.message}`);
console.warn('[ocr] La pizarra funciona igual; «Reconocer escritura» mostrará un error hasta tener el modelo.');
