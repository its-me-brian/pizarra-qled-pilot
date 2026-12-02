import { Board, DEFAULT_CAMERA, PALETTES, paletteIdFor, strokeFromPointer } from './engine.js';
import { Net } from './net.js';
import { redrawWhenFontsReady } from './fonts.js';
import { insertImage, readFileAsDataUrl, uploadImage } from './assets.js';
import { openPdf } from './pdf.js';

const canvas = document.querySelector('#board');
const hint = document.querySelector('#emptyHint');
const statusEl = document.querySelector('#status');
const toastEl = document.querySelector('#toast');
const hudTool = document.querySelector('#hudTool');
const hudLed = document.querySelector('#hudLed');
const hudInks = document.querySelector('#hudInks');
const hudZoom = document.querySelector('#hudZoom');

const board = new Board(canvas);

// Spatial v2: el cromo vivo es un HUD mínimo, no un panel de controles.
document.body.classList.add('spatial-tv');
const calibrationOverlay = document.createElement('div');
calibrationOverlay.id = 'calibrationOverlay';
calibrationOverlay.setAttribute('aria-hidden', 'true');
document.body.appendChild(calibrationOverlay);

let calibrationTimer = null;
let activeCalibrationToken = null;
let toastTimer = null;

function showToast(message, ms = 2200) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

function setStatus(message) {
  if (statusEl) statusEl.textContent = message;
}

const INK_ORDER = ['neonCyan', 'neonMint', 'neonCoral', 'neonAmber', 'neonViolet'];
const TOOL_LABELS = { pen: 'Lápiz', eraser: 'Borrador', select: 'Selección' };
const GESTURE_LABELS = { 'dos dedos': 'Lápiz', 'tres dedos': 'Borrador' };

function setHudTool(label) {
  if (hudTool && label) hudTool.textContent = label;
}

function setHudInk(color) {
  const index = INK_ORDER.indexOf(paletteIdFor(color));
  const dots = hudInks?.querySelectorAll?.('.hud-ink') ?? [];
  dots.forEach((dot, i) => dot.classList?.toggle('active', i === index));
}

function setHudZoom(camera) {
  const z = Number(camera?.z) || 1;
  if (!hudZoom) return;
  hudZoom.textContent = z >= 1000 ? `${(z / 1000).toFixed(1)}k×` : `${Math.round(z * 100)}%`;
}

let currentTheme = 'light';

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  currentTheme = next;
  document.body.classList.toggle('theme-dark', next === 'dark');
  board.setTheme(next);
}

const net = new Net({
  role: 'tv',
  onStatus: state => {
    hudLed?.classList?.toggle('online', state === 'online');
    hudLed?.classList?.toggle('offline', state === 'offline');
    if (state === 'online') setStatus('Sincronizado');
  },
});

net.on('init', message => {
  if (message.theme) applyTheme(message.theme);
  board.setStrokes(message.strokes);
  if (message.camera) {
    board.setCamera(message.camera);
    setHudZoom(message.camera);
  }
  setHudInk(message.strokes?.at?.(-1)?.color);
  hint?.classList.toggle('hidden', (message.strokes?.length ?? 0) > 0);
  if (!message.strokes?.length) showToast('Pizarra lista', 1500);
});

net.on('theme', message => applyTheme(message.theme));
net.on('sync', message => {
  board.setStrokes(message.strokes);
  setHudInk(message.strokes?.at?.(-1)?.color);
  hint?.classList.toggle('hidden', board.strokes.length > 0 || board.active.size > 0);
});

net.on('camera', message => {
  if (message.from === net.you) return;
  if (message.camera) {
    board.setCamera(message.camera);
    setHudZoom(message.camera);
  }
});

net.on('stroke:begin', message => {
  if (message.from === net.you) return;
  board.beginStroke(message.stroke);
  setHudTool(TOOL_LABELS[message.stroke?.tool]);
  setHudInk(message.stroke?.color);
  hint?.classList.toggle('hidden', true);
});
net.on('stroke:point', message => {
  if (message.from === net.you) return;
  board.addPoint(message.id, message.point);
});
net.on('stroke:end', message => {
  if (message.from === net.you) return;
  board.endStroke(message.id);
  hint?.classList.toggle('hidden', board.strokes.length > 0 || board.active.size > 0);
});
net.on('stroke:cancel', message => board.cancelStroke(message.id));
net.on('stroke:cancel:all', () => { board.cancelAll(); hint?.classList.toggle('hidden', board.strokes.length === 0); });
net.on('cursor', message => {
  board.setCursor(message);
  setHudTool(GESTURE_LABELS[message.gesture]);
});
net.on('calibration:show', message => {
  if (calibrationTimer) clearTimeout(calibrationTimer);
  activeCalibrationToken = message.token ?? null;
  const durationMs = Math.max(1000, Math.min(20000, Number(message.durationMs) || 5000));
  calibrationOverlay.textContent = `Calibrando · ${Math.round(durationMs / 1000)}s · ${activeCalibrationToken ?? '—'}`;
  calibrationOverlay.classList.add('show');
  calibrationTimer = setTimeout(() => {
    calibrationOverlay.classList.remove('show');
    activeCalibrationToken = null;
  }, durationMs);
});
net.on('calibration:ack', message => {
  // Un ack tardío de otra sesión no debe cerrar la calibración vigente.
  if (activeCalibrationToken && message.token && message.token !== activeCalibrationToken) return;
  if (calibrationTimer) clearTimeout(calibrationTimer);
  activeCalibrationToken = null;
  calibrationOverlay.classList.remove('show');
});

// ---- Herramientas, tinta y cámara ----
const INK_LABELS = { neonCyan: 'cian', neonMint: 'verde', neonCoral: 'coral', neonAmber: 'ámbar', neonViolet: 'violeta' };

let tool = 'pen';
let strokeColor = PALETTES.neonCyan.light;
let strokeSize = 6;
const ERASER_SIZE = 26;
let strokeSeq = 0;

const toolButtons = {
  pen: document.querySelector('#tvPen'),
  eraser: document.querySelector('#tvEraser'),
  select: document.querySelector('#tvSelect'),
};

// `id` único para trazos, imágenes y páginas; el servidor no impone formato.
function makeId(prefix = 's') {
  strokeSeq += 1;
  return `tv-${prefix}-${Date.now().toString(36)}-${strokeSeq}`;
}

function setTool(next) {
  tool = Object.prototype.hasOwnProperty.call(TOOL_LABELS, next) ? next : 'pen';
  for (const [name, button] of Object.entries(toolButtons)) {
    const active = name === tool;
    button?.classList.toggle('active', active);
    button?.setAttribute('aria-pressed', String(active));
  }
  if (tool !== 'select') board.setSelected(null);
  setHudTool(TOOL_LABELS[tool]);
  canvas.style.cursor = tool === 'select' ? 'grab' : 'crosshair';
  if (tool === 'eraser') showToast('Borrador: arrastrá sobre el lienzo', 1600);
  if (tool === 'select') showToast('Selección: tocá un objeto para moverlo; esquina para redimensionar', 2600);
}

function pickInk(paletteId) {
  const palette = PALETTES[paletteId];
  if (!palette) return;
  strokeColor = palette.light;
  setHudInk(strokeColor);
  setTool('pen');
  showToast(`Tinta ${INK_LABELS[paletteId] ?? paletteId}`, 1200);
}

// La cámara se comparte con el móvil, pero no en cada píxel: 70 ms de cola.
let cameraTimer = null;
function pushCamera(force = false) {
  const flush = () => {
    cameraTimer = null;
    net.send('camera', { camera: { ...board.camera } });
  };
  if (force) {
    if (cameraTimer) clearTimeout(cameraTimer);
    flush();
    return;
  }
  if (cameraTimer) return;
  cameraTimer = setTimeout(flush, 70);
}

function applyCamera() {
  setHudZoom(board.camera);
  pushCamera();
}

function zoomFromCenter(factor) {
  board.zoomAt(factor, undefined, undefined);
  setHudZoom(board.camera);
  pushCamera(true);
}

function resetView() {
  board.setCamera({ ...DEFAULT_CAMERA });
  setHudZoom(board.camera);
  pushCamera(true);
}

// ---- Dibujo directo en la TV (ratón, trackpad o pantalla táctil) ----
let localStroke = null;
let drag = null;
let pan = null;
let lastItemSent = 0;

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function startLocalStroke(event, which) {
  const point = board.screenToWorld(event.clientX, event.clientY);
  const erasing = which === 'eraser';
  const stroke = strokeFromPointer(
    makeId(erasing ? 'e' : 's'),
    erasing ? 'eraser' : 'pen',
    strokeColor,
    erasing ? ERASER_SIZE : strokeSize,
    point,
  );
  localStroke = stroke;
  board.beginStroke(stroke);
  net.send('stroke:begin', { stroke });
  hint?.classList.add('hidden');
}

function endLocalStroke() {
  if (!localStroke) return;
  net.send('stroke:end', { id: localStroke.id });
  board.endStroke(localStroke.id);
  localStroke = null;
}

// Esquina inferior derecha en píxeles de pantalla: ahí se redimensiona.
function onResizeCorner(item, local) {
  if (!item || (item.kind !== 'image' && item.kind !== 'text')) return false;
  const topLeft = board.worldToScreen({ x: Number(item.x) || 0, y: Number(item.y) || 0 });
  const right = topLeft.x + (Number(item.w) || 0) * board.camera.z * board.width;
  const bottom = topLeft.y + (Number(item.h) || 0) * board.camera.z * board.height;
  return Math.abs(local.x - right) <= 24 && Math.abs(local.y - bottom) <= 24;
}

function applyDrag(event) {
  if (!drag) return;
  const point = board.screenToWorld(event.clientX, event.clientY);
  let patch;
  if (drag.kind === 'resize') {
    const factorX = (point.x - drag.item.x) / drag.w0;
    const factorY = (point.y - drag.item.y) / drag.h0;
    const factor = Math.max(0.08, Math.max(factorX, factorY));
    patch = { w: drag.w0 * factor, h: drag.h0 * factor };
  } else if (Array.isArray(drag.points0)) {
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;
    patch = { points: drag.points0.map(entry => ({ x: entry.x + dx, y: entry.y + dy })) };
  } else {
    patch = { x: point.x - drag.dx, y: point.y - drag.dy };
  }
  board.updateItemLocal(drag.id, patch);
  drag.lastPatch = patch;
  const now = performance.now();
  if (now - lastItemSent > 90) {
    lastItemSent = now;
    net.send('item:update', { id: drag.id, patch });
  }
}

canvas.addEventListener('pointerdown', event => {
  canvas.setPointerCapture?.(event.pointerId);
  const local = canvasPoint(event);
  // Botón central, derecho o Mayús: paneo sin importar la herramienta.
  if (event.button === 1 || event.button === 2 || (tool === 'select' && event.shiftKey)) {
    event.preventDefault();
    pan = { x: event.clientX, y: event.clientY };
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (event.button !== undefined && event.button !== 0) return;

  if (tool === 'select') {
    const hit = board.hitTest(board.screenToWorld(event.clientX, event.clientY), 0.004);
    if (!hit) {
      board.setSelected(null);
      pan = { x: event.clientX, y: event.clientY };
      canvas.style.cursor = 'grabbing';
      return;
    }
    board.setSelected(hit.id);
    const start = board.screenToWorld(event.clientX, event.clientY);
    drag = {
      kind: onResizeCorner(hit, local) ? 'resize' : 'move',
      id: hit.id,
      item: hit,
      start,
      dx: start.x - (Number(hit.x) || 0),
      dy: start.y - (Number(hit.y) || 0),
      w0: Math.max(0.02, Number(hit.w) || 0.2),
      h0: Math.max(0.02, Number(hit.h) || 0.2),
      points0: Array.isArray(hit.points) ? hit.points.map(entry => ({ x: Number(entry.x) || 0, y: Number(entry.y) || 0 })) : null,
      lastPatch: null,
    };
    canvas.style.cursor = drag.kind === 'resize' ? 'nwse-resize' : 'grabbing';
    return;
  }

  event.preventDefault();
  startLocalStroke(event, tool);
});

canvas.addEventListener('pointermove', event => {
  if (pan) {
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    pan.x = event.clientX;
    pan.y = event.clientY;
    board.panByPixels(dx, dy);
    applyCamera();
    return;
  }
  if (drag) {
    event.preventDefault();
    applyDrag(event);
    return;
  }
  if (!localStroke) return;
  event.preventDefault();
  const point = board.screenToWorld(event.clientX, event.clientY);
  localStroke.points.push(point);
  board.addPoint(localStroke.id, point);
  net.send('stroke:point', { id: localStroke.id, point });
});

function endPointer() {
  if (pan) {
    pan = null;
    canvas.style.cursor = tool === 'select' ? 'grab' : 'crosshair';
    pushCamera(true);
  }
  if (drag) {
    if (drag.lastPatch) net.send('item:update', { id: drag.id, patch: drag.lastPatch });
    if (drag.kind === 'resize') showToast('Tamaño actualizado', 1000);
    drag = null;
    canvas.style.cursor = tool === 'select' ? 'grab' : 'crosshair';
  }
  endLocalStroke();
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('lostpointercapture', endPointer);
canvas.addEventListener('contextmenu', event => event.preventDefault());

canvas.addEventListener('wheel', event => {
  event.preventDefault();
  const factor = Math.exp(-event.deltaY * 0.0015);
  board.zoomAt(factor, event.clientX, event.clientY);
  applyCamera();
}, { passive: false });

function deleteSelection() {
  const id = board.selectedId;
  if (!id) {
    showToast('Elegí Seleccionar (3) y tocá un objeto para borrarlo', 2400);
    return;
  }
  const index = board.strokes.findIndex(entry => entry.id === id);
  board.setSelected(null);
  if (index >= 0) {
    board.strokes.splice(index, 1);
    board.redraw();
  }
  net.send('item:delete', { id });
  if (id === pdfItemId) pdfItemId = null;
  showToast('Objeto borrado', 1200);
}

toolButtons.pen?.addEventListener('click', () => setTool('pen'));
toolButtons.eraser?.addEventListener('click', () => setTool('eraser'));
toolButtons.select?.addEventListener('click', () => setTool('select'));

document.querySelectorAll('.hud-ink').forEach(button => {
  button.addEventListener('click', () => pickInk(button.dataset.palette));
});

document.querySelector('#tvUndo')?.addEventListener('click', () => net.send('undo'));
document.querySelector('#tvRedo')?.addEventListener('click', () => net.send('redo'));
document.querySelector('#tvZoomIn')?.addEventListener('click', () => zoomFromCenter(1.25));
document.querySelector('#tvZoomOut')?.addEventListener('click', () => zoomFromCenter(1 / 1.25));
document.querySelector('#tvFit')?.addEventListener('click', resetView);
document.querySelector('#tvDelete')?.addEventListener('click', deleteSelection);
document.querySelector('#tvTheme')?.addEventListener('click', () => {
  const next = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  net.send('theme:set', { theme: next });
  showToast(next === 'dark' ? 'Pizarra oscura' : 'Pizarra clara', 1200);
});
document.querySelector('#tvClear')?.addEventListener('click', () => {
  net.send('clear');
  showToast('Pizarra limpiada', 1200);
});

window.addEventListener('keydown', event => {
  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const key = event.key;
  if (key === 'Delete' || key === 'Backspace') {
    event.preventDefault();
    deleteSelection();
  } else if (key === '1') {
    setTool('pen');
  } else if (key === '2') {
    setTool('eraser');
  } else if (key === '3') {
    setTool('select');
  } else if (key === '+' || key === '=') {
    zoomFromCenter(1.25);
  } else if (key === '-' || key === '_') {
    zoomFromCenter(1 / 1.25);
  } else if (key === '0') {
    resetView();
  } else if (key === 'Escape') {
    board.setSelected(null);
  }
});

// ---- Imágenes y PDF desde la TV ----
const assetInput = document.querySelector('#tvAssetFile');
const pdfBar = document.querySelector('#tvPdfBar');
const pdfLabel = document.querySelector('#tvPdfLabel');

let pdfDoc = null;
let pdfPage = 1;
let pdfItemId = null;

function updatePdfBar() {
  const total = pdfDoc?.numPages ?? 0;
  if (pdfBar) pdfBar.hidden = total === 0;
  if (pdfLabel) pdfLabel.textContent = total ? `${pdfPage} / ${total}` : '— / —';
}

// Cada página se sube como imagen; si ya hay una página propia en el lienzo,
// se reemplaza su `src` con `item:update` en vez de apilar copias.
async function renderPdfPage() {
  if (!pdfDoc) return;
  const dataUrl = await pdfDoc.renderPage(pdfPage, 2);
  if (pdfItemId) {
    const url = await uploadImage(dataUrl);
    if (board.strokes.some(entry => entry.id === pdfItemId)) {
      board.updateItemLocal(pdfItemId, { src: url });
    }
    net.send('item:update', { id: pdfItemId, patch: { src: url } });
  } else {
    const result = await insertImage(dataUrl, board, net, makeId, message => showToast(message, 2500), { width: 0.55 });
    pdfItemId = result.id;
    setTool('select');
  }
  showToast(`Página ${pdfPage} de ${pdfDoc.numPages}`, 1500);
}

async function openPdfLocally(file) {
  if (pdfDoc) {
    try { await pdfDoc.close(); } catch {}
  }
  pdfDoc = null;
  pdfItemId = null;
  pdfPage = 1;
  showToast('Abriendo PDF…', 4000);
  pdfDoc = await openPdf(file);
  updatePdfBar();
  await renderPdfPage();
  showToast(`PDF de ${pdfDoc.numPages} página(s): ◀ ▶ cambia de página; arrastrá para mover`, 4200);
}

async function goPdfPage(delta) {
  if (!pdfDoc) return;
  const next = Math.min(pdfDoc.numPages, Math.max(1, pdfPage + delta));
  if (next === pdfPage) return;
  pdfPage = next;
  updatePdfBar();
  try {
    await renderPdfPage();
  } catch (error) {
    showToast(`No se pudo cambiar de página: ${error.message}`, 4000);
  }
}

document.querySelector('#tvPdfPrev')?.addEventListener('click', () => goPdfPage(-1));
document.querySelector('#tvPdfNext')?.addEventListener('click', () => goPdfPage(1));

function pickAsset(accept) {
  if (!assetInput) return;
  assetInput.accept = accept;
  assetInput.value = '';
  assetInput.click();
}

assetInput?.addEventListener('change', async () => {
  const file = assetInput.files?.[0];
  if (!file) return;
  try {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      await openPdfLocally(file);
    } else {
      showToast('Insertando…', 4000);
      const dataUrl = await readFileAsDataUrl(file);
      await insertImage(dataUrl, board, net, makeId, message => showToast(message, 2500), { width: 0.55 });
      setTool('select');
    }
  } catch (error) {
    showToast(`No se pudo insertar: ${error.message}`, 4000);
  } finally {
    assetInput.value = '';
  }
});

document.querySelector('#tvImage')?.addEventListener('click', () => pickAsset('image/*'));
document.querySelector('#tvPdf')?.addEventListener('click', () => pickAsset('application/pdf'));

setTool('pen');
net.connect();

function resize() {
  board.resize();
}
window.addEventListener('resize', resize);
if ('ResizeObserver' in window) new ResizeObserver(resize).observe(canvas);
requestAnimationFrame(resize);
redrawWhenFontsReady(() => board.redraw());
