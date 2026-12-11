import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { stockLookup } from '../core/stock-list.js';
import { actions, attachCombo, button, stack, textInput, toastError } from '../ui/kit/index.js';
import { busyBtn } from '../ui/kit/busy.js';

export function stockCreateName(onUseExisting, initial) {
  const name = { key: 'name', label: 'Короткое название', required: true, max: 300, span: 3,
    hint: 'Для списков и фильтров: «Болт мебельный, M8х40, DIN 603»' };
  return onUseExisting ? [name, { key: 'similarStock', type: 'widget', label: '', wide: true,
    widget: () => ({ el: stack(), value: '' }), mount: form => attachExisting(form, onUseExisting, initial) }] : [name];
}

function attachExisting(form, onUseExisting, initial) {
  const name = form.input('name');
  const field = textInput({ label: 'Похожие позиции', placeholder: 'Название или артикул' });
  const selection = h('div', { role: 'status' });
  const details = h('div', { class: 'muted small', hidden: true });
  const commands = actions();
  form.input('similarStock').el.append(field.el, selection, details, commands);
  let options = [], load, picked, searched = false;
  const combo = attachCombo(field.input, { options: () => options, onPick: candidate => {
    picked = candidate;
    draw();
    void api('/stock/items/' + encodeURIComponent(candidate.value)).then(row => {
      if (picked !== candidate || !details.isConnected) return;
      const description = [row.assortment && 'Размер: ' + row.assortment,
        row.materialGrade && 'Марка: ' + row.materialGrade, row.standardRef && 'Стандарт: ' + row.standardRef].filter(Boolean);
      details.hidden = !description.length;
      details.textContent = description.join(' · ');
    }, () => {});
  } });
  const fetchOptions = () => {
    if (!load) load = stockLookup().then(items => {
      options = items.filter(row => row.materialId || row.id).map(row => ({
        value: String(row.materialId || row.id), label: row.name, category: row.categoryName, unit: row.unit,
        sub: [row.article && 'Арт. ' + row.article, row.categoryName, row.unit].filter(Boolean).join(' · '),
      }));
      if (field.input.isConnected) combo.refresh();
    }).catch(error => { load = null; toastError(error, 'поиск похожих позиций'); });
  };
  const suggestQuery = () => {
    if (!searched) field.value = name.value.replace(/(?:[МM]\s*)?\d+(?:[.,]\d+)?(?:\s*[×хx*]\s*\d+(?:[.,]\d+)?)+/gi, '').replace(/[,;\s]+$/, '').trim();
  };
  suggestQuery();
  name.addEventListener('input', suggestQuery);
  field.input.addEventListener('focus', fetchOptions);
  field.input.addEventListener('input', () => { searched = true; picked = null; draw(); void fetchOptions(); });

  function draw() {
    details.hidden = true;
    selection.textContent = picked ? [picked.label, picked.sub].filter(Boolean).join(' · ') : '';
    if (!picked) { commands.replaceChildren(); return; }
    const candidate = picked;
    const use = button({ label: 'Использовать существующую', size: 'S', onClick: async () => {
      if (use.disabled) return;
      const idle = busyBtn(use);
      try { await onUseExisting(candidate); }
      catch (error) { toastError(error, 'использовать существующую позицию'); }
      finally { idle(); }
    } });
    const template = button({ label: 'Заполнить из шаблона', kind: 'ghost', size: 'S', onClick: () => {
      for (const [key, value] of [['categoryName', candidate.category], ['unit', candidate.unit]]) {
        if (value && !form.manual(key) && (!form.get(key) || (key === 'unit' && !initial?.unit && form.get(key) === 'шт'))) {
          form.set(key, value, { auto: true, src: 'Похожие позиции', notifyInput: false });
        }
      }
      selection.textContent = 'Шаблон применён. Проверьте категорию и единицу.';
      name.focus();
    } });
    commands.replaceChildren(use, template);
  }
}
