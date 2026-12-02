// Homografía de 4 puntos: convierte coordenadas de la cámara a coordenadas del tablero.
//_source_ y _destination_ son arrays de 4 puntos {x, y} en el mismo orden (TL, TR, BR, BL).

// Único destino canónico, en coordenadas normalizadas [0,1].
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const DESTINATION_CORNERS = [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
];

function solveLinearSystem(matrix, vector) {
  const size = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);

  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row;
    }
    if (Math.abs(a[pivot][column]) < 1e-10) throw new Error('Los puntos de calibración son degenerados');
    [a[column], a[pivot]] = [a[pivot], a[column]];

    const divisor = a[column][column];
    for (let j = column; j <= size; j += 1) a[column][j] /= divisor;

    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = a[row][column];
      if (!factor) continue;
      for (let j = column; j <= size; j += 1) a[row][j] -= factor * a[column][j];
    }
  }
  return a.map(row => row[size]);
}

export function computeHomography(source, destination) {
  if (source.length !== 4 || destination.length !== 4) throw new Error('Se necesitan 4 puntos');
  const rows = [];
  const values = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = source[i];
    const { x: u, y: v } = destination[i];
    rows.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    values.push(u);
    rows.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    values.push(v);
  }
  const h = solveLinearSystem(rows, values);
  return [...h, 1];
}

export function applyHomography(matrix, point) {
  const w = matrix[6] * point.x + matrix[7] * point.y + matrix[8];
  if (Math.abs(w) < 1e-9) return null;
  return {
    x: (matrix[0] * point.x + matrix[1] * point.y + matrix[2]) / w,
    y: (matrix[3] * point.x + matrix[4] * point.y + matrix[5]) / w,
  };
}

export function identityHomography() {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

// Suavizado exponencial con zona muerta y límite de salto entre fotogramas.
export class PointSmoother {
  constructor({ alpha = 0.35, deadZone = 0.004, maxJump = 0.22 } = {}) {
    this.alpha = alpha;
    this.deadZone = deadZone;
    this.maxJump = maxJump;
    this.last = null;
  }

  reset() {
    this.last = null;
  }

  next(point) {
    if (!point) return null;
    if (!this.last) {
      this.last = { x: point.x, y: point.y };
      return this.last;
    }
    const dx = point.x - this.last.x;
    const dy = point.y - this.last.y;
    const distance = Math.hypot(dx, dy);
    if (distance > this.maxJump) {
      this.last = { x: point.x, y: point.y };
      return this.last;
    }
    if (distance < this.deadZone) return this.last;
    this.last = {
      x: this.last.x + dx * this.alpha,
      y: this.last.y + dy * this.alpha,
    };
    return this.last;
  }
}

// Filtro One Euro: suaviza mucho en reposo y poco en movimiento rápido.
// Referencias: https://gery.casiez.net/1euro/ y
// https://github.com/jaantollander/OneEuroFilter
export class OneEuro2D {
  constructor({ minCutoff = 1, beta = 0.007, dCutoff = 1, maxJump = 0.18 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.maxJump = maxJump;
    this.reset();
  }

  reset() {
    this.last = null;
    this.dx = { x: 0, y: 0 };
    this.time = null;
  }

  configure(options = {}) {
    if (Number.isFinite(options.minCutoff)) this.minCutoff = clamp(options.minCutoff, 0.1, 4);
    if (Number.isFinite(options.beta)) this.beta = clamp(options.beta, 0, 0.05);
    if (Number.isFinite(options.dCutoff)) this.dCutoff = clamp(options.dCutoff, 0.1, 4);
    if (Number.isFinite(options.maxJump)) this.maxJump = clamp(options.maxJump, 0.02, 1);
  }

  #axis(value, previous, derivative, dt) {
    const cutoff = this.minCutoff + this.beta * Math.abs(derivative);
    const alpha = 1 / (1 + 1 / (2 * Math.PI * cutoff * Math.max(dt, 1 / 240)));
    return previous + alpha * (value - previous);
  }

  #derivative(value, previous, dt) {
    const alpha = 1 / (1 + 1 / (2 * Math.PI * this.dCutoff * Math.max(dt, 1 / 240)));
    return alpha * ((value - previous) / Math.max(dt, 1 / 240));
  }

  next(point, timestamp = performance.now()) {
    if (!point) return null;
    if (!this.last || this.time === null) {
      this.last = { x: point.x, y: point.y };
      this.dx = { x: 0, y: 0 };
      this.time = timestamp;
      return this.last;
    }
    const dt = clamp((timestamp - this.time) / 1000, 1 / 240, 0.25);
    this.time = timestamp;
    const jump = Math.hypot(point.x - this.last.x, point.y - this.last.y);
    if (jump > this.maxJump) {
      this.last = { x: point.x, y: point.y };
      this.dx = { x: 0, y: 0 };
      return this.last;
    }
    const dx = this.#derivative(point.x, this.last.x, dt);
    const dy = this.#derivative(point.y, this.last.y, dt);
    this.dx = { x: dx, y: dy };
    this.last = {
      x: this.#axis(point.x, this.last.x, dx, dt),
      y: this.#axis(point.y, this.last.y, dy, dt),
    };
    return this.last;
  }
}
