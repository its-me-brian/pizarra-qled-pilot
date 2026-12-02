import './style.css';

const canvas = document.querySelector('#board');
const ctx = canvas.getContext('2d', { alpha: false });
const hint = document.querySelector('#emptyHint');
const statusEl = document.querySelector('#status');
const resolutionEl = document.querySelector('#resolution');

const STORAGE_KEY = 'pizarra-qled-v1';
let strokes = [];
let redoStack = [];
let activeStroke = null;
let tool = 'pen';
let color = '#172033';
let brushSize = 5;
let saveTimer = null;
let statusTimer = null;

function setStatus(message, temporary = false) {
  statusEl.textContent = message;
  if (statusTimer) clearTimeout(statusTimer);
  if (temporary) statusTimer = setTimeout(() => statusEl.textContent = 'Guardado local automático', 2200);
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const old = document.createElement('canvas');
  old.width = canvas.width;
  old.height = canvas.height;
  if (old.width && old.height) old.getContext('2d').drawImage(canvas, 0, 0);
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  redraw();
  resolutionEl.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)} px`;
}

function pointFromEvent(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function drawStroke(context, stroke) {
  if (!stroke.points.length) return;
  context.save();
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.lineWidth = stroke.size;
  context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
  context.strokeStyle = stroke.color;
  context.fillStyle = stroke.color;
  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    context.beginPath();
    context.arc(p.x, p.y, stroke.size / 2, 0, Math.PI * 2);
    context.fill();
  } else {
    context.beginPath();
    context.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length; i++) {
      const prev = stroke.points[i - 1];
      const current = stroke.points[i];
      const midX = (prev.x + current.x) / 2;
      const midY = (prev.y + current.y) / 2;
      context.quadraticCurveTo(prev.x, prev.y, midX, midY);
    }
    const last = stroke.points[stroke.points.length - 1];
    context.lineTo(last.x, last.y);
    context.stroke();
  }
  context.restore();
}

function redraw() {
  const rect = canvas.getBoundingClientRect();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
  const scaleX = canvas.width / Math.max(rect.width, 1);
  const scaleY = canvas.height / Math.max(rect.height, 1);
  ctx.save();
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  for (const stroke of strokes) drawStroke(ctx, stroke);
  if (activeStroke) drawStroke(ctx, activeStroke);
  ctx.restore();
  hint.classList.toggle('hidden', strokes.length > 0 || !!activeStroke);
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  setStatus('Guardando…');
  saveTimer = setTimeout(saveNow, 350);
}

function saveNow() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, strokes }));
    setStatus('Guardado en este dispositivo', true);
  } catch (error) {
    console.error(error);
    setStatus('No se pudo guardar: almacenamiento lleno', true);
  }
}

function loadSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data?.version === 1 && Array.isArray(data.strokes)) strokes = data.strokes;
  } catch (error) {
    console.warn('No se pudo recuperar el dibujo guardado', error);
  }
}

function setTool(nextTool) {
  tool = nextTool;
  document.querySelector('#penTool').classList.toggle('active', tool === 'pen');
  document.querySelector('#eraserTool').classList.toggle('active', tool === 'eraser');
  canvas.style.cursor = tool === 'eraser' ? 'cell' : 'crosshair';
}

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== undefined && event.button !== 0) return;
  event.preventDefault();
  canvas.setPointerCapture?.(event.pointerId);
  activeStroke = { tool, color, size: tool === 'eraser' ? Math.max(24, brushSize * 4) : brushSize, points: [pointFromEvent(event)] };
  redraw();
});
canvas.addEventListener('pointermove', (event) => {
  if (!activeStroke) return;
  event.preventDefault();
  activeStroke.points.push(pointFromEvent(event));
  redraw();
});
function finishStroke() {
  if (!activeStroke) return;
  strokes.push(activeStroke);
  activeStroke = null;
  redoStack = [];
  redraw();
  scheduleSave();
}
canvas.addEventListener('pointerup', finishStroke);
canvas.addEventListener('pointercancel', finishStroke);
canvas.addEventListener('lostpointercapture', finishStroke);

document.querySelector('#penTool').addEventListener('click', () => setTool('pen'));
document.querySelector('#eraserTool').addEventListener('click', () => setTool('eraser'));
document.querySelectorAll('.swatch').forEach(button => {
  button.addEventListener('click', () => {
    color = button.dataset.color;
    document.querySelectorAll('.swatch').forEach(s => s.classList.toggle('selected', s === button));
    setTool('pen');
  });
});
document.querySelector('#brushSize').addEventListener('input', event => brushSize = Number(event.target.value));

document.querySelector('#undoBtn').addEventListener('click', () => {
  if (!strokes.length) return;
  redoStack.push(strokes.pop());
  redraw(); scheduleSave();
});
document.querySelector('#redoBtn').addEventListener('click', () => {
  if (!redoStack.length) return;
  strokes.push(redoStack.pop());
  redraw(); scheduleSave();
});
document.querySelector('#clearBtn').addEventListener('click', () => {
  if (!strokes.length) return;
  if (!confirm('¿Quieres borrar todo el contenido de esta pizarra?')) return;
  strokes = []; redoStack = []; activeStroke = null;
  redraw(); scheduleSave();
});
document.querySelector('#saveBtn').addEventListener('click', saveNow);
document.querySelector('#exportBtn').addEventListener('click', () => {
  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = 3840;
  exportCanvas.height = 2160;
  const exportCtx = exportCanvas.getContext('2d');
  exportCtx.fillStyle = '#fff';
  exportCtx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
  exportCtx.save();
  exportCtx.scale(3840 / canvas.getBoundingClientRect().width, 2160 / canvas.getBoundingClientRect().height);
  strokes.forEach(stroke => drawStroke(exportCtx, stroke));
  exportCtx.restore();
  const link = document.createElement('a');
  link.download = `pizarra-${new Date().toISOString().slice(0, 10)}.png`;
  link.href = exportCanvas.toDataURL('image/png');
  link.click();
  setStatus('Imagen PNG exportada', true);
});
document.querySelector('#fullscreenBtn').addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
    else await document.exitFullscreen?.();
  } catch (error) { setStatus('Pantalla completa no disponible', true); }
});

document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key.toLowerCase() === 'z') { event.preventDefault(); document.querySelector('#undoBtn').click(); }
  else if ((event.ctrlKey && event.key.toLowerCase() === 'y') || (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'z')) { event.preventDefault(); document.querySelector('#redoBtn').click(); }
  else if (event.key.toLowerCase() === 'p') setTool('pen');
  else if (event.key.toLowerCase() === 'e') setTool('eraser');
  else if (event.key === 'Escape' && document.fullscreenElement) document.exitFullscreen?.();
});

loadSaved();
window.addEventListener('resize', resizeCanvas);
if ('ResizeObserver' in window) new ResizeObserver(resizeCanvas).observe(canvas);
requestAnimationFrame(resizeCanvas);
setStatus('Pizarra lista');
