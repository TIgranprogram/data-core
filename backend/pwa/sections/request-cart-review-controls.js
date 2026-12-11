import { basketLineLabel } from './basket-line-facts.js';
import { h } from '../core/dom.js';
import { toggle } from '../ui/kit/guide.js';
import { actions, button, iconButton } from '../ui/kit/index.js';

// Одна панель выбора для всех групп поставщиков. Выбор служит только удалению из состава.
export function reviewSelection(removable, removeMany) {
  const boxes = new Map();
  const selected = new Set();
  const selectAll = toggle({ label: 'Выбрать все' });
  const all = selectAll.querySelector('input');
  const bulk = button({ label: 'Убрать выбранные', kind: 'ghost', size: 'S', disabled: true,
    onClick: () => { if (selected.size) removeMany([...selected]); } });
  function sync() {
    all.indeterminate = selected.size > 0 && selected.size < removable.length;
    all.checked = selected.size === removable.length;
    bulk.disabled = !selected.size;
    bulk.textContent = selected.size ? 'Убрать выбранные (' + selected.size + ')' : 'Убрать выбранные';
  }
  all.addEventListener('change', () => {
    selected.clear();
    for (const [row, box] of boxes) {
      box.checked = all.checked;
      if (all.checked) selected.add(row);
    }
    sync();
  });
  const bar = actions(selectAll, bulk);
  bar.classList.add('k-cart-review-selection');
  return { bar, cell(row, position) {
    if (!removable.includes(row)) return position;
    const label = 'Выбрать: ' + basketLineLabel(row);
    const check = toggle({ label: '' });
    const box = check.querySelector('input');
    box.setAttribute('aria-label', label);
    boxes.set(row, box);
    box.addEventListener('change', () => {
      if (box.checked) selected.add(row); else selected.delete(row);
      sync();
    });
    const first = actions(check, position);
    first.classList.add('k-cart-review-choice');
    return first;
  } };
}

// Шаг труб — один хлыст; существующий обработчик поля пересчитывает его в метры.
export function reviewQuantity(input, row, numberOf, remove, unit) {
  if (input.input.disabled) return input.el;
  function adjust(delta) {
    const current = numberOf(input.value);
    if (current == null) { input.focus(); return; }
    const next = Number((current + delta).toPrecision(15));
    if (next <= 0) { remove(row); return; }
    input.value = String(next);
    input.input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const step = (delta, text, label) => iconButton({ icon: text, label: label + ': ' + basketLineLabel(row), size: 'S', onClick: () => adjust(delta) });
  const control = actions(step(-1, '−', 'Уменьшить количество'), input.input, unit ? h('span', null, unit) : null, step(1, '+', 'Увеличить количество'));
  control.classList.add('k-cart-counter');
  return control;
}
