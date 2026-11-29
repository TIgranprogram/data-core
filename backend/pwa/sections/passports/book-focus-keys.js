/**
 * C141: метки блоков листа для «Сначала» — чистые правила без DOM.
 * У блока атрибут `data-focus` может перечислять несколько ключей через пробел:
 * так одна таблица габаритов отвечает за «размеры», рост, вес, места и площадку.
 */
export function focusMatches(el, key) {
  return String(el?.dataset?.focus || '').split(/\s+/).includes(String(key));
}

/**
 * Какая страница считается текущей: последняя, чей верх не ниже линии чтения.
 * Считаем по фактическим координатам: у прокручиваемой области есть padding,
 * и по offsetTop подсветка отставала на одну страницу.
 */
export function currentPageIndex(tops, line = 40) {
  let index = 0;
  (tops || []).forEach((top, i) => { if (Number.isFinite(top) && top <= line) index = i; });
  return index;
}