// Regresión: el módulo del móvil debe arrancar completo (modos, dock y WS).
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const sockets = [];
const listeners = new Map();

const ctx = new Proxy({
  measureText: () => ({ width: 10 }),
}, {
  get: (target, key) => (key in target ? target[key] : noop),
  set: (target, key, value) => { target[key] = value; return true; },
});

function makeElement(selector = '') {
  const element = {
    selector,
    value: '6',
    checked: false,
    files: [],
    hidden: false,
    dataset: {},
    style: { setProperty: noop },
    classList: {
      toggle: noop,
      add: noop,
      remove: noop,
      contains: () => false,
    },
    addEventListener: (type, handler) => {
      const key = `${selector}:${type}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(handler);
    },
    removeEventListener: noop,
    setAttribute: noop,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 450 }),
    getContext: () => ctx,
    querySelector: () => makeElement(),
    querySelectorAll: () => [],
    appendChild: noop,
    replaceChildren: noop,
    click: noop,
    textContent: '',
    innerHTML: '',
  };
  return element;
}

const swatches = ['#172033', '#D96056', '#3D6FD1', '#2F8F6B', '#B07A1F'].map(color => {
  const el = makeElement(`.swatch[${color}]`);
  el.dataset.color = color;
  return el;
});

globalThis.document = {
  querySelector: selector => makeElement(selector),
  querySelectorAll: selector => {
    if (selector === '.swatch') return swatches;
    return [];
  },
  createElement: () => makeElement(),
  addEventListener: noop,
  body: makeElement('body'),
  head: makeElement('head'),
  fonts: { load: async () => [] },
  fullscreenElement: null,
};
globalThis.window = {
  addEventListener: noop,
  devicePixelRatio: 1,
  innerWidth: 800,
  innerHeight: 450,
};
globalThis.ResizeObserver = class { observe() {} };
globalThis.localStorage = { getItem: () => null, setItem: noop };
globalThis.location = {
  protocol: 'https:',
  host: '192.168.1.231:5443',
  search: '',
  href: 'https://192.168.1.231:5443/phone',
};
globalThis.requestAnimationFrame = callback => { callback(0); return 1; };
globalThis.fetch = async () => ({ ok: true, json: async () => [] });
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
});
class WebSocketStub {
  static OPEN = 1;
  constructor(url) { sockets.push(url); this.readyState = 0; this.bufferedAmount = 0; }
  addEventListener() {}
  send() {}
  close() {}
}
globalThis.WebSocket = WebSocketStub;

test('el módulo móvil arranca y usa el WebSocket seguro del host', async () => {
  await import(new URL('../src/phone.js', import.meta.url).href + '?t=' + Date.now());
  assert.deepEqual(sockets, ['wss://192.168.1.231:5443/ws']);
});
