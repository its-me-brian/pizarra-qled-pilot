# Pizarra QLED — versión local conectada

Una aplicación servida desde el PC. La TV abre la pizarra, el Galaxy A52 abre el control por Wi-Fi y los dos comparten el mismo tablero sobre un lienzo infinito. Incluye tres modos de entrada (táctil, cámara y giroscopio), sincronización en tiempo real, persistencia, exportación PNG 4K, transcripción de escritura a texto, imágenes/PDF y ajuste automático de texto.

## Novedades de esta entrega

| Mejora | Qué cambió |
| --- | --- |
| Gestos menos nerviosos | Pinza con histéresis y 3/5 fotogramas de estabilidad, dedos detectados por ángulo y votación por mayoría de 5 muestras, gesto confirmado tras 3 fotogramas y filtro One Euro en el cursor |
| Ajuste en vivo | Ocho deslizadores en el móvil: cierre de pinza, histéresis, fotogramas, estabilización, ganancia, zona muerta, velocidad y β del filtro; se guardan en el teléfono. Nuevos valores por defecto: recorrido `0,8` y velocidad `1,6` |
| Imágenes y PDF | Subida desde TV o móvil; PDF.js convierte la página elegida a imagen y se coloca en la pizarra |
| Lienzo infinito | Coordenadas de mundo sin límite 0..1, cámara `{x, y, z}` compartida, zoom de `1e-6`× a `1e6`×, paneo, pinza táctil y «Ver todo» |
| Ajuste de texto | El texto se parte en líneas y se reduce de tamaño hasta caber en una caja configurable |
| Vista sincronizada | TV y móvil comparten cámara; el móvil puede desactivar la sincronización y trabajar independiente |
| Sistema visual tipo Figma | Tokens en `src/design/tokens.css`, frames separados en TV y móvil, superficie mate, dock flotante con glassmorphism y paleta pastel de cinco colores |
| Servidor restaurado | `server.js` volvió a quedar completo tras estar truncado a los imports; cubre HTTP/HTTPS, WebSocket, `/health`, `/api/*` y archivos estáticos |

## Actualización 2026-11-29

Esta sección refleja el trabajo terminado y actualiza las cifras de zoom y de suites que aparecen más abajo.

- **Zoom infinito práctico**: rango `1e-6` a `1e6`, anclado bajo el cursor. El grosor del trazo se mide en pantalla (`base / zoom` en mundo), así se puede dibujar un detalle infinitesimal junto a otro trazo normal. El límite es la precisión de coma flotante, no un infinito matemático.
- **TV limpia (`?view=board`)**: sin botones sobre el lienzo. Zoom con rueda, pellizco o teclas `+` / `-` / `0`; los botones del dock quedan para la vista editable y el móvil. Antes, si el canvas estaba oculto, el zoom podía calcular coordenadas con un `rect` de `0`; ahora el motor usa el centro.
- **Paleta canónica**: cinco colores con variante `light` / `dark`. Los trazos cambian de color al cambiar el tema sin mutar el tablero guardado. El tema se sincroniza por WebSocket (`theme:set` → `theme`) y se persiste en `data/board.json`. Círculos pastel visuales; valores canónicos de trazo con más contraste.
- **Selección visible**: halo contrastante + acento, también para trazos de lápiz; **Ampliar/Reducir escala** de polilíneas.
- **Rediseño visual**: TV sin ruido, fondo `#FAF8F5` u OLED `#0D0D0F` con puntos sutiles; móvil oscuro con dock píldora glass `blur(20px)`, `rgba(255,255,255,0.08)` y borde `0.15`; iconos SVG de `1.5px`; cámara con tarjeta de `24px` e indicador verde.
- **Herramientas operativas en los tres modos**: la miniatura del tablero se muestra dentro del panel activo (táctil, cámara o giroscopio); en cámara y aéreo se usa `pan-y` para no robar el gesto. Al entrar en esos modos, «Seleccionar» vuelve a lápiz para que la pinza y el botón aéreo dibujen.
- **Exportación PNG**: botón de descarga en la tarjeta Vista; genera un PNG 3840 × 2160 que encuadra todo el contenido.
- **Verificación**: `npm test` **21/21**, `npm run test:engine` **22/22**, `npm run smoke` **31/31**. Sin build.

## Referencias consultadas

### Gestos y suavizado

- [MediaPipe Hands (documentación legacy, tag v0.10.14)](https://raw.githubusercontent.com/google-ai-edge/mediapipe/v0.10.14/docs/solutions/hands.md): confidencias por defecto 0,5, hand landmarks normalizados y relevo detección→seguimiento.
- [MediaPipe Hand Landmarker para Web](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker/web_js): `runningMode: "VIDEO"`, bucle con `lastVideoTime` y marcas de tiempo monótonas.
- [MediaPipe Gesture Recognizer para Web](https://ai.google.dev/edge/mediapipe/solutions/vision/gesture_recognizer/web_js): categoría `Open_Palm` y umbrales de clasificadores.
- [1€ Filter, página de sus autores](https://gery.casiez.net/1euro/) e [implementación de referencia](https://github.com/jaantollander/OneEuroFilter): `α = 1/(1+1/(2π·cutoff·dt))`, `cutoff = minCutoff + β·|derivada|`.
- [webcam-hand-gesture-ar](https://github.com/DDXPlayz/webcam-hand-gesture-ar): `PINCH_THRESHOLD = 0,05` sobre la distancia pulgar-índice y validación de gesto con varios fotogramas.
- [gesture-drive](https://github.com/Devapriyan-S/gesture-drive): calibración del neutro como mediana de 45 fotogramas y comparación de One Euro contra EMA.
- [MDN: WebSocket](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket): `send()` no aplica backpressure; se usa `bufferedAmount` para descartar cursores viejos.

Valores elegidos en `src/hand.js`: cierre de pinza `ratio 0,45` y distancia absoluta `0,16`, soltura a `1,35×`, 3 fotogramas para cerrar y 5 para soltar, 300 ms de estabilización, dedos confirmados por mayoría de 5 muestras, One Euro `minCutoff 0,6 / β 0,004`, zona muerta `0,006`, límite de velocidad `1,6` pantallas/s y ganancia `0,8`. Todos son ajustables desde el móvil. Los ajustes guardados antes de este cambio se migran: si el teléfono tenía ganancia `1` y velocidad `2,2` sin personalizar, pasa a los valores nuevos; si los había modificado, se conservan.

### Lienzo infinito, PDF y texto

- [tldraw Editor.ts](https://raw.githubusercontent.com/tldraw/tldraw/main/packages/editor/src/lib/editor/Editor.ts) y [constants.ts](https://raw.githubusercontent.com/tldraw/tldraw/main/packages/editor/src/lib/constants.ts): fórmulas `screenToPage`/`pageToScreen` y pasos de zoom discretos.
- [Excalidraw viewport.ts](https://raw.githubusercontent.com/excalidraw/excalidraw/master/packages/excalidraw/viewport.ts) y [constants.ts](https://raw.githubusercontent.com/excalidraw/excalidraw/master/packages/common/src/constants.ts): zoom alrededor del cursor, `zoomToFitBounds` y límites `0,1–30`.
- [PDF.js hello world](https://raw.githubusercontent.com/mozilla/pdf.js/master/examples/learning/helloworld.html) y [empaquetado con worker](https://raw.githubusercontent.com/mozilla/pdf.js/master/examples/webpack/README.md): `getDocument`, `getViewport`, `devicePixelRatio` y `GlobalWorkerOptions.workerSrc`.
- [Vite: importación de recursos y workers](https://vite.dev/guide/features): patrón para servir el worker sin CDN.
- [MDN: measureText](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/measureText) y [MDN: devicePixelRatio](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio): base del ajuste de texto y del lienzo HiDPI.
- [SVG textLength / lengthAdjust](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Attribute/textLength): alternativa declarativa al ajuste por canvas.

## Arquitectura

```
PC Windows (192.168.1.231)
├── HTTP  5173  → /, /phone, /ws, /src, /vendor, /uploads, /api/*
└── HTTPS 5443  → /phone (contexto seguro: cámara y sensores)

TV Q64D ── WebSocket ──┐
                       ├── items + cámara → data/board.json
A52 ── WebSocket ──────┘
```

Los objetos del tablero son `stroke`, `text` e `image`. Se guardan en coordenadas de mundo; la cámara `{x, y, z}` decide qué parte se ve. Con cámara 1:1 el mundo `[0..1]` ocupa el lienzo, así que los tableros de versiones anteriores se ven igual. Los archivos subidos van a `data/uploads/` y el tablero solo guarda su URL.

## Instalación en Windows

Ya está instalado. Para repetirlo:

```powershell
cd PizarraQLED
npm install
npm run cert
npm start
```

- `npm install` copia WASM de MediaPipe, el modelo de manos, el modelo de OCR y PDF.js a `vendor/`.
- `npm run cert` genera el certificado local con la IP Wi-Fi detectada. Si cambia la IP, volvé a ejecutarlo.
- `npm run prepare:pdf` vuelve a copiar PDF.js si hace falta.

La terminal debe mostrar:

```
[pizarra] TV / HTTP:     http://localhost:5173/
[pizarra] Móvil / HTTPS: https://localhost:5443/phone
[pizarra] IPs local:     192.168.1.231, ... (usá la del Wi-Fi)
```

## Conexión desde los dispositivos

1. Autorizá Node.js en el firewall de Windows para **redes privadas** si aparece el aviso.
2. TV: `http://192.168.1.231:5173/`
3. Móvil: `https://192.168.1.231:5443/phone` → aceptá el aviso del certificado (*Avanzado → Continuar*). Sin ese paso, cámara y sensores siguen bloqueados.
4. Para ajustar el área visible: `?view=board` y, si el TV recorta bordes, `?view=board&margin=32`.

## Controles de la TV

- **Lápiz / Borrador / Mover**. El borrador pinta blanco; no es transparencia.
- **− / + / 1:1 / Contenido / ▦**: alejar, acercar, volver al mundo `[0..1]`, encuadrar todos los objetos y mostrar/ocultar cuadrícula.
- Rueda del ratón: zoom alrededor del cursor. Con dos dedos: pinza y desplazamiento.
- **⬆ Subir**: imagen o PDF desde el PC; se coloca en el centro de la vista.
- Atajos: `P` lápiz, `E` borrador, `M` mover, `G` cuadrícula, `+`/`-` zoom, `0` 1:1, `F` modo ajustado, `Ctrl+Z` / `Ctrl+Y`. Con **Mover** activo, las flechas del mando desplazan la vista; si no, mueven el foco.
- **PNG** exporta toda la pizarra a 3840 × 2160.

## Controles del móvil

### Táctil y vista

Dibujás sobre la miniatura y el trazo aparece en la TV. Pinza con dos dedos para zoom y desplazamiento. La tarjeta **Vista infinita** tiene `−`, `+`, `1:1`, **Ver todo**, descarga PNG y una casilla para sincronizar la vista con la TV. Con la herramienta ↖ activa, tocás un trazo/imagen/texto para seleccionarlo y arrastrás imágenes y textos para moverlos.

### Cámara (gestos de manos)

1. **Cámara → Activar cámara** y aceptar el permiso.
2. **Capturar esquina** cuatro veces con el índice en cada esquina del área de dibujo. La homografía corrige la perspectiva de la cámara colocada debajo del televisor.
3. El recuadro muestra el valor de pinza, el umbral de cierre, los dedos extendidos y el gesto confirmado. Debajo del panel aparece una miniatura del tablero: podés ver el trazo mientras lo dibujás con la mano, sin salir del modo cámara. Al entrar, la herramienta vuelve a lápiz automáticamente.

| Gesto | Acción |
| --- | --- |
| Índice extendido | Mueve el cursor |
| Pinza sostenida | Empieza y mantiene el trazo |
| Mano abierta | Suelta el trazo |
| Dos dedos | Cambia a lápiz |
| Tres dedos | Cambia a borrador |

**Ajuste fino de gestos**: si dibuja sin querer, subí «cierre de pinza» o «fotogramas de seguridad»; si no reconoce la pinza, bajalos. El cursor ya arranca con **Recorrido 0,8** y **Velocidad 1,6** para que no se pase. Si notás que no llega a los bordes, subí el recorrido hacia `1`; si el movimiento sigue exagerado, bajá la velocidad. Más β da menos retardo, pero más temblor. Los valores se guardan en el teléfono.

### Puntero aéreo (giroscopio)

**Activar sensores → Centrar cursor → Mantén pulsado para dibujar**. `gamma` mueve en X y `beta` en Y, con zona neutra y sensibilidad ajustable. Mientras mantenés pulsado, el movimiento del teléfono añade puntos al trazo. El panel también incluye la miniatura del tablero. Si no llegan eventos, el recuadro lo indica y sugiere usar HTTPS.

La cámara y los sensores entregan puntos de pantalla; el tablero usa coordenadas del mundo. La app convierte cada punto con la cámara actual, así que el cursor y el trazo caen en el mismo sitio aunque hayas ampliado o desplazado la vista.

### Imágenes y PDF

En **Imágenes y PDF**: elegí un archivo. Las imágenes se suben y se colocan en el centro de la vista. Con un PDF aparecen controles de página: elegí la página y pulsá **Insertar página**. PDF.js renderiza localmente en el PC; el archivo no sale a Internet.

### Escritura → texto

Dibujá una palabra, pulsá **Reconocer escritura**, corregí el resultado, elegí fuente, tamaño, **ancho máximo** y **alto máximo**, y pulsá **Insertar en la pizarra**. El texto se parte en líneas y se reduce hasta caber en la caja. Funciona con letra de imprenta; la cursiva suele fallar. Si querés Times New Roman en Tizen, copiá una fuente con licencia a `fonts/`.

## Verificación realizada

- `npm run smoke`: **31 comprobaciones OK**. Cubre HTTP, HTTPS/WSS, recursos, subida y descarga de imágenes, trazos en vivo, coordenadas fuera de `0..1`, imágenes compartidas, cámara sincronizada, persistencia, deshacer/rehacer, texto con caja de ajuste y fuentes.
- `npm run test:engine`: **22 comprobaciones OK** (22/22 el 2026-11-29). Cubre centro de cámara, zoom alrededor del cursor, paneo, encuadre de contenido, borrador blanco y ajuste de texto por líneas y tamaño.
- `npm test`: **21 pruebas OK** (21/21 el 2026-11-29). Cubre dedos extendidos con geometría anatómica, votación por mayoría, pinza con histéresis, límite de velocidad, traslación de trazos, creación del canvas de PDF y cancelación del trazo aéreo.
- Chrome headless cargó TV y móvil sin errores de consola; el badge muestra «Conectado al PC» y el zoom arranca en 100 %.
- OCR local verificado con `HOLA MUNDO` (96 % de confianza) en la entrega anterior.

Las tres suites se volvieron a ejecutar el 2026-11-29 tras la corrección de las herramientas: **21/21**, **22/22** y **31/31 OK**. Durante las últimas pasadas se corrigieron causas raíz: el umbral imposible de dedos extendidos y la guardia de ambigüedad que bloqueaba la pinza en `hand.js`, el `pointercancel` del botón aéreo por falta de `touch-action:none`, el último estado de cámara descartado por el throttle, el arrastre de trazos que no hacía nada, el `document` local que tapaba el global en `pdf.js`, el mini-lienzo ausente en cámara/aéreo y la exportación PNG sin cablear. `GET /health` responde 200 por HTTP y HTTPS con el servidor en `5173` y `5443`.

La cámara y los sensores del A52 requieren prueba física; no se pueden simular en el PC.

## Límites conocidos

- «Infinito» significa coordenadas sin tope práctico y zoom continuo de `1e-6×` a `1e6×`. Más allá, la precisión de coma flotante y el tamaño del lienzo degradan el dibujo.
- Las páginas PDF se insertan como imagen: no conservan texto seleccionable ni capa de búsqueda.
- El borrador tapa lo que estaba dibujado antes que él; para quitar un texto o imagen recién insertados usá **Deshacer**.
- El navegador Tizen del Q64D debe probarse físicamente.
- Cámara y sensores solo funcionan en el móvil; la TV recibe coordenadas, no vídeo.
- El certificado es auto firmado: hay que aceptar el aviso una vez por dispositivo.
- Si el PC se apaga, se pierde la sincronización; el estado vuelve al reconectar.

## Prueba de aceptación

- [ ] La TV abre `http://192.168.1.231:5173/?view=board` y no se corta ningún borde.
- [ ] El móvil abre `https://192.168.1.231:5443/phone` sin franja amarilla.
- [ ] Dibujar en el móvil dibuja en la TV en tiempo real.
- [ ] El zoom con rueda, pinza o botones acerca sin perder el punto bajo el cursor.
- [ ] Subir una imagen y un PDF los coloca en la pizarra y se pueden ampliar.
- [ ] Chrome pide permiso de cámara; el cursor sigue al índice sin saltos bruscos.
- [ ] El recuadro de gestos muestra valores estables y la pinza no dibuja por accidente.
- [ ] Una palabra escrita se reconoce, se edita y se inserta con ajuste automático.
