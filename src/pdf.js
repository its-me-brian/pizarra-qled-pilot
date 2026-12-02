// PDF.js se sirve desde el propio PC: sin CDN y sin salir a Internet.
// La build legacy es la que mejor se lleva con navegadores de televisión.
let libraryPromise = null;

async function library() {
  if (!libraryPromise) {
    libraryPromise = import('/vendor/pdfjs/pdf.mjs').then(pdfjs => {
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      return pdfjs;
    }).catch(error => {
      libraryPromise = null;
      throw error;
    });
  }
  return libraryPromise;
}

// El proxy del PDF se llama pdfDoc: llamarlo `document` tapaba el global y
// renderPage tiraba `document.createElement is not a function`.
export function createRenderCanvas(width, height) {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export async function openPdf(file) {
  const pdfjs = await library();
  const data = new Uint8Array(await file.arrayBuffer());
  const pdfDoc = await pdfjs.getDocument({
    data,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
    isEvalSupported: false,
  }).promise;

  return {
    numPages: pdfDoc.numPages,
    async renderPage(pageNumber, scale = 2) {
      const page = await pdfDoc.getPage(pageNumber);
      const viewport = page.getViewport({ scale });
      const canvas = createRenderCanvas(
        Math.max(1, Math.round(viewport.width)),
        Math.max(1, Math.round(viewport.height)),
      );
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      return canvas.toDataURL('image/png');
    },
    close() {
      return pdfDoc.destroy();
    },
  };
}
