// ============================================================
// ui.js — панели: инструменты, слои, свойства, фон, тосты, модалки
// ============================================================
import {
  state, assets, select, setTool, getSelected, removeElement,
  duplicateSelected, moveLayer, onUpdate, commit, commitSoon, undo, redo, canUndo, canRedo,
} from './store.js';
import {
  openPdfFile, createBlankPage, addImageElement, exportImage, exportPdf,
  serializeProject, loadProject,
} from './pdfio.js';
import { FONTS } from './fonts.js';

// ---------------- Мелкие DOM-хелперы ----------------

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(9)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

function field(label, control) {
  return h('div', { class: 'field' }, h('span', { class: 'field-label' }, label), control);
}

// ---------------- Тост ----------------

let toastTimer = 0;
export function toast(msg, type = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2800);
}

// ---------------- Ссылки на DOM ----------------

const $ = (id) => document.getElementById(id);
let draw = () => {};

const TYPE_NAMES = { text: 'Текст', image: 'Изображение', rect: 'Прямоугольник', ellipse: 'Эллипс' };
const TYPE_ICONS = { text: 'T', image: '🖼', rect: '▭', ellipse: '◯' };
const TOOL_NAMES = { select: 'Выбор', text: 'Текст', image: 'Изображение', rect: 'Прямоугольник', ellipse: 'Эллипс' };

// ============================================================
// Инициализация
// ============================================================

export function initUI(requestDraw) {
  draw = requestDraw;
  initTopbar();
  initTools();
  initModals();
  initDropZone();
  renderBg();
  renderLayers();
  renderProps();
  updateHistoryButtons();

  onUpdate((opts) => {
    if (opts.layers) renderLayers();
    if (opts.props) { renderProps(); renderBg(); }
    if (opts.history) updateHistoryButtons();
    if (opts.tool) syncTools();
    updateStatus();
  });
}

// ---------------- Верхняя панель ----------------

function initTopbar() {
  $('btn-open-pdf').addEventListener('click', () => $('pdf-input').click());
  $('empty-open-pdf').addEventListener('click', () => $('pdf-input').click());
  $('btn-new-cover').addEventListener('click', openNewCover);
  $('empty-new-cover').addEventListener('click', openNewCover);
  $('btn-undo').addEventListener('click', () => { undo(); draw(); });
  $('btn-redo').addEventListener('click', () => { redo(); draw(); });
  $('btn-save-project').addEventListener('click', saveProject);
  $('btn-open-project').addEventListener('click', () => $('project-input').click());
  $('btn-export-png').addEventListener('click', () => runExport(() => exportImage('image/png'), 'PNG'));
  $('btn-export-jpg').addEventListener('click', () => runExport(() => exportImage('image/jpeg'), 'JPG'));
  $('btn-export-pdf').addEventListener('click', () => runExport(() => exportPdf(), 'PDF'));

  $('pdf-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await openPdf(file);
  });

  $('project-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      await loadProject(await file.text());
      toast('Проект загружен', 'ok');
      refreshAll();
      draw();
    } catch (err) {
      console.error(err);
      toast(`Ошибка: ${err.message}`, 'err');
    }
  });
}

async function openPdf(file) {
  if (state.page && (state.elements.length || state.page.pdfBytes)) {
    if (!confirm('Текущая обложка будет заменена. Продолжить?')) return;
  }
  try {
    await openPdfFile(file);
    toast(`Открыт ${file.name}`, 'ok');
    refreshAll();
    draw();
  } catch (err) {
    console.error(err);
    toast(err.message || 'Не удалось открыть PDF', 'err');
  }
}

async function runExport(fn, label) {
  if (!state.page) { toast('Сначала откройте PDF или создайте обложку', 'err'); return; }
  try {
    toast(`Готовим ${label}…`);
    await fn();
    toast(`${label} сохранён`, 'ok');
  } catch (err) {
    console.error(err);
    toast(`Ошибка экспорта: ${err.message}`, 'err');
  }
}

export function saveProject() {
  if (!state.page) { toast('Нечего сохранять', 'err'); return; }
  try {
    const json = serializeProject();
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.page.pdfName || 'обложка').replace(/\.pdf$/i, '') + '.проект.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Проект сохранён', 'ok');
  } catch (err) {
    console.error(err);
    toast('Не удалось сохранить проект', 'err');
  }
}

// ---------------- Инструменты ----------------

function initTools() {
  document.querySelectorAll('#tools .tool').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tool = btn.dataset.tool;
      setTool(tool);
      if (tool === 'image') pickImage(null);
    });
  });
}

function syncTools() {
  document.querySelectorAll('#tools .tool').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === state.tool);
  });
  const canvas = document.getElementById('canvas');
  canvas.className = canvas.className.replace(/tool-\w+/g, '').trim();
  if (state.tool !== 'select') canvas.classList.add(`tool-${state.tool}`);
  updateStatus();
}

// ---------------- Слои ----------------

function layerName(el) {
  if (el.type === 'text') {
    const s = (el.text || '').replace(/\s+/g, ' ').trim();
    return s.length > 26 ? s.slice(0, 26) + '…' : s || 'Текст';
  }
  return TYPE_NAMES[el.type] || el.type;
}

export function renderLayers() {
  const list = $('layers-list');
  const count = $('layers-count');
  list.textContent = '';
  count.textContent = state.elements.length ? `(${state.elements.length})` : '';

  if (!state.elements.length) {
    list.append(h('div', { class: 'layers-empty' }, 'Пока пусто.', h('br'), 'Добавьте текст или изображение.'));
    return;
  }

  for (let i = state.elements.length - 1; i >= 0; i--) {
    const el = state.elements[i];
    const row = h('div', {
      class: `layer${el.id === state.selectedId ? ' selected' : ''}${el.visible === false ? ' hidden-el' : ''}`,
      onclick: (e) => {
        if (e.target.closest('.layer-btn')) return;
        select(el.id);
        draw();
      },
    },
      h('span', { class: 'layer-icon' }, TYPE_ICONS[el.type] || '•'),
      h('span', { class: 'layer-name', title: layerName(el) }, layerName(el)),
      h('button', {
        class: 'layer-btn', title: el.visible === false ? 'Показать' : 'Скрыть',
        onclick: () => { el.visible = el.visible === false; commit(); renderLayers(); draw(); },
      }, el.visible === false ? '🚫' : '👁'),
      h('button', { class: 'layer-btn', title: 'Выше', onclick: () => { moveLayer(el.id, +1); draw(); } }, '▲'),
      h('button', { class: 'layer-btn', title: 'Ниже', onclick: () => { moveLayer(el.id, -1); draw(); } }, '▼'),
      h('button', { class: 'layer-btn del', title: 'Удалить', onclick: () => { removeElement(el.id); commit(); draw(); } }, '✕'),
    );
    list.append(row);
  }
}

// ---------------- Свойства выбранного элемента ----------------

export function renderProps() {
  const body = $('props-body');
  body.textContent = '';
  const el = getSelected();

  if (!el) {
    body.append(h('div', { class: 'hint-card' },
      'Ничего не выбрано.', h('br'),
      'Выберите элемент на холсте, чтобы настроить его.', h('br'),
      'Или возьмите инструмент слева и добавьте текст/фигуру.'));
    return;
  }

  // Шапка
  body.append(h('div', { class: 'props-head' },
    h('span', { class: 'props-type' }, TYPE_NAMES[el.type] || el.type),
    h('div', { class: 'props-actions' },
      h('button', { class: 'icon-btn', title: 'Дублировать (Ctrl+D)', onclick: () => { duplicateSelected(); commit(); draw(); } }, '⧉ Копия'),
      h('button', { class: 'icon-btn danger', title: 'Удалить (Del)', onclick: () => { removeElement(el.id); commit(); draw(); } }, '🗑'),
    ),
  ));

  const mutate = (fn, { now = false, layers = false } = {}) => {
    fn();
    draw();
    if (now) commit(); else commitSoon();
    if (layers) renderLayers();
  };

  const num = (v) => parseFloat(v) || 0;

  // ---- Общие поля ----
  const common = h('div', {});
  common.append(field('Поворот, °', h('input', {
    type: 'number', min: -360, max: 360, step: 1, value: Math.round(el.rotation || 0),
    oninput: (e) => mutate(() => { el.rotation = num(e.target.value); }),
  })));
  common.append(field('Прозрачность', h('input', {
    type: 'range', min: 0.05, max: 1, step: 0.01, value: el.opacity ?? 1,
    oninput: (e) => mutate(() => { el.opacity = num(e.target.value); }),
  })));
  common.append(field('Позиция X / Y', h('div', { class: 'field-row' },
    h('input', {
      type: 'number', step: 1, value: Math.round(el.x),
      oninput: (e) => mutate(() => { el.x = num(e.target.value); }),
    }),
    h('input', {
      type: 'number', step: 1, value: Math.round(el.y),
      oninput: (e) => mutate(() => { el.y = num(e.target.value); }),
    }),
  )));

  if (el.type === 'text') body.append(buildTextProps(el, mutate, num));
  else if (el.type === 'image') body.append(buildImageProps(el, mutate, num));
  else body.append(buildShapeProps(el, mutate, num));

  body.append(h('div', { class: 'divider' }));
  body.append(common);
}

function buildTextProps(el, mutate, num) {
  const wrap = h('div', {});

  const textarea = h('textarea', {
    rows: 3, placeholder: 'Текст обложки…',
    oninput: (e) => mutate(() => { el.text = e.target.value; }, { layers: true }),
  });
  textarea.value = el.text ?? '';
  wrap.append(field('Текст', textarea));

  const fontSel = h('select', {
    onchange: (e) => mutate(() => { el.family = e.target.value; }, { now: true }),
  }, FONTS.map((f) => h('option', { value: f.family, selected: f.family === el.family }, f.label)));
  wrap.append(field('Шрифт', fontSel));

  wrap.append(h('div', { class: 'field-row' },
    field('Кегль', h('input', {
      type: 'number', min: 6, max: 500, step: 1, value: Math.round(el.size),
      oninput: (e) => mutate(() => { el.size = Math.min(500, Math.max(6, num(e.target.value))); }),
    })),
    field('Насыщенность', h('select', {
      onchange: (e) => mutate(() => { el.weight = num(e.target.value); }, { now: true }),
    },
      h('option', { value: 400, selected: (el.weight || 400) === 400 }, 'Обычный'),
      h('option', { value: 700, selected: el.weight === 700 }, 'Полужирный'),
    )),
  ));

  wrap.append(h('div', { class: 'field-row' },
    field('Цвет', h('input', {
      type: 'color', value: normHex(el.color, '#ffffff'),
      oninput: (e) => mutate(() => { el.color = e.target.value; }),
    })),
    field('Выравнивание', h('div', { class: 'seg' },
      ['left', 'center', 'right'].map((a) => h('button', {
        class: (el.align || 'left') === a ? 'active' : '',
        title: a === 'left' ? 'По левому краю' : a === 'center' ? 'По центру' : 'По правому краю',
        onclick: (e) => {
          el.align = a;
          e.target.parentElement.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
          e.target.classList.add('active');
          commit(); draw();
        },
      }, a === 'left' ? '⇤' : a === 'center' ? '≡' : '⇥')),
    )),
  ));

  wrap.append(h('div', { class: 'field-row' },
    field('Межстрочный', h('input', {
      type: 'number', min: 0.8, max: 3, step: 0.05, value: el.lineHeight ?? 1.2,
      oninput: (e) => mutate(() => { el.lineHeight = Math.min(3, Math.max(0.8, num(e.target.value))); }),
    })),
    field('Трекинг, px', h('input', {
      type: 'number', min: -5, max: 40, step: 0.5, value: el.letterSpacing ?? 0,
      oninput: (e) => mutate(() => { el.letterSpacing = num(e.target.value); }),
    })),
  ));

  wrap.append(field('Обводка', h('div', { class: 'field-row' },
    h('input', {
      type: 'color', value: normHex(el.outlineColor, '#000000'),
      oninput: (e) => mutate(() => { el.outlineColor = e.target.value; }),
    }),
    h('input', {
      type: 'number', min: 0, max: 20, step: 0.5, value: el.outlineWidth ?? 0,
      oninput: (e) => mutate(() => { el.outlineWidth = Math.max(0, num(e.target.value)); }),
    }),
  )));

  const shadow = el.shadow || { color: 'rgba(0,0,0,.5)', blur: 0, x: 0, y: 0 };
  const shadowOn = h('input', {
    type: 'checkbox', checked: shadow.blur > 0,
    onchange: (e) => mutate(() => {
      el.shadow = e.target.checked
        ? { color: shadow.color || 'rgba(0,0,0,.5)', blur: Math.max(6, el.size * 0.25), x: 0, y: Math.max(2, el.size * 0.06) }
        : { color: 'rgba(0,0,0,0)', blur: 0, x: 0, y: 0 };
    }, { now: true }),
  });
  wrap.append(h('div', { class: 'field' },
    h('label', { class: 'check-row' }, shadowOn, ' Тень под текстом')));

  return wrap;
}

function buildImageProps(el, mutate, num) {
  const wrap = h('div', {});
  const asset = assets.get(el.assetId);
  if (asset) {
    const thumb = h('img', { src: asset.dataUrl, style: 'max-width:100%;max-height:120px;border-radius:6px;border:1px solid var(--border);display:block;margin-bottom:10px' });
    wrap.append(thumb);
  }
  wrap.append(h('div', { class: 'field-row' },
    field('Скругление, px', h('input', {
      type: 'number', min: 0, max: 400, step: 1, value: el.radius ?? 0,
      oninput: (e) => mutate(() => { el.radius = Math.max(0, num(e.target.value)); }),
    })),
    field('Ширина', h('input', {
      type: 'number', min: 8, max: 20000, step: 1, value: Math.round(el.w),
      oninput: (e) => mutate(() => { el.w = Math.max(8, num(e.target.value)); }),
    })),
  ));
  wrap.append(field('Высота', h('input', {
    type: 'number', min: 8, max: 20000, step: 1, value: Math.round(el.h),
    oninput: (e) => mutate(() => { el.h = Math.max(8, num(e.target.value)); }),
  })));
  wrap.append(h('div', { class: 'hint-card' }, 'Растяните за угловую ручку, Shift — сохранить пропорции.'));
  return wrap;
}

function buildShapeProps(el, mutate, num) {
  const wrap = h('div', {});
  wrap.append(h('div', { class: 'field-row' },
    field('Заливка', h('input', {
      type: 'color', value: normHex(el.fill, '#6366f1'),
      oninput: (e) => mutate(() => { el.fill = e.target.value; }),
    })),
    field('Контур', h('input', {
      type: 'color', value: normHex(el.stroke, '#ffffff'),
      oninput: (e) => mutate(() => { el.stroke = e.target.value; }),
    })),
  ));
  wrap.append(h('div', { class: 'field-row' },
    field('Толщина контура', h('input', {
      type: 'number', min: 0, max: 60, step: 1, value: el.strokeWidth ?? 0,
      oninput: (e) => mutate(() => { el.strokeWidth = Math.max(0, num(e.target.value)); }),
    })),
    el.type === 'rect'
      ? field('Скругление', h('input', {
          type: 'number', min: 0, max: 400, step: 1, value: el.radius ?? 0,
          oninput: (e) => mutate(() => { el.radius = Math.max(0, num(e.target.value)); }),
        }))
      : field('Ширина', h('input', {
          type: 'number', min: 8, max: 20000, step: 1, value: Math.round(el.w),
          oninput: (e) => mutate(() => { el.w = Math.max(8, num(e.target.value)); }),
        })),
  ));
  if (el.type === 'rect') {
    wrap.append(h('div', { class: 'field-row' },
      field('Ширина', h('input', {
        type: 'number', min: 8, max: 20000, step: 1, value: Math.round(el.w),
        oninput: (e) => mutate(() => { el.w = Math.max(8, num(e.target.value)); }),
      })),
      field('Высота', h('input', {
        type: 'number', min: 8, max: 20000, step: 1, value: Math.round(el.h),
        oninput: (e) => mutate(() => { el.h = Math.max(8, num(e.target.value)); }),
      })),
    ));
  }
  return wrap;
}

function normHex(c, fallback) {
  return /^#[0-9a-f]{6}$/i.test(c || '') ? c : fallback;
}

export function focusTextProps() {
  renderProps();
  const ta = $('props-body').querySelector('textarea');
  if (ta) {
    ta.focus();
    ta.select();
  }
}

// ---------------- Фон ----------------

export function renderBg() {
  const body = $('bg-body');
  if (!body) return;
  body.textContent = '';
  const bg = state.background;

  const modeSeg = h('div', { class: 'seg' },
    [
      { id: 'none', t: 'Страница' },
      { id: 'color', t: 'Цвет' },
      { id: 'gradient', t: 'Градиент' },
    ].map((m) => h('button', {
      class: bg.mode === m.id ? 'active' : '',
      onclick: () => {
        state.background.mode = m.id;
        commit();
        renderBg();
        draw();
      },
    }, m.t)),
  );
  body.append(field('Режим', modeSeg));

  if (bg.mode === 'none') {
    body.append(h('div', { class: 'hint-card' },
      state.page && state.page.pdfBytes
        ? 'Видна первая страница исходного PDF — её можно затемнить цветным слоем, переключив режим.'
        : 'Белый лист. Переключитесь на «Цвет» или «Градиент».'));
    return;
  }

  body.append(field('Цвет 1', h('input', {
    type: 'color', value: normHex(bg.color1, '#0f172a'),
    oninput: (e) => { bg.color1 = e.target.value; draw(); commitSoon(); },
  })));

  if (bg.mode === 'gradient') {
    body.append(field('Цвет 2', h('input', {
      type: 'color', value: normHex(bg.color2, '#334155'),
      oninput: (e) => { bg.color2 = e.target.value; draw(); commitSoon(); },
    })));
    body.append(field('Угол градиента', h('input', {
      type: 'range', min: 0, max: 360, step: 1, value: bg.angle ?? 135,
      oninput: (e) => { bg.angle = parseInt(e.target.value, 10); draw(); commitSoon(); },
    })));
  }

  body.append(field('Прозрачность слоя', h('input', {
    type: 'range', min: 0, max: 1, step: 0.01, value: bg.opacity ?? 1,
    oninput: (e) => { bg.opacity = parseFloat(e.target.value); draw(); commitSoon(); },
  })));
}

// ---------------- Новая обложка (модалка) ----------------

const PRESETS = [
  { name: 'A4', w: 595, h: 842, size: '210×297 мм' },
  { name: 'A5', w: 420, h: 595, size: '148×210 мм' },
  { name: 'A6', w: 298, h: 420, size: '105×148 мм' },
  { name: 'eBook', w: 1600, h: 2560, size: '1600×2560' },
  { name: 'Книга', w: 1800, h: 2700, size: '1800×2700' },
  { name: 'Квадрат', w: 2000, h: 2000, size: '2000×2000' },
];

function openNewCover() {
  if (state.page && state.elements.length) {
    if (!confirm('Текущая обложка будет заменена. Продолжить?')) return;
  }
  const grid = $('preset-grid');
  grid.textContent = '';
  let active = 3; // eBook по умолчанию
  const render = () => {
    grid.textContent = '';
    PRESETS.forEach((p, i) => {
      grid.append(h('div', {
        class: `preset${i === active ? ' active' : ''}`,
        onclick: () => {
          active = i;
          $('new-w').value = p.w;
          $('new-h').value = p.h;
          render();
        },
      },
        h('div', { class: 'preset-name' }, p.name),
        h('div', { class: 'preset-size' }, p.size),
      ));
    });
  };
  render();
  $('new-w').value = PRESETS[active].w;
  $('new-h').value = PRESETS[active].h;
  $('modal-new').classList.remove('hidden');
}

function initModals() {
  $('new-cancel').addEventListener('click', () => $('modal-new').classList.add('hidden'));
  $('modal-new').addEventListener('click', (e) => {
    if (e.target.id === 'modal-new') $('modal-new').classList.add('hidden');
  });
  $('new-create').addEventListener('click', () => {
    const w = Math.min(12000, Math.max(50, parseInt($('new-w').value, 10) || 1600));
    const hh = Math.min(12000, Math.max(50, parseInt($('new-h').value, 10) || 2560));
    createBlankPage(w, hh);
    $('modal-new').classList.add('hidden');
    toast('Создана пустая обложка', 'ok');
    refreshAll();
    draw();
  });
}

// ---------------- Изображения ----------------

let pendingImgAt = null;

/** Открыть диалог выбора картинки и вставить её в точку at (или в центр). */
export function pickImage(at) {
  pendingImgAt = at;
  const input = $('img-input');
  input.value = '';
  input.click();
}

function initImageInput() {
  $('img-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    await insertImageFile(file, pendingImgAt);
    pendingImgAt = null;
  });
}

async function insertImageFile(file, at) {
  if (!state.page) {
    createBlankPage(1600, 2560);
    refreshAll();
  }
  try {
    const dataUrl = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(new Error('Не удалось прочитать файл'));
      fr.readAsDataURL(file);
    });
    await addImageElement(dataUrl, at);
    setTool('select');
    syncTools();
    renderLayers();
    renderProps();
    draw();
    toast('Изображение добавлено', 'ok');
  } catch (err) {
    console.error(err);
    toast('Не удалось добавить изображение', 'err');
  }
}

// ---------------- Drag & drop ----------------

function initDropZone() {
  initImageInput();
  const stage = $('stage');
  let depth = 0;

  stage.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth++;
    stage.classList.add('dragover');
  });
  stage.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) stage.classList.remove('dragover');
  });
  stage.addEventListener('dragover', (e) => e.preventDefault());
  stage.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    stage.classList.remove('dragover');
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;

    const canvas = document.getElementById('canvas');
    let at = null;
    if (state.page && canvas.style.display !== 'none') {
      const r = canvas.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        at = {
          x: ((e.clientX - r.left) / r.width) * state.page.width,
          y: ((e.clientY - r.top) / r.height) * state.page.height,
        };
      }
    }

    for (const f of files) {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        await openPdf(f);
      } else if (f.type.startsWith('image/')) {
        await insertImageFile(f, at);
      } else {
        toast(`Формат не поддерживается: ${f.name}`, 'err');
      }
    }
  });
}

// ---------------- Статус-бар и прочее ----------------

export function setZoom(fit) {
  const el = $('status-zoom');
  if (el) el.textContent = `Масштаб ${Math.round(fit * 100)}%`;
}

export function updateStatus() {
  const doc = $('status-doc');
  const sel = $('status-sel');
  const hint = $('status-hint');
  if (!state.page) {
    doc.textContent = 'Документ не открыт';
  } else {
    const name = state.page.pdfName || 'Обложка без PDF';
    doc.textContent = `${name} · ${Math.round(state.page.width)}×${Math.round(state.page.height)} pt`;
  }
  const el = getSelected();
  if (el) {
    const size = el.type === 'text' ? `кегль ${Math.round(el.size)}` : `${Math.round(el.w)}×${Math.round(el.h)}`;
    sel.textContent = `${TYPE_NAMES[el.type]} · X ${Math.round(el.x)}, Y ${Math.round(el.y)} · ${size}`;
  } else {
    sel.textContent = 'Ничего не выбрано';
  }
  hint.textContent = `Инструмент: ${TOOL_NAMES[state.tool] || state.tool}`;
}

function updateHistoryButtons() {
  $('btn-undo').disabled = !canUndo();
  $('btn-redo').disabled = !canRedo();
}

/** Полное обновление панелей (после смены документа/загрузки проекта). */
export function refreshAll() {
  syncTools();
  renderLayers();
  renderProps();
  renderBg();
  updateHistoryButtons();
  updateStatus();
}
