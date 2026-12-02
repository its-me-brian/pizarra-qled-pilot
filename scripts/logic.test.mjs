// Pruebas puras de la lógica de gestos y de cámara. No necesitan navegador.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TUNING,
  FingerVote,
  MotionGuard,
  PinchDetector,
  fingerMetrics,
  mapWithGain,
  pinchMetrics,
  secondFingerIsClear,
} from '../src/hand.js';
import { MAX_ZOOM, MIN_ZOOM, validCamera } from '../src/engine.js';
import { OneEuro2D } from '../src/homography.js';

function makeHand({ extended = ['índice', 'medio', 'anular', 'meñique'], pinchRatio = null } = {}) {
  const landmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
  landmarks[0] = { x: 0.5, y: 0.9 };
  landmarks[9] = { x: 0.5, y: 0.7 }; // palma = 0.2
  const names = ['índice', 'medio', 'anular', 'meñique'];
  const mcps = { índice: 5, medio: 9, anular: 13, meñique: 17 };
  const pips = { índice: 6, medio: 10, anular: 14, meñique: 18 };
  const tips = { índice: 8, medio: 12, anular: 16, meñique: 20 };
  const xs = { índice: 0.38, medio: 0.62, anular: 0.74, meñique: 0.86 };
  for (const name of names) {
    const x = xs[name];
    landmarks[mcps[name]] = { x, y: 0.68 };
    landmarks[pips[name]] = { x, y: 0.60 };
    // Geometría real: el dedo mide ~0.16 y la palma ~0.20 (reach ~0.8).
    landmarks[tips[name]] = { x, y: extended.includes(name) ? 0.52 : 0.72 };
  }
  landmarks[9] = { x: 0.5, y: 0.7 }; // el bucle pisa el MCP medio; palma queda fija
  landmarks[4] = { x: 0.18, y: 0.8 };
  if (pinchRatio !== null) {
    const index = landmarks[8];
    landmarks[4] = { x: index.x + pinchRatio * 0.2, y: index.y };
  }
  return landmarks;
}

test('fingerMetrics cuenta solo dedos realmente extendidos', () => {
  assert.equal(fingerMetrics(makeHand()).extended, 4);
  assert.equal(fingerMetrics(makeHand({ extended: ['índice', 'medio'] })).extended, 2);
  assert.equal(fingerMetrics(makeHand({ extended: [] })).extended, 0);
});

test('la votación por mayoría ignora un dedo que parpadea un fotograma', () => {
  const vote = new FingerVote(5);
  const sample = extended => ({
    span: 0.2,
    fingers: extended.map(value => ({ extended: value })),
    extended: extended.filter(Boolean).length,
  });
  const open = [true, true, true, true];
  for (let i = 0; i < 4; i += 1) vote.next(sample(open));
  assert.equal(vote.next(sample([false, true, true, true])).extended, 4);
  assert.equal(vote.next(sample([false, false, true, true])).extended, 4);
  assert.equal(vote.next(sample([false, false, true, true])).extended, 3);
  vote.reset();
  assert.equal(vote.samples.length, 0);
});

test('los valores por defecto limitan el recorrido y la velocidad del cursor', () => {
  assert.equal(DEFAULT_TUNING.gain, 0.8);
  assert.equal(DEFAULT_TUNING.speedLimit, 1.6);
});

test('pinchMetrics normaliza por la palma y detecta ambigüedad', () => {
  const clean = pinchMetrics(makeHand({ pinchRatio: 0.3 }));
  assert.ok(Math.abs(clean.ratio - 0.3) < 1e-6);
  assert.equal(secondFingerIsClear(clean), true);
  const landmarks = makeHand({ pinchRatio: 0.3 });
  landmarks[12] = { x: landmarks[4].x + 0.01, y: landmarks[4].y };
  const ambiguous = pinchMetrics(landmarks);
  assert.equal(secondFingerIsClear(ambiguous), false);
});

test('una mano anatómica cuenta dedos y cierra la pinza', () => {
  const hand = makeHand({ extended: ['índice'], pinchRatio: 0.12 });
  const metrics = fingerMetrics(hand);
  assert.equal(metrics.extended, 1, 'el índice extendido debe contarse con reach ~0.8');

  const pinch = pinchMetrics(hand);
  assert.equal(secondFingerIsClear(pinch, DEFAULT_TUNING), true);
  const detector = new PinchDetector(DEFAULT_TUNING);
  let state;
  for (let i = 0; i < 6; i += 1) {
    state = detector.update({
      ratio: pinch.ratio,
      distance: pinch.distance,
      secondClear: secondFingerIsClear(pinch, DEFAULT_TUNING),
      indexIsClosest: pinch.indexIsClosest,
      stabilized: true,
    });
  }
  assert.equal(state.pinching, true, 'una pinza real debe cerrar tras 3 fotogramas');
  assert.equal(state.frames >= DEFAULT_TUNING.skipAfterStart, true, 'debe llegar a drawing');
});

test('la pinza necesita 3 fotogramas para cerrar y 5 para soltar', () => {
  const detector = new PinchDetector(DEFAULT_TUNING);
  const base = { distance: 0.06, secondClear: true, indexIsClosest: true, stabilized: true };
  for (let i = 0; i < 2; i += 1) detector.update({ ...base, ratio: 0.3 });
  assert.equal(detector.pinching, false);
  detector.update({ ...base, ratio: 0.3 });
  assert.equal(detector.pinching, true);

  detector.update({ ...base, ratio: 0.5 }); // zona de histéresis
  assert.equal(detector.pinching, true);
  for (let i = 0; i < 4; i += 1) detector.update({ ...base, ratio: 0.7 });
  assert.equal(detector.pinching, true);
  detector.update({ ...base, ratio: 0.7 });
  assert.equal(detector.pinching, false);
});

test('la mano inestable y el puño ambiguo no abren la pinza', () => {
  const detector = new PinchDetector(DEFAULT_TUNING);
  const base = { distance: 0.06, ratio: 0.3, secondClear: true, indexIsClosest: true };
  for (let i = 0; i < 6; i += 1) detector.update({ ...base, stabilized: false });
  assert.equal(detector.pinching, false);
  for (let i = 0; i < 6; i += 1) detector.update({ ...base, stabilized: true, secondClear: false });
  assert.equal(detector.pinching, false);
});

test('MotionGuard aplica zona muerta y límite de velocidad', () => {
  const guard = new MotionGuard({ deadZone: 0.01, speedLimit: 1 });
  const first = guard.next({ x: 0.2, y: 0.2 }, 0.03, 1000);
  assert.equal(first.x, 0.2);
  const tiny = guard.next({ x: 0.205, y: 0.2 }, 0.03, 1030);
  assert.equal(tiny.x, 0.2);
  const jump = guard.next({ x: 0.9, y: 0.2 }, 0.03, 1060);
  assert.ok(jump.x <= 0.231, `salto limitado: ${jump.x}`);
});

test('el ajuste de recorrido reduce el movimiento sin salir de la pantalla', () => {
  const half = mapWithGain({ x: 1, y: 0 }, 0.5);
  assert.deepEqual(half, { x: 0.75, y: 0.25 });
  assert.deepEqual(mapWithGain({ x: 9, y: -9 }, 1), { x: 1, y: 0 });
});

test('la cámara infinita redondea y limita el zoom', () => {
  assert.equal(validCamera({ x: 0, y: 0, z: 1e9 }).z, MAX_ZOOM);
  assert.equal(validCamera({ x: 0, y: 0, z: 1e-9 }).z, MIN_ZOOM);
  assert.equal(validCamera({ x: 0, y: 0, z: 1.0000004 }).z, 1);
});


test('OneEuro2D filtra sin ReferenceError y respeta clamp', () => {
  const f = new OneEuro2D({ minCutoff: 0.6, beta: 0.004, dCutoff: 1, maxJump: 0.12 });
  const a = f.next({ x: 0.5, y: 0.5 }, 0);
  assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
  const b = f.next({ x: 0.52, y: 0.51 }, 16);
  assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y));
  // salto grande: no debe crashear (regresión clamp undefined) y debe dar finitos
  const c = f.next({ x: 1.0, y: 0.0 }, 32);
  assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y));
  assert.ok(c.x >= 0 && c.x <= 1);
  assert.ok(c.y >= 0 && c.y <= 1);
});
