import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG_SOURCE = fs
  .readFileSync(path.join(ROOT, 'playwright.config.mjs'), 'utf8')
  .replace(
    "import { defineConfig } from '@playwright/test';",
    'const defineConfig = (config) => config;',
  );

async function traceMode(value) {
  const previous = process.env.E2E_TRACE;
  if (value === undefined) delete process.env.E2E_TRACE;
  else process.env.E2E_TRACE = value;

  try {
    const url = `data:text/javascript;base64,${Buffer.from(CONFIG_SOURCE).toString('base64')}#${value ?? 'default'}`;
    const { default: config } = await import(url);
    return config.use.trace;
  } finally {
    if (previous === undefined) delete process.env.E2E_TRACE;
    else process.env.E2E_TRACE = previous;
  }
}

test('E2E_TRACE=on habilita traces para la corrida de CI', async () => {
  assert.equal(await traceMode('on'), 'on');
});

test('sin E2E_TRACE se conserva la política local de traces', async () => {
  assert.equal(await traceMode(undefined), 'retain-on-failure');
});

test('el workflow retiene evidencia del gate y resultados E2E', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'gate.yml'), 'utf8');

  assert.match(workflow, /E2E_TRACE:\s*on\b/);
  assert.match(workflow, /name:\s*gate-evidence\b/);
  assert.match(workflow, /name:\s*e2e-test-results\b/);

  const e2eStep = workflow.split('- name: Upload E2E test results')[1] ?? '';
  assert.match(e2eStep, /if:\s*always\(\)/);
  assert.match(e2eStep, /path:\s*\.board\/e2e\/test-results\//);
});