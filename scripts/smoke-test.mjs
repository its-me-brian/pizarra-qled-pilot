// Prueba de humo sin navegador: arranca el servidor y comprueba HTTP + WebSocket.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5199;
const BASE = `http://127.0.0.1:${PORT}`;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`  OK  ${message}`);
}

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return response.json();
    } catch {
      // Todavía no escucha.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('El servidor no respondió en 6 s');
}

function waitForMessage(ws, type, timeout = 3000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const index = ws.pending.findIndex(message => message.type === type);
      if (index >= 0) {
        resolve(ws.pending.splice(index, 1)[0]);
        return;
      }
      if (Date.now() - start > timeout) {
        reject(new Error(`No llegó el mensaje ${type}`));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

function waitForMatching(ws, predicate, label, timeout = 3000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const index = ws.pending.findIndex(predicate);
      if (index >= 0) {
        resolve(ws.pending.splice(index, 1)[0]);
        return;
      }
      if (Date.now() - start > timeout) {
        reject(new Error(`No llegó el mensaje: ${label}`));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

function connect(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.pending = [];
    ws.on('message', raw => {
      try {
        ws.pending.push(JSON.parse(raw.toString()));
      } catch {
        // Mensaje no JSON: se ignora.
      }
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

const tempDir = await mkdtemp(path.join(os.tmpdir(), 'pizarra-smoke-'));
const dataFile = path.join(tempDir, 'board.json');
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), PIZARRA_DATA: dataFile, PIZARRA_HTTPS_PORT: '0' },
  stdio: 'ignore',
});

let tv;
let phone;
try {
  const health = await waitForServer();
  assert(health.ok && health.strokes === 0, 'GET /health responde con tablero vacío');

  for (const [url, contains] of [
    ['/', '<canvas id="board"'],
    ['/phone', '<canvas id="touchBoard"'],
    ['/src/engine.js', 'export class Board'],
    ['/src/phone.js', 'HandTracker'],
    ['/src/assets.js', 'insertImage'],
    ['/src/pdf.js', 'openPdf'],
    ['/vendor/pdfjs/pdf.mjs', 'GlobalWorkerOptions'],
    ['/vendor/mediapipe/vision_bundle.mjs', 'FilesetResolver'],
  ]) {
    const response = await fetch(`${BASE}${url}`);
    const text = await response.text();
    assert(response.ok && text.includes(contains), `GET ${url} sirve el recurso esperado`);
  }

  assert((await fetch(`${BASE}/server.js`)).status === 404, 'El servidor no expone server.js');

  tv = await connect('tv');
  phone = await connect('phone');
  const tvInit = await waitForMessage(tv, 'init');
  const phoneInit = await waitForMessage(phone, 'init');
  assert(tvInit.you !== phoneInit.you, 'Cada cliente recibe un id distinto');

  tv.send(JSON.stringify({ type: 'hello', role: 'tv' }));
  phone.send(JSON.stringify({ type: 'hello', role: 'phone' }));
  const peers = await waitForMatching(tv, m => m.type === 'peers' && m.peers.tv === 1 && m.peers.phone === 1, 'peers 1/1');
  assert(peers.peers.tv === 1 && peers.peers.phone === 1, 'El servidor cuenta TV y móvil');

  const strokeId = 'smoke-1';
  const begin = waitForMessage(tv, 'stroke:begin');
  phone.send(JSON.stringify({
    type: 'stroke:begin',
    stroke: { id: strokeId, tool: 'pen', color: '#e53935', size: 6, points: [{ x: 0.1, y: 0.2 }] },
  }));
  assert((await begin).stroke.id === strokeId, 'El móvil inicia un trazo y la TV lo recibe');

  const point = waitForMessage(tv, 'stroke:point');
  phone.send(JSON.stringify({ type: 'stroke:point', id: strokeId, point: { x: 0.8, y: 0.7 } }));
  assert((await point).point.x === 0.8, 'El punto del trazo llega a la TV');

  const outside = waitForMessage(tv, 'stroke:point');
  phone.send(JSON.stringify({ type: 'stroke:point', id: strokeId, point: { x: 1.35, y: -0.4 } }));
  assert((await outside).point.x === 1.35, 'El tablero infinito acepta coordenadas fuera de 0..1');

  const end = waitForMessage(tv, 'stroke:end');
  phone.send(JSON.stringify({ type: 'stroke:end', id: strokeId }));
  await end;
  const finalHealth = await (await fetch(`${BASE}/health`)).json();
  assert(finalHealth.strokes === 1, 'El trazo queda en el estado compartido');

  const syncUndo = waitForMessage(phone, 'sync');
  tv.send(JSON.stringify({ type: 'undo' }));
  assert((await syncUndo).strokes.length === 0, 'Deshacer vacía la pizarra en ambos clientes');

  phone.send(JSON.stringify({ type: 'redo' }));
  const syncRedo = await waitForMatching(tv, m => m.type === 'sync' && m.strokes.length === 1, 'sync con 1 trazo');
  assert(syncRedo.strokes.length === 1, 'Rehacer restaura el trazo en ambos clientes');

  const fontResponse = await fetch(`${BASE}/api/fonts`);
  const fonts = await fontResponse.json();
  assert(fontResponse.ok && fonts.some(font => font.name === 'Times New Roman'), 'GET /api/fonts ofrece fuentes');

  const syncText = waitForMatching(tv, m => m.type === 'sync' && m.strokes.some(item => item.kind === 'text'), 'sync con texto');
  phone.send(JSON.stringify({
    type: 'text:add',
    text: { id: 'smoke-text', text: 'Hola', x: 0.1, y: 0.2, w: 0.5, h: 0.18, font: '"Times New Roman", Georgia, serif', size: 56, color: '#172033', align: 'center' },
  }));
  const textMessage = await syncText;
  assert(textMessage.strokes.at(-1).text === 'Hola', 'El texto editable llega a la TV');
  assert(textMessage.strokes.at(-1).w === 0.5, 'El texto conserva su caja de ajuste automático');
  assert(textMessage.strokes.at(-1).align === 'center', 'El texto conserva la alineación elegida');

  const syncTextUndo = waitForMatching(phone, m => m.type === 'sync' && m.strokes.length === 1, 'sync sin texto tras deshacer');
  tv.send(JSON.stringify({ type: 'undo' }));
  assert((await syncTextUndo).strokes.length === 1, 'Deshacer quita el texto compartido');

  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const uploadResponse = await fetch(`${BASE}/api/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: tinyPng }),
  });
  const upload = await uploadResponse.json();
  assert(uploadResponse.ok && /^\/uploads\/[a-f0-9-]+\.png$/.test(upload.url), 'POST /api/upload guarda la imagen en el PC');
  const uploaded = await fetch(`${BASE}${upload.url}`);
  assert(uploaded.ok && uploaded.headers.get('content-type') === 'image/png', 'GET /uploads sirve la imagen subida');

  const syncImage = waitForMatching(tv, m => m.type === 'sync' && m.strokes.some(item => item.kind === 'image'), 'sync con imagen');
  phone.send(JSON.stringify({
    type: 'image:add',
    image: { id: 'smoke-img', src: upload.url, x: -0.25, y: 0.3, w: 0.5, h: 0.3 },
  }));
  const imageMessage = await syncImage;
  assert(imageMessage.strokes.at(-1).kind === 'image', 'La imagen compartida llega a la TV');

  const syncScaled = waitForMatching(tv, m => m.type === 'sync' && m.strokes.find(item => item.id === 'smoke-img')?.w === 1.6, 'sync con imagen ampliada');
  phone.send(JSON.stringify({ type: 'item:update', id: 'smoke-img', patch: { x: -1, y: 1, w: 1.6, h: 0.9 } }));
  const scaled = await syncScaled;
  assert(scaled.strokes.find(item => item.id === 'smoke-img').x === -1, 'La imagen se puede ampliar y mover desde cualquier cliente');

  const syncDeleted = waitForMatching(phone, m => m.type === 'sync' && !m.strokes.some(item => item.id === 'smoke-img'), 'sync sin la imagen borrada');
  tv.send(JSON.stringify({ type: 'item:delete', id: 'smoke-img' }));
  assert((await syncDeleted).strokes.every(item => item.id !== 'smoke-img'), 'La selección se puede eliminar en todos los dispositivos');

  const cameraMessage = waitForMessage(phone, 'camera');
  tv.send(JSON.stringify({ type: 'camera', camera: { x: 2.5, y: -1.25, z: 3 } }));
  const camera = await cameraMessage;
  assert(camera.camera.z === 3 && camera.camera.x === 2.5, 'La cámara infinita se sincroniza entre dispositivos');

  const deepZoom = waitForMessage(tv, 'camera');
  phone.send(JSON.stringify({ type: 'camera', camera: { x: 0, y: 0, z: 10000 } }));
  assert((await deepZoom).camera.z === 10000, 'El zoom acepta el extremo superior del rango');

  const lateClient = await connect('phone');
  const lateInit = await waitForMessage(lateClient, 'init');
  assert(lateInit.camera.z === 10000, 'Un cliente nuevo recibe la vista actual');
  lateClient.close();

  console.log('\nTodas las comprobaciones pasaron.');
} finally {
  tv?.close();
  phone?.close();
  server.kill();
  await rm(tempDir, { recursive: true, force: true });
}
