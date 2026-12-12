/** «⋯» шапки карточки: редкие действия + вид панели (C140: a.sep — черта перед пунктом). */
import { canEditSection } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { setPref } from '../../core/prefs.js';
import { moveMenuFocus } from './pop-menu.js';

/**
 * fillCardMenu({ menuBox, rare, hasTabs, layouts, layoutNow, section, row, body, showView, showForm, doRemove, runAction })
 * Заполняет menuBox кнопкой «⋯» и выпадающим меню.
 */
export function fillCardMenu({ menuBox, rare, hasTabs = false, layouts = [], layoutNow = () => 'one', section, row, body, showView, showForm, doRemove, runAction }) {
  const edit = canEditSection(section);
  const menu = h('div', { class: 'menu', role: 'menu', hidden: true });
  const toggle = h('button', { class: 'btn btn-ghost btn-icon', type: 'button', title: 'Ещё', 'aria-label': 'Ещё действия', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, '⋯');
  const controls = () => [...menu.querySelectorAll('button:not(:disabled)')];
  const away = event => { if (!menuBox.contains(event.target)) setOpen(false); };
  const leave = event => { if (!menuBox.contains(event.relatedTarget)) setOpen(false); };
  function setOpen(open, returnFocus = false, last = false) {
    document.removeEventListener('click', away, true);
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      document.addEventListener('click', away, true);
      controls().at(last ? -1 : 0)?.focus();
    } else if (returnFocus) toggle.focus();
  }
  function dismissFromKeyboard(event) {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false, true);
  }
  toggle.onclick = () => setOpen(menu.hidden, true);
  toggle.onblur = leave;
  toggle.onkeydown = event => {
    if (event.key === 'Escape' && !menu.hidden) { dismissFromKeyboard(event); return; }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    setOpen(true, false, event.key === 'ArrowUp');
  };
  menu.addEventListener('keydown', event => {
    const items = controls();
    if (event.key === 'Escape' || event.key === 'Tab' && event.shiftKey && event.target === items[0]) {
      dismissFromKeyboard(event);
      return;
    }
    moveMenuFocus(event, items);
  });
  menu.addEventListener('focusout', leave);
  const items = hasTabs ? [] : [h('div', { class: 'menu-sub', role: 'presentation' }, 'Вид панели')];
  if (!hasTabs) for (const [k, label] of layouts) {
    const on = layoutNow() === k;
    items.push(h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(on), onclick: () => {
      setPref('panelLayout', k === 'one' ? '' : k);
      setOpen(false, true);
      const y = body.scrollTop;
      showView(row).then(() => {
        body.scrollTop = y;
        if (document.activeElement === document.body) menuBox.querySelector('[aria-haspopup="menu"]')?.focus();
      });
    } }, (on ? '✓ ' : '') + label));
  }
  const acts = [];
  if (edit) {
    let dangerSep = false;
    rare.forEach((a) => {
      if (a.sep) acts.push(h('hr', { class: 'menu-sep' }));
      if (a.danger && !dangerSep) { dangerSep = true; if (!a.sep) acts.push(h('hr', { class: 'menu-sep' })); }
      acts.push(h('button', { type: 'button', role: 'menuitem', class: a.danger ? 'danger' : undefined, onclick: (e) => { setOpen(false, true); runAction(a, e.currentTarget); } }, a.label));
    });
    if (section.duplicate && section.form) acts.push(h('button', { type: 'button', role: 'menuitem', onclick: () => { setOpen(false, true); showForm('create', section.duplicate(row)); } }, 'Дублировать'));
    if (section.remove?.run) acts.push(h('button', { type: 'button', role: 'menuitem', class: 'danger', onclick: () => { setOpen(false, true); doRemove(); } }, 'Удалить'));
  }
  if (acts.length) items.unshift(...acts, h('hr', { class: 'menu-sep' }));
  menu.append(...items);
  menuBox.replaceChildren(toggle, menu);
  return () => setOpen(false);
}
