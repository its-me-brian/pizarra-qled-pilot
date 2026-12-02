// Regresión: shell móvil sin apilados y HUD de herramientas en la TV.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const phoneHtml = read('phone.html');
const phoneCss = read('src/phone.css');
const tvHtml = read('index.html');
const tvCss = read('src/style.css');
const tvJs = read('src/tv.js');

test('el móvil usa un shell fijo con una sola región scrolleable', () => {
  assert.ok(!phoneHtml.includes('<style>'), 'phone.html no debe tener estilos embebidos');
  assert.ok(phoneHtml.includes('class="workspace"'), 'falta el contenedor scrolleable');
  assert.match(phoneHtml, /<\/section>\s*<section class="dock"/, 'el dock debe quedar fuera del workspace');
  assert.match(phoneCss, /\.app\s*\{[^}]*height:\s*100dvh[^}]*overflow:\s*hidden[^}]*\}/s);
  const workspace = phoneCss.match(/\.workspace\s*\{([^}]*)\}/s)?.[1] ?? '';
  assert.match(workspace, /overflow-y:\s*auto/);
  assert.match(workspace, /min-height:\s*0/);
  assert.match(phoneCss, /\.dock\s*\{[^}]*position:\s*static[^}]*\}/s);
});

test('la TV muestra un HUD de vidrio con herramientas accionables', () => {
  for (const id of ['tvHud', 'hudTool', 'hudInks', 'hudZoom', 'tvUndo', 'tvRedo', 'tvFit', 'tvTheme', 'tvClear']) {
    assert.ok(tvHtml.includes(`id="${id}"`), `falta ${id} en index.html`);
  }
  assert.match(tvCss, /\.tv-hud\s*\{[^}]*border-radius:\s*var\(--ds-r-pill\)[^}]*\}/s);
  assert.match(tvCss, /#calibrationOverlay\.show\s*\{\s*display:\s*grid/);
  assert.ok(!tvJs.includes('display: none !important'), 'tv.js no debe ocultar el cromo con estilos inyectados');
  for (const name of ['setHudTool', 'setHudInk', 'setHudZoom']) {
    assert.ok(tvJs.includes(`function ${name}`), `falta ${name} en tv.js`);
  }
});
