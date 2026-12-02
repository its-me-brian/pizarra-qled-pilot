// Sonda real de la vista TV: color de tinta, borrador, zoom, mover/redimensionar,
// borrar objeto y paginación de PDF. Todo se mide por CDP (píxeles y DOM) y por
// el protocolo WebSocket real, sin leer el código fuente.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const APP = process.argv[2] || 'http://127.0.0.1:5173/';
const WS_URL = APP.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
const PORT = 9335;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- PDF mínimo de 2 páginas, con xref correcto ----
function makePdf() {
  const objects = [];
  const push = body => objects.push(body);
  const colors = ['0 0 1 rg', '1 0 0 rg'];
  push('<< /Type /Catalog /Pages 2 0 R >>');
  push('<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>');
  colors.forEach((color, index) => {
    const pageObj = 3 + index * 2;
    const contentObj = pageObj + 1;
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents ${contentObj} 0 R /Resources << >> >>`);
    const stream = `${color}\n20 20 160 260 re f\n`;
    push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  });
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const PDF_PATH = join(tmpdir(), 'pz-probe-2pages.pdf');
writeFileSync(PDF_PATH, makePdf());

// ---- Chrome headless ----
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'pz-tools-profile')}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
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

// ---- Observador del protocolo: prueba que la TV realmente emite ----
let observer;
let latestSync = null;
const sent = [];

async function connectObserver() {
  observer = new WebSocket(WS_URL);
  observer.onmessage = event => {
    try {
      const message = JSON.parse(event.data);
      messageLog.push([message.type, Array.isArray(message.strokes) ? message.strokes.length : null]);
      if (message.type === 'sync' || message.type === 'init') {
        if (message.type === 'sync') syncCount += 1;
        latestSync = message.strokes || [];
      }
    } catch {}
  };
  await new Promise((resolve, reject) => {
    observer.onopen = resolve;
    observer.onerror = reject;
    setTimeout(() => reject(new Error('WS observer timeout')), 8000);
  });
  observer.send(JSON.stringify({ type: 'clear' }));
  await sleep(300);
}

const itemById = id => (latestSync || []).find(entry => entry.id === id);

let syncCount = 0;
const messageLog = [];

// ---- Estadísticas de píxeles por franja horizontal, contra el fondo real ----
const regionStats = (x, y, w, h) => `(() => {
  const c = document.querySelector('#board');
  const ctx = c.getContext('2d');
  const bg = ctx.getImageData(4, 4, 1, 1).data;
  const data = ctx.getImageData(${x}, ${y}, ${w}, ${h}).data;
  let ink = 0, r = 0, g = 0, b = 0, minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
  const W = ${w};
  for (let i = 0; i < data.length; i += 4) {
    const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
    if (d > 90) {
      ink += 1; r += data[i]; g += data[i + 1]; b += data[i + 2];
      const px = (i / 4) % W, py = Math.floor(i / 4 / W);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  return {
    ink,
    bg: [bg[0], bg[1], bg[2]],
    avg: ink ? [Math.round(r / ink), Math.round(g / ink), Math.round(b / ink)] : null,
    bounds: ink ? [minX + ${x}, minY + ${y}, maxX + ${x}, maxY + ${y}] : null,
  };
})()`;

const hudState = `(() => {
  const ids = ['tvPen','tvEraser','tvSelect','tvDelete','tvRedo','tvUndo','tvFit','tvZoomIn','tvZoomOut','tvImage','tvPdf','tvTheme','tvClear'];
  const buttons = ids.map(id => {
    const el = document.querySelector('#' + id);
    if (!el) return { id, missing: true };
    const r = el.getBoundingClientRect();
    return { id, w: Math.round(r.width), visible: r.width > 0 && r.left >= 0 && r.right <= innerWidth + 0.5 };
  });
  const hud = document.querySelector('#tvHud').getBoundingClientRect();
  const first = document.querySelector('.hud-ink[data-palette="neonCyan"]');
  return {
    buttons,
    clipped: buttons.filter(b => b.missing || !b.visible).map(b => b.id),
    hudOverflow: document.querySelector('#tvHud').scrollWidth > document.querySelector('#tvHud').clientWidth + 1,
    hudWidth: Math.round(hud.width),
    inkRole: first ? first.tagName : null,
    inkCount: document.querySelectorAll('.hud-ink').length,
    zoom: document.querySelector('#hudZoom').textContent,
    tool: document.querySelector('#hudTool').textContent,
    pdfHidden: document.querySelector('#tvPdfBar').hidden,
    pdfLabel: document.querySelector('#tvPdfLabel').textContent,
  };
})()`;

try {
  await connectObserver();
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
    if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
      errors.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
    if (msg.method === 'Network.loadingFailed') {
      errors.push(`loadingFailed ${msg.params.errorText} ${msg.params.requestId}`);
    }
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Page.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: APP });
  await sleep(2600);

  const evaluate = async expression => {
    const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.text + ' ' + (out.exceptionDetails.exception?.description || ''));
    return out.result?.value;
  };

  const clickSelector = async selector => {
    const rect = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(180);
  };

  // Estado persistido del servidor: si quedó en oscuro, volver a claro para que
  // la medición de tinta tenga un fondo conocido y comparable.
  const themeAtStart = await evaluate(`document.body.classList.contains('theme-dark') ? 'dark' : 'light'`);
  if (themeAtStart === 'dark') {
    await clickSelector('#tvTheme');
    await sleep(400);
  }
  const theme = await evaluate(`document.body.classList.contains('theme-dark') ? 'dark' : 'light'`);

  const drag = async (x1, y1, x2, y2, steps = 8) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i += 1) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(x1 + ((x2 - x1) * i) / steps),
        y: Math.round(y1 + ((y2 - y1) * i) / steps),
        button: 'left',
        buttons: 1,
      });
      await sleep(20);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(350);
  };

  const press = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(300);
  };

  const result = { app: APP, wsUrl: WS_URL, hud: null, color: {}, eraser: {}, zoom: {}, move: {}, resize: {}, remove: {}, pdf: {}, transportErrors: sent, errors: [] };

  result.hud = await evaluate(hudState);

  // 1) COLOR: dos trazos en franjas distintas, uno cian y otro verde.
  await drag(300, 200, 620, 200, 10);
  const cyanBand = await evaluate(regionStats(280, 180, 380, 40));
  await clickSelector('.hud-ink[data-palette="neonMint"]');
  result.color.activeAfterMint = await evaluate(`document.querySelector('.hud-ink.active')?.dataset.palette`);
  await drag(300, 300, 620, 300, 10);
  const mintBand = await evaluate(regionStats(280, 280, 380, 40));
  await sleep(700);
  result.color = {
    ...result.color,
    theme,
    cyan: cyanBand,
    mint: mintBand,
    cyanIsBlueish: Boolean(cyanBand.avg && cyanBand.avg[2] > cyanBand.avg[1]),
    mintIsGreenish: Boolean(mintBand.avg && mintBand.avg[1] > mintBand.avg[2]),
    strokeCount: (latestSync || []).filter(entry => entry.kind === 'stroke').length,
    strokeEnds: messageLog.filter(([type]) => type === 'stroke:end').length,
    syncCount,
    syncLen: latestSync ? latestSync.length : null,
    messages: messageLog,
  };

  // 2) BORRADOR: arrastra sobre el trazo verde y la tinta de esa franja cae.
  await clickSelector('#tvEraser');
  const eraserTool = await evaluate(`document.querySelector('#hudTool').textContent`);
  await drag(300, 300, 620, 300, 12);
  const erased = await evaluate(regionStats(280, 280, 380, 40));
  await sleep(400);
  result.eraser = {
    tool: eraserTool,
    before: mintBand.ink,
    after: erased.ink,
    dropped: erased.ink < mintBand.ink,
    strokeEnds: messageLog.filter(([type]) => type === 'stroke:end').length,
  };

  // 3) ZOOM: rueda hacia arriba y vuelta a 100% con el botón de centrar.
  const zoomBefore = await evaluate(`document.querySelector('#hudZoom').textContent`);
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -240 });
  await sleep(400);
  const zoomAfter = await evaluate(`document.querySelector('#hudZoom').textContent`);
  await clickSelector('#tvFit');
  const zoomReset = await evaluate(`document.querySelector('#hudZoom').textContent`);
  result.zoom = { before: zoomBefore, after: zoomAfter, reset: zoomReset, changed: zoomBefore !== zoomAfter };

  // 4) MOVER: inserta una imagen por el protocolo real y arrástrala con Selección.
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAF0lEQVR4nGP8z8Dwn4GBgYGJAQoAJLUDAJ0mBVsAAAAASUVORK5CYII=';
  observer.send(JSON.stringify({ type: 'image:add', image: { id: 'probe-img', src: png, x: 0.4, y: 0.4, w: 0.2, h: 0.2 } }));
  await sleep(700);
  await clickSelector('#tvSelect');
  await drag(640, 400, 740, 450, 10);
  const moved = itemById('probe-img');
  result.move = {
    found: Boolean(moved),
    from: { x: 0.4, y: 0.4 },
    to: moved ? { x: Number(moved.x.toFixed(3)), y: Number(moved.y.toFixed(3)) } : null,
    moved: Boolean(moved && moved.x > 0.44 && moved.y > 0.42),
    selected: await evaluate(`document.querySelector('#tvSelect').getAttribute('aria-pressed')`),
  };

  // 5) REDIMENSIONAR: desde la esquina inferior derecha del objeto.
  if (moved) {
    const cornerX = Math.round((moved.x + moved.w) * 1280);
    const cornerY = Math.round((moved.y + moved.h) * 800);
    const w0 = Number(moved.w);
    await drag(cornerX, cornerY, cornerX + 80, cornerY + 40, 10);
    const resized = itemById('probe-img');
    result.resize = {
      from: { w: Number(w0.toFixed(3)), h: Number(moved.h.toFixed(3)) },
      to: resized ? { w: Number(Number(resized.w).toFixed(3)), h: Number(Number(resized.h).toFixed(3)) } : null,
      grew: Boolean(resized && Number(resized.w) > w0 + 0.02),
    };
  }

  // 6) BORRAR: con el objeto todavía seleccionado, tecla Supr.
  const beforeDelete = (latestSync || []).some(entry => entry.id === 'probe-img');
  await press('Delete', 'Delete', 46);
  const afterDelete = (latestSync || []).some(entry => entry.id === 'probe-img');
  result.remove = { before: beforeDelete, after: afterDelete, deleted: beforeDelete && !afterDelete };

  // 7) PDF: carga un PDF real de 2 páginas y navega con ▶.
  const doc = await send('DOM.getDocument', { depth: 2 });
  const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#tvAssetFile' });
  await send('DOM.setFileInputFiles', { files: [PDF_PATH], nodeId: node.nodeId });
  let pdfReady = null;
  for (let i = 0; i < 20; i += 1) {
    await sleep(500);
    pdfReady = await evaluate(`({ hidden: document.querySelector('#tvPdfBar').hidden, label: document.querySelector('#tvPdfLabel').textContent, toast: document.querySelector('#toast').textContent })`);
    if (pdfReady && !pdfReady.hidden) break;
  }
  const imagesBefore = (latestSync || []).filter(entry => entry.kind === 'image').map(entry => entry.src);
  await clickSelector('#tvPdfNext');
  await sleep(1800);
  const imagesAfter = (latestSync || []).filter(entry => entry.kind === 'image').map(entry => entry.src);
  const pdfLabelAfter = await evaluate(`document.querySelector('#tvPdfLabel').textContent`);
  const pdfImageCount = imagesAfter.length;
  result.pdf = {
    barVisible: Boolean(pdfReady && !pdfReady.hidden),
    labelBefore: pdfReady?.label ?? null,
    labelAfter: pdfLabelAfter,
    imageCount: pdfImageCount,
    srcChanged: imagesBefore.length > 0 && imagesAfter.length > 0 && imagesBefore[0] !== imagesAfter[0],
    pagesOk: pdfReady?.label === '1 / 2' && pdfLabelAfter === '2 / 2',
  };

  // 8) HUD a 1024x600: nada recortado y sin desborde horizontal.
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  result.hudSmall = await evaluate(hudState);

  result.errors = errors.slice(0, 10);
  console.log(JSON.stringify(result, null, 2));

  const checks = [
    result.color.mintIsGreenish && result.color.cyanIsBlueish,
    result.color.strokeEnds >= 2,
    result.eraser.dropped,
    result.zoom.changed && result.zoom.reset === '100%',
    result.move.moved,
    result.resize.grew,
    result.remove.deleted,
    result.pdf.pagesOk && result.pdf.srcChanged,
    result.hud.clipped.length === 0 && !result.hud.hudOverflow,
    result.hudSmall.clipped.length === 0 && !result.hudSmall.hudOverflow,
    result.errors.length === 0,
  ];
  console.log(JSON.stringify({ checks, passed: checks.filter(Boolean).length, total: checks.length }, null, 2));
  if (checks.some(value => !value)) process.exitCode = 2;
} catch (error) {
  console.log(JSON.stringify({ probeError: String(error?.message || error), errors }, null, 2));
  process.exitCode = 1;
} finally {
  try { observer?.send(JSON.stringify({ type: 'clear' })); } catch {}
  await sleep(200);
  try { observer?.close(); } catch {}
  try { ws?.close(); } catch {}
  killChrome();
}
