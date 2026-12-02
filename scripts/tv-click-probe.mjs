// Sonda real: abre la TV en Chrome headless, simula clic + arrastre con CDP
// y mide si el canvas cambia de píxeles. Evidencia, no suposiciones.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const APP = process.argv[2] || 'http://127.0.0.1:5173/';
const PORT = 9333;

const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'pz-probe-profile')}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  '--window-size=1280,800',
  'about:blank',
], { stdio: 'ignore' });

const killChrome = () => {
  try {
    spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {}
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

const hashCanvas = `(() => {
  const c = document.querySelector('#board');
  if (!c) return { error: 'sin #board' };
  const ctx = c.getContext('2d');
  const data = ctx.getImageData(0, 0, c.width, c.height).data;
  let hash = 0, ink = 0;
  for (let i = 0; i < data.length; i += 397) {
    hash = (hash * 31 + data[i]) | 0;
    if (data[i] < 200) ink += 1;
  }
  const r = c.getBoundingClientRect();
  return { bitmap: [c.width, c.height], css: [Math.round(r.width), Math.round(r.height)], hash, ink };
})()`;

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
    }, 15000);
  });
}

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: APP });
  await sleep(2500);

  const evaluate = async expression => {
    const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return out.result?.value;
  };

  const before = await evaluate(hashCanvas);
  const resources = await evaluate(`performance.getEntriesByType('resource').map(r => r.name).filter(n => n.includes('/src/'))`);
  const ready = await evaluate(`({ ready: document.readyState, toast: document.querySelector('#toast')?.textContent, status: document.querySelector('#status')?.textContent, hintHidden: document.querySelector('#emptyHint')?.classList.contains('hidden') })`);

  const cx = 640;
  const cy = 380;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i += 1) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx + i * 18, y: cy + i * 9, button: 'left', buttons: 1 });
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx + 144, y: cy + 72, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);

  const after = await evaluate(hashCanvas);
  const changed = Boolean(before && after && before.hash !== after.hash);

  console.log(JSON.stringify({
    app: APP,
    ready,
    resources,
    before,
    after,
    pixelsChanged: changed,
    errors: errors.slice(0, 8),
  }, null, 2));

  if (!changed) process.exitCode = 2;
} catch (error) {
  console.log(JSON.stringify({ app: APP, probeError: String(error?.message || error), errors }, null, 2));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  killChrome();
}
