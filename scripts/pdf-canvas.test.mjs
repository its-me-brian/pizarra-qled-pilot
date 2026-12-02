// Regresión: pdf.js crea el canvas de renderizado con el document global,
// no con una variable local que haga sombra y rompa el módulo en el navegador.
import test from 'node:test';
import assert from 'node:assert/strict';

test('createRenderCanvas usa el document global y aplica las dimensiones', async () => {
  const originalDocument = globalThis.document;
  const created = [];
  globalThis.document = {
    createElement(tagName) {
      const element = {
        width: 0,
        height: 0,
        tagName: String(tagName).toUpperCase(),
        getContext: () => ({}),
      };
      created.push(element);
      return element;
    },
  };

  try {
    const { createRenderCanvas } = await import(new URL('../src/pdf.js', import.meta.url).href + '?t=' + Date.now());
    const canvas = createRenderCanvas(800, 600);
    assert.equal(canvas.tagName, 'CANVAS');
    assert.equal(canvas.width, 800);
    assert.equal(canvas.height, 600);
    assert.ok(created.includes(canvas));
  } finally {
    globalThis.document = originalDocument;
  }
});
