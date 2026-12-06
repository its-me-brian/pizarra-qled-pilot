import { defineConfig } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Los datos y los artefactos viven bajo .board/ (ignorado por git) por
// defecto. Una corrida de evidencia puede redirigirlos con E2E_OUTPUT y
// E2E_ARTIFACTS sin ensuciar el árbol de trabajo.
const E2E_DATA = path.resolve('.board', 'e2e', 'board.json');
fs.mkdirSync(path.dirname(E2E_DATA), { recursive: true });

const OUTPUT_DIR = process.env.E2E_OUTPUT
  ? path.resolve(process.env.E2E_OUTPUT)
  : path.resolve('.board', 'e2e', 'test-results');

// CI puede pedir traces de corridas verdes para retener evidencia. Fuera de CI
// se conserva la política liviana de guardar traces sólo cuando hay fallos.
const TRACE = process.env.E2E_TRACE === 'on' ? 'on' : 'retain-on-failure';

// Una sola fuente para host/puerto: la spec deriva de acá la URL del WS en
// lugar de repetir el literal. E2E_BASE_URL permite apuntar a otra instancia.
const PORT = Number(process.env.PORT ?? 4173);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: OUTPUT_DIR,
  use: {
    baseURL: BASE_URL,
    trace: TRACE,
    screenshot: 'only-on-failure',
    video: 'off',
  },
  webServer: {
    command: 'node server.js',
    url: `${BASE_URL}/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      PIZARRA_DATA: E2E_DATA,
    },
  },
});
