// Sonda del menú móvil: abre /phone en viewport de teléfono, verifica que el
// botón ☰ existe, abre la hoja, y comprueba que los controles se movieron.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const APP = process.argv[2] || 'http://127.0.0.1:5173/phone';
const PORT = 9335;
const OUT = join(tmpdir(), 'pz-phone');

const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'pz-phone-profile')}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--window-size=390,844',
  'about:blank',
], { stdio: 'ignore' });

const killChrome = () => {
  try { spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
};

async function endpoint() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      if (res.ok) return res.json();
    } catch {}
    await sleep(250);
  }
  throw new Error('CDP no respondio en 20 s');
}

let ws;
let nextId = 1;
const pending = new Map();
const errors = [];

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error(`${method} timeout`)); }
    }, 20000);
  });
}

const state = `(() => {
  const rect = sel => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const sheet = document.querySelector('#sheet');
  const pages = {};
  for (const id of ['modo', 'vista', 'objetos', 'archivos', 'texto', 'ajustes']) {
    const page = document.querySelector('#page-' + id);
    pages[id] = page ? page.children.length : -1;
  }
  return {
    viewport: [innerWidth, innerHeight],
    menuButton: rect('#menuButton'),
    sheetOpen: sheet?.classList.contains('open') ?? null,
    sheetHidden: sheet?.getAttribute('aria-hidden'),
    sheetRect: rect('#sheet'),
    tabs: [...document.querySelectorAll('.sheet-tab')].map(t => t.textContent.trim()),
    tabCount: document.querySelectorAll('.sheet-tab').length,
    pages,
    modesInsideSheet: Boolean(document.querySelector('#page-modo .modes')),
    calibrationInsideSheet: Boolean(document.querySelector('#page-modo .calibration')),
    sheetScrolls: (() => { const b = document.querySelector('#sheetBody'); return b ? b.scrollHeight > b.clientHeight : null; })(),
    docOverflowX: document.documentElement.scrollWidth > innerWidth,
  };
})()`;

try {
  const targets = await endpoint();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('sin target page');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push(msg.params.entry.text);
    }
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: APP });
  await sleep(2200);

  const evaluate = async expression => {
    const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return out.result?.value;
  };

  const before = await evaluate(state);

  const b = before.menuButton;
  const cx = b ? b.x + b.w / 2 : 360;
  const cy = b ? b.y + b.h / 2 : 30;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const open = await evaluate(state);

  // Cambiar a la pestaña Archivos.
  const tabs = await evaluate(`[...document.querySelectorAll('.sheet-tab')].map(t => { const r = t.getBoundingClientRect(); return { page: t.dataset.page, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })`);
  const files = tabs.find(t => t.page === 'archivos');
  if (files) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: files.x, y: files.y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: files.x, y: files.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(400);
  }
  const onFiles = await evaluate(`({ title: document.querySelector('#sheetTitle')?.textContent, activeTab: document.querySelector('.sheet-tab.active')?.dataset.page, activePage: document.querySelector('.sheet-page.active')?.id, cards: document.querySelector('#page-archivos')?.children.length })`);

  mkdirSync(OUT, { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(OUT, 'phone-menu.png');
  writeFileSync(file, Buffer.from(shot.data, 'base64'));

  console.log(JSON.stringify({ app: APP, before, open, onFiles, shot: file, errors: errors.slice(0, 8) }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ app: APP, probeError: String(error?.message || error), errors }, null, 2));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  killChrome();
}
