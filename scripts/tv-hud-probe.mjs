// Sonda del HUD: mide si los botones (imagen/PDF) entran en pantalla en varios
// tamaños de TV y guarda capturas reales en la carpeta temporal.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const APP = process.argv[2] || 'http://127.0.0.1:5173/';
const PORT = 9334;
const OUT = join(tmpdir(), 'pz-hud');

const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'pz-hud-profile')}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--window-size=1280,800',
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
const failed = [];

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

const measure = `(() => {
  const hud = document.querySelector('#tvHud');
  const ids = ['tvUndo','tvRedo','tvFit','tvImage','tvPdf','tvTheme','tvClear'];
  const buttons = ids.map(id => {
    const el = document.querySelector('#' + id);
    if (!el) return { id, missing: true };
    const r = el.getBoundingClientRect();
    return { id, x: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), visible: r.width > 0 && r.left >= 0 && r.right <= innerWidth + 0.5 };
  });
  const hr = hud.getBoundingClientRect();
  return {
    viewport: [innerWidth, innerHeight],
    hud: { left: Math.round(hr.left), right: Math.round(hr.right), w: Math.round(hr.width), scrollW: hud.scrollWidth, clientW: hud.clientWidth, overflow: hud.scrollWidth > hud.clientWidth + 1 },
    buttons,
    clipped: buttons.filter(b => b.missing || !b.visible).map(b => b.id),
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
    if (msg.method === 'Network.loadingFailed') failed.push(msg.params.errorText);
    if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
      failed.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
  };

  await send('Page.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: APP });
  await sleep(2000);

  const evaluate = async expression => {
    const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return out.result?.value;
  };

  mkdirSync(OUT, { recursive: true });

  const sizes = [
    [1280, 800],
    [1920, 1080],
    [3840, 2160],
    [1024, 600],
  ];
  const results = [];

  for (const [width, height] of sizes) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(450);
    const info = await evaluate(measure);
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = join(OUT, `tv-${width}x${height}.png`);
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    results.push({ ...info, shot: file });
  }

  console.log(JSON.stringify({ app: APP, results, failed: failed.slice(0, 10) }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ app: APP, probeError: String(error?.message || error), failed }, null, 2));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  killChrome();
}
