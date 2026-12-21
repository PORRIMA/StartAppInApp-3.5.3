// ============================================================
// pdfio.js — загрузка PDF (pdf.js) и экспорт (pdf-lib)
// ============================================================
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import { state, resetDocument, assets, nextAssetId, nextId, addElement, commit, notify } from './store.js';
import { drawScene } from './render.js';
import { ensureFonts } from './fonts.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

/** Активный прокси-документ pdf.js (для повторного рендера страницы в нужном масштабе). */
let pdfProxy = null;
/** Очередь рендера одной и той же страницы (нельзя рендерить в один canvas параллельно). */
let renderQueue = Promise.resolve();

// ------------------------------------------------------------
// Загрузка PDF
// ------------------------------------------------------------

/**
 * Открыть PDF-файл: первая страница становится холстом обложки.
 * @returns {Promise<{width:number,height:number}>}
 */
export async function openPdfFile(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // Отдаём копию в pdf.js: он может отвязать (detach) буфер при передаче в воркер
  const task = pdfjsLib.getDocument({ data: bytes.slice() });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    console.error(err);
    throw new Error('Не удалось прочитать PDF — возможно, файл защищён паролем или повреждён.');
  }

  let page1;
  try {
    page1 = await doc.getPage(1);
  } catch (err) {
    console.error(err);
    throw new Error('В PDF нет первой страницы или она повреждена.');
  }
  const vp = page1.getViewport({ scale: 1 });
  const width = vp.width;
  const height = vp.height;

  // Рендерим страницу с разрешением ~1600px по ширине (для отображения)
  const baseScale = Math.min(4, Math.max(1, 1600 / width));
  pdfProxy = doc; // ← до рендера: renderPage берёт страницу из pdfProxy
  const base = await renderPage(baseScale);

  resetDocument({
    width,
    height,
    pdfBytes: bytes,      // оригинал — для pdf-lib при экспорте
    pdfName: file.name,
    baseCanvas: base,
    displayScale: baseScale,
  });

  return { width, height };
}

/** Отрисовать страницу 1 в новый canvas с заданным масштабом. */
async function renderPage(scale) {
  if (!pdfProxy) return null;
  const run = async () => {
    const page = await pdfProxy.getPage(1);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width));
    c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return c;
  };
  const p = renderQueue.then(run, run);
  renderQueue = p.catch(() => {});
  return p;
}

// ------------------------------------------------------------
// Создание пустой обложки
// ------------------------------------------------------------

export function createBlankPage(width, height) {
  pdfProxy = null;
  resetDocument({ width, height, pdfBytes: null, pdfName: null, baseCanvas: null, displayScale: 1 });
}

// ------------------------------------------------------------
// Добавление изображений
// ------------------------------------------------------------

/** Зарегистрировать изображение в реестре ассетов. */
export function registerAsset(dataUrl) {
  const id = nextAssetId();
  const img = new Image();
  img.src = dataUrl;
  assets.set(id, { dataUrl, img });
  img.decode?.().catch(() => {});
  return id;
}

/**
 * Вставить изображение на холст.
 * @param {string} dataUrl
 * @param {{x:number,y:number}|null} at — точка вставки (центр), иначе — центр страницы
 */
export function addImageElement(dataUrl, at = null) {
  if (!state.page) return null;
  const assetId = registerAsset(dataUrl);
  const img = assets.get(assetId).img;

  const place = (w, h) => {
    const pw = state.page.width;
    const ph = state.page.height;
    const maxW = pw * 0.55;
    const maxH = ph * 0.55;
    const s = Math.min(maxW / w, maxH / h, 1);
    const ew = Math.max(20, w * s);
    const eh = Math.max(20, h * s);
    const cx = at ? Math.min(Math.max(at.x, ew / 2), pw - ew / 2) : pw / 2;
    const cy = at ? Math.min(Math.max(at.y, eh / 2), ph - eh / 2) : ph / 2;
    const el = {
      id: nextId(),
      type: 'image',
      assetId,
      x: cx - ew / 2,
      y: cy - eh / 2,
      w: ew,
      h: eh,
      radius: 0,
      opacity: 1,
      rotation: 0,
      visible: true,
    };
    addElement(el);
    commit();
    return el;
  };

  if (img.complete && img.naturalWidth) return place(img.naturalWidth, img.naturalHeight);
  return new Promise((resolve) => {
    img.onload = () => resolve(place(img.naturalWidth, img.naturalHeight));
    img.onerror = () => resolve(null);
  });
}

// ------------------------------------------------------------
// Экспорт
// ------------------------------------------------------------

/** Масштаб экспорта: штатная ширина результата ≈ 2000 px. */
export function exportScale() {
  const w = state.page ? state.page.width : 1000;
  return Math.min(6, Math.max(1, 2000 / w));
}

/**
 * Собрать финальное изображение обложки в offscreen-canvas.
 * @param {number} scale масштаб (модель → пиксели)
 */
export async function renderExportCanvas(scale) {
  await ensureFonts();
  const pw = state.page.width;
  const ph = state.page.height;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(pw * scale));
  c.height = Math.max(1, Math.round(ph * scale));
  const ctx = c.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  let base = state.page.baseCanvas;
  if (state.page.pdfBytes) {
    // Перерендериваем страницу PDF в точном масштабе экспорта — максимально чётко
    try {
      base = await renderPage(scale);
    } catch (e) {
      console.warn('Повторный рендер PDF не удался, используем кэш', e);
    }
  }
  drawScene(ctx, { base, showUI: false, cssScale: scale, guides: null, draft: null });
  return c;
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось создать изображение'))), mime, quality);
  });
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function baseName() {
  if (state.page?.pdfName) return state.page.pdfName.replace(/\.pdf$/i, '');
  return 'cover';
}

/** Экспорт обложки в PNG/JPG. */
export async function exportImage(mime) {
  if (!state.page) throw new Error('Сначала откройте PDF или создайте обложку');
  const scale = exportScale();
  const c = await renderExportCanvas(scale);
  const blob = await canvasToBlob(c, mime, mime === 'image/jpeg' ? 0.92 : undefined);
  const ext = mime === 'image/png' ? 'png' : 'jpg';
  download(blob, `${baseName()}_обложка.${ext}`);
  return blob;
}

/**
 * Экспорт PDF:
 *  — если открыт исходник — заменяем первую страницу отрисованной обложкой (остальные не трогаем);
 *  — если обложка «с нуля» — создаём новый одностраничный PDF.
 */
export async function exportPdf() {
  if (!state.page) throw new Error('Сначала откройте PDF или создайте обложку');
  const scale = exportScale();
  const c = await renderExportCanvas(scale);
  const blob = await canvasToBlob(c, 'image/png');
  const pngBytes = new Uint8Array(await blob.arrayBuffer());

  let doc;
  if (state.page.pdfBytes) {
    try {
      doc = await PDFDocument.load(state.page.pdfBytes.slice(), { ignoreEncryption: true });
    } catch (e) {
      console.error(e);
      throw new Error('Не удалось пересобрать исходный PDF');
    }
    if (doc.getPageCount() === 0) throw new Error('В PDF нет страниц');
    // Полностью заменяем страницу 1: удаляем и вставляем новую в нужной ориентации
    doc.removePage(0);
    const page = doc.insertPage(0, [state.page.width, state.page.height]);
    const img = await doc.embedPng(pngBytes);
    page.drawImage(img, { x: 0, y: 0, width: state.page.width, height: state.page.height });
  } else {
    doc = await PDFDocument.create();
    const page = doc.addPage([state.page.width, state.page.height]);
    const img = await doc.embedPng(pngBytes);
    page.drawImage(img, { x: 0, y: 0, width: state.page.width, height: state.page.height });
  }

  const bytes = await doc.save();
  const out = new Blob([bytes], { type: 'application/pdf' });
  download(out, `${baseName()}_обложка.pdf`);
  return out;
}

// ------------------------------------------------------------
// Проект (сохранение / загрузка)
// ------------------------------------------------------------

function u8ToB64(u8) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) {
    s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  }
  return btoa(s);
}

function b64ToU8(b64) {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

/** Сериализовать проект в JSON-строку. */
export function serializeProject() {
  const usedAssets = new Map();
  for (const el of state.elements) {
    if (el.type === 'image' && el.assetId && assets.has(el.assetId)) {
      usedAssets.set(el.assetId, assets.get(el.assetId).dataUrl);
    }
  }
  return JSON.stringify({
    app: 'pdf-cover-editor',
    v: 1,
    page: state.page
      ? {
          width: state.page.width,
          height: state.page.height,
          pdfName: state.page.pdfName,
          pdfBase64: state.page.pdfBytes ? u8ToB64(state.page.pdfBytes) : null,
        }
      : null,
    background: state.background,
    elements: state.elements,
    assets: Object.fromEntries(usedAssets),
  });
}

/** Восстановить проект из JSON-строки. */
export async function loadProject(json) {
  const data = JSON.parse(json);
  if (data.app !== 'pdf-cover-editor') throw new Error('Это не файл проекта редактора обложек');

  // Сначала ассеты — чтобы картинки успели декодироваться
  const entries = Object.entries(data.assets || {});
  for (const [id, dataUrl] of entries) {
    const img = new Image();
    img.src = dataUrl;
    assets.set(id, { dataUrl, img });
    try {
      await img.decode();
    } catch {
      /* картинка отрисуется, когда догрузится */
      img.onload = () => notify({});
    }
  }

  let page = null;
  if (data.page) {
    let pdfBytes = null;
    if (data.page.pdfBase64) {
      pdfBytes = b64ToU8(data.page.pdfBase64);
      try {
        pdfProxy = await pdfjsLib.getDocument({ data: pdfBytes.slice() }).promise;
        const p1 = await pdfProxy.getPage(1);
        const baseScale = Math.min(4, Math.max(1, 1600 / data.page.width));
        const base = await renderPage(baseScale);
        page = {
          width: data.page.width,
          height: data.page.height,
          pdfBytes,
          pdfName: data.page.pdfName,
          baseCanvas: base,
          displayScale: baseScale,
        };
      } catch (e) {
        console.warn('PDF из проекта не открылся', e);
        page = { width: data.page.width, height: data.page.height, pdfBytes: null, pdfName: data.page.pdfName, baseCanvas: null };
      }
    } else {
      page = { width: data.page.width, height: data.page.height, pdfBytes: null, pdfName: null, baseCanvas: null };
    }
  } else {
    page = { width: 1600, height: 2560, pdfBytes: null, pdfName: null, baseCanvas: null };
  }

  resetDocument(page, { background: data.background, elements: data.elements });
}

export function downloadBlob(blob, filename) {
  download(blob, filename);
}

export function clearPdf() {
  pdfProxy = null;
}
