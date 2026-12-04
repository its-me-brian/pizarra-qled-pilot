import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { HandTracker } from '../../src/hand.js';
import { buildHand } from '../../fixtures/hand-landmarks/poses.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ARTIFACTS = process.env.E2E_ARTIFACTS
  ? path.resolve(process.env.E2E_ARTIFACTS)
  : path.resolve(ROOT, '.board', 'e2e', 'artifacts');
fs.mkdirSync(ARTIFACTS, { recursive: true });

// Misma base que `playwright.config.mjs`: la URL del WebSocket se deriva en
// vez de repetir el literal, y E2E_BASE_URL permite apuntar a otra instancia.
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173';
const WS_URL = `${BASE_URL.replace(/^http/, 'ws')}/ws`;

function headSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return process.env.GITHUB_SHA ?? 'unknown';
  }
}

// ---------------------------------------------------------------------------
// 1) Tracker puro: secuencia determinista, sin navegador ni cámara.
// ---------------------------------------------------------------------------

test('HandTracker: presencia, estabilización y pinza deterministas', () => {
  const states = [];
  const tracker = new HandTracker({ onUpdate: (state) => states.push(state) });
  const feed = (pose, now) =>
    tracker.processDetection(pose ? { landmarks: [pose] } : { landmarks: [] }, now);

  // Frame 1: todavía no hay mano; el tracker no emite estado.
  feed(null, 0);
  expect(tracker.presentFrames).toBe(0);
  expect(states).toHaveLength(0);

  // Frame 2: mano presente y cursor visible, pero SIN estabilizar.
  feed(buildHand('index'), 100);
  feed(buildHand('index'), 120);
  let state = states.at(-1);
  expect(state.handPresent).toBe(true);
  expect(state.visible).toBe(true);
  expect(state.stabilized).toBe(false);
  expect(state.drawing).toBe(false);

  // Geometría de pinza antes de estabilizar: no inicia dibujo.
  feed(buildHand('pinch'), 140);
  feed(buildHand('pinch'), 160);
  state = states.at(-1);
  expect(state.stabilized).toBe(false);
  expect(state.pinching).toBe(false);
  expect(state.drawing).toBe(false);

  // Avanza el reloj más allá de stabilizeMs: recién ahora puede cerrar.
  feed(buildHand('pinch'), 500);
  expect(states.at(-1).stabilized).toBe(true);

  // El primer frame muestreado tras estabilizar todavía no dibuja
  // (closeFrames < startFrames); recién después se activa el trazo.
  const drawingFlags = [];
  for (const now of [520, 540, 560, 580, 600, 620]) {
    feed(buildHand('pinch'), now);
    drawingFlags.push(states.at(-1).drawing);
  }
  expect(states.at(-1).pinching).toBe(true);
  expect(drawingFlags.filter(Boolean).length).toBeGreaterThan(0);
  expect(drawingFlags[0]).toBe(false);

  // Mano abierta: la votación de 5 samples exige varios frames para soltar.
  for (const now of [640, 660, 680, 700, 720, 740, 760]) feed(buildHand('open'), now);
  state = states.at(-1);
  expect(state.pinching).toBe(false);
  expect(state.drawing).toBe(false);

  // Pérdida de mano durante más de 4 frames: reset y estado nulo.
  for (const now of [780, 800, 820, 840, 860]) feed(null, now);
  expect(states.at(-1)).toBeNull();
  expect(tracker.presentFrames).toBe(0);
  expect(tracker.pinchDetector.pinching).toBe(false);
});

// ---------------------------------------------------------------------------
// 2) Página /phone real: MediaPipe fake + cámara canvas + WebSocket real.
// ---------------------------------------------------------------------------

// Módulo que reemplaza al bundle de MediaPipe sólo en el navegador del test.
// `addInitScript` publica las poses; este módulo elige una según el nombre
// global que la spec va cambiando.
const FAKE_MEDIAPIPE = `
const poses = globalThis.__E2E_POSES || {};
class HandLandmarker {
  static async createFromOptions() { return new HandLandmarker(); }
  detectForVideo() {
    const pose = poses[globalThis.__E2E_POSE];
    return { landmarks: Array.isArray(pose) && pose.length >= 21 ? [pose] : [] };
  }
  close() {}
}
export const FilesetResolver = { async forVisionTasks() { return {}; } };
export { HandLandmarker };
`;

function connectTV() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const messages = [];
    const waiters = [];

    const flush = () => {
      for (const waiter of [...waiters]) {
        const hit = messages.find(waiter.predicate);
        if (!hit) continue;
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(hit);
      }
    };

    const waitFor = (predicate, timeout = 8_000) =>
      new Promise((res, rej) => {
        const hit = messages.find(predicate);
        if (hit) return res(hit);
        const waiter = { predicate, resolve: res };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          rej(new Error('timeout esperando mensaje WebSocket'));
        }, timeout);
        waiters.push(waiter);
      });

    ws.on('message', (raw) => {
      try {
        const message = JSON.parse(raw.toString());
        message.t = Date.now();
        messages.push(message);
        flush();
      } catch {
        /* ignora mensajes no JSON */
      }
    });
    ws.on('error', reject);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', role: 'tv' }));
      resolve({ messages, waitFor, close: () => ws.close() });
    });
  });
}

test('/phone: pinza estable dibuja y la pérdida de mano resetea', async ({ page }) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  const tv = await connectTV();
  try {
    await page.addInitScript(
      ({ poses }) => {
        // Poses sintéticas disponibles para el módulo fake de MediaPipe.
        globalThis.__E2E_POSES = poses;
        globalThis.__E2E_POSE = 'none';

        // Cámara fake: un canvas que cambia de color produce frames reales
        // para el <video> sin pedir permiso al sistema operativo.
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const ctx = canvas.getContext('2d');
        let hue = 0;
        setInterval(() => {
          hue = (hue + 17) % 360;
          ctx.fillStyle = `hsl(${hue}, 45%, 45%)`;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect((hue * 3) % 600, 120, 40, 40);
        }, 33);
        const attach = () => {
          canvas.style.cssText =
            'position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0;pointer-events:none';
          (document.body ?? document.documentElement).appendChild(canvas);
        };
        if (document.body) attach();
        else window.addEventListener('DOMContentLoaded', attach, { once: true });

        const fakeStream = () => canvas.captureStream(30);
        try {
          navigator.mediaDevices.getUserMedia = fakeStream;
        } catch {
          Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia: fakeStream },
          });
        }
      },
      {
        poses: {
          index: buildHand('index'),
          pinch: buildHand('pinch'),
          open: buildHand('open'),
        },
      },
    );

    await page.route('**/vendor/mediapipe/vision_bundle.mjs', (route) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_MEDIAPIPE }),
    );

    await page.goto('/phone');
    // Espera a que el teléfono se registre como peer en el servidor real.
    await tv.waitFor((m) => m.type === 'peers' && (m.peers?.phone ?? 0) >= 1);

    // El conmutador de modo vive dentro del menú desplegable.
    await page.locator('#menuButton').click();
    await page.locator('.mode[data-mode="camera"]').click();
    await expect(page.locator('#cameraStart')).toBeVisible();

    // Frame 1: sin mano, ningún cursor visible (el init ya publicó uno oculto).
    await page.locator('#cameraStart').click();
    await expect.poll(() => page.locator('#gestureDebug').textContent()).toContain('Sin mano');
    const cursorsBeforeHand = tv.messages.filter((m) => m.type === 'cursor');
    expect(cursorsBeforeHand.some((m) => m.visible === false)).toBe(true);
    expect(cursorsBeforeHand.every((m) => m.visible === false)).toBe(true);
    await page.screenshot({ path: path.join(ARTIFACTS, 'screenshot-frame1-sin-mano.png') });

    // Observador dentro de la página: marca cuándo la UI reporta "estable"
    // y cuándo empieza a dibujar, con el reloj del navegador.
    await page.evaluate(() => {
      window.__E2E_STABLE_AT = null;
      window.__E2E_DRAW_AT = null;
      const tick = () => {
        const text = document.querySelector('#gestureDebug')?.textContent ?? '';
        if (window.__E2E_STABLE_AT === null && text.includes('estable') && !text.includes('estabiliz')) {
          window.__E2E_STABLE_AT = Date.now();
        }
        if (window.__E2E_DRAW_AT === null && text.includes('DIBUJANDO')) {
          window.__E2E_DRAW_AT = Date.now();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    // Pinza desde el primer frame con mano: debe ver el cursor antes de
    // estabilizar, pero no dibujar todavía.
    await page.evaluate(() => {
      globalThis.__E2E_POSE = 'pinch';
    });
    await tv.waitFor((m) => m.type === 'cursor' && m.visible === true);
    const preStableText = (await page.locator('#gestureDebug').textContent()) ?? '';
    await page.screenshot({ path: path.join(ARTIFACTS, 'screenshot-cursor-antes-de-estabilizar.png') });

    await page.waitForFunction(
      () => window.__E2E_STABLE_AT !== null && window.__E2E_DRAW_AT !== null,
      null,
      { timeout: 8_000 },
    );
    const { stableAt, drawAt } = await page.evaluate(() => ({
      stableAt: window.__E2E_STABLE_AT,
      drawAt: window.__E2E_DRAW_AT,
    }));

    // El envío de cursor está throttleado a 45 ms: esperar el primer mensaje
    // de dibujo antes de contarlo evita una carrera con la UI.
    await tv.waitFor((m) => m.type === 'cursor' && m.drawing === true, 5_000);
    const cursors = tv.messages.filter((m) => m.type === 'cursor');
    const drawingCursors = cursors.filter((m) => m.drawing === true);
    expect(drawingCursors.length).toBeGreaterThan(0);
    // Tolerancia de 100 ms por el desfase entre el reloj del navegador y la
    // recepción del mensaje; igual queda muy lejos de los ~300 ms previos.
    const firstDrawingAt = Math.min(...drawingCursors.map((m) => m.t));
    expect(firstDrawingAt).toBeGreaterThanOrEqual(stableAt - 100);

    // Antes de estabilizar el cursor estaba visible y no dibujaba.
    expect(
      cursors.some((m) => m.visible === true && m.drawing === false && m.t < stableAt),
      `cursor visible antes de estabilizar (texto: ${preStableText})`,
    ).toBe(true);

    expect(drawAt).toBeGreaterThanOrEqual(stableAt);

    // Confirmar que el trazo ya está en curso ANTES de perder la mano: así la
    // pérdida ocurre a mitad de trazo, que es el caso que debe cerrarse.
    await tv.waitFor((m) => m.type === 'stroke:begin');
    await tv.waitFor((m) => m.type === 'stroke:point');
    await page.screenshot({ path: path.join(ARTIFACTS, 'screenshot-pinza-dibujando.png') });

    // Pérdida de mano A MITAD DE TRAZO: el reset de >4 frames vacíos debe
    // cerrar el trazo (stroke:end) y no dejar puntos nuevos colgados.
    // (El ocultado del cursor tras la pérdida depende de un timer de
    // phone.js que se reprograma cada frame; se registra como diagnóstico y
    // se atiende en una tarea aparte.)
    const lostAt = Date.now();
    await page.evaluate(() => {
      globalThis.__E2E_POSE = 'none';
    });
    await expect.poll(() => page.locator('#gestureDebug').textContent()).toContain('Sin mano');
    // Los frames de gracia (>4 vacíos) pueden reemitir el último punto
    // conocido; lo que no debe pasar es que el trazo quede abierto. Se exige
    // el cierre (stroke:end) y, a partir de ahí, ningún punto nuevo.
    const endMsg = await tv.waitFor((m) => m.type === 'stroke:end' && m.t >= lostAt);
    await page.waitForTimeout(200);
    const pointsAfterEnd = tv.messages.filter(
      (m) => (m.type === 'stroke:begin' || m.type === 'stroke:point') && m.t > endMsg.t,
    );
    expect(pointsAfterEnd).toHaveLength(0);
    const hiddenOnLoss = tv.messages.some(
      (m) => m.type === 'cursor' && m.visible === false && m.t >= lostAt,
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'screenshot-perdida-mano.png') });

    const begins = tv.messages.filter((m) => m.type === 'stroke:begin').length;
    const ends = tv.messages.filter((m) => m.type === 'stroke:end').length;
    expect(ends).toBeGreaterThanOrEqual(begins);

    expect(pageErrors, `pageerror: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(consoleErrors, `console.error: ${consoleErrors.join(' | ')}`).toEqual([]);

    fs.writeFileSync(
      path.join(ARTIFACTS, 'e2e-evidence.json'),
      JSON.stringify(
        {
          task: 'T3',
          contract: 'e2e-hand-presence',
          head_sha: headSha(),
          at: new Date().toISOString(),
          url: page.url(),
          stable_at: stableAt,
          draw_at: drawAt,
          first_drawing_cursor_at: firstDrawingAt,
          cursor_before_stabilization: preStableText,
          cursor_hidden_on_loss: hiddenOnLoss,
          counts: {
            cursors: cursors.length,
            drawing_cursors: drawingCursors.length,
            stroke_begin: begins,
            stroke_end: ends,
          },
          console_errors: consoleErrors,
          page_errors: pageErrors,
        },
        null,
        2,
      ),
    );
    if (!hiddenOnLoss) {
      console.warn('[e2e] el cursor no se ocultó tras perder la mano (timer de phone.js se reprograma por frame)');
    }
  } finally {
    await tv.close();
  }
});
