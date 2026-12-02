// Motor de dibujo común para la TV y el teléfono.
// El tablero es infinito: las coordenadas son del MUNDO y la cámara decide
// qué parte se ve. Con cámara 1:1 el mundo [0..1] ocupa todo el lienzo,
// así que los tableros guardados en versiones anteriores siguen igual.

export const BOARD_VERSION = 5;
export const EXPORT_WIDTH = 3840;
export const EXPORT_HEIGHT = 2160;
// Rango práctico del "zoom infinito". JavaScript usa float de 64 bits:
// fuera de este rango el subpíxel deja de ser fiable (mismo límite que
// Excalidraw/d3-zoom, que también documentan un rango configurable).
export const MIN_ZOOM = 1e-6;
export const MAX_ZOOM = 1e6;
export const DEFAULT_CAMERA = { x: 0.5, y: 0.5, z: 1 };

// Paleta canónica. Los swatches de la interfaz usan la variante `light`;
// el motor elige la variante según el tema del tablero.
export const PALETTES = {
  ink: { light: '#172033', dark: '#F2F5FA' },
  coral: { light: '#D96056', dark: '#FF9A8D' },
  sky: { light: '#3D6FD1', dark: '#8AB4FF' },
  mint: { light: '#2F8F6B', dark: '#6FD6AD' },
  amber: { light: '#B07A1F', dark: '#F2C369' },
  // Spatial Neon v2: la variante clara es el trazo oscurecido para no bajar
  // de 3:1 sobre #FAF8F5; la variante oscura conserva la tinta del selector.
  neonCyan: { light: '#0E7490', dark: '#06B6D4' },
  neonMint: { light: '#047857', dark: '#10B981' },
  neonCoral: { light: '#E11D48', dark: '#F43F5E' },
  neonAmber: { light: '#B45309', dark: '#F59E0B' },
  neonViolet: { light: '#7C3AED', dark: '#8B5CF6' },
};

const SURFACES = {
  light: { bg: '#FAF8F5', erase: '#FAF8F5', halo: '#ffffff', grid: '#E2E4E9' },
  dark: { bg: '#0D0D0F', erase: '#0D0D0F', halo: '#0D0D0F', grid: 'rgba(255,255,255,0.10)' },
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const themeId = theme => (theme === 'dark' ? 'dark' : 'light');
const normalizeHex = color => {
  if (typeof color !== 'string') return null;
  const value = color.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(value) ? value : null;
};

// Hex antiguos que aún pueden venir en tableros guardados o en mensajes de red.
const LEGACY_COLORS = new Map([
  ['#172033', 'ink'],
  ['#eef2f7', 'ink'],
  ['#1b2433', 'ink'],
  ['#f08a7c', 'coral'],
  ['#7aa7f0', 'sky'],
  ['#72bd9a', 'mint'],
  ['#e7bd68', 'amber'],
]);

const COLOR_IDS = new Map(LEGACY_COLORS);
for (const [id, palette] of Object.entries(PALETTES)) {
  COLOR_IDS.set(normalizeHex(palette.light), id);
  COLOR_IDS.set(normalizeHex(palette.dark), id);
}

export function paletteIdFor(color) {
  if (typeof color === 'string') {
    const name = color.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(PALETTES, name)) return name;
  }
  const hex = normalizeHex(color);
  return hex ? COLOR_IDS.get(hex) ?? null : null;
}

export function adaptColor(color, theme = 'light') {
  if (typeof color !== 'string') return color;
  const id = paletteIdFor(color);
  if (!id) return color;
  return PALETTES[id][themeId(theme)];
}

export function validCamera(camera) {
  if (!camera) return { ...DEFAULT_CAMERA };
  const x = Number(camera.x);
  const y = Number(camera.y);
  const z = Number(camera.z);
  if (![x, y, z].every(Number.isFinite)) return { ...DEFAULT_CAMERA };
  // Redondear evita la deriva acumulada al acercar y alejar muchas veces.
  return { x, y, z: Math.round(clamp(z, MIN_ZOOM, MAX_ZOOM) * 1e6) / 1e6 };
}

// Traslada una polilínea sin alterar su forma. Los trazos no tienen x/y:
// moverlos exige mover sus puntos, igual que mover una imagen exige x/y.
export function translatePoints(points, dx, dy) {
  if (!Array.isArray(points)) return [];
  const ox = Number(dx);
  const oy = Number(dy);
  if (![ox, oy].every(Number.isFinite)) return points;
  return points.map(point => ({
    ...point,
    x: Number(point.x) + ox,
    y: Number(point.y) + oy,
  }));
}

// Convierte un punto de pantalla (CSS px) a coordenadas del mundo.
// Sin clamp: el espacio es infinito en las cuatro direcciones.
export function normalizePoint(canvas, clientX, clientY, camera = DEFAULT_CAMERA) {
  const rect = canvas.getBoundingClientRect();
  const sx = (clientX - rect.left) / Math.max(rect.width, 1);
  const sy = (clientY - rect.top) / Math.max(rect.height, 1);
  return {
    x: camera.x + (sx - 0.5) / camera.z,
    y: camera.y + (sy - 0.5) / camera.z,
  };
}

// Los punteros remotos (mano/giroscopio) llegan normalizados 0..1 sobre la
// viewport. El motor dibuja en coordenadas de mundo: sin esta conversión el
// cursor y el trazo se desplazan al acercar, alejar o desplazar la cámara.
export function normalizedToWorld(point, camera = DEFAULT_CAMERA) {
  const cam = validCamera(camera);
  const x = Number(point?.x);
  const y = Number(point?.y);
  if (![x, y].every(Number.isFinite)) return null;
  return { x: cam.x + (x - 0.5) / cam.z, y: cam.y + (y - 0.5) / cam.z };
}

export function strokeFromPointer(id, tool, color, size, point) {
  return { kind: 'stroke', id, tool, color, size, points: [{ x: point.x, y: point.y }] };
}

// Escala una polilínea alrededor de su centroide, conservando ese centro.
export function scalePoints(points, factor) {
  if (!Array.isArray(points)) return [];
  const valid = points.filter(point => point
    && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)));
  if (!valid.length) return [];
  const count = valid.length;
  const cx = valid.reduce((sum, point) => sum + Number(point.x), 0) / count;
  const cy = valid.reduce((sum, point) => sum + Number(point.y), 0) / count;
  const k = Number.isFinite(Number(factor)) ? Number(factor) : 1;
  return valid.map(point => ({
    ...point,
    x: cx + (Number(point.x) - cx) * k,
    y: cy + (Number(point.y) - cy) * k,
  }));
}

export function drawStroke(ctx, stroke, width, height, eraseColor = '#ffffff', zoom = 1, theme = 'light') {
  const points = stroke?.points;
  if (!points || !points.length) return;
  const erasing = stroke.tool === 'eraser';
  // El grosor en pantalla es fijo (size referido a 1920 px); bajo la
  // transformación de la cámara el grosor en coordenadas de mundo es base/zoom.
  const base = Math.max(0, Number(stroke.size) || 0) * (width / 1920);
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = base / safeZoom;
  // El lienzo es opaco: borrar significa pintar el color de fondo actual.
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = erasing ? eraseColor : adaptColor(stroke.color, theme);
  ctx.fillStyle = erasing ? eraseColor : ctx.strokeStyle;
  const px = point => ({ x: point.x * width, y: point.y * height });

  if (points.length === 1) {
    const p = px(points[0]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const first = px(points[0]);
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < points.length; i += 1) {
      const prev = px(points[i - 1]);
      const current = px(points[i]);
      ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + current.x) / 2, (prev.y + current.y) / 2);
    }
    const last = px(points[points.length - 1]);
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }
  ctx.restore();
}

const LINE_FACTOR = 1.14;

function wrapLines(ctx, text, maxWidth) {
  const result = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      result.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !line) {
        line = candidate;
      } else {
        result.push(line);
        line = word;
      }
      // Una palabra más ancha que el recuadro se parte por caracteres.
      while (ctx.measureText(line).width > maxWidth && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxWidth) cut -= 1;
        result.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    if (line) result.push(line);
  }
  return result.length ? result : [''];
}

// Ajuste de texto: reduce el tamaño hasta que el texto quepa en su caja.
function fittedText(ctx, item, width, height) {
  const text = typeof item.text === 'string' ? item.text : '';
  const font = typeof item.font === 'string' && item.font.trim() ? item.font : '"Times New Roman", Georgia, serif';
  const maxWidth = Math.max(24, (Number(item.w) || 0.5) * width);
  const maxHeight = Math.max(24, (Number(item.h) || 0.18) * height);
  const wanted = Math.max(10, (Number(item.size) || 48) * (height / 1080));
  let size = wanted;
  let lines = [];
  for (; size >= 8; size -= 1) {
    ctx.font = `${size}px ${font}`;
    lines = wrapLines(ctx, text, maxWidth);
    if (lines.length * size * LINE_FACTOR <= maxHeight) break;
  }
  size = Math.max(8, size);
  ctx.font = `${size}px ${font}`;
  return { lines, size, lineHeight: size * LINE_FACTOR, maxWidth, maxHeight };
}

export function drawText(ctx, item, width, height, theme = 'light') {
  const text = typeof item.text === 'string' ? item.text : '';
  if (!text.trim()) return;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const rawColor = typeof item.color === 'string' && item.color.trim() ? item.color.trim() : '#172033';
  ctx.fillStyle = adaptColor(rawColor, theme);
  ctx.textBaseline = 'top';
  const { lines, lineHeight, maxWidth, maxHeight } = fittedText(ctx, item, width, height);
  const boxX = (Number(item.x) || 0) * width;
  const boxY = (Number(item.y) || 0) * height;
  const align = ['center', 'right'].includes(item.align) ? item.align : 'left';
  ctx.textAlign = align;
  const anchorX = align === 'right' ? boxX + maxWidth : align === 'center' ? boxX + maxWidth / 2 : boxX;
  const blockHeight = lines.length * lineHeight;
  const startY = boxY + Math.max(0, (maxHeight - blockHeight) / 2);
  lines.forEach((line, index) => ctx.fillText(line, anchorX, startY + index * lineHeight));
  ctx.restore();
}

const imageCache = new Map();

function imageFor(src, onLoad) {
  if (imageCache.get(src)?.image) return imageCache.get(src).image;
  const image = new Image();
  image.decoding = 'async';
  imageCache.set(src, { image, failed: false });
  image.onload = () => { imageCache.set(src, { image, failed: false }); onLoad?.(); };
  image.onerror = () => { imageCache.set(src, { image: null, failed: true }); onLoad?.(); };
  image.src = src;
  return image;
}

export function drawImageItem(ctx, item, width, height, onLoad) {
  const src = typeof item.src === 'string' ? item.src : '';
  if (!src) return;
  const x = (Number(item.x) || 0) * width;
  const y = (Number(item.y) || 0) * height;
  const w = Math.max(1, (Number(item.w) || 0.5) * width);
  const h = Math.max(1, (Number(item.h) || 0.3) * height);
  const entry = imageCache.get(src);
  if (!entry?.image || !entry.image.complete || entry.failed) {
    ctx.save();
    ctx.fillStyle = '#eef1f5';
    ctx.strokeStyle = '#adb5bd';
    ctx.setLineDash([8, 6]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    ctx.fillStyle = '#6c757d';
    ctx.font = `${Math.max(12, Math.min(28, w / 12))}px sans-serif`;
    ctx.fillText(entry?.failed ? 'No se pudo cargar' : 'Cargando…', x + 12, y + 32);
    ctx.restore();
    if (!entry) imageFor(src, onLoad);
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(entry.image, x, y, w, h);
  ctx.restore();
}

export function drawItem(ctx, item, width, height, onLoad, eraseColor = '#ffffff', zoom = 1, theme = 'light') {
  if (!item) return;
  if (item.kind === 'text') drawText(ctx, item, width, height, theme);
  else if (item.kind === 'image') drawImageItem(ctx, item, width, height, onLoad);
  else drawStroke(ctx, item, width, height, eraseColor, zoom, theme);
}

function drawGrid(ctx, width, height, camera, theme = 'light') {
  const z = Number.isFinite(camera.z) && camera.z > 0 ? camera.z : 1;
  let step = 0.1;
  // Paso entre 28 y 80 px en pantalla, con tope para zoom extremo.
  for (let i = 0; i < 64; i += 1) {
    if (!Number.isFinite(step) || step <= 0) break;
    const px = step * z * width;
    if (px < 28) step *= 2;
    else if (px > 80) step /= 2;
    else break;
  }
  if (!Number.isFinite(step) || step <= 0) step = 0.1;
  const left = camera.x - 0.5 / z;
  const right = camera.x + 0.5 / z;
  const top = camera.y - 0.5 / z;
  const bottom = camera.y + 0.5 / z;
  const firstX = Math.ceil(left / step);
  const lastX = Math.floor(right / step);
  const firstY = Math.ceil(top / step);
  const lastY = Math.floor(bottom / step);
  if (![firstX, lastX, firstY, lastY].every(Number.isFinite)) return;
  ctx.save();
  ctx.fillStyle = themeId(theme) === 'dark' ? SURFACES.dark.grid : SURFACES.light.grid;
  let iterations = 0;
  for (let ix = firstX; ix <= lastX && iterations < 5000; ix += 1) {
    iterations += 1;
    const sx = ((ix * step - camera.x) * z + 0.5) * width;
    if (sx < -1 || sx > width + 1) continue;
    for (let iy = firstY; iy <= lastY && iterations < 5000; iy += 1) {
      iterations += 1;
      const sy = ((iy * step - camera.y) * z + 0.5) * height;
      if (sy < -1 || sy > height + 1) continue;
      ctx.fillRect(sx - 1, sy - 1, 2, 2);
    }
  }
  ctx.restore();
}

function drawCursor(ctx, cursor, width, height, pixelRatio, camera) {
  if (!cursor || cursor.visible === false) return;
  const x = ((cursor.point.x - camera.x) * camera.z + 0.5) * width;
  const y = ((cursor.point.y - camera.y) * camera.z + 0.5) * height;
  if (x < -80 || y < -80 || x > width + 80 || y > height + 80) return;
  const color = cursor.drawing ? '#e03131' : '#1976d2';
  const radius = 11 * pixelRatio;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = color;
  ctx.fillStyle = cursor.drawing ? '#e03131' : '#ffffff';
  ctx.lineWidth = 2.5 * pixelRatio;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - radius - 6 * pixelRatio, y);
  ctx.lineTo(x - radius + 2 * pixelRatio, y);
  ctx.moveTo(x + radius - 2 * pixelRatio, y);
  ctx.lineTo(x + radius + 6 * pixelRatio, y);
  ctx.moveTo(x, y - radius - 6 * pixelRatio);
  ctx.lineTo(x, y + radius + 2 * pixelRatio);
  ctx.moveTo(x, y + radius - 2 * pixelRatio);
  ctx.lineTo(x, y + radius + 6 * pixelRatio);
  ctx.stroke();
  if (cursor.gesture) {
    ctx.font = `${12 * pixelRatio}px sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(cursor.gesture, x + radius + 8 * pixelRatio, y - radius);
  }
  ctx.restore();
}

function pointSegmentDistance(point, a, b) {
  const px = Number(point?.x);
  const py = Number(point?.y);
  const ax = Number(a?.x);
  const ay = Number(a?.y);
  const bx = Number(b?.x);
  const by = Number(b?.y);
  if (![px, py, ax, ay, bx, by].every(Number.isFinite)) return Infinity;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lengthSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distanceToPolyline(point, points) {
  if (points.length === 1) return pointSegmentDistance(point, points[0], points[0]);
  let min = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    min = Math.min(min, pointSegmentDistance(point, points[i - 1], points[i]));
  }
  return min;
}

export class Board {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.strokes = [];
    this.active = new Map();
    this.cursor = null;
    this.pixelRatio = 1;
    this.width = 0;
    this.height = 0;
    this.camera = { ...DEFAULT_CAMERA };
    this.grid = false;
    this.selectedId = null;
    this.theme = 'light';
    this.eraseColor = SURFACES.light.erase;
    this.bgColor = SURFACES.light.bg;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.pixelRatio = dpr;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.redraw();
  }

  // Halo contrastante + acento discontinuo, ya en coordenadas de pantalla.
  drawSelection(ctx) {
    if (!this.selectedId) return;
    const item = this.strokes.find(entry => entry.id === this.selectedId);
    if (!item) return;
    const dark = themeId(this.theme) === 'dark';
    const halo = dark ? 'rgba(13,13,15,0.9)' : 'rgba(255,255,255,0.95)';
    const accent = dark ? '#FFFFFF' : '#5B7CD9';
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (Array.isArray(item.points) && item.points.length) {
      const screenPoints = item.points.map(point => this.worldToScreen(point));
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(screenPoints[0].x, screenPoints[0].y);
        for (let i = 1; i < screenPoints.length; i += 1) {
          ctx.lineTo(screenPoints[i].x, screenPoints[i].y);
        }
        if (screenPoints.length === 1) {
          ctx.lineTo(screenPoints[0].x, screenPoints[0].y);
        }
      };
      ctx.setLineDash([]);
      ctx.strokeStyle = halo;
      ctx.lineWidth = 9;
      trace();
      ctx.stroke();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.5;
      trace();
      ctx.stroke();
    } else if (item.kind === 'image' || item.kind === 'text') {
      const topLeft = this.worldToScreen({ x: Number(item.x) || 0, y: Number(item.y) || 0 });
      const w = Math.max(0, Number(item.w) || 0) * this.camera.z * this.width;
      const h = Math.max(0, Number(item.h) || 0) * this.camera.z * this.height;
      ctx.setLineDash([]);
      ctx.strokeStyle = halo;
      ctx.lineWidth = 9;
      ctx.strokeRect(topLeft.x, topLeft.y, w, h);
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(topLeft.x, topLeft.y, w, h);
    }
    ctx.restore();
  }

  redraw() {
    const ctx = this.ctx;
    const dpr = this.pixelRatio;
    const W = this.width;
    const H = this.height;
    if (!W || !H) return;
    const z = this.camera.z;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.bgColor;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.grid) drawGrid(ctx, W, H, this.camera, this.theme);
    ctx.setTransform(
      z * dpr, 0, 0, z * dpr,
      (0.5 - this.camera.x * z) * W * dpr,
      (0.5 - this.camera.y * z) * H * dpr,
    );
    const reload = () => this.redraw();
    for (const item of this.strokes) drawItem(ctx, item, W, H, reload, this.eraseColor, z, this.theme);
    for (const stroke of this.active.values()) drawStroke(ctx, stroke, W, H, this.eraseColor, z, this.theme);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawSelection(ctx);
    drawCursor(ctx, this.cursor, W, H, dpr, this.camera);
  }

  setStrokes(strokes) {
    this.strokes = Array.isArray(strokes) ? strokes : [];
    this.active.clear();
    this.redraw();
  }

  beginStroke(stroke) {
    if (!stroke || !stroke.points?.length || this.active.has(stroke.id)) return;
    this.active.set(stroke.id, stroke);
    this.redraw();
  }

  addPoint(id, point) {
    const stroke = this.active.get(id);
    if (!stroke || !point) return;
    stroke.points.push(point);
    this.redraw();
  }

  endStroke(id) {
    const stroke = this.active.get(id);
    if (!stroke) return;
    this.active.delete(id);
    this.strokes.push(stroke);
    this.redraw();
  }

  cancelStroke(id) {
    if (!this.active.delete(id)) return;
    this.redraw();
  }

  cancelAll() {
    this.active.clear();
    this.redraw();
  }

  setCursor(cursor) {
    this.cursor = cursor;
    this.redraw();
  }

  setCamera(camera) {
    this.camera = validCamera(camera);
    this.redraw();
    return this.camera;
  }

  toggleGrid() {
    this.grid = !this.grid;
    this.redraw();
    return this.grid;
  }

  screenToWorld(clientX, clientY) {
    return normalizePoint(this.canvas, clientX, clientY, this.camera);
  }

  worldToScreen(point) {
    return {
      x: ((point.x - this.camera.x) * this.camera.z + 0.5) * this.width,
      y: ((point.y - this.camera.y) * this.camera.z + 0.5) * this.height,
    };
  }

  // Devuelve el objeto editable bajo un punto del mundo; el más reciente gana.
  hitTest(point, tolerance = 0.01) {
    if (!point) return null;
    const tol = Math.max(0, Number(tolerance) || 0);
    const items = [...this.strokes].reverse();
    for (const item of items) {
      if (item.kind === 'image' || item.kind === 'text') {
        const x = Number(item.x) || 0;
        const y = Number(item.y) || 0;
        const w = Math.max(Number(item.w) || 0, tol);
        const h = Math.max(Number(item.h) || 0, tol);
        if (point.x >= x - tol && point.x <= x + w + tol
          && point.y >= y - tol && point.y <= y + h + tol) return item;
        continue;
      }
      if (!Array.isArray(item.points) || !item.points.length) continue;
      const z = Number.isFinite(this.camera.z) && this.camera.z > 0 ? this.camera.z : 1;
      // Grosor en coordenadas del mundo: el trazo mantiene su ancho en pantalla.
      const thickness = Math.max(0, Number(item.size) || 0) / (1920 * z);
      const limit = Math.max(tol, thickness * 0.75);
      if (distanceToPolyline(point, item.points) <= limit) return item;
    }
    return null;
  }

  setSelected(id) {
    this.selectedId = id || null;
    this.redraw();
    return this.selectedId;
  }

  updateItemLocal(id, patch) {
    const item = this.strokes.find(entry => entry.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    this.redraw();
    return item;
  }

  zoomAt(factor, clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect?.() ?? {};
    const rw = Number(rect.width) || 0;
    const rh = Number(rect.height) || 0;
    // Un rect 0 (p. ej. lienzo oculto) debe usar el centro, nunca NaN.
    const sx = rw > 0 && Number.isFinite(clientX) ? (clientX - (Number(rect.left) || 0)) / rw : 0.5;
    const sy = rh > 0 && Number.isFinite(clientY) ? (clientY - (Number(rect.top) || 0)) / rh : 0.5;
    const before = {
      x: this.camera.x + (sx - 0.5) / this.camera.z,
      y: this.camera.y + (sy - 0.5) / this.camera.z,
    };
    const z = clamp(this.camera.z * factor, MIN_ZOOM, MAX_ZOOM);
    this.camera = {
      x: before.x - (sx - 0.5) / z,
      y: before.y - (sy - 0.5) / z,
      z,
    };
    this.redraw();
    return this.camera;
  }

  panByPixels(dx, dy) {
    this.camera = {
      ...this.camera,
      x: this.camera.x - dx / (this.camera.z * Math.max(this.width, 1)),
      y: this.camera.y - dy / (this.camera.z * Math.max(this.height, 1)),
    };
    this.redraw();
    return this.camera;
  }

  resetView() {
    this.camera = { ...DEFAULT_CAMERA };
    this.redraw();
    return this.camera;
  }

  contentBounds() {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (x, y) => {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    };
    for (const item of this.strokes) {
      if (item.kind === 'image' || item.kind === 'text') {
        include(item.x || 0, item.y || 0);
        include((item.x || 0) + (item.w || 0), (item.y || 0) + (item.h || 0));
      } else if (Array.isArray(item.points)) {
        for (const point of item.points) include(point.x, point.y);
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY };
  }

  fitToContent() {
    const bounds = this.contentBounds();
    if (!bounds) return this.resetView();
    const w = Math.max(bounds.maxX - bounds.minX, 0.02);
    const h = Math.max(bounds.maxY - bounds.minY, 0.02);
    const z = clamp(Math.min(0.9 / w, 0.9 / h), MIN_ZOOM, MAX_ZOOM);
    this.camera = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z };
    this.redraw();
    return this.camera;
  }

  renderTo(width, height, camera = this.camera) {
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = width;
    exportCanvas.height = height;
    const ctx = exportCanvas.getContext('2d', { alpha: false });
    ctx.fillStyle = this.bgColor;
    ctx.fillRect(0, 0, width, height);
    const z = camera.z;
    ctx.setTransform(z, 0, 0, z, (0.5 - camera.x * z) * width, (0.5 - camera.y * z) * height);
    for (const item of this.strokes) {
      drawItem(ctx, item, width, height, undefined, this.eraseColor, z, this.theme);
    }
    for (const stroke of this.active.values()) {
      drawStroke(ctx, stroke, width, height, this.eraseColor, z, this.theme);
    }
    return exportCanvas;
  }

  setTheme(theme) {
    this.theme = themeId(theme);
    const surface = SURFACES[this.theme];
    this.bgColor = surface.bg;
    this.eraseColor = surface.erase;
    this.redraw();
    return this.theme;
  }

  setBackground(bgColor, eraseColor, theme) {
    if (theme === 'light' || theme === 'dark') this.theme = theme;
    this.bgColor = bgColor;
    this.eraseColor = eraseColor ?? bgColor;
    this.redraw();
    return this;
  }

  toDataURL(mode = 'view') {
    let camera = this.camera;
    if (mode === 'all') {
      const bounds = this.contentBounds();
      if (bounds) {
        const w = Math.max(bounds.maxX - bounds.minX, 0.02);
        const h = Math.max(bounds.maxY - bounds.minY, 0.02);
        camera = {
          x: (bounds.minX + bounds.maxX) / 2,
          y: (bounds.minY + bounds.maxY) / 2,
          z: clamp(Math.min(0.9 / w, 0.9 / h), MIN_ZOOM, MAX_ZOOM),
        };
      }
    }
    return this.renderTo(EXPORT_WIDTH, EXPORT_HEIGHT, camera).toDataURL('image/png');
  }
}
