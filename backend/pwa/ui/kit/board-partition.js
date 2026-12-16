import { h } from '../../core/dom.js';
import { qty } from '../../core/format.js';

export function boardCheckbox({ label, title, checked, disabled, dataset }) {
  return h('input', { type: 'checkbox', 'aria-label': label, title, checked, disabled, dataset });
}

export function paintBoardGroups(body, column, rows, groupOf, render, prefs) {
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
  if (marked.length && queue.length && partition.prefKey && prefs) {
    bindDivider(body.firstElementChild, partition, prefs);
  }
  for (const region of body.querySelectorAll('[data-board-zone]')) region.scrollTop = scroll.get(region.dataset.boardZone) || 0;
  if (focused) body.querySelector('[data-board-control="' + CSS.escape(focused) + '"]')?.focus();
}

// Запоминаем долю высоты, чтобы на другом экране обе зоны оставались доступны.
function bindDivider(panel, partition, prefs) {
  const grip = panel.querySelector('[data-board-divider]');
  const key = 'bgrp:split:' + partition.prefKey;
  const min = 20, max = 80;
  let value, drag;
  const paint = n => {
    value = Math.min(max, Math.max(min, Math.round(n)));
    panel.style.setProperty('--board-queue', value + 'fr');
    panel.style.setProperty('--board-marked', (100 - value) + 'fr');
    grip.setAttribute('aria-valuenow', String(value));
    grip.setAttribute('aria-valuetext', 'Верхняя часть ' + value + '%');
  };
  const save = () => prefs.set(key, String(value));
  const initial = Number(prefs.get(key));
  paint(initial >= min && initial <= max ? initial : 50);
  grip.tabIndex = 0;
  grip.title = 'Потяните вверх или вниз. Двойной щелчок — поровну';
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-label', 'Высота над разделом «' + partition.label + '»');
  grip.setAttribute('aria-orientation', 'horizontal');
  grip.setAttribute('aria-valuemin', String(min));
  grip.setAttribute('aria-valuemax', String(max));
  grip.addEventListener('pointerdown', e => {
    if (drag || e.button !== 0 || getComputedStyle(panel).display !== 'grid') return;
    const height = panel.children[0].offsetHeight + panel.children[2].offsetHeight;
    if (!height) return;
    e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y: e.clientY, value, height };
  });
  const move = e => {
    if (drag && drag.id === e.pointerId) paint(drag.value + 100 * (e.clientY - drag.y) / drag.height);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return;
    move(e);
    if (drag.value !== value) save();
    drag = null;
  });
  const cancel = () => { if (drag) paint(drag.value); drag = null; };
  grip.addEventListener('lostpointercapture', cancel);
  grip.addEventListener('pointercancel', cancel);
  grip.addEventListener('dblclick', () => { paint(50); save(); });
  grip.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drag) { e.stopPropagation(); cancel(); return; }
    const n = { ArrowUp: value - 5, ArrowDown: value + 5, Home: min, End: max }[e.key];
    if (!Number.isFinite(n) || drag) return;
    e.preventDefault();
    e.stopPropagation();
    paint(n); save();
  });
}
