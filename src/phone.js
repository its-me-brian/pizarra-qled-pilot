import { Board, DEFAULT_CAMERA, MIN_ZOOM, MAX_ZOOM, PALETTES, drawStroke, normalizedToWorld, paletteIdFor, scalePoints, strokeFromPointer, translatePoints } from './engine.js';
import { Net } from './net.js';
import { DEFAULT_TUNING, HandTracker } from './hand.js';
import { computeHomography, DESTINATION_CORNERS, identityHomography } from './homography.js';
import { loadFonts } from './fonts.js';
import { insertFile, insertImage } from './assets.js';
import { openPdf } from './pdf.js';

const CALIBRATION_KEY = 'pizarra-qled-calibration-v2';
const TUNING_KEY = 'pizarra-qled-gesture-tuning-v2';
const LEGACY_TUNING_KEY = 'pizarra-qled-gesture-tuning-v1';
const CORNER_NAMES = ['superior izquierda', 'superior derecha', 'inferior derecha', 'inferior izquierda'];

const touchCanvas = document.querySelector('#touchBoard');
const video = document.querySelector('#camera');
const overlay = document.querySelector('#cameraOverlay');
const statusEl = document.querySelector('#status');
const badge = document.querySelector('#netBadge');
const cameraMessage = document.querySelector('#camMessage');
const calibrationHint = document.querySelector('#calibrationHint');
const captureButton = document.querySelector('#captureCorner');
const gyroReadout = document.querySelector('#gyroReadout');
const gyroDrawButton = document.querySelector('#gyroDraw');
const secureWarning = document.querySelector('#secureWarning');
const ocrStatus = document.querySelector('#ocrStatus');
const ocrText = document.querySelector('#ocrText');
const ocrAll = document.querySelector('#ocrAll');
const textFont = document.querySelector('#textFont');
const textSize = document.querySelector('#textSize');
const textWidth = document.querySelector('#textWidth');
const textHeight = document.querySelector('#textHeight');
const gestureDebug = document.querySelector('#gestureDebug');
const tunePinch = document.querySelector('#tunePinch');
const tuneHysteresis = document.querySelector('#tuneHysteresis');
const tuneFrames = document.querySelector('#tuneFrames');
const tuneStabilize = document.querySelector('#tuneStabilize');
const tuneGain = document.querySelector('#tuneGain');
const tuneDeadZone = document.querySelector('#tuneDeadZone');
const tuneSpeed = document.querySelector('#tuneSpeed');
const tuneBeta = document.querySelector('#tuneBeta');
const zoomReadout = document.querySelector('#zoomReadout');
const syncView = document.querySelector('#syncView');
const assetFile = document.querySelector('#assetFile');
const assetStatus = document.querySelector('#assetStatus');
const pdfPageRow = document.querySelector('#pdfPageRow');
const pdfPageLabel = document.querySelector('#pdfPageLabel');
const assetSize = document.querySelector('#assetSize');
const textAlign = document.querySelector('#textAlign');
const selectionHint = document.querySelector('#selectionHint');
const themeToggle = document.querySelector('#themeToggle');

function setCamMessage(text, active = false) {
  if (!cameraMessage) return;
  const textEl = cameraMessage.querySelector('.cam-text');
  if (textEl) textEl.textContent = text;
  else cameraMessage.textContent = text;
  const dot = cameraMessage.querySelector('.cam-dot');
  if (dot) dot.style.background = active ? '#4ADE80' : '#767F8F';
}

const board = new Board(touchCanvas);
const remoteWorld = point => normalizedToWorld(point, board.camera);
let mode = 'touch';
let calibrationToken = null;
let tool = 'pen';
let color = '#0E7490';
let brushSize = 6;
let activeId = null;
let statusTimer = null;
let lastCursorSent = 0;
let lastGestureChange = 0;
let currentHand = null;
let lastHandAt = 0;
let hideCursorTimer = null;
let ocrStart = 0;
let availableFonts = [];
let lastCameraSent = 0;
let pdfDocument = null;
let pdfPage = 1;
const pointers = new Map();
let pinch = null;
let draggingItem = null;
let lastItemSent = 0;

const gyro = {
  enabled: false,
  base: null,
  point: { x: 0.5, y: 0.5 },
  sensitivity: 4,
  beta: null,
  gamma: null,
  events: 0,
  orientationUsable: false,
  lastEventAt: 0,
  lastMotionAt: 0,
  nullEvents: 0,
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Cámara y giroscopio entregan puntos normalizados de pantalla (0..1).
// El tablero y el cursor compartido usan coordenadas del MUNDO. Sin esta
// conversión, el trazo aparece desplazado cuando la vista está ampliada.
function screenToWorldPoint(point) {
  const camera = board.camera;
  const z = Number.isFinite(camera.z) && camera.z > 0 ? camera.z : 1;
  return {
    x: camera.x + ((point?.x ?? 0.5) - 0.5) / z,
    y: camera.y + ((point?.y ?? 0.5) - 0.5) / z,
  };
}

function pushRemotePointer(point, drawing, gesture = '', visible = true) {
  const world = screenToWorldPoint(point);
  if (drawing) {
    if (!activeId) beginStrokeAt(world);
    else addStrokePoint(world);
  } else {
    endStroke();
  }
  sendCursor(world, drawing, gesture, visible);
}

function makeId(prefix = 's') {
  const random = globalThis.crypto?.randomUUID?.();
  return random ? `${prefix}-${random}` : `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function setStatus(message, temporary = false) {
  statusEl.textContent = message;
  if (statusTimer) clearTimeout(statusTimer);
  if (temporary) statusTimer = setTimeout(() => {
    statusEl.textContent = badge.classList.contains('online') ? 'Sincronizado con el PC' : 'Sin conexión con el PC';
  }, 2400);
}

let currentTheme = 'light';

// El cromo del móvil es oscuro; la miniatura sigue el tema compartido por la TV.
function applySharedTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  currentTheme = next;
  board.setTheme(next);
  const surface = next === 'dark' ? '#0D0D0F' : '#FAF8F5';
  board.setBackground(surface, surface, next);
  const paletteId = paletteIdFor(color);
  if (paletteId && PALETTES[paletteId]?.light) {
    color = PALETTES[paletteId].light;
    // Los swatches guardan la variante clara. Comparar por hex deja el dock
    // sin selección cuando el color activo viene de otro tema.
    document.querySelectorAll('.swatch').forEach(s => {
      s.classList.toggle('selected', paletteIdFor(s.dataset.color) === paletteId);
    });
  }
  if (themeToggle) {
    themeToggle.setAttribute('aria-label', next === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro');
    themeToggle.innerHTML = next === 'dark'
      ? '<svg class="icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"/></svg>'
      : '<svg class="icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3c.2 0 .4 0 .6.02A7 7 0 0 0 21 12.79Z"/></svg>';
  }
}

applySharedTheme('light');

themeToggle?.addEventListener('click', () => {
  const next = currentTheme === 'dark' ? 'light' : 'dark';
  applySharedTheme(next);
  net.send('theme:set', { theme: next });
  setStatus(next === 'dark' ? 'Pizarra en modo oscuro' : 'Pizarra en modo claro', true);
});

function checkSecureContext() {
  if (window.isSecureContext) {
    secureWarning.hidden = true;
    return;
  }
  secureWarning.hidden = false;
  secureWarning.innerHTML = `Estás en <code>${location.origin}</code>. El navegador bloquea cámara y sensores en HTTP. Abre <code>https://${location.hostname}:5443/phone</code> y acepta el aviso del certificado.`;
}

checkSecureContext();

const net = new Net({
  role: 'phone',
  onStatus: state => {
    badge.classList.toggle('online', state === 'online');
    badge.classList.toggle('offline', state === 'offline');
    badge.querySelector('span').textContent = state === 'online' ? 'Conectado al PC' : state === 'connecting' ? 'Conectando…' : 'Sin conexión';
  },
});

function applyBoard(strokes) {
  board.setStrokes(strokes);
  ocrStart = Math.min(ocrStart, board.strokes.length);
}

net.on('init', message => {
  if (message.theme) applySharedTheme(message.theme);
  applyBoard(message.strokes);
  if (message.camera) board.setCamera(message.camera);
  updateZoomReadout();
});
net.on('theme', message => applySharedTheme(message.theme));
net.on('sync', message => {
  // Un sync a mitad de trazo reconstruye el tablero y borra board.active.
  // Sin esto, los puntos siguientes llegan a un id que ya no existe.
  if (activeId) {
    net.send('stroke:cancel', { id: activeId });
    activeId = null;
    sendCursor({ x: 0.5, y: 0.5 }, false, '', false);
  }
  applyBoard(message.strokes);
  if (board.selectedId && !board.strokes.some(item => item.id === board.selectedId)) board.setSelected(null);
});
net.on('camera', message => {
  if (message.from === net.you || !syncView.checked) return;
  board.setCamera(message.camera);
  updateZoomReadout();
});
// La TV pide una calibración guiada: abrimos el modo cámara y mostramos el HUD.
net.on('calibration:show', message => {
  calibrationToken = message.token ?? null;
  const seconds = Math.max(1, Math.min(10, Math.round(Number(message.durationMs) / 1000) || 5));
  document.querySelector('.mode[data-mode="camera"]')?.click();
  setStatus(`Calibración guiada · ${seconds}s`, false);
  updateCalibrationUI();
});
net.on('stroke:begin', message => {
  if (message.from === net.you) return;
  board.beginStroke(message.stroke);
});
net.on('stroke:point', message => {
  if (message.from === net.you) return;
  board.addPoint(message.id, message.point);
});
net.on('stroke:end', message => {
  if (message.from === net.you) return;
  board.endStroke(message.id);
});
net.on('stroke:cancel', message => board.cancelStroke(message.id));
net.on('stroke:cancel:all', () => board.cancelAll());
net.connect();

function strokeStyle() {
  return {
    tool,
    color,
    size: tool === 'eraser' ? Math.max(24, brushSize * 4) : brushSize,
  };
}

function beginStrokeAt(point) {
  if (activeId) return;
  activeId = makeId();
  const style = strokeStyle();
  board.beginStroke(strokeFromPointer(activeId, style.tool, style.color, style.size, point));
  net.send('stroke:begin', { stroke: board.active.get(activeId) });
}

function addStrokePoint(point) {
  if (!activeId) return;
  board.addPoint(activeId, point);
  net.send('stroke:point', { id: activeId, point });
}

function endStroke() {
  if (!activeId) return;
  board.endStroke(activeId);
  net.send('stroke:end', { id: activeId });
  activeId = null;
}

function sendCursor(point, drawing, gesture = '', visible = true) {
  const now = performance.now();
  if (net.saturated || now - lastCursorSent < 45) return;
  lastCursorSent = now;
  net.send('cursor', { point, visible, drawing, gesture });
}

touchCanvas.addEventListener('pointerdown', event => {
  if (event.button !== undefined && event.button !== 0) return;
  event.preventDefault();
  touchCanvas.setPointerCapture?.(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pointers.size === 2) {
    endStroke();
    draggingItem = null;
    const [a, b] = [...pointers.values()];
    pinch = {
      distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      camera: { ...board.camera },
      cx: (a.x + b.x) / 2,
      cy: (a.y + b.y) / 2,
    };
    return;
  }
  if (tool === 'select') {
    const point = board.screenToWorld(event.clientX, event.clientY);
    const item = board.hitTest(point, 0.01 / board.camera.z);
    board.setSelected(item?.id || null);
    if (item?.kind === 'stroke' && Array.isArray(item.points) && item.points.length) {
      const anchor = { ...item.points[0] };
      draggingItem = {
        id: item.id,
        kind: 'stroke',
        dx: point.x - anchor.x,
        dy: point.y - anchor.y,
        anchor,
        points: item.points.map(p => ({ ...p })),
      };
    } else if (item && Number.isFinite(item.x) && Number.isFinite(item.y)) {
      draggingItem = { id: item.id, kind: 'item', dx: point.x - item.x, dy: point.y - item.y };
    }
    return;
  }
  beginStrokeAt(board.screenToWorld(event.clientX, event.clientY));
});
touchCanvas.addEventListener('pointermove', event => {
  if (!pointers.has(event.pointerId)) return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch.camera.z * (distance / pinch.distance)));
    board.setCamera({
      x: pinch.camera.x - (cx - pinch.cx) / (z * board.width),
      y: pinch.camera.y - (cy - pinch.cy) / (z * board.height),
      z,
    });
    updateZoomReadout();
    pushCamera();
    return;
  }
  if (draggingItem) {
    const point = board.screenToWorld(event.clientX, event.clientY);
    let patch;
    if (draggingItem.kind === 'stroke') {
      patch = {
        points: translatePoints(
          draggingItem.points,
          (point.x - draggingItem.dx) - draggingItem.anchor.x,
          (point.y - draggingItem.dy) - draggingItem.anchor.y,
        ),
      };
    } else {
      patch = { x: point.x - draggingItem.dx, y: point.y - draggingItem.dy };
    }
    board.updateItemLocal(draggingItem.id, patch);
    draggingItem.lastPatch = patch;
    const now = performance.now();
    if (now - lastItemSent > 90) {
      lastItemSent = now;
      net.send('item:update', { id: draggingItem.id, patch });
    }
    return;
  }
  if (!activeId) return;
  event.preventDefault();
  addStrokePoint(board.screenToWorld(event.clientX, event.clientY));
});
function releaseTouch(event) {
  const wasPinching = !!pinch;
  pointers.delete(event.pointerId);
  if (pinch && pointers.size < 2) pinch = null;
  if (draggingItem) {
    if (draggingItem.lastPatch) {
      net.send('item:update', { id: draggingItem.id, patch: draggingItem.lastPatch });
    }
    draggingItem = null;
  }
  endStroke();
  // El último estado de la pinza nunca debía quedar descartado por el throttle.
  if (wasPinching && pointers.size < 2) pushCamera(true);
}
touchCanvas.addEventListener('pointerup', releaseTouch);
touchCanvas.addEventListener('pointercancel', releaseTouch);
touchCanvas.addEventListener('lostpointercapture', releaseTouch);

function setTool(nextTool) {
  tool = nextTool;
  document.querySelector('#penTool').classList.toggle('active', tool === 'pen');
  document.querySelector('#eraserTool').classList.toggle('active', tool === 'eraser');
  document.querySelector('#selectTool').classList.toggle('active', tool === 'select');
  if (tool !== 'select') board.setSelected(null);
  selectionHint.textContent = tool === 'select'
    ? 'Toca un trazo, imagen o texto para seleccionarlo; arrastra imágenes y textos para moverlos.'
    : 'Selecciona con ↖ un trazo, imagen o texto para ampliarlo o borrarlo.';
}

function scaleSelected(factor) {
  const item = board.strokes.find(entry => entry.id === board.selectedId);
  if (!item || !['image', 'text', 'stroke'].includes(item.kind)) {
    setStatus('Selecciona primero un trazo, una imagen o un texto con ↖', true);
    return;
  }
  if (item.kind === 'stroke') {
    net.send('item:update', { id: item.id, patch: { points: scalePoints(item.points, factor) } });
  } else {
    const w = Math.max(0.001, Math.min(10000, (Number(item.w) || 0.5) * factor));
    const h = Math.max(0.001, Math.min(10000, (Number(item.h) || 0.3) * factor));
    net.send('item:update', {
      id: item.id,
      patch: { x: item.x + ((item.w - w) / 2), y: item.y + ((item.h - h) / 2), w, h },
    });
  }
  setStatus(factor > 1 ? 'Selección ampliada' : 'Selección reducida', true);
}
document.querySelector('#itemBigger').addEventListener('click', () => scaleSelected(1.4));
document.querySelector('#itemSmaller').addEventListener('click', () => scaleSelected(1 / 1.4));
document.querySelector('#itemDelete').addEventListener('click', () => {
  if (!board.selectedId) return setStatus('No hay nada seleccionado', true);
  net.send('item:delete', { id: board.selectedId });
  board.setSelected(null);
  setStatus('Objeto eliminado', true);
});

document.querySelector('#penTool').addEventListener('click', () => setTool('pen'));
document.querySelector('#eraserTool').addEventListener('click', () => setTool('eraser'));
document.querySelector('#selectTool').addEventListener('click', () => setTool('select'));
document.querySelectorAll('.swatch').forEach(button => {
  button.addEventListener('click', () => {
    color = button.dataset.color;
    document.querySelectorAll('.swatch').forEach(s => s.classList.toggle('selected', s === button));
    setTool('pen');
  });
});
document.querySelector('#brushSize').addEventListener('input', event => { brushSize = Number(event.target.value); });
document.querySelector('#undoBtn').addEventListener('click', () => net.send('undo'));
document.querySelector('#redoBtn').addEventListener('click', () => net.send('redo'));
document.querySelector('#clearBtn').addEventListener('click', () => {
  if (board.strokes.length && !confirm('¿Borrar la pizarra en todos los dispositivos?')) return;
  net.send('clear');
});

// ---------------- Modo cámara ----------------

const tracker = new HandTracker({
  video,
  onUpdate: handleHand,
  onStatus: message => setStatus(message),
  tuning: readTuning(),
});

function readTuning() {
  try {
    const current = localStorage.getItem(TUNING_KEY);
    if (current) return JSON.parse(current);
    const legacy = localStorage.getItem(LEGACY_TUNING_KEY);
    if (!legacy) return {};
    const saved = JSON.parse(legacy);
    // Quien dejó los valores anteriores sin tocarlos recibe el ajuste nuevo.
    // Si los había personalizado, se conservan.
    if (saved.gain === 1 && saved.speedLimit === 2.2) {
      saved.gain = DEFAULT_TUNING.gain;
      saved.speedLimit = DEFAULT_TUNING.speedLimit;
    }
    localStorage.setItem(TUNING_KEY, JSON.stringify(saved));
    return saved;
  } catch {
    return {};
  }
}

function applyTuningToUI() {
  const t = tracker.getTuning();
  tunePinch.value = String(Math.round(t.pinchRatio * 100));
  tuneHysteresis.value = String(Math.round(t.hysteresis * 100));
  tuneFrames.value = String(t.startFrames);
  tuneStabilize.value = String(t.stabilizeMs);
  tuneGain.value = String(Math.round(t.gain * 100));
  tuneDeadZone.value = String(Math.round(t.deadZone * 1000));
  tuneSpeed.value = String(Math.round(t.speedLimit * 100));
  tuneBeta.value = String(Math.round(t.beta * 1000));
}

function saveTuning() {
  const startFrames = Number(tuneFrames.value);
  const tuning = {
    pinchRatio: Number(tunePinch.value) / 100,
    hysteresis: Number(tuneHysteresis.value) / 100,
    startFrames,
    releaseFrames: Math.max(startFrames + 2, 5),
    stabilizeMs: Number(tuneStabilize.value),
    gain: Number(tuneGain.value) / 100,
    deadZone: Number(tuneDeadZone.value) / 1000,
    speedLimit: Number(tuneSpeed.value) / 100,
    beta: Number(tuneBeta.value) / 1000,
  };
  tracker.configure(tuning);
  localStorage.setItem(TUNING_KEY, JSON.stringify(tracker.getTuning()));
  setStatus('Ajuste de gestos guardado', true);
}

const tuningInputs = [tunePinch, tuneHysteresis, tuneFrames, tuneStabilize, tuneGain, tuneDeadZone, tuneSpeed, tuneBeta];
tuningInputs.forEach(input => input.addEventListener('change', saveTuning));
document.querySelector('#tuneReset').addEventListener('click', () => {
  tracker.configure({ ...DEFAULT_TUNING });
  localStorage.setItem(TUNING_KEY, JSON.stringify(tracker.getTuning()));
  applyTuningToUI();
  setStatus('Gestos restablecidos', true);
});
applyTuningToUI();

function loadCalibration() {
  try {
    const raw = localStorage.getItem(CALIBRATION_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === 4) {
      tracker.setCalibration(
        parsed.map(p => (p && typeof p.x === 'number' ? { x: p.x, y: p.y } : null)),
        parsed.every(Boolean) ? computeHomography(parsed, DESTINATION_CORNERS) : identityHomography(),
      );
    }
  } catch (error) {
    console.warn('[calibración] No se pudo recuperar', error);
  }
}

function saveCalibration() {
  localStorage.setItem(CALIBRATION_KEY, JSON.stringify(tracker.getCalibration()));
  updateCalibrationUI();
}

function updateCalibrationUI() {
  const points = tracker.getCalibration();
  const count = points.filter(Boolean).length;
  captureButton.textContent = count >= 4 ? 'Recalibrar' : `Capturar esquina ${count + 1}`;
  const calibrated = count === 4;
  calibrationHint.textContent = calibrated
    ? 'Calibración lista. El dedo índice mueve el cursor sobre la pizarra.'
    : `Coloca la punta del índice en la esquina ${CORNER_NAMES[count]} del área de dibujo y captura.`;
  const hudCorners = document.querySelector('#hudCorners');
  if (hudCorners) hudCorners.textContent = `${count}/4`;
  const hudToken = document.querySelector('#hudToken');
  if (hudToken) hudToken.textContent = calibrationToken ?? '—';
}

function drawOverlay() {
  const rect = overlay.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (overlay.width !== Math.round(rect.width * dpr)) overlay.width = Math.round(rect.width * dpr);
  if (overlay.height !== Math.round(rect.height * dpr)) overlay.height = Math.round(rect.height * dpr);
  const ctx = overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const points = tracker.getCalibration();
  if (points.every(Boolean)) {
    ctx.strokeStyle = '#ffd43b';
    ctx.fillStyle = '#ffd43b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach((p, index) => {
      const x = p.x * rect.width;
      const y = p.y * rect.height;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
    points.forEach((p, index) => {
      ctx.beginPath();
      ctx.arc(p.x * rect.width, p.y * rect.height, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(String(index + 1), p.x * rect.width + 10, p.y * rect.height - 8);
    });
  } else {
    ctx.strokeStyle = '#ffffff88';
    ctx.setLineDash([6, 5]);
    ctx.strokeRect(rect.width * 0.15, rect.height * 0.15, rect.width * 0.7, rect.height * 0.7);
    ctx.setLineDash([]);
  }

  const raw = currentHand?.raw || tracker.lastPoint;
  if (raw) {
    ctx.beginPath();
    ctx.arc(raw.x * rect.width, raw.y * rect.height, currentHand?.drawing ? 14 : 9, 0, Math.PI * 2);
    ctx.strokeStyle = currentHand?.drawing ? '#ff6b6b' : '#51cf66';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

function handleHand(state) {
  currentHand = state;
  drawOverlay();
  if (!state || !state.handPresent || !state.point) {
    endStroke();
    // Coast breve: si la cámara pierde un frame, el cursor no salta al centro.
    if (hideCursorTimer) clearTimeout(hideCursorTimer);
    hideCursorTimer = setTimeout(() => {
      if (performance.now() - lastHandAt > 400) {
        pushRemotePointer({ x: 0.5, y: 0.5 }, false, '', false);
        currentHand = null;
        drawOverlay();
      }
    }, 400);
    if (tracker.detectError) setCamMessage(`Error de inferencia: ${tracker.detectError}`, false);
    const early = state?.debug || {};
    gestureDebug.textContent = state && !state.handPresent
      ? `Estabilizando mano… ${early.handAge ?? 0} ms · ${early.cpuFallback ? 'CPU' : 'GPU'}`
      : `Sin mano detectada · ${tracker.cpuFallback ? 'CPU' : 'GPU'} · palma abierta a 40-60 cm de la cámara`;
    return;
  }
  if (hideCursorTimer) {
    clearTimeout(hideCursorTimer);
    hideCursorTimer = null;
  }
  lastHandAt = performance.now();
  pushRemotePointer(state.point, !!state.drawing, state.gesture, state.visible !== false);

  const now = performance.now();
  if (now - lastGestureChange > 900 && state.canChangeTool) {
    if (state.gesture === 'dos dedos' && tool !== 'pen') {
      setTool('pen');
      lastGestureChange = now;
      setStatus('Lápiz por gesto', true);
    } else if (state.gesture === 'tres dedos' && tool !== 'eraser') {
      setTool('eraser');
      lastGestureChange = now;
      setStatus('Borrador por gesto', true);
    }
  }
  if (state.debug?.detectError) {
    setCamMessage(`Error de inferencia: ${state.debug.detectError}`, false);
  } else {
    setCamMessage(`${state.gesture} · ${Math.round(state.point.x * 100)}% / ${Math.round(state.point.y * 100)}%`, true);
  }
  const close = state.thresholds?.close ?? 0.45;
  const debug = state.debug || {};
  gestureDebug.textContent = `Pinza ${state.pinchScore?.toFixed(2) ?? '—'} / cierre ${close.toFixed(2)} · 2º dedo ${state.secondRatio?.toFixed(2) ?? '—'} ${state.secondClear ? 'despejado' : 'bloquea'} · dedos ${state.extended ?? '—'} · ${debug.stabilized ? 'estable' : 'estabilizando'} ${debug.closeFrames ?? 0}/3 · ${state.drawing ? 'DIBUJANDO' : state.gesture}${debug.cpuFallback ? ' · CPU' : ''}`;
}

document.querySelector('#cameraStart').addEventListener('click', async () => {
  try {
    await tracker.start();
    setCamMessage('Cámara activa. Coloca la mano frente al teléfono.', true);
    setStatus('Cámara y reconocimiento activos', true);
  } catch (error) {
    const hint = window.isSecureContext ? '' : ' · Abre la versión HTTPS del control (puerto 5443).';
    setCamMessage(`No se pudo abrir la cámara: ${error.message}${hint}`, false);
    setStatus('Error de cámara', true);
  }
});
document.querySelector('#cameraStop').addEventListener('click', () => {
  tracker.stop();
  currentHand = null;
  endStroke();
  drawOverlay();
  setCamMessage('Cámara detenida.', false);
});
captureButton.addEventListener('click', async () => {
  try {
    await tracker.init();
    if (!tracker.running) await tracker.start();
    const points = tracker.getCalibration();
    const index = points.every(Boolean) ? -1 : points.findIndex(p => !p);
    if (index === -1) tracker.resetCalibration();
    tracker.captureCorner(index === -1 ? 0 : index);
    saveCalibration();
    drawOverlay();
    setStatus(`Esquina ${index === -1 ? 1 : index + 1} capturada`, true);
    const updated = tracker.getCalibration();
    if (updated.every(Boolean) && calibrationToken) {
      net.send('calibration:ack', { token: calibrationToken });
      calibrationToken = null;
      updateCalibrationUI();
    }
  } catch (error) {
    setStatus(error.message, true);
  }
});
document.querySelector('#resetCalibration').addEventListener('click', () => {
  tracker.resetCalibration();
  saveCalibration();
  drawOverlay();
  setStatus('Calibración reiniciada', true);
});

// ---------------- Modo puntero aéreo (giroscopio) ----------------

document.querySelector('#gyroEnable').addEventListener('click', async () => {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const permission = await DeviceOrientationEvent.requestPermission();
      if (permission !== 'granted') throw new Error('Permiso de sensores denegado');
    }
    gyro.enabled = true;
    gyro.events = 0;
    gyro.nullEvents = 0;
    gyro.orientationUsable = false;
    gyroReadout.textContent = 'Sensores activos. Pulsa «Centrar cursor» antes de dibujar.';
    setStatus('Giroscopio activo', true);
    setTimeout(() => {
      if (!gyro.enabled || gyro.events) return;
      gyroReadout.textContent = window.isSecureContext
        ? 'No llegan eventos. Comprueba que el navegador permita los sensores y mantén esta pantalla abierta.'
        : 'No llegan eventos: esta página no es contexto seguro. Abre el puerto 5443 por HTTPS.';
    }, 1800);
  } catch (error) {
    gyroReadout.textContent = error.message;
  }
});
document.querySelector('#gyroCenter').addEventListener('click', () => {
  gyro.base = { beta: gyro.beta ?? 0, gamma: gyro.gamma ?? 0 };
  gyro.point = { x: 0.5, y: 0.5 };
  gyroReadout.textContent = 'Cursor centrado.';
});
document.querySelector('#gyroSensitivity').addEventListener('input', event => {
  gyro.sensitivity = Number(event.target.value);
});

window.addEventListener('deviceorientation', event => {
  if (!gyro.enabled) return;
  gyro.events += 1;
  gyro.lastEventAt = performance.now();
  if (event.beta === null || event.gamma === null) {
    gyro.nullEvents += 1;
    gyroReadout.textContent = `El navegador envía eventos sin β/γ (${gyro.nullEvents}). Prueba con Chrome y mantén la pantalla encendida.`;
    return;
  }
  gyro.orientationUsable = true;
  gyro.beta = event.beta;
  gyro.gamma = event.gamma;
  if (!gyro.base) {
    gyroReadout.textContent = 'Pulsa «Centrar cursor» para fijar el neutro.';
    return;
  }
  const scale = 0.006 * gyro.sensitivity;
  const dx = event.gamma - gyro.base.gamma;
  const dy = event.beta - gyro.base.beta;
  const x = Math.abs(dx) < 2 ? gyro.point.x : Math.min(1, Math.max(0, gyro.point.x + dx * scale * 0.25));
  const y = Math.abs(dy) < 2 ? gyro.point.y : Math.min(1, Math.max(0, gyro.point.y + dy * scale * 0.25));
  gyro.point = { x: x * 0.85 + gyro.point.x * 0.15, y: y * 0.85 + gyro.point.y * 0.15 };
  gyroReadout.textContent = `Cursor ${Math.round(gyro.point.x * 100)}% / ${Math.round(gyro.point.y * 100)}% · β ${Math.round(event.beta)}° γ ${Math.round(event.gamma)}° · ${gyro.events} eventos`;
  pushRemotePointer(gyro.point, !!activeId, 'aéreo');
});

// En algunos Android Chrome no llega deviceorientation pero sí devicemotion.
// Integramos la velocidad angular para que el cursor siga respondiendo.
window.addEventListener('devicemotion', event => {
  if (!gyro.enabled || gyro.orientationUsable) return;
  const rate = event.rotationRate;
  if (!rate || rate.beta === null || rate.gamma === null) return;
  const now = performance.now();
  const dt = gyro.lastMotionAt ? Math.min(0.1, (now - gyro.lastMotionAt) / 1000) : 0;
  gyro.lastMotionAt = now;
  if (!dt || !gyro.base) {
    gyroReadout.textContent = 'Pulsa «Centrar cursor» para fijar el neutro.';
    return;
  }
  const scale = 0.05 * gyro.sensitivity;
  const x = clamp(gyro.point.x + rate.gamma * dt * scale, 0, 1);
  const y = clamp(gyro.point.y + rate.beta * dt * scale, 0, 1);
  gyro.point = { x: x * 0.8 + gyro.point.x * 0.2, y: y * 0.8 + gyro.point.y * 0.2 };
  gyroReadout.textContent = `Cursor ${Math.round(gyro.point.x * 100)}% / ${Math.round(gyro.point.y * 100)}% · devicemotion`;
  pushRemotePointer(gyro.point, !!activeId, 'aéreo');
});

gyroDrawButton.addEventListener('pointerdown', event => {
  event.preventDefault();
  gyroDrawButton.setPointerCapture?.(event.pointerId);
  gyroDrawButton.classList.add('active');
  beginStrokeAt(screenToWorldPoint(gyro.point));
});
const releaseGyroDraw = () => {
  gyroDrawButton.classList.remove('active');
  endStroke();
};
gyroDrawButton.addEventListener('pointerup', releaseGyroDraw);
gyroDrawButton.addEventListener('pointercancel', releaseGyroDraw);
gyroDrawButton.addEventListener('lostpointercapture', releaseGyroDraw);

// ---------------- Cambio de modo ----------------

document.querySelectorAll('.mode').forEach(button => {
  button.addEventListener('click', () => {
    const next = button.dataset.mode;
    if (next === mode) return;
    endStroke();
    if (mode === 'camera') tracker.stop();
    mode = next;
    document.querySelectorAll('.mode').forEach(b => b.classList.toggle('active', b === button));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === `${mode}Panel`));
    if (mode === 'touch') document.querySelector('#touchStage').appendChild(touchCanvas);
    else document.querySelector(`#${mode}BoardSlot`).appendChild(touchCanvas);
    board.resize();
    if (tool === 'select') setTool('pen');
    if (typeof closeSheet === 'function') closeSheet();
    pushRemotePointer({ x: 0.5, y: 0.5 }, false, '', false);
    if (mode === 'camera') {
      loadCalibration();
      updateCalibrationUI();
      drawOverlay();
      setStatus('Modo cámara: activa la cámara para detectar manos', true);
    } else if (mode === 'gyro') {
      setStatus('Modo puntero aéreo', true);
    } else {
      setStatus('Modo táctil', true);
    }
  });
});

// ---------------- Vista infinita ----------------

function updateZoomReadout() {
  zoomReadout.textContent = `Zoom ${Math.round(board.camera.z * 100)}% · centro ${board.camera.x.toFixed(2)}, ${board.camera.y.toFixed(2)}`;
}

function pushCamera(force = false) {
  if (!syncView.checked) return;
  const now = performance.now();
  if (!force && now - lastCameraSent < 60) return;
  lastCameraSent = now;
  net.send('camera', { camera: board.camera });
}

function zoomFromCenter(factor) {
  const rect = touchCanvas.getBoundingClientRect();
  board.zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  updateZoomReadout();
  pushCamera(true);
}

document.querySelector('#viewIn').addEventListener('click', () => zoomFromCenter(1.3));
document.querySelector('#viewOut').addEventListener('click', () => zoomFromCenter(1 / 1.3));
document.querySelector('#viewReset').addEventListener('click', () => {
  board.setCamera(DEFAULT_CAMERA);
  updateZoomReadout();
  pushCamera(true);
});
document.querySelector('#viewFit').addEventListener('click', () => {
  board.fitToContent();
  updateZoomReadout();
  pushCamera(true);
});
document.querySelector('#exportPng').addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = board.toDataURL('all');
  link.download = `pizarra-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  link.click();
  setStatus('PNG exportado', true);
});
syncView.addEventListener('change', () => {
  if (syncView.checked) {
    net.send('camera:request');
    setStatus('Vista sincronizada con la TV', true);
  } else {
    setStatus('Vista independiente del móvil', true);
  }
});

// ---------------- Imágenes y PDF ----------------

function assetOptions(overrides = {}) {
  const width = Number(assetSize.value) / 100;
  return { width, ...overrides };
}

async function insertPdfPage() {
  if (!pdfDocument) return;
  try {
    assetStatus.textContent = `Renderizando página ${pdfPage}…`;
    const dataUrl = await pdfDocument.renderPage(pdfPage, 2);
    await insertImage(dataUrl, board, net, makeId, message => setStatus(message, true), assetOptions());
    assetStatus.textContent = `Página ${pdfPage} insertada en la pizarra.`;
  } catch (error) {
    assetStatus.textContent = `No se pudo insertar: ${error.message}`;
  }
}

async function insertAllPdfPages() {
  if (!pdfDocument) return;
  const total = Math.min(pdfDocument.numPages, 12);
  try {
    for (let page = 1; page <= total; page += 1) {
      assetStatus.textContent = `Renderizando página ${page} de ${total}…`;
      const dataUrl = await pdfDocument.renderPage(page, 1.6);
      const width = Number(assetSize.value) / 100;
      const height = width * (board.width / Math.max(board.height, 1)) * 1.45;
      await insertImage(dataUrl, board, net, makeId, null, {
        width,
        x: board.camera.x - width / 2,
        y: board.camera.y - height / 2 + (page - 1) * height,
      });
    }
    assetStatus.textContent = total < pdfDocument.numPages
      ? `Insertadas ${total} páginas (límite de 12 por seguridad).`
      : `Insertadas ${total} páginas en columna.`;
  } catch (error) {
    assetStatus.textContent = `No se pudieron insertar las páginas: ${error.message}`;
  }
}

assetFile.addEventListener('change', async () => {
  const file = assetFile.files?.[0];
  if (!file) return;
  try {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      await pdfDocument?.close();
      pdfDocument = await openPdf(file);
      pdfPage = 1;
      pdfPageRow.hidden = false;
      pdfPageLabel.textContent = `Página 1 / ${pdfDocument.numPages}`;
      assetStatus.textContent = `PDF abierto: ${pdfDocument.numPages} página(s). Elige una e insértala.`;
    } else {
      await pdfDocument?.close();
      pdfDocument = null;
      pdfPageRow.hidden = true;
      assetStatus.textContent = 'Subiendo imagen…';
      await insertFile(file, board, net, makeId, message => setStatus(message, true), assetOptions());
      assetStatus.textContent = 'Imagen insertada en el centro de la vista.';
    }
  } catch (error) {
    assetStatus.textContent = `No se pudo abrir: ${error.message}`;
  }
  assetFile.value = '';
});
document.querySelector('#pdfPrev').addEventListener('click', () => {
  if (!pdfDocument || pdfPage <= 1) return;
  pdfPage -= 1;
  pdfPageLabel.textContent = `Página ${pdfPage} / ${pdfDocument.numPages}`;
});
document.querySelector('#pdfNext').addEventListener('click', () => {
  if (!pdfDocument || pdfPage >= pdfDocument.numPages) return;
  pdfPage += 1;
  pdfPageLabel.textContent = `Página ${pdfPage} / ${pdfDocument.numPages}`;
});
document.querySelector('#pdfInsert').addEventListener('click', insertPdfPage);
document.querySelector('#pdfInsertAll').addEventListener('click', insertAllPdfPages);

// ---------------- Escritura → texto ----------------

let lastOcrBounds = { x: 0.05, y: 0.05 };

function strokesForOcr() {
  const from = ocrAll.checked ? 0 : ocrStart;
  return board.strokes.slice(from).filter(item => (
    item.kind !== 'text' && item.tool !== 'eraser' && Array.isArray(item.points) && item.points.length
  ));
}

function renderOcrImage(strokes) {
  const points = strokes.flatMap(stroke => stroke.points);
  if (!points.length) return null;
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 0.02);
  const spanY = Math.max(maxY - minY, 0.02);
  lastOcrBounds = { x: minX, y: minY };
  const width = 1600;
  const aspect = (spanX * 16) / (spanY * 9);
  const height = clamp(Math.round(width / aspect), 160, 1200);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  const pad = 0.06;
  for (const stroke of strokes) {
    drawStroke(ctx, {
      tool: 'pen',
      color: '#000000',
      size: Math.max(8, (Number(stroke.size) || 6) * 1.4),
      points: stroke.points.map(point => ({
        x: pad + ((point.x - minX) / spanX) * (1 - 2 * pad),
        y: pad + ((point.y - minY) / spanY) * (1 - 2 * pad),
      })),
    }, width, height);
  }
  return canvas.toDataURL('image/png');
}

document.querySelector('#ocrRecognize').addEventListener('click', async () => {
  const strokes = strokesForOcr();
  if (!strokes.length) {
    ocrStatus.textContent = 'No hay trazos nuevos. Dibuja una palabra o marca «Todo el tablero».';
    return;
  }
  const image = renderOcrImage(strokes);
  ocrStatus.textContent = 'Reconociendo en el PC…';
  try {
    const response = await fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image, psm: 7 }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Error de OCR');
    ocrText.value = result.text;
    ocrStatus.textContent = result.text
      ? `Reconocido con ${result.confidence}% de confianza. Corrígelo antes de insertar.`
      : 'No se reconoció texto. Prueba a escribir más grande o con letra de imprenta.';
  } catch (error) {
    ocrStatus.textContent = `OCR no disponible: ${error.message}`;
  }
});

document.querySelector('#ocrInsert').addEventListener('click', () => {
  const text = ocrText.value.trim();
  if (!text) {
    ocrStatus.textContent = 'Escribe o reconoce un texto primero.';
    return;
  }
  const selected = availableFonts.find(font => font.name === textFont.value);
  net.send('text:add', {
    text: {
      id: makeId('t'),
      text,
      x: lastOcrBounds.x,
      y: lastOcrBounds.y,
      font: selected?.css || textFont.value,
      align: textAlign.value,
      size: Number(textSize.value),
      w: Number(textWidth.value) / 100,
      h: Number(textHeight.value) / 100,
      color,
    },
  });
  ocrStart = board.strokes.length;
  setStatus('Texto insertado en la pizarra', true);
  ocrStatus.textContent = 'Texto enviado a todos los dispositivos.';
});

async function initFonts() {
  try {
    availableFonts = await loadFonts();
    textFont.replaceChildren(...availableFonts.map(font => {
      const option = document.createElement('option');
      option.value = font.name;
      option.textContent = font.label;
      return option;
    }));
    const times = availableFonts.find(font => font.name === 'Times New Roman');
    if (times) textFont.value = times.name;
    board.redraw();
  } catch (error) {
    console.warn('[fuentes]', error);
  }
}

loadCalibration();
updateCalibrationUI();
initFonts();
board.resize();
if ('ResizeObserver' in window) {
  new ResizeObserver(() => { board.resize(); drawOverlay(); }).observe(touchCanvas);
  new ResizeObserver(drawOverlay).observe(overlay);
}
requestAnimationFrame(() => { board.resize(); drawOverlay(); updateZoomReadout(); });

// ---------------- Menú unificado ----------------
// La vista principal se queda con la pizarra y el dock. El resto de controles
// vive en una hoja con submenús. Se mueven los nodos existentes: así no hay
// controles duplicados y los listeners ya registrados siguen funcionando.

const sheet = document.querySelector('#sheet');
const sheetBackdrop = document.querySelector('#sheetBackdrop');
const sheetTabs = document.querySelector('#sheetTabs');
const sheetTitle = document.querySelector('#sheetTitle');
const menuButton = document.querySelector('#menuButton');
const PAGE_TITLES = { modo: 'Modo', vista: 'Vista', objetos: 'Objetos', archivos: 'Archivos', texto: 'Texto', ajustes: 'Ajustes' };

function moveInto(target, node) {
  if (node && target) target.appendChild(node);
}

function buildUnifiedMenu() {
  moveInto(document.querySelector('#page-modo'), document.querySelector('.modes'));
  moveInto(document.querySelector('#page-modo'), document.querySelector('#cameraPanel .calibration'));
  moveInto(document.querySelector('#page-modo'), document.querySelector('#gyroPanel .gyro-card'));
  moveInto(document.querySelector('#page-vista'), document.querySelector('.view-card'));
  moveInto(document.querySelector('#page-objetos'), document.querySelector('.selection-card'));
  moveInto(document.querySelector('#page-ajustes'), document.querySelector('#cameraPanel .gesture-legend'));
  for (const card of document.querySelectorAll('details.details-card')) {
    const title = card.querySelector('summary')?.textContent?.trim() || '';
    if (/imagen|pdf/i.test(title)) moveInto(document.querySelector('#page-archivos'), card);
    else if (/texto|escritura|ocr/i.test(title)) moveInto(document.querySelector('#page-texto'), card);
    else moveInto(document.querySelector('#page-ajustes'), card);
  }
}
buildUnifiedMenu();

function selectPage(page) {
  if (!page) return;
  document.querySelectorAll('.sheet-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.page === page));
  document.querySelectorAll('.sheet-page').forEach(section => section.classList.toggle('active', section.id === `page-${page}`));
  if (sheetTitle) sheetTitle.textContent = PAGE_TITLES[page] || 'Menú';
  document.querySelector('#sheetBody')?.scrollTo?.({ top: 0 });
}

function openSheet(page) {
  if (!sheet) return;
  if (page) selectPage(page);
  sheet.classList.add('open');
  sheet.setAttribute('aria-hidden', 'false');
  menuButton?.setAttribute('aria-expanded', 'true');
  if (sheetBackdrop) sheetBackdrop.hidden = false;
  document.body.classList.add('sheet-open');
}

function closeSheet() {
  if (!sheet || !sheet.classList.contains('open')) return;
  sheet.classList.remove('open');
  sheet.setAttribute('aria-hidden', 'true');
  menuButton?.setAttribute('aria-expanded', 'false');
  if (sheetBackdrop) sheetBackdrop.hidden = true;
  document.body.classList.remove('sheet-open');
}

menuButton?.addEventListener('click', () => {
  if (sheet?.classList.contains('open')) closeSheet();
  else openSheet();
});
document.querySelector('#sheetClose')?.addEventListener('click', closeSheet);
sheetBackdrop?.addEventListener('click', closeSheet);
sheetTabs?.addEventListener('click', event => {
  const tab = event.target.closest('.sheet-tab');
  if (tab) selectPage(tab.dataset.page);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeSheet();
});
