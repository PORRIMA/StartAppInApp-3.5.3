// ============================================================
// interaction.js — мышь/тач и горячие клавиши на холсте
// ============================================================
import {
  state, select, setTool, getSelected, addElement, removeElement,
  duplicateSelected, undo, redo, commit, commitSoon, nextId,
} from './store.js';
import { elementBox, handlePositions, wrapLines } from './render.js';
import { fontString } from './fonts.js';

// Измерительный контекст для текста при масштабировании
const measCanvas = document.createElement('canvas');
const measCtx = measCanvas.getContext('2d');

/** Текущий масштаб «модель → CSS-пиксель» (задаётся из main.js). */
let cssScale = 1;

export function setCssScale(s) {
  cssScale = s || 1;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Точка мировых координат → локальные координаты элемента (центр в нуле). */
function toLocal(center, rotDeg, p) {
  const a = (-rotDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

/** Локальные координаты → мировые. */
function toWorld(center, rotDeg, l) {
  const a = (rotDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: center.x + l.x * c - l.y * s, y: center.y + l.x * s + l.y * c };
}

function hitHandle(el, pt) {
  const hp = handlePositions(el, cssScale);
  const r = Math.max(hp.handleR * 1.5, 9 / cssScale);
  for (const c of hp.corners) {
    if (dist(c.p, pt) <= r) return c;
  }
  if (dist(hp.rotate, pt) <= r) return { key: 'rotate' };
  return null;
}

function hitElement(pt) {
  for (let i = state.elements.length - 1; i >= 0; i--) {
    const el = state.elements[i];
    if (el.visible === false) continue;
    const box = elementBox(el);
    const l = toLocal({ x: box.cx, y: box.cy }, el.rotation || 0, pt);
    const hw = box.w / 2;
    const hh = box.h / 2;
    if (el.type === 'ellipse') {
      const nx = l.x / hw;
      const ny = l.y / hh;
      if (nx * nx + ny * ny <= 1) return el;
    } else if (Math.abs(l.x) <= hw && Math.abs(l.y) <= hh) {
      return el;
    }
  }
  return null;
}

// ------------------------------------------------------------
// Инициализация
// ------------------------------------------------------------

/**
 * @param {HTMLCanvasElement} canvas
 * @param hooks { requestDraw, toast, focusTextProps, pickImage, getPage }
 */
export function initInteraction(canvas, hooks) {
  let drag = null;

  function toModel(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * state.page.width,
      y: ((e.clientY - r.top) / r.height) * state.page.height,
    };
  }

  // ---------- pointerdown ----------
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.page || e.button !== 0) return;
    const pt = toModel(e);

    // Инструменты рисования
    if (state.tool === 'rect' || state.tool === 'ellipse') {
      drag = {
        mode: 'create',
        type: state.tool,
        start: pt,
        draft: makeDraft(state.tool, pt),
      };
      state.draft = drag.draft;
      canvas.setPointerCapture(e.pointerId);
      hooks.requestDraw();
      return;
    }

    if (state.tool === 'text') {
      createTextAt(pt);
      setTool('select');
      hooks.focusTextProps();
      return;
    }

    if (state.tool === 'image') {
      setTool('select');
      hooks.pickImage(pt);
      return;
    }

    // Инструмент «Выбор»: сначала ручки выбранного элемента
    const sel = getSelected();
    if (sel) {
      const h = hitHandle(sel, pt);
      if (h) {
        const box = elementBox(sel);
        const center = { x: box.cx, y: box.cy };
        if (h.key === 'rotate') {
          drag = { mode: 'rotate', id: sel.id, center };
        } else {
          drag = {
            mode: 'resize',
            id: sel.id,
            sx: h.sx,
            sy: h.sy,
            center,
            rot: sel.rotation || 0,
            orig: snapshotEl(sel),
          };
        }
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Тело элемента
    const hit = hitElement(pt);
    if (hit) {
      select(hit.id);
      drag = {
        mode: 'move',
        id: hit.id,
        offX: pt.x - hit.x,
        offY: pt.y - hit.y,
      };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('dragging');
    } else {
      select(null);
    }
  });

  // ---------- pointermove ----------
  canvas.addEventListener('pointermove', (e) => {
    if (!state.page) return;
    const pt = toModel(e);

    if (!drag) {
      updateCursor(pt);
      return;
    }

    const el = state.elements.find((x) => x.id === drag.id);
    if (drag.mode === 'move' && el) {
      const pw = state.page.width;
      const ph = state.page.height;
      el.x = pt.x - drag.offX;
      el.y = pt.y - drag.offY;
      // Притягивание к центру страницы
      const box = elementBox(el);
      const thr = 7 / cssScale;
      state.guides = { v: false, h: false };
      if (Math.abs(box.cx - pw / 2) < thr) {
        el.x += pw / 2 - box.cx;
        state.guides.v = true;
      }
      if (Math.abs(box.cy - ph / 2) < thr) {
        el.y += ph / 2 - box.cy;
        state.guides.h = true;
      }
      hooks.requestDraw();
      hooks.statusChanged?.();
    } else if (drag.mode === 'resize' && el) {
      applyResize(el, drag, pt, e.shiftKey);
      hooks.requestDraw();
      hooks.statusChanged?.();
    } else if (drag.mode === 'rotate' && el) {
      let ang = (Math.atan2(pt.y - drag.center.y, pt.x - drag.center.x) * 180) / Math.PI + 90;
      if (e.shiftKey) ang = Math.round(ang / 15) * 15;
      el.rotation = Math.round(ang * 10) / 10;
      hooks.requestDraw();
      hooks.statusChanged?.();
    } else if (drag.mode === 'create') {
      const { start } = drag;
      drag.draft = makeDraft(drag.type, start, pt);
      state.draft = drag.draft;
      hooks.requestDraw();
    }
  });

  // ---------- pointerup / отмена ----------
  function endDrag(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    canvas.classList.remove('dragging');
    state.guides = { v: false, h: false };

    if (d.mode === 'create') {
      state.draft = null;
      const dr = d.draft;
      if (dr.w < 8 && dr.h < 8) {
        // Клик без выделения — фигура по умолчанию
        const w = state.page.width * 0.3;
        const h = state.page.height * 0.18;
        dr.x = d.start.x - w / 2;
        dr.y = d.start.y - h / 2;
        dr.w = w;
        dr.h = h;
      } else {
        dr.w = Math.max(8, dr.w);
        dr.h = Math.max(8, dr.h);
      }
      dr.id = nextId();
      addElement(dr);
      setTool('select');
      commit();
    } else {
      commit();
    }
    hooks.requestDraw();
    hooks.statusChanged?.();
    hooks.propsChanged?.();
  }

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // ---------- двойной клик по тексту ----------
  canvas.addEventListener('dblclick', (e) => {
    if (!state.page || state.tool !== 'select') return;
    const hit = hitElement(toModel(e));
    if (hit && hit.type === 'text') {
      select(hit.id);
      hooks.focusTextProps();
    }
  });

  // ---------- курсор ----------
  function updateCursor(pt) {
    let cursor = '';
    if (state.tool === 'text') cursor = 'text';
    else if (state.tool === 'rect' || state.tool === 'ellipse') cursor = 'crosshair';
    else if (state.tool === 'image') cursor = 'copy';
    else {
      const sel = getSelected();
      if (sel) {
        const h = hitHandle(sel, pt);
        if (h) {
          if (h.key === 'rotate') cursor = 'grab';
          else if (h.key === 'nw' || h.key === 'se') cursor = 'nwse-resize';
          else cursor = 'nesw-resize';
        }
      }
      if (!cursor) cursor = hitElement(pt) ? 'move' : 'default';
    }
    canvas.style.cursor = cursor;
  }

  // ---------- клавиатура ----------
  window.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) {
      return;
    }
    if (!state.page && !['v', 't', 'i', 'r', 'o'].includes(e.key.toLowerCase())) return;

    const key = e.key.toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;

    if (ctrl && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); hooks.requestDraw(); return; }
    if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); hooks.requestDraw(); return; }
    if (ctrl && key === 's') { e.preventDefault(); hooks.saveProject?.(); return; }
    if (ctrl && key === 'd') { e.preventDefault(); duplicateSelected(); commit(); hooks.requestDraw(); return; }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      const sel = getSelected();
      if (sel) { e.preventDefault(); removeElement(sel.id); commit(); hooks.requestDraw(); }
      return;
    }

    if (e.key === 'Escape') {
      setTool('select');
      select(null);
      hooks.requestDraw();
      return;
    }

    // Стрелки — сдвиг выбранного элемента
    if (e.key.startsWith('Arrow')) {
      const sel = getSelected();
      if (!sel) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') sel.x -= step;
      if (e.key === 'ArrowRight') sel.x += step;
      if (e.key === 'ArrowUp') sel.y -= step;
      if (e.key === 'ArrowDown') sel.y += step;
      commitSoon(600);
      hooks.requestDraw();
      hooks.statusChanged?.();
      return;
    }

    if (!ctrl && !e.altKey) {
      const tools = { v: 'select', t: 'text', i: 'image', r: 'rect', o: 'ellipse' };
      if (tools[key]) {
        setTool(tools[key]);
        if (tools[key] === 'image') hooks.pickImage(null);
      }
    }
  });

  // ---------- вспомогательное ----------

  function snapshotEl(el) {
    const box = elementBox(el);
    return {
      x: el.x, y: el.y, w: el.w, h: el.h,
      size: el.size, text: el.text, family: el.family,
      weight: el.weight, italic: el.italic, lineHeight: el.lineHeight,
      letterSpacing: el.letterSpacing,
      boxH: box.h,
      rotation: el.rotation || 0,
    };
  }

  function applyResize(el, d, pt, shift) {
    const o = d.orig;
    const center = d.center;
    const local = toLocal(center, d.rot, pt);
    const halfW = o.w / 2;
    const halfH = o.boxH / 2;
    const minHalf = 4;

    let newHalfW = Math.max(minHalf, d.sx * local.x);
    let newHalfH = Math.max(minHalf, d.sy * local.y);

    if (el.type === 'image' && shift) {
      // Shift — сохраняем пропорции
      const s = Math.max(newHalfW / halfW, newHalfH / halfH);
      newHalfW = halfW * s;
      newHalfH = halfH * s;
    }

    if (el.type === 'text') {
      const s = Math.max(0.05, (newHalfW / halfW + newHalfH / halfH) / 2);
      const newSize = Math.min(500, Math.max(6, o.size * s));
      const newW = Math.max(20, o.w * s);
      // Новая высота блока с учётом переносов при новом кегле
      const probe = {
        text: o.text, w: newW, size: newSize, family: o.family,
        weight: o.weight, italic: o.italic, lineHeight: o.lineHeight,
        letterSpacing: o.letterSpacing,
      };
      measCtx.font = fontString(probe);
      measCtx.letterSpacing = `${probe.letterSpacing || 0}px`;
      const lines = wrapLines(measCtx, probe.text, newW);
      const newH = lines.length * newSize * (probe.lineHeight || 1.2);

      // Противоположная вершина остаётся на месте
      const opp = toWorld(center, d.rot, { x: -d.sx * halfW, y: -d.sy * halfH });
      const nc = toWorld(opp, d.rot, { x: d.sx * newW / 2, y: d.sy * newH / 2 });

      el.size = newSize;
      el.w = newW;
      el.x = nc.x - newW / 2;
      el.y = nc.y - newH / 2;
    } else {
      const newW = Math.max(8, newHalfW * 2);
      const newH = Math.max(8, newHalfH * 2);
      const opp = toWorld(center, d.rot, { x: -d.sx * halfW, y: -d.sy * halfH });
      const nc = toWorld(opp, d.rot, { x: d.sx * newW / 2, y: d.sy * newH / 2 });
      el.w = newW;
      el.h = newH;
      el.x = nc.x - newW / 2;
      el.y = nc.y - newH / 2;
    }
  }

  function makeDraft(type, a, b) {
    const x = b ? Math.min(a.x, b.x) : a.x;
    const y = b ? Math.min(a.y, b.y) : a.y;
    const w = b ? Math.abs(b.x - a.x) : 1;
    const h = b ? Math.abs(b.y - a.y) : 1;
    if (type === 'ellipse') {
      return { id: 'draft', type: 'ellipse', x, y, w, h, fill: 'rgba(99,102,241,.85)', stroke: '#ffffff', strokeWidth: 0, radius: 0, opacity: 1, rotation: 0, visible: true };
    }
    return { id: 'draft', type: 'rect', x, y, w, h, fill: 'rgba(99,102,241,.85)', stroke: '#ffffff', strokeWidth: 0, radius: 0, opacity: 1, rotation: 0, visible: true };
  }

  function createTextAt(pt) {
    if (!state.page) return;
    const pw = state.page.width;
    const size = Math.min(140, Math.max(14, pw * 0.07));
    const w = pw * 0.8;
    const text = 'Заголовок обложки';
    // Контрастный цвет относительно фона
    const bg = state.background;
    let color = '#111827';
    if (bg.mode !== 'none') {
      color = luminance(bg.color1) < 0.5 ? '#ffffff' : '#111827';
    }
    const ph = state.page.height;
    const el = {
      id: nextId(),
      type: 'text',
      x: Math.min(Math.max(pt.x - w / 2, 0), Math.max(0, pw - w)),
      y: Math.min(Math.max(pt.y - size / 2, 0), Math.max(0, ph - size * 1.3)),
      w,
      text,
      family: 'Playfair Display',
      size,
      weight: 700,
      italic: false,
      color,
      align: 'center',
      lineHeight: 1.15,
      letterSpacing: 0,
      outlineWidth: 0,
      outlineColor: '#000000',
      shadow: { color: 'rgba(0,0,0,.45)', blur: Math.max(6, size * 0.25), x: 0, y: Math.max(2, size * 0.06) },
      opacity: 1,
      rotation: 0,
      visible: true,
    };
    addElement(el);
    commit();
    hooks.requestDraw();
  }
}

/** Яркость hex-цвета 0..1. */
export function luminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}
