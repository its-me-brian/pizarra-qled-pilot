// Copia los archivos WebAssembly de MediaPipe y descarga el modelo de manos
// para que el móvil funcione en la Wi-Fi local sin depender de internet.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision');
const TARGET = path.join(ROOT, 'vendor', 'mediapipe');
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MODEL_FILE = path.join(TARGET, 'hand_landmarker.task');

async function copyPackageFiles() {
  await fsp.mkdir(TARGET, { recursive: true });
  await fsp.copyFile(path.join(SOURCE, 'vision_bundle.mjs'), path.join(TARGET, 'vision_bundle.mjs'));
  await fsp.cp(path.join(SOURCE, 'wasm'), path.join(TARGET, 'wasm'), { recursive: true, force: true });
  console.log('[mediapipe] WASM copiado a vendor/mediapipe/wasm');
}

async function downloadModel() {
  try {
    const stat = await fsp.stat(MODEL_FILE);
    if (stat.size > 1_000_000) {
      console.log(`[mediapipe] Modelo ya disponible (${Math.round(stat.size / 1024 / 1024)} MB)`);
      return;
    }
  } catch {
    // No existe todavía.
  }
  console.log('[mediapipe] Descargando hand_landmarker.task…');
  const response = await fetch(MODEL_URL);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1_000_000) throw new Error('La descarga parece incompleta');
  const temp = `${MODEL_FILE}.tmp`;
  await fsp.writeFile(temp, buffer);
  await fsp.rename(temp, MODEL_FILE);
  console.log(`[mediapipe] Modelo listo (${Math.round(buffer.length / 1024 / 1024)} MB)`);
}

try {
  await copyPackageFiles();
  await downloadModel();
  console.log('[mediapipe] Reconocimiento de manos listo para uso local.');
} catch (error) {
  // No rompe la instalación: la interfaz avisará si falta el modelo.
  console.warn(`[mediapipe] Preparación incompleta: ${error.message}`);
  console.warn('[mediapipe] Puedes reintentar con: npm run prepare:vision');
}
