/** Раскладка таблицы КП по страницам (чистая функция, без pdfkit). Размеры — в пунктах PDF (А4 595.28×841.89). */
export const PAGE_W = 595.28;
export const PAGE_H = 841.89;

/** Безопасные зоны фонов — доля высоты страницы: за ними подпись, печать и шапка фона. */
export const ZONE_FIRST = { top: 0.2, bottom: 0.72 };
export const ZONE_NEXT = { top: 0.04, bottom: 0.7 };

export interface Zone { top: number; bottom: number }

/** Зона текста, заданная бланком (доли высоты); пусто — ZONE_FIRST / ZONE_NEXT. */
export interface ZoneOverride { textTop?: number | null; textBottom?: number | null }
/** Зоны бланков: стр. 1 и стр. 2+. */
export interface Zones { first?: ZoneOverride | null; next?: ZoneOverride | null }

export const zoneOf = (page: number, zones?: Zones): Zone => {
  const base = page === 0 ? ZONE_FIRST : ZONE_NEXT;
  const own = page === 0 ? zones?.first : zones?.next;
  return { top: (own?.textTop ?? base.top) * PAGE_H, bottom: (own?.textBottom ?? base.bottom) * PAGE_H };
};

/**
 * Разбивка строк таблицы по страницам. `startY` — где на стр. 1 начинается таблица (после шапки КП),
 * `headH` — высота заголовка таблицы (повторяется на каждой странице), `tailH` — высота блока «Итого».
 * Строки не разрываются. По возможности переносим последнюю строку вместе с итогом.
 * Возвращает индексы строк по страницам (`pages.length` ≥ 1) и y конца таблицы на последней странице.
 */
export function paginateRows(heights: number[], startY: number, headH: number, tailH: number, zones?: Zones, startPage = 0, breaks: ReadonlySet<number> = new Set()): { pages: number[][]; endY: number } {
  const pages: number[][] = [[]];
  let y = startY + headH;
  const bottom = (p: number) => zoneOf(startPage + p, zones).bottom;
  heights.forEach((h, i) => {
    const p = pages.length - 1;
    if (breaks.has(i) || y + h > bottom(p)) {
      pages.push([]);
      y = zoneOf(startPage + p + 1, zones).top + headH;
    }
    pages[pages.length - 1].push(i);
    y += h;
  });
  const p = pages.length - 1;
  if (y + tailH > bottom(p)) {
    const next = zoneOf(startPage + p + 1, zones);
    const last = pages[p][pages[p].length - 1];
    // Бланк продолжения может иметь меньшую рабочую высоту. Явные разрывы уже учтены выше.
    if (pages[p].length > 1 && next.top + headH + heights[last] <= next.bottom) {
      pages[p].pop();
      pages.push([last]);
      y = next.top + headH + heights[last];
    } else {
      pages.push([]);
      y = next.top;
    }
  }
  return { pages, endY: y };
}

/** Следующая позиция текстового блока высотой `h` с y: влез — тот же лист, нет — начало следующего. */
export function placeBlock(page: number, y: number, h: number, zones?: Zones): { page: number; y: number } {
  if (y + h <= zoneOf(page, zones).bottom) return { page, y };
  return { page: page + 1, y: zoneOf(page + 1, zones).top };
}
