// ============================================================
// smoke.mjs — сквозной smoke-тест редактора в headless-Chromium
// Запуск: node scripts/smoke.mjs  (dev-сервер должен быть на :5173)
// ============================================================
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { PDFDocument, PDFName } from 'pdf-lib';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = path.resolve('artifacts');
fs.mkdirSync(OUT, { recursive: true });

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ✅ ${name}`);
  else { failures++; console.log(`  ❌ ${name} ${extra}`); }
}

function b64ToBuf(b64) { return Buffer.from(b64, 'base64'); }

const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox'],
  executablePath: await chromium.executablePath(),
  headless: 'shell',
  defaultViewport: { width: 1500, height: 950, deviceScaleFactor: 1 },
});

const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
});
// Автоподтверждение confirm()-диалогов (замена документа)
page.on('dialog', (d) => d.accept());

try {
  console.log('1. Загрузка страницы');
  await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForSelector('#empty-state', { visible: true, timeout: 10000 });
  await page.waitForFunction(() => !!window.__editor, { timeout: 10000 });
  await page.screenshot({ path: path.join(OUT, '01-empty.png') });
  check('пустое состояние отображается', true);

  console.log('2. Создание пустой обложки');
  await page.click('#empty-new-cover');
  await page.waitForSelector('#modal-new:not(.hidden)', { timeout: 5000 });
  await page.click('#new-create');
  await page.waitForFunction(() => {
    const c = document.getElementById('canvas');
    return c && c.style.display !== 'none' && c.width > 100;
  }, { timeout: 5000 });
  const pageSize = await page.evaluate(() => {
    const s = window.__editor.state;
    return s.page ? { w: s.page.width, h: s.page.height } : null;
  });
  check('страница создана (eBook 1600×2560)', pageSize && pageSize.w === 1600 && pageSize.h === 2560, JSON.stringify(pageSize));

  console.log('3. Добавление текста');
  await page.click('[data-tool="text"]');
  const box = await page.$eval('#canvas', (c) => {
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await page.mouse.click(box.x + box.w / 2, box.y + box.h * 0.25);
  await page.waitForFunction(() => window.__editor.state.elements.length === 1, { timeout: 5000 });
  await page.waitForSelector('#props-body textarea', { timeout: 5000 });
  const defaultText = await page.$eval('#props-body textarea', (t) => t.value);
  check('текст создан, поле свойств заполнено', defaultText.includes('Заголовок'), defaultText);

  // Меняем текст через панель свойств
  await page.evaluate(() => {
    const t = document.querySelector('#props-body textarea');
    t.focus();
    t.select();
  });
  await page.type('#props-body textarea', 'Тестовый заголовок');
  await new Promise((r) => setTimeout(r, 700)); // ждём commitSoon
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  const layerName = await page.$eval('.layer .layer-name', (e) => e.textContent);
  check('имень слоя обновилось', layerName.includes('Тестовый заголовок'), layerName);

  console.log('4. Рисование прямоугольника (drag)');
  await page.keyboard.press('r');
  const b2 = await page.$eval('#canvas', (c) => {
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await page.mouse.move(b2.x + b2.w * 0.2, b2.y + b2.h * 0.55);
  await page.mouse.down();
  await page.mouse.move(b2.x + b2.w * 0.5, b2.y + b2.h * 0.7, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__editor.state.elements.length === 2, { timeout: 5000 });
  const rect = await page.evaluate(() => {
    const els = window.__editor.state.elements;
    return els.find((e) => e.type === 'rect');
  });
  check('прямоугольник создан', rect && rect.w > 50 && rect.h > 30, JSON.stringify(rect && { w: rect.w, h: rect.h }));

  console.log('5. Вставка изображения');
  // Генерируем PNG в браузере и сохраняем во временный файл
  const imgDataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 120; c.height = 120;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 120, 120);
    g.addColorStop(0, '#ff8800'); g.addColorStop(1, '#2266ff');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 120, 120);
    return c.toDataURL('image/png');
  });
  const tmpImg = '/tmp/test-img.png';
  fs.writeFileSync(tmpImg, b64ToBuf(imgDataUrl.split(',')[1]));
  const [fileChooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 5000 }),
    page.click('[data-tool="image"]'),
  ]);
  await fileChooser.accept([tmpImg]);
  await page.waitForFunction(() => window.__editor.state.elements.length === 3, { timeout: 8000 });
  const imgEl = await page.evaluate(() => window.__editor.state.elements.find((e) => e.type === 'image'));
  check('изображение вставлено', !!imgEl && imgEl.w > 0, JSON.stringify(imgEl && { w: imgEl.w, h: imgEl.h }));

  console.log('6. Отмена / возврат');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await new Promise((r) => setTimeout(r, 200));
  let n = await page.evaluate(() => window.__editor.state.elements.length);
  check('Ctrl+Z убрал изображение', n === 2, `n=${n}`);
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('z');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await new Promise((r) => setTimeout(r, 200));
  n = await page.evaluate(() => window.__editor.state.elements.length);
  check('Ctrl+Shift+Z вернул изображение', n === 3, `n=${n}`);

  console.log('7. Перемещение элемента мышью');
  const before = await page.evaluate(() => {
    const el = window.__editor.state.elements.find((e) => e.type === 'rect');
    return { id: el.id, x: el.x, y: el.y };
  });
  // центр прямоугольника → перетаскиваем на 60px вправо
  const rectBox = await page.evaluate(() => {
    const el = window.__editor.state.elements.find((e) => e.type === 'rect');
    const s = window.__editor.state.page;
    const r = document.getElementById('canvas').getBoundingClientRect();
    return {
      x: r.x + ((el.x + el.w / 2) / s.width) * r.width,
      y: r.y + ((el.y + el.h / 2) / s.height) * r.height,
    };
  });
  await page.mouse.move(rectBox.x, rectBox.y);
  await page.mouse.down();
  await page.mouse.move(rectBox.x + 60, rectBox.y + 20, { steps: 6 });
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 200));
  const after = await page.evaluate((id) => {
    const el = window.__editor.state.elements.find((e) => e.id === id);
    return { x: el.x, y: el.y };
  }, before.id);
  check('элемент переместился', Math.abs(after.x - before.x) > 5, `${before.x} → ${after.x}`);

  console.log('8. Экспорт PNG');
  const pngB64 = await page.evaluate(async () => {
    const blob = await window.__editor.exportImage('image/png');
    const buf = await blob.arrayBuffer();
    let s = '';
    const u8 = new Uint8Array(buf);
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  });
  const png = b64ToBuf(pngB64);
  check('PNG-сигнатура', png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
  check('PNG не пустой (>100 КБ)', png.length > 100_000, `len=${png.length}`);
  fs.writeFileSync(path.join(OUT, 'export.png'), png);

  console.log('9. Экспорт JPG');
  const jpgB64 = await page.evaluate(async () => {
    const blob = await window.__editor.exportImage('image/jpeg');
    const buf = await blob.arrayBuffer();
    let s = '';
    const u8 = new Uint8Array(buf);
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  });
  const jpg = b64ToBuf(jpgB64);
  check('JPG-сигнатура', jpg[0] === 0xff && jpg[1] === 0xd8, jpg.subarray(0, 4).toString('hex'));
  fs.writeFileSync(path.join(OUT, 'export.jpg'), jpg);

  console.log('10. Экспорт PDF (без исходника — новый документ)');
  const pdfB64 = await page.evaluate(async () => {
    const blob = await window.__editor.exportPdf();
    const buf = await blob.arrayBuffer();
    let s = '';
    const u8 = new Uint8Array(buf);
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  });
  let doc = await PDFDocument.load(b64ToBuf(pdfB64));
  check('PDF создан, 1 страница', doc.getPageCount() === 1, `count=${doc.getPageCount()}`);
  const p0 = doc.getPage(0).getSize();
  check('размер страницы 1600×2560', Math.abs(p0.width - 1600) < 1 && Math.abs(p0.height - 2560) < 1, JSON.stringify(p0));
  fs.writeFileSync(path.join(OUT, 'export-blank.pdf'), b64ToBuf(pdfB64));

  console.log('11. Открытие PDF-файла (2 страницы)');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  const [pdfChooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 5000 }),
    page.evaluate(() => document.getElementById('pdf-input').click()),
  ]);
  await pdfChooser.accept(['/tmp/test.pdf']);
  await page.waitForFunction(
    () => window.__editor.state.page && window.__editor.state.page.pdfName === 'test.pdf',
    { timeout: 15000 },
  );
  const docInfo = await page.evaluate(() => ({
    name: window.__editor.state.page.pdfName,
    w: window.__editor.state.page.width,
    hasBytes: !!window.__editor.state.page.pdfBytes,
    base: !!window.__editor.state.page.baseCanvas,
  }));
  check('PDF открыт: имя/размер/байты/рендер', docInfo.name === 'test.pdf' && Math.abs(docInfo.w - 595) < 1 && docInfo.hasBytes && docInfo.base, JSON.stringify(docInfo));
  await page.screenshot({ path: path.join(OUT, '02-pdf-open.png') });

  console.log('12. Экспорт PDF с заменённой первой страницей');
  await page.evaluate(() => {
    // небольшой текст для проверки рендера поверх PDF
    const s = window.__editor.state;
    s.elements = [{
      id: 'eltest', type: 'text', x: 40, y: 60, w: 515, text: 'НОВАЯ ОБЛОЖКА',
      family: 'Oswald', size: 64, weight: 700, italic: false, color: '#ffffff',
      align: 'center', lineHeight: 1.15, letterSpacing: 0, outlineWidth: 3, outlineColor: '#111111',
      shadow: { color: 'rgba(0,0,0,.5)', blur: 10, x: 0, y: 4 },
      opacity: 1, rotation: 0, visible: true,
    }, ...s.elements];
    window.__editor.commit();
    window.__editor.requestDraw();
  });
  await new Promise((r) => setTimeout(r, 300));
  const pdf2B64 = await page.evaluate(async () => {
    const blob = await window.__editor.exportPdf();
    const buf = await blob.arrayBuffer();
    let s = '';
    const u8 = new Uint8Array(buf);
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  });
  doc = await PDFDocument.load(b64ToBuf(pdf2B64));
  check('в экспорте 2 страницы (вторая не тронута)', doc.getPageCount() === 2, `count=${doc.getPageCount()}`);
  const ep0 = doc.getPage(0).getSize();
  check('первая страница 595×842', Math.abs(ep0.width - 595) < 1 && Math.abs(ep0.height - 842) < 1, JSON.stringify(ep0));
  // Содержимое страниц: 0-я заменена (нет исходного текста), 1-я исходная
  const pageText = (idx) => {
    try {
      const c = doc.getPage(idx).node.get(PDFName.of('Contents'));
      const refs = c && typeof c.asArray === 'function' ? c.asArray() : [c];
      let out = '';
      for (const r of refs) {
        const st = doc.context.lookup(r);
        if (!st || typeof st.getContents !== 'function') continue;
        let raw = Buffer.from(st.getContents());
        if (raw[0] === 0x78) raw = zlib.inflateSync(raw); // FlateDecode
        out += raw.toString('latin1');
      }
      return out;
    } catch (e) { return `ERR:${e.message}`; }
  };
  // pdf-lib кодирует текст в hex — ищем hex-представление надписи
  const hexOf = (s) => Buffer.from(s, 'latin1').toString('hex');
  const t0 = pageText(0).toLowerCase();
  const t1 = pageText(1).toLowerCase();
  check('страница 1 заменена (нет исходного текста)', !t0.includes(hexOf('Original page 1')), t0.slice(0, 80));
  check('страница 2 исходная (текст сохранён)', t1.includes(hexOf('Original page 2')), t1.slice(0, 80));
  fs.writeFileSync(path.join(OUT, 'export-with-cover.pdf'), b64ToBuf(pdf2B64));

  console.log('13. Сохранение/загрузка проекта');
  const proj = await page.evaluate(() => window.__editor.serializeProject());
  const projObj = JSON.parse(proj);
  check('проект: PDF-байты внутри', !!projObj.page?.pdfBase64, `pdf=${!!projObj.page?.pdfBase64}`);
  // Ассеты проверяем на живом документе с картинкой (после открытия PDF элементы очищаются)
  const projProj = await page.evaluate(async () => {
    // вставляем картинку заново и сериализуем
    const el = document.createElement('canvas');
    el.width = el.height = 4;
    const ctx = el.getContext('2d');
    ctx.fillStyle = '#f00';
    ctx.fillRect(0, 0, 4, 4);
    const { addImageElement } = await import('/src/pdfio.js');
    await addImageElement(el.toDataURL('image/png'), null);
    const json = window.__editor.serializeProject();
    window.__editor.state.elements.pop(); // убираем тестовый элемент
    window.__editor.commit();
    return json;
  });
  const projProjObj = JSON.parse(projProj);
  check('проект: ассеты картинок внутри', Object.keys(projProjObj.assets || {}).length >= 1, `assets=${Object.keys(projProjObj.assets || {}).length}`);

  console.log('14. Скриншоты финального состояния');
  await page.screenshot({ path: path.join(OUT, '03-final.png') });
} catch (err) {
  failures++;
  console.log('  ❌ Исключение:', err.message);
  try { await page.screenshot({ path: path.join(OUT, '99-error.png') }); } catch {}
}

console.log('\nОшибки страницы:', errors.length ? '' : 'нет');
errors.slice(0, 15).forEach((e) => console.log('  •', e));
if (errors.length) failures += errors.length;

await browser.close();
console.log(failures === 0 ? '\n🎉 Все проверки пройдены' : `\n⚠️ Провалено проверок: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
