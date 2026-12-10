import { actions, attachCombo, button, fieldRow, stack, textInput } from '../ui/kit/index.js';

const key = name => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru-RU');

export function extraFieldRows(invoice) {
  return (invoice.extraFields || []).map(({ name, value }) => [name, value]);
}

export function buildExtraFields(invoice, { onDelivery } = {}) {
  const initial = invoice.extraFields || [];
  const names = [...new Set(['Доставка', ...(invoice.extraFieldNames || []), ...initial.map(field => field.name)])];
  const options = names.map(name => ({ label: name, value: name }));
  const rows = new Set();
  const list = stack();
  const add = button({ label: 'Добавить поле', onClick: () => append({ name: '', value: '' }, true) });

  function append(item, focus) {
    const name = textInput({ label: 'Название поля', value: item.name, max: 80, placeholder: 'Выберите или введите название' });
    const value = textInput({ label: 'Значение поля', value: item.value, max: 1000 });
    const legacyDelivery = key(item.name) === 'доставка';
    const chooseDelivery = () => {
      if (!onDelivery || legacyDelivery || key(name.value) !== 'доставка' || !rows.has(row)) return;
      if (!value.value.trim()) {
        rows.delete(row);
        document.removeEventListener('scroll', closeOnScroll, true);
        node.remove();
        add.disabled = false;
      }
      onDelivery();
    };
    const combo = attachCombo(name.input, { options, overlay: true, onPick: chooseDelivery });
    const closeOnScroll = event => {
      if (event.target.contains?.(name.input)) combo.close();
    };
    name.el.addEventListener('focusin', () => document.addEventListener('scroll', closeOnScroll, true));
    name.el.addEventListener('focusout', event => {
      if (!name.el.contains(event.relatedTarget)) {
        combo.close();
        document.removeEventListener('scroll', closeOnScroll, true);
      }
    });
    name.input.addEventListener('change', chooseDelivery);
    const row = { name, value, original: item };
    const remove = button({ label: 'Удалить поле', size: 'S', onClick: () => {
      rows.delete(row);
      node.remove();
      add.disabled = false;
      add.focus();
    } });
    const node = fieldRow(name.el, value.el, remove);
    rows.add(row);
    list.append(node);
    add.disabled = rows.size >= 20;
    if (focus) name.focus();
  }

  for (const item of initial) append(item, false);
  const items = () => [...rows].map(({ name, value }) => ({ name: name.value.trim(), value: value.value.trim() }));
  const dirty = () => JSON.stringify(items()) !== JSON.stringify(initial.map(({ name, value }) => ({ name, value })));
  const read = () => {
    if (!dirty()) return undefined;
    const used = new Set();
    for (const { name, value, original } of rows) {
      const id = key(name.value);
      if (id === 'доставка' && (key(original.name) !== id || original.value !== value.value.trim())) {
        name.focus();
        throw new Error('Для стоимости доставки используйте строку «Доставка»');
      }
      if (!id || !value.value.trim() || used.has(id)) {
        (!id || used.has(id) ? name : value).focus();
        throw new Error(used.has(id) ? 'Такое поле уже добавлено' : 'Укажите название и значение дополнительного поля');
      }
      used.add(id);
    }
    return items();
  };
  return { el: stack(list, actions(add)), dirty, read };
}
