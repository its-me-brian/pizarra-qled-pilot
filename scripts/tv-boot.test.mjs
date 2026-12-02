// Regresión: el módulo de la TV debe arrancar y conectar el WebSocket.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const sockets = [];

const ctx = new Proxy({}, {
  get: (target, key) => (key in target ? target[key] : noop),
  set: (target, key, value) => { target[key] = value; return true; },
});

function makeElement() {
  return {
    value: '6',
    files: [],
    dataset: {},
    style: { setProperty: noop },
    classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => ctx,
    querySelector: () => makeElement(),
    appendChild: noop,
    click: noop,
    textContent: '',
  };
}

globalThis.document = {
  querySelector: () => makeElement(),
  querySelectorAll: () => [],
  createElement: () => makeElement(),
  addEventListener: noop,
  body: makeElement(),
  head: makeElement(),
  fonts: { load: async () => [] },
  fullscreenElement: null,
};
globalThis.window = {
  addEventListener: noop,
  devicePixelRatio: 1,
  ResizeObserver: class { observe() {} },
};
globalThis.ResizeObserver = window.ResizeObserver;
globalThis.localStorage = { getItem: () => null, setItem: noop };
globalThis.location = {
  protocol: 'http:',
  host: '127.0.0.1:5173',
  search: '',
  href: 'http://127.0.0.1:5173/',
};
globalThis.history = { replaceState: noop };
globalThis.requestAnimationFrame = callback => { callback(0); return 1; };
globalThis.fetch = async () => ({ ok: true, json: async () => [] });
class WebSocketStub {
  static OPEN = 1;
  constructor(url) { sockets.push(url); this.readyState = 0; this.bufferedAmount = 0; }
  addEventListener() {}
  send() {}
  close() {}
}
globalThis.WebSocket = WebSocketStub;

test('el módulo TV arranca y conecta el WebSocket', async () => {
  await import(new URL('../src/tv.js', import.meta.url).href + '?t=' + Date.now());
  assert.deepEqual(sockets, ['ws://127.0.0.1:5173/ws']);
});
