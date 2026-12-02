// Regresión: el control aéreo debe generar stroke:begin y stroke:point,
// y ambos deben estar en coordenadas del mundo, no en pantalla 0..1.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const canvasCtx = new Proxy({}, {
  get: (target, key) => (key in target ? target[key] : noop),
  set: (target, key, value) => { target[key] = value; return true; },
});

function makeElement() {
  const handlers = new Map();
  return {
    value: '6',
    files: [],
    dataset: {},
    checked: true,
    style: { setProperty: noop },
    classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    addEventListener(type, handler) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(handler);
    },
    dispatch(type, event = {}) {
      const payload = { preventDefault: noop, ...event };
      for (const handler of handlers.get(type) || []) handler(payload);
    },
    setPointerCapture: noop,
    setAttribute: noop,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => canvasCtx,
    querySelector: () => makeElement(),
    appendChild: noop,
    replaceChildren: noop,
    click() { this.dispatch('click'); },
    textContent: '',
  };
}

const elements = new Map();
const el = selector => {
  if (!elements.has(selector)) elements.set(selector, makeElement());
  return elements.get(selector);
};
const windowHandlers = new Map();
globalThis.document = {
  querySelector: el,
  querySelectorAll: () => [],
  createElement: () => makeElement(),
  addEventListener: noop,
  body: makeElement(),
  head: makeElement(),
  fonts: { load: async () => [] },
  fullscreenElement: null,
};
globalThis.window = {
  isSecureContext: true,
  devicePixelRatio: 1,
  addEventListener(type, handler) {
    if (!windowHandlers.has(type)) windowHandlers.set(type, []);
    windowHandlers.get(type).push(handler);
  },
  ResizeObserver: class { observe() {} },
};
globalThis.ResizeObserver = window.ResizeObserver;
globalThis.localStorage = { getItem: () => null, setItem: noop };
globalThis.location = {
  protocol: 'http:',
  host: '127.0.0.1:5173',
  search: '',
  href: 'http://127.0.0.1:5173/phone',
};
globalThis.history = { replaceState: noop };
globalThis.requestAnimationFrame = callback => { callback(0); return 1; };
globalThis.fetch = async () => ({ ok: true, json: async () => [] });

const messages = [];
class WebSocketStub {
  static OPEN = 1;
  constructor(url) { this.url = url; this.readyState = 1; this.bufferedAmount = 0; }
  addEventListener(type, handler) { if (type === 'open') handler(); }
  send(raw) { messages.push(JSON.parse(raw)); }
  close() {}
}
globalThis.WebSocket = WebSocketStub;

const orientation = (beta, gamma) => {
  for (const handler of windowHandlers.get('deviceorientation') || []) handler({ beta, gamma });
};

test('el trazo aéreo envía puntos y usa coordenadas del mundo', async () => {
  await import(new URL('../src/phone.js', import.meta.url).href + '?t=' + Date.now());

  for (let i = 0; i < 4; i += 1) el('#viewIn').dispatch('click');
  el('#gyroEnable').dispatch('click');
  el('#gyroCenter').dispatch('click');
  orientation(10, 10);
  await Promise.resolve();

  const readout = el('#gyroReadout').textContent;
  const match = readout.match(/Cursor\s+(\d+)%\s+\/\s+(\d+)%/);
  assert.ok(match, `lectura de cursor inesperada: ${readout}`);
  const rawX = Number(match[1]) / 100;

  el('#gyroDraw').dispatch('pointerdown', { pointerId: 1 });
  orientation(20, 20);
  el('#gyroDraw').dispatch('pointerup', { pointerId: 1 });

  const begin = messages.filter(message => message.type === 'stroke:begin');
  const points = messages.filter(message => message.type === 'stroke:point');
  assert.equal(begin.length, 1, 'debe iniciarse exactamente un trazo aéreo');
  assert.ok(points.length >= 1, 'el movimiento del móvil debe añadir puntos al trazo');

  const expectedWorldX = 0.5 + ((rawX - 0.5) / 1.3 ** 4);
  assert.ok(
    Math.abs(begin[0].stroke.points[0].x - expectedWorldX) < 0.02,
    `punto inicial fuera del mundo: ${begin[0].stroke.points[0].x} vs ${expectedWorldX}`,
  );
});

test('un pointercancel cierra el trazo aéreo y no sigue añadiendo puntos', () => {
  messages.length = 0;

  el('#gyroEnable').dispatch('click');
  orientation(10, 10);
  el('#gyroDraw').dispatch('pointerdown', { pointerId: 2 });
  el('#gyroDraw').dispatch('pointercancel', { pointerId: 2 });
  orientation(20, 20);

  assert.equal(messages.filter(message => message.type === 'stroke:begin').length, 1);
  assert.equal(messages.filter(message => message.type === 'stroke:end').length, 1);
  assert.equal(messages.filter(message => message.type === 'stroke:point').length, 0);
});
