// ============================================================
// store.js — состояние документа, история (отмена/возврат), ассеты
// ============================================================

/** Состояние документа. Элементы хранятся снизу вверх (индекс 0 — нижний слой). */
export const state = {
  /** { width, height, pdfBytes: Uint8Array|null, pdfName: string|null } — единицы модели: пункты (pt) */
  page: null,
  elements: [],
  background: { mode: 'none', color1: '#0f172a', color2: '#334155', angle: 135, opacity: 1 },
  selectedId: null,
  tool: 'select',
  /** Черновик при рисовании фигуры (не сохраняется в историю) */
  draft: null,
  /** Направляющие при перетаскивании: {v, h} */
  guides: { v: false, h: false },
};

/**
 * Реестр изображений: assetId -> { dataUrl, img }.
 * Вынесен за пределы истории, чтобы снимки состояния были лёгкими —
 * элементы ссылаются только на assetId.
 */
export const assets = new Map();

let idCounter = 1;
export const nextId = () => `el${idCounter++}`;
export const nextAssetId = () => `a${idCounter++}`;

// ---------------- История ----------------
const MAX_HISTORY = 100;
let past = [];   // снимки для «Отменить»
let future = []; // снимки для «Вернуть»
let current = null;
let commitTimer = 0;

function snapshot() {
  return JSON.stringify({ e: state.elements, b: state.background, s: state.selectedId });
}

function restore(snap) {
  const obj = JSON.parse(snap);
  state.elements = obj.e;
  state.background = obj.b;
  state.selectedId = obj.s && obj.e.some((el) => el.id === obj.s) ? obj.s : null;
  current = snap;
}

/** Зафиксировать текущее состояние в истории (вызывать после завершённых действий). */
export function commit() {
  clearTimeout(commitTimer);
  const snap = snapshot();
  if (snap === current) return;
  if (current !== null) {
    past.push(current);
    if (past.length > MAX_HISTORY) past.shift();
  }
  future = [];
  current = snap;
  notify({ history: true });
}

/** Отложенная фиксация — для непрерывных действий (ввод текста, сдвиг стрелками). */
export function commitSoon(delay = 400) {
  clearTimeout(commitTimer);
  commitTimer = setTimeout(commit, delay);
}

export function canUndo() { return past.length > 0; }
export function canRedo() { return future.length > 0; }

export function undo() {
  clearTimeout(commitTimer);
  if (!past.length) return false;
  future.push(current);
  restore(past.pop());
  notify({ history: true, props: true, layers: true });
  return true;
}

export function redo() {
  clearTimeout(commitTimer);
  if (!future.length) return false;
  past.push(current);
  restore(future.pop());
  notify({ history: true, props: true, layers: true });
  return true;
}

// ---------------- Оповещения ----------------
const listeners = new Set();

/** Подписка на изменения: fn({history, layers, props}) */
export function onUpdate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(opts = {}) {
  for (const fn of [...listeners]) fn(opts);
}

// ---------------- Операции над документом ----------------

/** Полностью заменить документ (новый PDF / новая обложка / загрузка проекта). */
export function resetDocument(page, { background, elements } = {}) {
  state.page = page;
  state.elements = elements ?? [];
  state.background = background ?? { mode: 'none', color1: '#0f172a', color2: '#334155', angle: 135, opacity: 1 };
  state.selectedId = null;
  state.draft = null;
  state.guides = { v: false, h: false };
  past = [];
  future = [];
  current = null;
  commit(); // зафиксировать «чистую» точку
  notify({ history: true, layers: true, props: true });
}

export function select(id) {
  if (state.selectedId === id) return;
  state.selectedId = id;
  notify({ layers: true, props: true });
}

export function setTool(tool) {
  state.tool = tool;
  notify({ tool: true });
}

export function getSelected() {
  return state.elements.find((el) => el.id === state.selectedId) || null;
}

export function addElement(el) {
  state.elements.push(el);
  state.selectedId = el.id;
  notify({ layers: true, props: true });
  return el;
}

export function removeElement(id) {
  const i = state.elements.findIndex((el) => el.id === id);
  if (i < 0) return;
  state.elements.splice(i, 1);
  if (state.selectedId === id) state.selectedId = null;
  notify({ layers: true, props: true });
}

export function duplicateSelected() {
  const el = getSelected();
  if (!el) return null;
  const clone = JSON.parse(JSON.stringify(el));
  clone.id = nextId();
  clone.x += 18;
  clone.y += 18;
  state.elements.push(clone);
  state.selectedId = clone.id;
  notify({ layers: true, props: true });
  return clone;
}

/** Переместить элемент вверх/вниз по стеку слоёв. */
export function moveLayer(id, dir) {
  const i = state.elements.findIndex((el) => el.id === id);
  if (i < 0) return;
  const j = dir > 0 ? i + 1 : i - 1;
  if (j < 0 || j >= state.elements.length) return;
  const [el] = state.elements.splice(i, 1);
  state.elements.splice(j, 0, el);
  notify({ layers: true });
}

/** Индекс элемента в стеке: 0 — самый верхний (для отрисовки списка слоёв). */
export function topIndex(id) {
  const i = state.elements.findIndex((el) => el.id === id);
  return i < 0 ? -1 : state.elements.length - 1 - i;
}
