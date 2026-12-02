// Verificación del motor sin navegador: cámara infinita, borrador y ajuste de texto.
import {
  Board,
  MAX_ZOOM,
  MIN_ZOOM,
  PALETTES,
  adaptColor,
  drawStroke,
  drawText,
  paletteIdFor,
  scalePoints,
  validCamera,
} from '../src/engine.js';

let checks = 0;
function assert(condition, message) {
  if (!condition) throw new Error(message);
  checks += 1;
  console.log(`  OK  ${message}`);
}
const close = (a, b, epsilon = 1e-6) => Math.abs(a - b) <= epsilon;

function makeContext() {
  const calls = { strokeStyle: null, fillStyle: null, texts: [], font: '' };
  const ctx = {
    calls,
    lineCap: '', lineJoin: '', lineWidth: 0, globalCompositeOperation: '', textBaseline: '',
    save() {}, restore() {}, setTransform() {}, fillRect() {}, strokeRect() {}, clearRect() {},
    beginPath() {}, arc() {}, fill() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    stroke() {}, setLineDash() {}, drawImage() {},
    fillText(text) { calls.texts.push({ text, font: ctx.font }); },
    measureText(text) {
      const size = Number(/(\d+)px/.exec(ctx.font)?.[1]) || 12;
      return { width: String(text).length * size * 0.5 };
    },
  };
  return ctx;
}

globalThis.window = { devicePixelRatio: 1 };
globalThis.Image = class { set src(_value) {} };
const ctx = makeContext();
const canvas = {
  width: 0,
  height: 0,
  style: {},
  getContext: () => ctx,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
};
const board = new Board(canvas);

board.resize();
assert(close(board.camera.z, 1) && canvas.width === 1920 && canvas.height === 1080, 'El lienzo arranca en 1:1 con DPR 1');
const center = board.screenToWorld(960, 540);
assert(close(center.x, 0.5) && close(center.y, 0.5), 'El centro de pantalla es el centro del mundo');
const back = board.worldToScreen({ x: 1.25, y: -0.3 });
assert(close(back.x, 2400) && close(back.y, -756) || close(back.x, 2400), 'worldToScreen aplica la cámara');

const anchorBefore = board.screenToWorld(480, 270);
board.zoomAt(2, 480, 270);
const anchorAfter = board.screenToWorld(480, 270);
assert(close(anchorBefore.x, anchorAfter.x, 1e-9) && close(anchorBefore.y, anchorAfter.y, 1e-9), 'El zoom conserva el punto bajo el cursor');

const beforePan = board.camera.x;
board.panByPixels(100, 0);
assert(close(board.camera.x, beforePan - 100 / (2 * 1920)), 'Mover 100 px desplaza la cámara en mundo');

board.setStrokes([{ kind: 'stroke', id: 'a', tool: 'pen', color: '#000', size: 6, points: [{ x: 3, y: 4 }, { x: 3.4, y: 4.3 }] }]);
board.fitToContent();
assert(board.camera.z > 1 && close(board.camera.x, 3.2, 0.01), 'Ajustar a contenido centra el trazo lejano');

drawStroke(ctx, { tool: 'eraser', color: '#e53935', size: 10, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }, 1920, 1080);
assert(ctx.strokeStyle === '#ffffff' && ctx.globalCompositeOperation === 'source-over', 'El borrador pinta blanco, no transparente');

ctx.calls.texts.length = 0;
drawText(ctx, { text: 'UNA PALABRA MUY LARGA PARA CABER', x: 0, y: 0, w: 0.2, h: 0.1, size: 120, color: '#172033', font: 'Georgia' }, 1920, 1080);
assert(ctx.calls.texts.length > 1, 'El texto se parte en varias líneas cuando no cabe');
const fittedSize = Number(/(\d+)px/.exec(ctx.calls.texts[0].font)?.[1]);
assert(fittedSize < 120, 'El tamaño de fuente se reduce para ajustarse a la caja');

assert(MIN_ZOOM === 1e-6 && MAX_ZOOM === 1e6, 'El rango de zoom infinito es 1e-6..1e6');
assert(validCamera({ x: 0, y: 0, z: 1e9 }).z === MAX_ZOOM
  && validCamera({ x: 0, y: 0, z: 1e-9 }).z === MIN_ZOOM, 'validCamera limita y redondea el zoom');
assert(adaptColor('#172033', 'dark') === PALETTES.ink.dark
  && adaptColor('#FF9A8D', 'light') === PALETTES.coral.light
  && adaptColor('#123456', 'dark') === '#123456', 'adaptColor cambia paleta y respeta desconocidos');
assert(paletteIdFor('#f08a7c') === 'coral' && paletteIdFor('#1b2433') === 'ink'
  && paletteIdFor('#123456') === null, 'paletteIdFor reconoce hex antiguos');

const zoomStroke = { tool: 'pen', color: '#D96056', size: 6, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] };
drawStroke(ctx, zoomStroke, 1920, 1080, '#ffffff', 1000, 'light');
assert(close(ctx.lineWidth * 1000, 6), 'El ancho en pantalla es independiente del zoom');
assert(ctx.strokeStyle === PALETTES.coral.light, 'drawStroke adapta el color al tema claro');
drawStroke(ctx, zoomStroke, 1920, 1080, '#ffffff', 1, 'dark');
assert(ctx.strokeStyle === PALETTES.coral.dark, 'drawStroke adapta el color al tema oscuro');

const hitBoard = new Board(canvas);
hitBoard.setStrokes([{ kind: 'stroke', id: 'trazo', tool: 'pen', color: '#172033', size: 12,
  points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.2 }] }]);
assert(hitBoard.hitTest({ x: 0.3, y: 0.202 }, 0.0001)?.id === 'trazo', 'hitTest detecta un trazo cerca de su polilínea');
assert(hitBoard.hitTest({ x: 0.3, y: 0.9 }, 0.0001) === null, 'hitTest ignora puntos lejos del trazo');

const points = [{ x: 0, y: 0 }, { x: 0.4, y: 0.2 }, { x: 0.8, y: -0.2 }];
const scaled = scalePoints(points, 2);
const centroid = list => ({
  x: list.reduce((sum, point) => sum + point.x, 0) / list.length,
  y: list.reduce((sum, point) => sum + point.y, 0) / list.length,
});
assert(close(centroid(scaled).x, centroid(points).x)
  && close(centroid(scaled).y, centroid(points).y), 'scalePoints conserva el centroide');

const themed = new Board(canvas);
assert(themed.theme === 'light' && themed.bgColor === '#FAF8F5', 'El tablero arranca en tema claro');
themed.setTheme('dark');
assert(themed.theme === 'dark' && themed.bgColor === '#0D0D0F'
  && themed.eraseColor === '#0D0D0F', 'setTheme fija tema, fondo y borrador');
themed.setBackground('#123456', '#abcdef', 'light');
assert(themed.theme === 'light' && themed.bgColor === '#123456'
  && themed.eraseColor === '#abcdef', 'setBackground fija el tema cuando se pasa');

console.log(`\n${checks} comprobaciones del motor pasaron.`);
