import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { createWorker } from 'tesseract.js';
import { MIN_ZOOM, MAX_ZOOM, DEFAULT_CAMERA } from './src/engine.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HTTPS_PORT = Number(process.env.PIZARRA_HTTPS_PORT ?? 5443);
const DATA_FILE = process.env.PIZARRA_DATA || path.join(ROOT, 'data', 'board.json');
const UPLOAD_DIR = path.join(path.dirname(DATA_FILE), 'uploads');
const FONT_DIR = path.join(ROOT, 'fonts');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.gz': 'application/gzip',
  '.wasm': 'application/wasm',
};

const state = { strokes: [], camera: { ...DEFAULT_CAMERA }, theme: 'light' };
const undoStack = [];
const redoStack = [];
const activeStrokes = new Map();
const clients = new Map();
let saveTimer = null;
let ocrWorkerPromise = null;

const clone = value => JSON.parse(JSON.stringify(value));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function normalizeCamera(input) {
  const x = Number(input?.x);
  const y = Number(input?.y);
  const z = Number(input?.z);
  if (![x, y, z].every(Number.isFinite)) return { ...state.camera };
  return { x, y, z: Math.round(clamp(z, MIN_ZOOM, MAX_ZOOM) * 1e6) / 1e6 };
}

async function loadState() {
  try {
    const raw = await fsp.readFile(DATA_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data.strokes)) state.strokes = data.strokes;
    if (data.camera) state.camera = normalizeCamera(data.camera);
    if (data.theme === 'light' || data.theme === 'dark') state.theme = data.theme;
  } catch {
    // Primer arranque o archivo todavía no escrito.
  }
}

async function saveState() {
  try {
    await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
    const temp = `${DATA_FILE}.${process.pid}.tmp`;
    await fsp.writeFile(temp, JSON.stringify({ version: 1, ...state }, null, 2));
    await fsp.rename(temp, DATA_FILE);
  } catch (error) {
    console.error('[pizarra] No se pudo guardar el tablero:', error.message);
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveState();
  }, 200);
}

function send(ws, message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function broadcast(message, except = null) {
  const payload = JSON.stringify(message);
  for (const ws of clients.keys()) {
    if (ws !== except && ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}

function peerCounts() {
  const peers = { tv: 0, phone: 0 };
  for (const client of clients.values()) {
    if (client.role === 'tv' || client.role === 'phone') peers[client.role] += 1;
  }
  return peers;
}

function commitChange(mutate, beforeSync, broadcastSync = true) {
  const previous = clone(state.strokes);
  mutate();
  undoStack.push(previous);
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  scheduleSave();
  beforeSync?.();
  if (broadcastSync) broadcast({ type: 'sync', strokes: state.strokes });
}

function undo() {
  if (!undoStack.length) return false;
  redoStack.push(clone(state.strokes));
  state.strokes = undoStack.pop();
  scheduleSave();
  return true;
}

function redo() {
  if (!redoStack.length) return false;
  undoStack.push(clone(state.strokes));
  state.strokes = redoStack.pop();
  scheduleSave();
  return true;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJson(req, limit = 32 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('La petición es demasiado grande');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function dataUrlToBuffer(dataUrl) {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(String(dataUrl || ''));
  if (!match) throw new Error('Se esperaba una imagen en base64');
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length) throw new Error('La imagen está vacía');
  const extensionByType = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
  };
  const extension = extensionByType[match[1]];
  if (!extension) throw new Error(`Formato no admitido: ${match[1]}`);
  return { buffer, extension };
}

function builtinFonts() {
  return [
    { name: 'Times New Roman', label: 'Times New Roman', primary: '"Times New Roman", Georgia, serif' },
    { name: 'Georgia', label: 'Georgia', primary: 'Georgia, "Times New Roman", serif' },
    { name: 'Arial', label: 'Arial', primary: 'Arial, Helvetica, sans-serif' },
    { name: 'Courier New', label: 'Courier New', primary: '"Courier New", monospace' },
  ];
}

async function availableFonts() {
  const fonts = builtinFonts();
  try {
    const entries = await fsp.readdir(FONT_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(woff2?|ttf|otf)$/i.test(entry.name)) continue;
      const name = entry.name.replace(/\.(woff2?|ttf|otf)$/i, '');
      fonts.push({ name, label: name, primary: `"${name}", sans-serif`, file: entry.name });
    }
  } catch {
    // La carpeta de fuentes es opcional.
  }
  return fonts;
}

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = createWorker('eng', 1, {
      langPath: path.join(ROOT, 'vendor', 'tesseract'),
      cachePath: path.join(ROOT, 'vendor', 'tesseract'),
      gzip: true,
      logger: () => {},
    }).catch(error => {
      ocrWorkerPromise = null;
      throw error;
    });
  }
  return ocrWorkerPromise;
}

function resolveStatic(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded === '/') return path.join(ROOT, 'index.html');
  if (decoded === '/phone') return path.join(ROOT, 'phone.html');
  if (decoded.startsWith('/uploads/')) {
    const target = path.resolve(UPLOAD_DIR, decoded.slice('/uploads/'.length));
    if (!target.startsWith(UPLOAD_DIR + path.sep)) return null;
    return target;
  }
  const allowed = ['/src/', '/vendor/', '/fonts/'];
  if (!allowed.some(prefix => decoded.startsWith(prefix))) return null;
  const target = path.resolve(ROOT, `.${decoded}`);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) return null;
  return target;
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      strokes: state.strokes.length,
      peers: peerCounts(),
      https: Boolean(httpsServer),
    });
    return;
  }

  if (pathname === '/api/fonts') {
    sendJson(res, 200, await availableFonts());
    return;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    try {
      const body = await readJson(req);
      const { buffer, extension } = await dataUrlToBuffer(body.data);
      await fsp.mkdir(UPLOAD_DIR, { recursive: true });
      const name = `${randomUUID()}${extension}`;
      await fsp.writeFile(path.join(UPLOAD_DIR, name), buffer);
      sendJson(res, 200, { url: `/uploads/${name}` });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return;
  }

  if (pathname === '/api/ocr' && req.method === 'POST') {
    try {
      const body = await readJson(req);
      const image = await dataUrlToBuffer(body.image);
      const worker = await getOcrWorker();
      const psm = clamp(Number(body.psm) || 7, 0, 13);
      await worker.setParameters({ tessedit_pageseg_mode: String(psm) });
      const result = await worker.recognize(image.buffer);
      sendJson(res, 200, {
        text: String(result?.data?.text || '').trim(),
        confidence: Math.round(Number(result?.data?.confidence) || 0),
      });
    } catch (error) {
      sendJson(res, 503, { error: `OCR no disponible: ${error.message}` });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Método no permitido');
    return;
  }

  const target = resolveStatic(pathname);
  if (!target) {
    sendText(res, 404, 'No encontrado');
    return;
  }

  try {
    const body = await fsp.readFile(target);
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': pathname.startsWith('/src/') || pathname.startsWith('/vendor/') ? 'no-cache' : 'public, max-age=60',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    sendText(res, 404, 'No encontrado');
  }
}

const wss = new WebSocketServer({ noServer: true });

function handleUpgrade(req, socket, head) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
}

wss.on('connection', ws => {
  const client = { id: randomUUID(), role: null, ws };
  clients.set(ws, client);
  send(ws, {
    type: 'init',
    you: client.id,
    strokes: state.strokes,
    camera: state.camera,
    theme: state.theme,
    peers: peerCounts(),
  });

  ws.on('message', raw => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'hello') {
      if (message.role === 'tv' || message.role === 'phone') client.role = message.role;
      broadcast({ type: 'peers', peers: peerCounts() });
      return;
    }

    if (message.type === 'theme:set' && (message.theme === 'light' || message.theme === 'dark')) {
      state.theme = message.theme;
      scheduleSave();
      broadcast({ type: 'theme', theme: state.theme });
      return;
    }

    if (message.type === 'stroke:begin') {
      const stroke = message.stroke;
      if (!stroke || typeof stroke.id !== 'string') return;
      const stored = clone(stroke);
      stored.owner = client.id;
      activeStrokes.set(stroke.id, stored);
      broadcast({ type: 'stroke:begin', stroke, from: client.id }, ws);
      return;
    }

    if (message.type === 'stroke:point') {
      const active = activeStrokes.get(message.id);
      if (active && message.point && Number.isFinite(Number(message.point.x)) && Number.isFinite(Number(message.point.y))) {
        active.points.push(message.point);
      }
      broadcast({ type: 'stroke:point', id: message.id, point: message.point, from: client.id }, ws);
      return;
    }

    if (message.type === 'stroke:end') {
      const active = activeStrokes.get(message.id);
      activeStrokes.delete(message.id);
      if (!active) return;
      commitChange(
        () => state.strokes.push(active),
        () => broadcast({ type: 'stroke:end', id: message.id, from: client.id }, ws),
        false,
      );
      return;
    }

    if (message.type === 'stroke:cancel') {
      activeStrokes.delete(message.id);
      broadcast({ type: 'stroke:cancel', id: message.id, from: client.id }, ws);
      return;
    }

    if (message.type === 'stroke:cancel:all') {
      activeStrokes.clear();
      broadcast({ type: 'stroke:cancel:all', from: client.id }, ws);
      return;
    }

    if (message.type === 'cursor') {
      broadcast({ type: 'cursor', ...message, from: client.id }, ws);
      return;
    }

    if (message.type === 'undo') {
      if (undo()) broadcast({ type: 'sync', strokes: state.strokes });
      return;
    }

    if (message.type === 'redo') {
      if (redo()) broadcast({ type: 'sync', strokes: state.strokes });
      return;
    }

    if (message.type === 'clear') {
      commitChange(() => { state.strokes = []; }, () => {
        activeStrokes.clear();
        broadcast({ type: 'stroke:cancel:all', from: client.id });
      });
      return;
    }

    if (message.type === 'text:add' && message.text?.id) {
      const text = { ...clone(message.text), kind: 'text' };
      commitChange(() => state.strokes.push(text));
      return;
    }

    if (message.type === 'image:add' && message.image?.id) {
      const image = { ...clone(message.image), kind: 'image' };
      commitChange(() => state.strokes.push(image));
      return;
    }

    if (message.type === 'item:update' && typeof message.id === 'string' && message.patch) {
      commitChange(() => {
        const item = state.strokes.find(entry => entry.id === message.id);
        if (item) Object.assign(item, clone(message.patch));
      });
      return;
    }

    if (message.type === 'item:delete' && typeof message.id === 'string') {
      commitChange(() => {
        state.strokes = state.strokes.filter(entry => entry.id !== message.id);
      });
      return;
    }

    if (message.type === 'camera' && message.camera) {
      state.camera = normalizeCamera(message.camera);
      broadcast({ type: 'camera', camera: state.camera, from: client.id }, ws);
      return;
    }

    if (message.type === 'camera:request') {
      send(ws, { type: 'camera', camera: state.camera });
      return;
    }

    if (message.type === 'ping') {
      send(ws, { type: 'pong', t: message.t });
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    for (const [id, stroke] of activeStrokes) {
      if (stroke.owner === client.id) activeStrokes.delete(id);
    }
    broadcast({ type: 'peers', peers: peerCounts() });
  });
});

const httpServer = http.createServer(handleRequest);
httpServer.on('upgrade', handleUpgrade);

let httpsServer = null;
const certPath = path.join(ROOT, 'certs', 'cert.pem');
const keyPath = path.join(ROOT, 'certs', 'key.pem');
if (HTTPS_PORT > 0 && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  httpsServer = https.createServer(
    { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) },
    handleRequest,
  );
  httpsServer.on('upgrade', handleUpgrade);
}

await loadState();

httpServer.listen(PORT, () => {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter(info => info && info.family === 'IPv4' && !info.internal)
    .map(info => info.address);
  console.log(`[pizarra] TV / HTTP:     http://localhost:${PORT}/`);
  console.log(`[pizarra] Móvil / HTTPS: ${httpsServer ? `https://localhost:${HTTPS_PORT}/phone` : 'desactivado (sin certificado)'}`);
  console.log(`[pizarra] IPs local:     ${ips.join(', ') || 'ninguna'}`);
});

if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`[pizarra] HTTPS escuchando en ${HTTPS_PORT}`);
  });
}

function shutdown() {
  if (saveTimer) clearTimeout(saveTimer);
  saveState().finally(() => {
    httpServer.close(() => process.exit(0));
    httpsServer?.close();
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
