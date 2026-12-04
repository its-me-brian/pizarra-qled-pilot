// Poses sintéticas de 21 landmarks para el E2E de presencia de mano.
//
// No imitan una cámara real: describen la geometría mínima que `src/hand.js`
// usa para decidir si una mano está presente, si el índice apunta y si la
// pinza es válida. Las tres poses están validadas contra `fingerMetrics` y
// `pinchMetrics`:
//
//   index → índice extendido, resto plegado (pinza NO despejada)
//   pinch → punta del pulgar pegada a la punta del índice, resto plegado
//   open  → los cuatro dedos extendidos y pulgar separado
//
// Coordenadas normalizadas (0..1), muñeca abajo y cámara especulada.

const BASE = [
  // 0 muñeca
  [0.50, 0.80],
  // 1-4 pulgar (por defecto abierto y separado)
  [0.39, 0.78], [0.34, 0.73], [0.30, 0.68], [0.24, 0.64],
  // 5-8 índice (extendido en todas las poses)
  [0.44, 0.62], [0.42, 0.52], [0.41, 0.47], [0.40, 0.42],
  // 9-12 medio (plegado por defecto)
  [0.50, 0.60], [0.51, 0.58], [0.515, 0.57], [0.52, 0.56],
  // 13-16 anular (plegado por defecto)
  [0.56, 0.61], [0.57, 0.59], [0.575, 0.58], [0.58, 0.57],
  // 17-20 meñique (plegado por defecto)
  [0.62, 0.63], [0.63, 0.61], [0.635, 0.60], [0.64, 0.59],
];

const OVERRIDES = {
  index: {},
  pinch: {
    // Punta del pulgar casi sobre la punta del índice.
    4: [0.405, 0.425],
  },
  open: {
    // Pulgar separado y dedos medio/anular/meñique extendidos.
    4: [0.20, 0.66],
    9: [0.50, 0.60], 10: [0.50, 0.48], 11: [0.50, 0.42], 12: [0.50, 0.36],
    13: [0.56, 0.61], 14: [0.58, 0.50], 15: [0.59, 0.45], 16: [0.60, 0.40],
    17: [0.62, 0.63], 18: [0.66, 0.55], 19: [0.68, 0.51], 20: [0.70, 0.48],
  },
};

export const POSE_MODES = Object.keys(OVERRIDES);

export function buildHand(mode = 'index') {
  const overrides = OVERRIDES[mode];
  if (!overrides) throw new Error(`pose desconocida: ${mode}`);
  return BASE.map(([x, y], index) => {
    const [px, py] = overrides[index] ?? [x, y];
    // Copia nueva en cada llamada: el tracker no debe compartir landmarks.
    return { x: px, y: py, z: 0 };
  });
}
