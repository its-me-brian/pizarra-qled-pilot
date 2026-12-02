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

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: OUTPUT_DIR,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  webServer: {
    command: 'node server.js',
    url: 'http://127.0.0.1:4173/health',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      PORT: '4173',
      PIZARRA_DATA: E2E_DATA,
    },
  },
});
