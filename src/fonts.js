// ============================================================
// fonts.js — список шрифтов и гарантированная их загрузка
// ============================================================

// Подключаемые через npm-пакеты @fontsource (бандлятся Vite'ом локально)
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/playfair-display/400.css';
import '@fontsource/playfair-display/700.css';
import '@fontsource/oswald/500.css';
import '@fontsource/oswald/700.css';
import '@fontsource/bebas-neue/400.css';
import '@fontsource/caveat/700.css';

/** Доступные семейства (для выпадающих списков и рендера на canvas). */
export const FONTS = [
  { family: 'Playfair Display', label: 'Playfair Display — антиква' },
  { family: 'Inter', label: 'Inter — гротеск' },
  { family: 'Oswald', label: 'Oswald — узкий' },
  { family: 'Bebas Neue', label: 'Bebas Neue — заглавный' },
  { family: 'Caveat', label: 'Caveat — рукописный' },
  { family: 'Georgia', label: 'Georgia' },
  { family: 'Verdana', label: 'Verdana' },
  { family: 'Trebuchet MS', label: 'Trebuchet MS' },
  { family: 'Arial', label: 'Arial' },
  { family: 'Times New Roman', label: 'Times New Roman' },
  { family: 'Courier New', label: 'Courier New' },
];

/**
 * Дождаться загрузки всех шрифтов, чтобы canvas отрисовывал текст
 * именно тем шрифтом, а не подменным (fallback).
 */
export async function ensureFonts() {
  try {
    const jobs = [];
    for (const { family } of FONTS) {
      for (const weight of [400, 500, 600, 700]) {
        jobs.push(document.fonts.load(`${weight} 40px "${family}"`).catch(() => {}));
      }
    }
    await Promise.all(jobs);
    await document.fonts.ready;
  } catch {
    /* игнорируем — продолжаем с системными шрифтами */
  }
}

/** CSS-строка для ctx.font. */
export function fontString(el) {
  const style = el.italic ? 'italic ' : '';
  const weight = el.weight || 400;
  return `${style}${weight} ${el.size}px "${el.family}", sans-serif`;
}
