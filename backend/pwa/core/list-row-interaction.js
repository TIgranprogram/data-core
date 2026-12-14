// C121: три производственные таблицы, включая раскрываемые периоды.
const productionTables = new Set(['salesorders', 'design', 'work']);
const control = 'a, button, input, select, textarea, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"]';

export const usesProductionRowKeys = (list) => productionTables.has(list.viewKey);

export function productionRowInteraction(enabled, open) {
  if (!enabled) return { onclick: open };
  return {
    tabindex: '0',
    onclick: (event) => {
      if (!event.target.closest?.(control)) open(event);
    },
    onkeydown: (event) => {
      if (event.target !== event.currentTarget || event.defaultPrevented
          || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) event.currentTarget.click();
    },
  };
}
