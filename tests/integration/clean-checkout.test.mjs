import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('AGENTS.md no exige artefactos rsc locales ausentes en un checkout limpio', () => {
  const agents = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');

  if (agents.includes('02-DOCS/wiki/harness/user-profile.md')) {
    assert.match(
      agents,
      /If `02-DOCS\/wiki\/harness\/user-profile\.md` exists/i,
      'user-profile.md debe ser opcional cuando no está trackeado',
    );
  }

  if (agents.includes('.rsc/auto-update.mjs')) {
    assert.match(
      agents,
      /if `\.rsc\/auto-update\.mjs` exists/i,
      '.rsc/auto-update.mjs debe ser opcional porque .rsc/ es local',
    );
  }

  for (const rel of [
    '02-DOCS/wiki/harness/installation-plan.md',
    '02-DOCS/wiki/harness/decisions.md',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `falta fallback trackeado: ${rel}`);
  }
});

test('data/uploads ignora artefactos nuevos sin dejar de trackear fixtures', () => {
  const probe = 'data/uploads/clean-checkout-probe.png';
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', probe], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(ignored.status, 0, 'data/uploads/probe.png debería estar ignorado');

  const tracked = execFileSync('git', ['ls-files', '--', 'data/uploads'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  assert.ok(tracked.length > 0, 'los fixtures de data/uploads deben seguir trackeados');
});
