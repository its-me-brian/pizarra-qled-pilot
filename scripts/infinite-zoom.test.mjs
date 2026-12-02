// Regresiones del lienzo infinito: grosor estable, paletas, selección
// por trazo, cámara sin rect y escalado alrededor del centroide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Board, PALETTES, adaptColor, drawStroke, scalePoints, translatePoints } from '../src/engine.js';

function makeContext() {
  const calls = { strokes: [], fills: [], rects: [], texts: [] };
  const ctx = {
    calls,
    lineCap: '', lineJoin: '', lineWidth: 0, globalCompositeOperation: '',
    strokeStyle: null, fillStyle: null, font: '', textAlign: '', textBaseline: '',
    save() {}, restore() {}, beginPath() {}, arc() {},
    fill() { calls.fills.push({ lineWidth: ctx.lineWidth, fillStyle: ctx.fillStyle }); },
    moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    stroke() { calls.strokes.push({ lineWidth: ctx.lineWidth, strokeStyle: ctx.strokeStyle }); },
    strokeRect(x, y, w, h) {
      calls.rects.push({ x, y, w, h, lineWidth: ctx.lineWidth, strokeStyle: ctx.strokeStyle });
    },
    setLineDash() {},
    fillText(text) { calls.texts.push(text); },
    measureText(text) {
      const size = Number(/(\d+)px/.exec(ctx.font)?.[1]) || 12;
      return { width: String(text).length * size * 0.5 };
    },
    drawImage() {}, fillRect() {}, clearRect() {}, setTransform() {},
  };
  return ctx;
}

function makeCanvas(rect = { left: 0, top: 0, width: 1920, height: 1080 }) {
  const ctx = makeContext();
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => rect,
  };
  return { ctx, canvas };
}

globalThis.window = { devicePixelRatio: 1 };
globalThis.Image = class { set src(_value) {} };

test('el grosor en pantalla es el mismo con zoom 1 y zoom 1000', () => {
  const { ctx } = makeCanvas();
  const stroke = {
    tool: 'pen', color: '#D96056', size: 6,
    points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }],
  };
  drawStroke(ctx, stroke, 1920, 1080, '#ffffff', 1, 'light');
  const at1 = ctx.calls.strokes.at(-1).lineWidth * 1;
  drawStroke(ctx, stroke, 1920, 1080, '#ffffff', 1000, 'light');
  const at1000 = ctx.calls.strokes.at(-1).lineWidth * 1000;
  assert.ok(Math.abs(at1 - at1000) < 1e-12, `${at1} vs ${at1000}`);
  assert.ok(Math.abs(at1 - 6) < 1e-12, `ancho base ${at1}`);
});

test('adaptColor usa la variante de tema de ink y coral', () => {
  assert.equal(adaptColor(PALETTES.ink.light, 'light'), '#172033');
  assert.equal(adaptColor(PALETTES.ink.light, 'dark'), '#F2F5FA');
  assert.equal(adaptColor(PALETTES.coral.light, 'light'), '#D96056');
  assert.equal(adaptColor(PALETTES.coral.light, 'dark'), '#FF9A8D');
  assert.equal(adaptColor('#F2F5FA', 'light'), '#172033');
  assert.equal(adaptColor('#FF9A8D', 'light'), '#D96056');
});

test('hitTest encuentra un trazo cerca de su polilínea', () => {
  const { canvas } = makeCanvas();
  const board = new Board(canvas);
  board.setStrokes([{
    kind: 'stroke', id: 'trazo', tool: 'pen', color: '#172033', size: 12,
    points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.2 }],
  }]);
  assert.equal(board.hitTest({ x: 0.3, y: 0.202 }, 0.001)?.id, 'trazo');
  assert.equal(board.hitTest({ x: 0.3, y: 0.9 }, 0.001), null);
});

test('translatePoints mueve todos los puntos sin mutar el original', () => {
  const original = [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.5 }];
  const moved = translatePoints(original, 0.1, -0.05);
  assert.ok(Math.abs(moved[0].x - 0.3) < 1e-12 && Math.abs(moved[0].y - 0.25) < 1e-12);
  assert.ok(Math.abs(moved[1].x - 0.5) < 1e-12 && Math.abs(moved[1].y - 0.45) < 1e-12);
  assert.notEqual(moved[0], original[0]);
  assert.deepEqual(original, [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.5 }]);
});

test('zoomAt con un rect de 0 px no produce NaN', () => {
  const { canvas } = makeCanvas({ left: 0, top: 0, width: 0, height: 0 });
  const board = new Board(canvas);
  const camera = board.zoomAt(2, 123, 45);
  assert.ok(Number.isFinite(camera.x) && Number.isFinite(camera.y) && Number.isFinite(camera.z));
  assert.equal(camera.z, 2);
});

test('scalePoints conserva el centroide', () => {
  const points = [{ x: 0, y: 0 }, { x: 0.4, y: 0.2 }, { x: 0.8, y: -0.2 }];
  const centroid = list => ({
    x: list.reduce((sum, point) => sum + point.x, 0) / list.length,
    y: list.reduce((sum, point) => sum + point.y, 0) / list.length,
  });
  const before = centroid(points);
  const after = centroid(scalePoints(points, 3));
  assert.ok(Math.abs(after.x - before.x) < 1e-12, `centroide x: ${before.x} -> ${after.x}`);
  assert.ok(Math.abs(after.y - before.y) < 1e-12, `centroide y: ${before.y} -> ${after.y}`);
});
