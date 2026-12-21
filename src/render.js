// ============================================================
// render.js — отрисовка документа и элементов на canvas
// ============================================================
import { state, assets } from './store.js';
import { fontString } from './fonts.js';

// Офскрин-контекст для измерений текста
const measCanvas = document.createElement('canvas');
const measCtx = measCanvas.getContext('2d');

// ---------------- Текст: перенос и размеры ----------------

/** Разбить текст на строки с переносом по ширине maxWidth (в единицах модели). */
export function wrapLines(ctx, text, maxWidth) {
  const out = [];
  const paragraphs = String(text ?? '').split('\n');
  for (const para of paragraphs) {
    if (!para.trim() && paragraphs.length > 1) { out.push(''); continue; }
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = '';
    for (const word of words) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width <= maxWidth || !line) {
        // Одно слово длиннее строки — режем по буквам
        if (!line && ctx.measureText(word).width > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              out.push(chunk);
              chunk = ch;
            } else chunk += ch;
          }
          line = chunk;
        } else {
          line = test;
        }
      } else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out.length ? out : [''];
}

function applyTextMetrics(ctx, el) {
  ctx.font = fontString(el);
  ctx.letterSpacing = `${el.letterSpacing || 0}px`;
}

/** Высота блока текста с учётом переносов. */
export function measureTextHeight(ctx, el) {
  ctx.save();
  applyTextMetrics(ctx, el);
  const lines = wrapLines(ctx, el.text, el.w);
  ctx.restore();
  return lines.length * el.size * (el.lineHeight || 1.2);
}

/**
 * Геометрия элемента: центр и размеры не повернутого бокса.
 * Для текста высота вычисляется по фактическим строкам.
 */
export function elementBox(el, ctx = measCtx) {
  const w = el.w;
  const h = el.type === 'text' ? measureTextHeight(ctx, el) : el.h;
  return { cx: el.x + w / 2, cy: el.y + h / 2, w, h };
}

// ---------------- Фон ----------------

export function drawBackground(ctx, bg, w, h) {
  if (!bg || bg.mode === 'none') return;
  ctx.save();
  ctx.globalAlpha = bg.opacity ?? 1;
  if (bg.mode === 'color') {
    ctx.fillStyle = bg.color1;
    ctx.fillRect(0, 0, w, h);
  } else if (bg.mode === 'gradient') {
    // Линейный градиент под углом bg.angle (градусы) через центр бокса
    const a = ((bg.angle ?? 135) * Math.PI) / 180;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2;
    const cx = w / 2;
    const cy = h / 2;
    const g = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    g.addColorStop(0, bg.color1);
    g.addColorStop(1, bg.color2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

// ---------------- Элементы ----------------

export function drawElement(ctx, el) {
  if (el.visible === false) return;
  const box = elementBox(el, ctx);
  const rot = ((el.rotation || 0) * Math.PI) / 180;

  ctx.save();
  ctx.translate(box.cx, box.cy);
  if (rot) ctx.rotate(rot);
  ctx.translate(-box.w / 2, -box.h / 2);
  ctx.globalAlpha = el.opacity ?? 1;

  if (el.type === 'text') drawText(ctx, el, box.w, box.h);
  else if (el.type === 'image') drawImageEl(ctx, el, box.w, box.h);
  else if (el.type === 'rect') drawRect(ctx, el, box.w, box.h);
  else if (el.type === 'ellipse') drawEllipse(ctx, el, box.w, box.h);

  ctx.restore();
}

function drawText(ctx, el, w, h) {
  applyTextMetrics(ctx, el);
  const lines = wrapLines(ctx, el.text, w);
  const lineH = el.size * (el.lineHeight || 1.2);

  // Метрики шрифта для базовой линии
  const probe = ctx.measureText('Hg');
  const ascent = probe.fontBoundingBoxAscent || el.size * 0.8;

  const align = el.align || 'left';
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';
  ctx.textBaseline = 'alphabetic';

  const tx = align === 'center' ? w / 2 : align === 'right' ? w : 0;

  lines.forEach((line, i) => {
    const baseline = i * lineH + ascent; // верх строки i + высота прописных
    // Тень — только под заливкой
    if (el.shadow && el.shadow.blur > 0) {
      ctx.save();
      ctx.shadowColor = el.shadow.color;
      ctx.shadowBlur = el.shadow.blur;
      ctx.shadowOffsetX = el.shadow.x || 0;
      ctx.shadowOffsetY = el.shadow.y || 0;
      if (el.outlineWidth > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = el.outlineWidth;
        ctx.strokeStyle = el.outlineColor || '#000';
        ctx.strokeText(line, tx, baseline);
      }
      ctx.fillStyle = el.color;
      ctx.fillText(line, tx, baseline);
      ctx.restore();
    } else {
      if (el.outlineWidth > 0) {
        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineWidth = el.outlineWidth;
        ctx.strokeStyle = el.outlineColor || '#000';
        ctx.strokeText(line, tx, baseline);
        ctx.restore();
      }
      ctx.fillStyle = el.color;
      ctx.fillText(line, tx, baseline);
    }
  });
}

function drawImageEl(ctx, el, w, h) {
  const asset = assets.get(el.assetId);
  const img = asset && asset.img;
  const r = Math.max(0, Math.min(el.radius || 0, Math.min(w, h) / 2));
  ctx.save();
  if (r > 0) {
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, r);
    ctx.clip();
  }
  if (img && img.complete && img.naturalWidth) {
    ctx.drawImage(img, 0, 0, w, h);
  } else {
    // Заглушка, пока картинка не декодирована
    ctx.fillStyle = 'rgba(148,163,184,.35)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148,163,184,.7)';
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(0, 0, w, h);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.font = `${Math.max(11, Math.min(w, h) / 8)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('изображение…', w / 2, h / 2);
  }
  ctx.restore();
}

function drawRect(ctx, el, w, h) {
  const r = Math.max(0, Math.min(el.radius || 0, Math.min(w, h) / 2));
  ctx.beginPath();
  if (r > 0) ctx.roundRect(0, 0, w, h, r);
  else ctx.rect(0, 0, w, h);
  if (el.fill && el.fill !== 'transparent') {
    ctx.fillStyle = el.fill;
    ctx.fill();
  }
  if (el.strokeWidth > 0) {
    ctx.lineWidth = el.strokeWidth;
    ctx.strokeStyle = el.stroke || '#000';
    ctx.stroke();
  }
}

function drawEllipse(ctx, el, w, h) {
  ctx.beginPath();
  ctx.ellipse(w / 2, h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
  if (el.fill && el.fill !== 'transparent') {
    ctx.fillStyle = el.fill;
    ctx.fill();
  }
  if (el.strokeWidth > 0) {
    ctx.lineWidth = el.strokeWidth;
    ctx.strokeStyle = el.stroke || '#000';
    ctx.stroke();
  }
}

// ---------------- Сцена целиком ----------------

/**
 * Отрисовать документ: страница (PDF) → фон → элементы → [UI-оверлей].
 * Контекст должен быть предварительно масштабирован (setTransform(scale…)).
 *
 * @param ctx 2D-контекст
 * @param o {{
 *   base: HTMLCanvasElement|null,  // отрисованная страница PDF
 *   showUI: boolean,               // рисовать выделение и направляющие
 *   cssScale: number,              // модель → CSS-пиксели (для размеров ручек)
 *   guides?: {v:boolean, h:boolean},
 *   draft?: object|null            // черновик фигуры
 * }}
 */
export function drawScene(ctx, o) {
  const page = state.page;
  const w = page ? page.width : 0;
  const h = page ? page.height : 0;

  ctx.save();

  // Белая подложка
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  // Страница PDF
  if (o.base) ctx.drawImage(o.base, 0, 0, w, h);

  // Фон
  drawBackground(ctx, state.background, w, h);

  // Элементы (снизу вверх)
  for (const el of state.elements) drawElement(ctx, el);
  if (o.draft) drawElement(ctx, o.draft);

  if (o.showUI) {
    // Направляющие центра
    if (o.guides && o.guides.v) {
      ctx.save();
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 1 / o.cssScale;
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2, h);
      ctx.stroke();
      ctx.restore();
    }
    if (o.guides && o.guides.h) {
      ctx.save();
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 1 / o.cssScale;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();
      ctx.restore();
    }
    // Выделение
    const sel = state.elements.find((el) => el.id === state.selectedId);
    if (sel) drawSelection(ctx, sel, o.cssScale);
  }

  ctx.restore();
}

// ---------------- Оверлей выделения ----------------

const ACCENT = '#6366f1';

/**
 * Точки ручек в мировых координатах.
 * @param el элемент
 * @param cssScale модель → CSS-пиксели (для экранных размеров ручек)
 */
export function handlePositions(el, cssScale = 1) {
  const box = elementBox(el);
  const rot = ((el.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const hw = box.w / 2;
  const hh = box.h / 2;
  const k = 1 / cssScale;
  const toWorld = (lx, ly) => ({
    x: box.cx + lx * cos - ly * sin,
    y: box.cy + lx * sin + ly * cos,
  });
  return {
    box,
    hw,
    hh,
    toWorld,
    handleR: 6 * k,
    corners: [
      { key: 'nw', sx: -1, sy: -1, p: toWorld(-hw, -hh) },
      { key: 'ne', sx: 1, sy: -1, p: toWorld(hw, -hh) },
      { key: 'sw', sx: -1, sy: 1, p: toWorld(-hw, hh) },
      { key: 'se', sx: 1, sy: 1, p: toWorld(hw, hh) },
    ],
    rotate: toWorld(0, -hh - 26 * k),
  };
}

function drawSelection(ctx, el, cssScale) {
  const box = elementBox(el, ctx);
  const rot = ((el.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const hw = box.w / 2;
  const hh = box.h / 2;
  const toWorld = (lx, ly) => ({
    x: box.cx + lx * cos - ly * sin,
    y: box.cy + lx * sin + ly * cos,
  });

  const k = 1 / cssScale; // модельных единиц на CSS-пиксель
  const hs = 5 * k;       // половина стороны квадратной ручки
  const rotDist = 26 * k; // отступ ручки вращения
  const lw = 1.5 * k;

  ctx.save();
  ctx.lineWidth = lw;
  ctx.strokeStyle = ACCENT;
  ctx.strokeRect(box.cx - hw, box.cy - hh, box.w, box.h);

  // Линия к ручке вращения
  const top = toWorld(0, -hh);
  const rotP = toWorld(0, -hh - rotDist);
  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(rotP.x, rotP.y);
  ctx.stroke();

  // Квадратные ручки масштабирования
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = ACCENT;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const p = toWorld(sx * hw, sy * hh);
    ctx.beginPath();
    ctx.rect(p.x - hs, p.y - hs, hs * 2, hs * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Ручка вращения
  ctx.beginPath();
  ctx.arc(rotP.x, rotP.y, 6 * k, 0, Math.PI * 2);
  ctx.fillStyle = ACCENT;
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5 * k;
  ctx.stroke();

  ctx.restore();
}
