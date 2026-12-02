// Fuentes disponibles en el tablero. Las fuentes instaladas en Windows no
// existen en Tizen: las que pongas en /fonts se sirven desde este PC.

let cached = null;

export async function loadFonts() {
  if (cached) return cached;
  const response = await fetch('/api/fonts');
  if (!response.ok) throw new Error('No se pudo consultar /api/fonts');
  const fonts = await response.json();

  const customRules = fonts.filter(font => font.file).map(font => (
    `@font-face{font-family:"${font.name}";src:url("/fonts/${encodeURIComponent(font.file)}");font-display:swap;}`
  ));
  if (customRules.length) {
    const style = document.createElement('style');
    style.id = 'pizarra-font-faces';
    style.textContent = customRules.join('\n');
    document.head.appendChild(style);
  }

  if (document.fonts?.load) {
    await Promise.all(fonts.map(font => document.fonts.load(`48px ${font.primary}`).catch(() => null)));
  }
  cached = fonts;
  return fonts;
}

export function redrawWhenFontsReady(callback) {
  loadFonts().then(callback).catch(error => console.warn('[fuentes]', error));
}
