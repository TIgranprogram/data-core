import { h } from '../../core/dom.js';
import { makeResizable } from '../resizer.js';
import { mark } from './mark.js';
import { button } from './index.js';

let nextId = 0;

/** Общая левая панель. Поля остаются в DOM, поиск и кнопка доступны в обоих состояниях. */
export function filterPanel({ key, fields, search, content, quick, quickCategory, quickApplied, quickBefore, count = 0, reset, remember = true }) {
  const id = 'list-filters-' + ++nextId;
  const pref = 'dc:filters:open:' + key;
  const mobile = () => matchMedia('(max-width: 720px)').matches;
  let open = false;
  try { open = remember && !mobile() && localStorage.getItem(pref) === '1'; } catch { /* приватный режим */ }
  const toggle = button({ label: 'Фильтры', size: 'S', onClick: () => setOpen(!open) });
  toggle.setAttribute('aria-controls', id);
  const close = () => { if (!setOpen(false)) toggle.focus(); };
  const side = h('aside', { class: 'list-side', id, 'aria-label': 'Фильтры' },
    h('div', { class: 'ls-head' }, h('b', null, 'Фильтры'), button({ label: 'Закрыть', kind: 'ghost', size: 'S', onClick: close })),
    h('div', { class: 'ls-body' }, fields),
    h('div', { class: 'ls-foot' }, button({ label: 'Показать', kind: 'primary', onClick: close })));
  const quickSide = quickBefore && quick ? h('div', { class: 'k-catalogue-side' }) : null;
  if (quickSide) quickBefore.before(quickSide);
  if (remember) makeResizable(side, { prefKey: 'filterW', edge: 'right', label: 'Ширина панели фильтров' });
  const shade = h('div', { class: 'ls-shade', onclick: close });
  const grid = h('div', { class: 'ls-grid' }, side, h('div', { class: 'ls-main' }, content));
  const quickWrap = quick ? h('div', { class: 'k-filter-quick' }, quick) : null;
  const categoryHome = quickCategory?.parentElement;
  const categoryNext = quickCategory?.nextSibling;
  quickCategory?.addEventListener('click', () => { if (!open) toggle.focus(); });
  // C266: «Сбросить всё» — вверху рядом с «Фильтры», не внизу панели (сливалось с текстом)
  const tools = h('div', { class: 'filter-tools' }, toggle, reset || null, search, quickApplied);
  const el = h('div', { class: 'filter-layout', onkeydown: (e) => {
    if (e.key === 'Escape' && open && !e.defaultPrevented) { e.stopPropagation(); close(); }
  } }, tools, quickWrap, grid, shade);
  function sync() {
    const active = document.activeElement;
    const keepFocus = !!quickSide && (quick?.contains(active) || quickApplied?.contains(active));
    if (quickSide) {
      if (open && quick.parentElement !== quickSide) quickSide.append(...[quickApplied, quick].filter(Boolean));
      if (!open) {
        if (quickApplied && quickApplied.parentElement !== tools) tools.append(quickApplied);
        if (quick.parentElement !== quickWrap) quickWrap.append(quick);
      }
    }
    side.hidden = shade.hidden = !open;
    side.classList.toggle('open', open);
    grid.classList.toggle('filters-closed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    if (quickWrap && categoryHome) {
      const target = open ? categoryHome : quickApplied ? tools : quickWrap;
      if (quickCategory.parentElement !== target) target.insertBefore(quickCategory, open ? categoryNext : quickApplied || quickWrap.firstChild);
    }
    if (keepFocus) active.focus({ preventScroll: true });
    return keepFocus;
  }
  function setOpen(value) {
    open = value;
    if (remember && !mobile()) { try { localStorage.setItem(pref, open ? '1' : '0'); } catch { /* приватный режим */ } }
    const restored = sync();
    if (open && mobile() && !restored) side.querySelector('button')?.focus();
    return restored;
  }
  function setCount(n) { toggle.textContent = 'Фильтры' + (n ? ' · ' + n : ''); }
  setCount(count);
  sync();
  return { el: mark(el, 'filter'), side, close, setCount };
}
