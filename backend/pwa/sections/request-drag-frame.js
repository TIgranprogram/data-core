/** Число позиций остаётся видимым, даже если название точки захвата длинное. */
export const requestDragCaption = (label, count) => count + ' поз. · ' + label;

export function requestDragFrame(element) {
  const caption = element.dataset.dragCaption;
  if (!caption) return undefined;
  return {
    caption,
    source: () => element.matches('.request-basket-position-head') ? element.closest('.tcard') : element,
  };
}
