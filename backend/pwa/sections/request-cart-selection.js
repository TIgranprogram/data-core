import { h } from '../core/dom.js';
import { actions, button, select, stack, textInput, toast } from '../ui/kit/index.js';
import { hasPipeOrder, orderLength, pipeOrder } from './request-cart-pipe-input.js';
import { supplierGroup } from './request-supplier-groups.js';

export function catalogSelection({ row, numberOf, draft, linkedRows, length, editable, changed, addButton, input }) {
  const name = row.name;
  const lines = () => [...draft.rows, ...linkedRows.values()].filter(line => {
    const chosenLength = length?.();
    const matchesVariant = !row.linkedIds || (line.linked ? row.linkedIds.has(line.id) : !row.variantOnly);
    return matchesVariant && line.materialId === row.materialId && (!chosenLength || Number(line.orderLengthM || line.pipe?.lengthM) === chosenLength);
  });
  let active;
  const choose = select({ label: 'Позиция в корзине: ' + name, onChange: index => {
    active = index === '' ? undefined : lines()[Number(index)];
    refresh();
  } });
  const control = textInput({ inputmode: 'decimal', short: true });
  control.input.setAttribute('aria-label', 'В корзине: ' + name);
  const unit = h('span');
  const minus = button({ label: '−', title: 'Уменьшить: ' + name, size: 'S', onClick: () => change(-1) });
  const plus = button({ label: '+', title: 'Увеличить: ' + name, size: 'S', onClick: () => change(1) });
  minus.setAttribute('aria-label', 'Уменьшить: ' + name);
  plus.setAttribute('aria-label', 'Увеличить: ' + name);
  const counter = actions(minus, control.input, unit, plus);
  counter.classList.add('k-cart-counter');
  const unlink = button({ label: 'Отвязать', title: 'Убрать из корзины, сохранив заявку', size: 'S', onClick: () => commit(0) });
  const el = stack(choose, counter, unlink);
  el.classList.add('k-cart-selection');
  const quantity = () => numberOf(active?.qty);
  function refresh() {
    const current = lines();
    if (!current.includes(active)) active = current.length === 1 ? current[0] : undefined;
    addButton.hidden = row.variantOnly || current.length > 0;
    el.hidden = !current.length;
    if (input) input.el.hidden = row.variantOnly || current.length > 0;
    choose.hidden = current.length < 2;
    if (!choose.hidden) {
      choose.replaceChildren(new Option('Выберите позицию (' + current.length + ')', ''), ...current.map((line, i) => new Option([
        '№' + (i + 1), supplierGroup(line).label, [line.qty, line.unit || row.unit].join(' '),
        line.orderLengthM ? 'хлыст ' + line.orderLengthM + ' м' : '', line.linked ? 'заявка №' + (line.num || line.id) : '',
      ].filter(Boolean).join(' · '), String(i))));
      choose.value = active ? String(current.indexOf(active)) : '';
    }
    counter.hidden = !active;
    const locked = !active || !editable(active) || active.linked && active.cuttingLocked;
    minus.disabled = plus.disabled = control.input.disabled = !!locked;
    unlink.hidden = !(active?.linked && active.cuttingLocked && editable(active));
    control.value = active?.qty ?? '';
    unit.textContent = active?.unit || row.unit || '';
  }
  function commit(value) {
    if (!active || !lines().includes(active) || !editable(active) || active.linked && active.cuttingLocked && value !== 0) return;
    if (value !== 0 && (value == null || hasPipeOrder(active) && pipeOrder(active, value)?.[active.pipe.unitMode] !== value)) {
      toast('Проверьте количество и длину хлыста', { error: true }); refresh(); return;
    }
    if (value > 0) active.qty = value;
    else if (active.linked) linkedRows.delete(active.id);
    else draft.rows = draft.rows.filter(line => line !== active);
    if (!value && input) input.value = 1;
    changed(value);
    refresh();
    if (!value) (el.hidden ? addButton : active ? minus : choose).focus({ preventScroll: true });
  }
  function change(direction) {
    const value = quantity();
    if (value == null) return;
    const step = hasPipeOrder(active) && active.pipe.unitMode === 'metres' ? orderLength(active) : 1;
    commit(Math.max(0, Number((value + direction * step).toPrecision(15))));
  }
  control.input.addEventListener('change', () => {
    const raw = control.value.trim();
    commit(/^0+(?:[.,]0+)?$/.test(raw) ? 0 : numberOf(raw));
  });
  control.input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); control.input.blur(); if (!el.hidden) control.input.focus(); }
  });
  refresh();
  return { el, refresh, focus: () => (active ? plus : choose).focus({ preventScroll: true }) };
}
