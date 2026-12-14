/** Всплывающее меню (DESIGN §4 «Всплывающее меню»): «Настройки» внизу меню (вверх) и меню аватара в шапке (вниз).
 *  На телефоне (≤ 760) — нижний лист с подложкой. Один открытый за раз. Esc / клик вне / выбор пункта закрывают, фокус — на кнопку. */
import { mark } from './mark.js';
import { h } from '../../core/dom.js';
import { icon } from '../icons.js';
import { isTopBodyLayer, mountBodyLayer } from './body-layer.js';

/** Перевод фокуса внутри списка пунктов. Tab остаётся обычным, если меню не удерживает фокус. */
export function moveMenuFocus(event, items, { cycleTab = false } = {}) {
  const { key } = event;
  if ((!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key) && !(cycleTab && key === 'Tab')) || !items.length) return;
  const active = items.indexOf(document.activeElement);
  const backward = key === 'ArrowUp' || (key === 'Tab' && event.shiftKey);
  const last = items.length - 1;
  const next = key === 'Home' ? 0 : key === 'End' ? last
    : active < 0 ? (backward ? last : 0) : (active + (backward ? -1 : 1) + items.length) % items.length;
  event.preventDefault();
  items[next].focus();
}

let current = null;
const isPhone = () => window.matchMedia?.('(max-width: 760px)').matches;

export function closePopMenu(refocus = false) { if (current) current.close(refocus); }

/** groups: [{ title?, items:[{ label, icon?, lead?, href?, onSelect?, danger?, sub?, cls? }], sep?: true }]; head: узел сверху (имя/роль). cls — доп. класс пункта (цвет раздела у «Недавно открытых»). */
export function openPopMenu({ anchor, groups, head, side = 'up', align = 'end', cls = '' }) {
  closePopMenu();
  const phone = isPhone();
  const items = [];
  const done = (refocus) => { close(refocus); };
  const mkItem = (it) => {
    const attrs = { class: 'pm-item' + (it.danger ? ' danger' : '') + (it.cls ? ' ' + it.cls : ''), role: 'menuitem', tabindex: '-1' };
    const kids = [it.lead || (it.icon ? icon(it.icon) : null), h('span', { class: 'pm-lbl' }, it.label)];
    const el = it.href
      ? h('a', { ...attrs, href: it.href, onclick: () => done(false) }, ...kids)
      : h('button', { ...attrs, type: 'button', onclick: (e) => { e.preventDefault(); done(false); it.onSelect?.(); } }, ...kids);
    items.push(el);
    return el;
  };
  const body = [];
  if (phone) body.push(h('div', { class: 'pm-grip', 'aria-hidden': 'true' }));
  if (head) body.push(head);
  groups.filter((g) => g && g.items.some(Boolean)).forEach((g) => {
    body.push(h('div', { class: 'pm-group' + (g.sep ? ' sep' : ''), role: 'group', 'aria-label': g.title || null },
      g.title ? h('div', { class: 'pm-title' }, g.title) : null, ...g.items.filter(Boolean).map(mkItem)));
  });
  const pop = mark(h('div', { class: 'pm ' + cls + (phone ? ' pm-sheet' : ''), role: 'menu', 'aria-label': 'Меню' }, ...body), 'menu');
  const back = phone ? h('div', { class: 'pm-back', onclick: () => done(true) }) : null;
  mountBodyLayer(pop, back);
  anchor.setAttribute('aria-expanded', 'true');
  if (!phone) {
    const r = anchor.getBoundingClientRect();
    const edge = 8;
    const narrow = r.width < 60 && side === 'up';
    if (narrow) pop.classList.add('pm-narrow');
    const above = Math.max(0, Math.min(window.innerHeight - edge, narrow ? r.bottom : r.top - 6) - edge);
    const below = Math.max(0, window.innerHeight - edge - Math.max(edge, r.bottom + 6));
    const height = pop.offsetHeight;
    const preferUp = side === 'up';
    const up = preferUp ? above >= height || above >= below : below < height && above > below;
    const cssMax = Number.parseFloat(getComputedStyle(pop).maxBlockSize);
    const available = up ? above : below;
    pop.style.maxBlockSize = Math.min(available, Number.isFinite(cssMax) ? cssMax : available) + 'px';
    pop.style.overflowY = 'auto';
    pop.style.overscrollBehaviorY = 'contain';
    if (up) pop.style.bottom = Math.max(edge, window.innerHeight - (narrow ? r.bottom : r.top - 6)) + 'px';
    else pop.style.top = Math.max(edge, r.bottom + 6) + 'px';

    const width = pop.offsetWidth;
    const left = narrow ? r.right + edge : preferUp || align === 'start' ? r.left : r.right - width;
    pop.style.left = Math.max(edge, Math.min(left, window.innerWidth - width - edge)) + 'px';
  }
  const onKey = (e) => {
    if (!isTopBodyLayer(pop)) return;
    if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); done(true); return; }
    moveMenuFocus(e, items, { cycleTab: true });
  };
  const onDoc = (e) => { if (isTopBodyLayer(pop) && !pop.contains(e.target) && !anchor.contains(e.target)) done(false); };
  const onResize = () => done(false);
  const outsideTimer = setTimeout(() => document.addEventListener('click', onDoc), 0);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  window.addEventListener('hashchange', onResize);
  function close(refocus) {
    if (current?.pop !== pop) return;
    clearTimeout(outsideTimer);
    document.removeEventListener('click', onDoc);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('hashchange', onResize);
    pop.remove(); back?.remove();
    anchor.setAttribute('aria-expanded', 'false');
    current = null;
    if (refocus) anchor.focus({ preventScroll: true });
  }
  current = { pop, anchor, close };
  items[0]?.focus();
  return close;
}

/** Кнопка-переключатель: повторное нажатие закрывает. */
export const isOpenFor = (anchor) => current?.anchor === anchor;
