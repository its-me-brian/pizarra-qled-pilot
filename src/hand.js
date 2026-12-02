// Interpretación de gestos con MediaPipe Hands.
// Referencias verificadas en GitHub (patrones copiados, no dependencias):
// - histéresis y normalización por tamaño de mano:
//   https://github.com/jackdavisonpowell-eng/handmouse
//   https://github.com/saumildoshi2004-prog/Hand-Blast-Al-Camera-Block-Puzzle
// - desambiguación, estabilización y zonas muertas:
//   https://github.com/safaeren777-collab/airmouse
//   https://github.com/Devapriyan-S/gesture-drive
// - eventos PINCH_START/MOVE/END y banco de filtros por mano:
//   https://github.com/DDXPlayz/webcam-hand-gesture-ar
// El cursor se ancla siempre a la punta del índice filtrada: usar el punto medio
// de la pinza produce un salto al cerrar la mano.

import { applyHomography, computeHomography, DESTINATION_CORNERS, identityHomography, OneEuro2D } from './homography.js';

export const DEFAULT_TUNING = {
  pinchRatio: 0.45,       // distancia pulgar-índice / tamaño de palma para CERRAR
  pinchAbsolute: 0.16,    // tope absoluto en coordenadas normalizadas de imagen
  hysteresis: 1.35,       // para SOLTAR hay que abrir más que para cerrar
  startFrames: 3,
  releaseFrames: 5,
  openFrames: 4,
  stabilizeMs: 300,       // no aceptar pinza hasta que la mano lleve este tiempo
  ambiguity: 1.25,        // si otro dedo está casi tan cerca como el índice, no es pinza
  skipAfterStart: 2,      // no dibujar los primeros fotogramas tras cerrar
  minCutoff: 0.6,         // One Euro: bajo = menos temblor en reposo
  beta: 0.004,            // alto = menos retardo, pero más temblor
  maxJump: 0.12,          // salto brusco del detector: se descarta
  deadZone: 0.006,        // movimientos menores se ignoran (normalizado)
  speedLimit: 1.6,        // máximo de pantallas/segundo: evita el "se pasa"
  gain: 0.8,              // <1 reduce el recorrido del cursor
};

// Una mano real tiene el dedo más corto que la palma. El umbral anterior
// (1.15 × palma) descartaba todos los dedos y la app creía que había puño.
const FINGER_REACH_MIN = 0.65;
// El segundo dedo debe estar claramente lejos del pulgar. Compararlo con la
// palma (0.5625) bloqueaba la pinza real: el dedo medio queda a ~0.2 de palma.
const SECOND_FINGER_MIN_GAP = 0.06;

const FINGERS = [
  { name: 'índice', mcp: 5, pip: 6, tip: 8 },
  { name: 'medio', mcp: 9, pip: 10, tip: 12 },
  { name: 'anular', mcp: 13, pip: 14, tip: 16 },
  { name: 'meñique', mcp: 17, pip: 18, tip: 20 },
];

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

// La cámara frontal se muestra especulada: reflejamos X para que dedo y cursor
// vayan juntos. MediaPipe invierte handedness cuando se especula la imagen.
const mirror = point => ({ x: 1 - point.x, y: point.y });

export function handSpan(landmarks) {
  return Math.max(distance(landmarks[0], landmarks[9]), 0.02);
}

// Un dedo está extendido si llega lejos del nudillo Y las dos falanges apuntan
// en la misma dirección. Contar solo "punta lejos del nudillo" daba falsos
// positivos con el puño cerrado.
export function fingerMetrics(landmarks) {
  const span = handSpan(landmarks);
  const fingers = FINGERS.map(finger => {
    const mcp = landmarks[finger.mcp];
    const pip = landmarks[finger.pip];
    const tip = landmarks[finger.tip];
    const reach = distance(tip, mcp) / span;
    const a = { x: pip.x - mcp.x, y: pip.y - mcp.y };
    const b = { x: tip.x - pip.x, y: tip.y - pip.y };
    const norm = Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
    const straight = norm > 1e-8 ? (a.x * b.x + a.y * b.y) / norm > 0.1 : false;
    return { name: finger.name, reach, extended: reach > FINGER_REACH_MIN && straight };
  });
  return { span, fingers, extended: fingers.filter(f => f.extended).length };
}

// Votación por mayoría sobre varias muestras: un dedo que parpadea un solo
// fotograma no cambia el gesto. Es el mismo patrón de estabilización que
// gesture-drive y webcam-hand-gesture-ar aplican antes de confirmar un gesto.
export class FingerVote {
  constructor(windowSize = 5) {
    this.windowSize = Math.max(1, Math.floor(windowSize));
    this.samples = [];
  }

  reset() {
    this.samples = [];
  }

  next(metrics) {
    if (!metrics) return null;
    this.samples.push(metrics.fingers.map(finger => !!finger.extended));
    if (this.samples.length > this.windowSize) this.samples.shift();
    const votes = this.samples;
    const fingers = metrics.fingers.map((finger, index) => ({
      ...finger,
      extended: votes.filter(sample => sample[index]).length > votes.length / 2,
    }));
    return { ...metrics, fingers, extended: fingers.filter(finger => finger.extended).length };
  }
}

// Pinza normalizada por el tamaño de la mano + guard de ambigüedad.
export function pinchMetrics(landmarks) {
  const span = handSpan(landmarks);
  const thumb = landmarks[4];
  const others = [8, 12, 16, 20]
    .map(index => distance(thumb, landmarks[index]))
    .sort((a, b) => a - b);
  const closest = others[0] || 0;
  const second = others[1] || 0;
  return {
    span,
    distance: closest,
    ratio: closest / span,
    secondDistance: second,
    secondRatio: second / span,
    indexIsClosest: distance(thumb, landmarks[8]) <= closest + 1e-6,
  };
}

// El dedo medio debe estar lejos del pulgar en términos absolutos y respecto
// de la pinza. Con la palma sola, una pinza válida parecía ambigua y no cerraba.
export function secondFingerIsClear(pinch, tuning = DEFAULT_TUNING) {
  const second = Number(pinch?.secondDistance);
  const closest = Number(pinch?.distance);
  if (!Number.isFinite(second) || !Number.isFinite(closest)) {
    return Number(pinch?.secondRatio) > tuning.pinchRatio * tuning.ambiguity;
  }
  return second > Math.max(closest * tuning.ambiguity, SECOND_FINGER_MIN_GAP);
}

// Disparador de Schmitt: dos umbrales, N fotogramas para cerrar y M para soltar.
export class PinchDetector {
  constructor(tuning = DEFAULT_TUNING) {
    this.configure(tuning);
    this.reset();
  }

  configure(tuning = {}) {
    for (const key of ['pinchRatio', 'pinchAbsolute', 'hysteresis', 'startFrames', 'releaseFrames', 'ambiguity']) {
      if (Number.isFinite(tuning[key])) this[key] = tuning[key];
    }
  }

  reset() {
    this.pinching = false;
    this.closeFrames = 0;
    this.farFrames = 0;
    this.frames = 0;
    this.justStarted = false;
    this.justEnded = false;
  }

  update({ ratio, distance, secondClear, secondRatio, indexIsClosest, stabilized }) {
    const clear = typeof secondClear === 'boolean'
      ? secondClear
      : secondRatio > this.pinchRatio * this.ambiguity;
    const close = ratio < this.pinchRatio
      && distance < this.pinchAbsolute
      && indexIsClosest
      && clear
      && stabilized;
    const far = ratio > this.pinchRatio * this.hysteresis
      || distance > this.pinchAbsolute * this.hysteresis;
    this.closeFrames = close ? this.closeFrames + 1 : 0;
    this.farFrames = far ? this.farFrames + 1 : 0;
    this.justStarted = false;
    this.justEnded = false;
    if (!this.pinching && this.closeFrames >= this.startFrames) {
      this.pinching = true;
      this.frames = 0;
      this.justStarted = true;
    } else if (this.pinching) {
      this.frames += 1;
      if (this.farFrames >= this.releaseFrames) {
        this.pinching = false;
        this.justEnded = true;
      }
    }
    return {
      pinching: this.pinching,
      frames: this.frames,
      justStarted: this.justStarted,
      justEnded: this.justEnded,
      close,
      far,
    };
  }
}

// Zona muerta + límite de velocidad aplicados DESPUÉS del One Euro.
// Así un salto del modelo no se convierte en un trazo diagonal largo.
export class MotionGuard {
  constructor(tuning = DEFAULT_TUNING) {
    this.configure(tuning);
    this.reset();
  }

  configure(tuning = {}) {
    if (Number.isFinite(tuning.deadZone)) this.deadZone = clamp(tuning.deadZone, 0, 0.1);
    if (Number.isFinite(tuning.speedLimit)) this.speedLimit = clamp(tuning.speedLimit, 0.2, 12);
  }

  reset() {
    this.last = null;
  }

  next(point, dt, timestamp) {
    if (!point) return null;
    if (!this.last) {
      this.last = { x: point.x, y: point.y, t: timestamp };
      return this.last;
    }
    const dx = point.x - this.last.x;
    const dy = point.y - this.last.y;
    const length = Math.hypot(dx, dy);
    if (length < this.deadZone) return this.last;
    const seconds = clamp(dt, 1 / 240, 0.25);
    const maxStep = this.speedLimit * seconds;
    const ratio = length > maxStep ? maxStep / length : 1;
    this.last = {
      x: clamp(this.last.x + dx * ratio, 0, 1),
      y: clamp(this.last.y + dy * ratio, 0, 1),
      t: timestamp,
    };
    return this.last;
  }
}

export function mapWithGain(point, gain = 1) {
  const g = Number.isFinite(gain) ? clamp(gain, 0.4, 2) : 1;
  return {
    x: clamp(0.5 + (point.x - 0.5) * g, 0, 1),
    y: clamp(0.5 + (point.y - 0.5) * g, 0, 1),
  };
}

export class HandTracker {
  constructor({ video, onUpdate, onStatus, tuning } = {}) {
    this.video = video;
    this.onUpdate = onUpdate;
    this.onStatus = onStatus;
    this.tuning = { ...DEFAULT_TUNING, ...(tuning || {}) };
    this.landmarker = null;
    this.stream = null;
    this.running = false;
    this.frameId = null;
    this.lastTime = 0;
    this.smoother = new OneEuro2D(this.tuning);
    this.guard = new MotionGuard(this.tuning);
    this.fingerVotes = new FingerVote(5);
    this.pinchDetector = new PinchDetector(this.tuning);
    this.homography = identityHomography();
    this.calibration = [null, null, null, null];
    this.rawHistory = [];
    this.missingFrames = 0;
    this.emptyFrames = 0;
    this.presentFrames = 0;
    this.firstSeenAt = null;
    this.handAge = 0;
    this.openFrames = 0;
    this.candidateGesture = 'índice';
    this.gestureFrames = 0;
    this.gesture = 'índice';
    this.lastRaw = null;
    this.lastPoint = null;
    this.debug = { pinchScore: 1, secondRatio: 9, extended: 0, handAge: 0 };
    this.detectError = null;
    this.detectFailures = 0;
    this.cpuFallback = false;
  }

  configure(tuning = {}) {
    this.tuning = { ...this.tuning, ...tuning };
    this.smoother.configure(this.tuning);
    this.guard.configure(this.tuning);
    this.pinchDetector.configure(this.tuning);
  }

  getTuning() {
    return { ...this.tuning };
  }

  async init() {
    if (this.landmarker) return;
    this.onStatus?.('Cargando modelo de manos…');
    const { FilesetResolver, HandLandmarker } = await import('/vendor/mediapipe/vision_bundle.mjs');
    const vision = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const baseOptions = {
      modelAssetPath: '/vendor/mediapipe/hand_landmarker.task',
      delegate: 'GPU',
    };
    const options = {
      baseOptions,
      runningMode: 'VIDEO',
      numHands: 1,
      // Los valores por defecto de MediaPipe (0.5) detectan manos más lejos
      // que 0.55; en un móvil a 60-80 cm el gesto no llegaba a arrancar.
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };
    this.vision = vision;
    this.landmarkerClass = HandLandmarker;
    this.landmarkerOptions = options;
    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, options);
    } catch (error) {
      console.warn('[manos] GPU no disponible, se usa CPU:', error.message);
      this.cpuFallback = true;
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { ...baseOptions, delegate: 'CPU' },
      });
    }
    this.onStatus?.('Modelo de manos listo');
  }

  // En algunos Android el delegate GPU crea el modelo pero falla al inferir.
  // Sin este cambio la interfaz decía "cámara activa" y nunca veía la mano.
  async fallbackToCpu() {
    if (this.cpuFallback || !this.landmarkerOptions) return;
    this.cpuFallback = true;
    this.onStatus?.('Inferencia GPU fallida; cambiando a CPU…');
    try {
      this.landmarker?.close?.();
      const options = this.landmarkerOptions;
      this.landmarker = await this.landmarkerClass.createFromOptions(this.vision, {
        ...options,
        baseOptions: { ...options.baseOptions, delegate: 'CPU' },
      });
      this.detectError = null;
      this.onStatus?.('Modelo de manos en CPU listo');
    } catch (error) {
      this.detectError = error.message;
      this.onStatus?.(`No se pudo usar CPU: ${error.message}`);
    }
  }

  async start() {
    await this.init();
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador no expone la cámara');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.frameId = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.smoother.reset();
    this.guard.reset();
    this.resetGestureState();
    this.detectError = null;
    this.detectFailures = 0;
    this.emptyFrames = 0;
    this.onUpdate?.(null);
  }

  resetGestureState() {
    this.pinchDetector.reset();
    this.fingerVotes.reset();
    this.openFrames = 0;
    this.gestureFrames = 0;
    this.presentFrames = 0;
    this.firstSeenAt = null;
    this.handAge = 0;
  }

  loop = () => {
    if (!this.running) return;
    this.frameId = requestAnimationFrame(this.loop);
    const now = performance.now();
    // Evita inferir 60 veces sobre el mismo fotograma de vídeo.
    if (this.video.readyState < 2 || (this.video.currentTime === this.lastVideoTime) || now - this.lastTime < 24) return;
    this.lastVideoTime = this.video.currentTime;
    this.lastTime = now;

    let result;
    try {
      result = this.landmarker.detectForVideo(this.video, now);
      this.detectFailures = 0;
      this.detectError = null;
    } catch (error) {
      this.detectFailures += 1;
      this.detectError = error.message;
      console.warn('[manos] Fallo al detectar:', error.message);
      if (this.detectFailures >= 2) this.fallbackToCpu();
      this.onUpdate?.(null);
      return;
    }

    const landmarks = result?.landmarks?.[0];
    if (!landmarks || landmarks.length < 21) {
      this.missingFrames += 1;
      this.emptyFrames += 1;
      this.presentFrames = 0;
      this.firstSeenAt = null;
      // Algunos Android con delegate GPU devuelven listas vacías sin lanzar
      // error. Tras ~2 s sin una sola detección pasamos a CPU.
      if (this.emptyFrames === 60 && !this.cpuFallback) this.fallbackToCpu();
      if (this.missingFrames > 4) {
        this.resetGestureState();
        this.smoother.reset();
        this.guard.reset();
        this.onUpdate?.(null);
      }
      return;
    }

    this.emptyFrames = 0;
    this.missingFrames = 0;
    this.presentFrames += 1;
    if (this.firstSeenAt === null) this.firstSeenAt = now;
    this.handAge = now - this.firstSeenAt;

    const raw = mirror(landmarks[8]);
    this.lastRaw = raw;
    this.rawHistory.push({ x: raw.x, y: raw.y, t: now });
    if (this.rawHistory.length > 24) this.rawHistory.shift();

    const pinch = pinchMetrics(landmarks);
    const secondClear = secondFingerIsClear(pinch, this.tuning);
    const fingers = this.fingerVotes.next(fingerMetrics(landmarks));
    const handPresent = this.presentFrames >= 2;
    const stabilized = this.presentFrames >= 3 && this.handAge >= this.tuning.stabilizeMs;
    const state = this.pinchDetector.update({
      ...pinch,
      secondClear,
      stabilized,
    });

    this.openFrames = fingers.extended >= 4 ? this.openFrames + 1 : 0;
    const openHand = this.openFrames >= this.tuning.openFrames;
    if (openHand) {
      this.pinchDetector.pinching = false;
      this.pinchDetector.frames = 0;
    }

    const indexOut = fingers.fingers[0].extended;
    const canPoint = indexOut || this.pinchDetector.pinching;
    let candidate = 'índice';
    if (openHand) candidate = 'mano abierta';
    else if (this.pinchDetector.pinching) candidate = 'pinza';
    else if (fingers.extended === 3) candidate = 'tres dedos';
    else if (fingers.extended === 2) candidate = 'dos dedos';
    else if (!indexOut) candidate = 'puño';
    this.gestureFrames = candidate === this.candidateGesture ? this.gestureFrames + 1 : 0;
    this.candidateGesture = candidate;
    if (this.gestureFrames >= 3) this.gesture = candidate;

    const mapped = this.mapPoint(raw);
    const smooth = this.smoother.next(mapped, now);
    const guarded = this.guard.next(smooth, (now - (this.lastEmitAt ?? now)) / 1000, now);
    this.lastEmitAt = now;
    if (guarded) this.lastPoint = { x: guarded.x, y: guarded.y };

    const pinching = this.pinchDetector.pinching && !openHand;
    this.debug = {
      pinchScore: pinch.ratio,
      secondRatio: pinch.secondRatio,
      secondClear,
      closeFrames: state.closeFrames,
      stabilized,
      extended: fingers.extended,
      handAge: Math.round(this.handAge),
      span: pinch.span,
      detectError: this.detectError,
      cpuFallback: this.cpuFallback,
    };
    this.onUpdate?.({
      point: guarded ? { x: guarded.x, y: guarded.y } : null,
      raw,
      gesture: this.gesture,
      extended: fingers.extended,
      handPresent,
      stabilized,
      presentFrames: this.presentFrames,
      pinching,
      drawing: pinching && this.pinchDetector.frames >= this.tuning.skipAfterStart,
      visible: handPresent && canPoint,
      canChangeTool: !pinching,
      pinchScore: pinch.ratio,
      secondRatio: pinch.secondRatio,
      secondClear,
      thresholds: {
        close: this.tuning.pinchRatio,
        release: this.tuning.pinchRatio * this.tuning.hysteresis,
      },
      debug: this.debug,
      tuning: this.tuning,
    });
  };

  mapPoint(raw) {
    const mapped = applyHomography(this.homography, raw);
    if (!mapped) return mapWithGain(raw, this.tuning.gain);
    // Fuera de la zona calibrada se vuelve al mapeo directo: no saltos raros.
    if (mapped.x < -0.1 || mapped.x > 1.1 || mapped.y < -0.1 || mapped.y > 1.1) {
      return mapWithGain(raw, this.tuning.gain);
    }
    return mapWithGain(mapped, this.tuning.gain);
  }

  captureCorner(index) {
    const recent = this.rawHistory.filter(sample => performance.now() - sample.t < 1000);
    const samples = recent.length >= 3 ? recent : this.rawHistory;
    if (!samples.length) throw new Error('No se ve el dedo índice todavía');
    // Mediana: un único frame malo no arruina la calibración.
    this.calibration[index] = {
      x: median(samples.map(sample => sample.x)),
      y: median(samples.map(sample => sample.y)),
    };
    if (this.calibration.every(Boolean)) {
      this.homography = computeHomography(this.calibration, DESTINATION_CORNERS);
    }
    return this.calibration[index];
  }

  getCalibration() {
    return this.calibration;
  }

  setCalibration(points, homography) {
    this.calibration = points;
    this.homography = homography;
  }

  resetCalibration() {
    this.calibration = [null, null, null, null];
    this.homography = identityHomography();
  }
}
