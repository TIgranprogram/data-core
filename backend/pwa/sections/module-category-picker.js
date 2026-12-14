import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { busyBlock, failBlock, hint, link, select } from '../ui/kit/index.js';

/** Один источник категорий для формы модуля и создания из состава. */
export async function moduleCategoryOptions() {
  const result = await api('/categories', { query: { type: 'module' } });
  const rows = Array.isArray(result) ? result : result?.items;
  if (!Array.isArray(rows)) throw new Error('Список категорий не получен.');
  return rows.map(row => ({ value: String(row.id || row._id || ''), label: row.name || row.fullPath || 'Категория' }))
    .filter(option => option.value);
}

export function moduleCategoryPicker(initial, onChange = () => {}) {
  const el = h('div');
  let chosen = String(initial ?? '');
  let input;
  const refresh = async () => {
    input = null;
    onChange('');
    el.replaceChildren(busyBlock('категории модулей'));
    try {
      const options = await moduleCategoryOptions();
      if (!options.length) {
        const canAdd = session.canEdit && session.sees('dicts');
        el.replaceChildren(hint('Категорий модулей пока нет.', 'warn'), canAdd
          ? link({ label: 'Добавить категорию модуля', href: '#dicts?d=moduleCategories&of=dict&new=1' })
          : hint('За добавлением категории обратитесь к администратору.'));
        return;
      }
      if (!options.some(option => option.value === chosen)) chosen = '';
      input = select({ options: [['', 'Выберите категорию'], ...options], label: 'Категория модуля', value: chosen,
        onChange: (value) => { chosen = value; onChange(chosen); } });
      el.replaceChildren(input);
      onChange(chosen);
    } catch (error) {
      el.replaceChildren(error?.status === 403
        ? hint('У вашей роли нет доступа к категориям модулей.', 'warn')
        : failBlock(error, refresh, { text: 'Не загрузились категории модулей' }));
    }
  };
  void refresh();
  return {
    el, focus: () => input?.focus(),
    get id() { return input?.value ?? ''; },
    get value() { return input?.value ? JSON.stringify(input.value) : ''; },
    set value(value) {
      chosen = String(value ?? '');
      if (input) { input.value = chosen; onChange(input.value); }
    },
  };
}
