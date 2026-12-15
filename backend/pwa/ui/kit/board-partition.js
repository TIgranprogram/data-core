import { h } from '../../core/dom.js';
import { qty } from '../../core/format.js';

export function boardCheckbox({ label, title, checked, disabled, dataset }) {
  return h('input', { type: 'checkbox', 'aria-label': label, title, checked, disabled, dataset });
}

export function paintBoardGroups(body, column, rows, groupOf, render) {
  const grouped = new Map();
  for (const row of rows) {
    const group = groupOf(row), key = group?.key || '';
    if (!grouped.has(key)) grouped.set(key, { group, rows: [] });
    grouped.get(key).rows.push(row);
  }
  const order = ([key, { group }]) => key ? Number(!!group.sortLast) : 2;
  const groups = [...grouped].sort((a, b) => order(a) - order(b))
    .map(([key, { group, rows }]) => ({ rows, cards: render(key, group, rows) }));
  const { partition } = column;
  if (!partition) return body.replaceChildren(...groups.flatMap(group => group.cards));
  const scroll = new Map([...body.querySelectorAll('[data-board-zone]')].map(zone => [zone.dataset.boardZone, zone.scrollTop]));
  const focused = body.contains(document.activeElement) ? document.activeElement.dataset.boardControl : null;
  const queue = [], marked = [];
  for (const group of groups) (partition.includes(group.rows) ? marked : queue).push(...group.cards);
  const zone = (name, label, cards) => h('div', { class: 'col-body', 'data-board-zone': name, role: 'group', 'aria-label': label }, ...cards);
  body.replaceChildren(...(marked.length ? [h('div', { 'data-board-partition': true },
    zone('queue', 'Очередь: ' + column.label, queue),
    h('div', { 'data-board-divider': true }, partition.label, h('span', { class: 'num' }, qty(marked.length))),
    zone('marked', partition.label, marked))] : queue));
  for (const region of body.querySelectorAll('[data-board-zone]')) region.scrollTop = scroll.get(region.dataset.boardZone) || 0;
  if (focused) body.querySelector('[data-board-control="' + CSS.escape(focused) + '"]')?.focus();
}
