// Copia el motor y el worker de PDF.js a vendor/ para servirlos sin CDN.
// PDF.js necesita dos archivos: el parser (pdf.mjs) y el worker (pdf.worker.min.mjs).
// La versión legacy funciona en navegadores más antiguos, como el de Tizen.
import { mkdir, copyFile, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'legacy', 'build');
const TARGET = path.join(ROOT, 'vendor', 'pdfjs');
const FILES = ['pdf.mjs', 'pdf.worker.min.mjs', 'pdf.sandbox.mjs'];

await mkdir(TARGET, { recursive: true });
for (const file of FILES) {
  await copyFile(path.join(SOURCE, file), path.join(TARGET, file));
  console.log(`[pdfjs] vendor/${file}`);
}
await cp(path.join(ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts'), path.join(TARGET, 'standard_fonts'), { recursive: true });
console.log('[pdfjs] vendor/standard_fonts/');
