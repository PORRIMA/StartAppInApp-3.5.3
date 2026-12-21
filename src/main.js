// ============================================================
// main.js — сборка приложения: холст, цикл отрисовки, связка модулей
// ============================================================
import './style.css';
import { state, onUpdate } from './store.js';
import { ensureFonts } from './fonts.js';
import { drawScene } from './render.js';
import { initInteraction, setCssScale } from './interaction.js';
import { initUI, toast, refreshAll, setZoom, updateStatus, pickImage, focusTextProps, saveProject } from './ui.js';

const stage = document.getElementById('stage');
const canvasWrap = document.getElementById('canvas-wrap');
const canvas = document.getElementById('canvas');
const emptyState = document.getElementById('empty-state');

let fit = 1;
let drawQueued = false;

/** Запланировать перерисовку на ближайший кадр. */
export function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    draw();
  });
}

function draw() {
  const hasPage = !!state.page;
  emptyState.classList.toggle('hidden', hasPage);
  canvas.style.display = hasPage ? 'block' : 'none';
  canvasWrap.style.display = hasPage ? 'block' : 'none';
  if (!hasPage) {
    setZoom(1);
    return;
  }

  const pw = state.page.width;
  const ph = state.page.height;

  // Вписываем страницу в доступную область
  const availW = Math.max(120, stage.clientWidth - 48);
  const availH = Math.max(120, stage.clientHeight - 48);
  fit = Math.min(availW / pw, availH / ph, 2);
  setCssScale(fit);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.round(pw * fit);
  const cssH = Math.round(ph * fit);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const bw = Math.round(cssW * dpr);
  const bh = Math.round(cssH * dpr);
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(fit * dpr, 0, 0, fit * dpr, 0, 0);
  drawScene(ctx, {
    base: state.page.baseCanvas,
    showUI: true,
    cssScale: fit,
    guides: state.guides,
    draft: state.draft,
  });

  setZoom(fit);
}

// ---------------- Инициализация ----------------

initUI(requestDraw);

initInteraction(canvas, {
  requestDraw,
  toast,
  focusTextProps,
  pickImage,
  saveProject,
  statusChanged: updateStatus,
  propsChanged: () => import('./ui.js').then((m) => m.renderProps()),
});

onUpdate(() => requestDraw());

// Перерисовка при изменении размеров окна
const ro = new ResizeObserver(() => requestDraw());
ro.observe(stage);
window.addEventListener('resize', requestDraw);

// Старт
ensureFonts().then(() => {
  refreshAll();
  requestDraw();
});

// Первичная отрисовка (до загрузки шрифтов — чтобы сразу что-то было)
requestDraw();

// Отладочный доступ (используется smoke-тестом и для консоли)
import('./store.js').then((store) => {
  import('./pdfio.js').then((pdfio) => {
    window.__editor = {
      get state() { return store.state; },
      requestDraw,
      exportImage: pdfio.exportImage,
      exportPdf: pdfio.exportPdf,
      serializeProject: pdfio.serializeProject,
      undo: store.undo,
      redo: store.redo,
      commit: store.commit,
    };
  });
});
