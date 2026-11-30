import { h } from '../../core/dom.js';
import { toastError } from './toast.js';

/** Общая полоса доски и таблицы. Действие возвращает ID успешно обработанных записей. */
export function selectionActions({ config, selected, repaint, refresh, clear, active }) {
  let busy = false;
  async function run(action, rows) {
    if (busy || !active()) return;
    busy = true;
    repaint();
    try {
      const result = await action.run(rows);
      if (!active() || !result?.succeededIds?.length) return;
      for (const id of result.succeededIds) selected.delete(id);
      await refresh();
    } catch (error) {
      if (active()) toastError(error);
    } finally {
      busy = false;
      if (active()) repaint();
    }
  }
  function buttons(rows) {
    const actions = config().actions.filter(a => !a.visible || a.visible(rows));
    return [
      h('b', null, `Выбрано ${rows.length}`),
      ...actions.map(a => h('button', { type: 'button', class: 'btn' + (a.danger ? ' btn-danger' : ''),
        disabled: busy || a.disabled?.(rows), onclick: () => run(a, rows) }, typeof a.label === 'function' ? a.label(rows) : a.label)),
      config().hint?.(rows),
      h('button', { type: 'button', class: 'btn btn-ghost', disabled: busy, onclick: clear }, 'Снять выбор'),
    ];
  }
  function retain(rows) {
    const eligible = new Set(rows.filter(r => !config().can || config().can(r)).map(r => r.id));
    for (const id of selected.keys()) if (!eligible.has(id)) selected.delete(id);
  }
  return { buttons, retain, get busy() { return busy; } };
}
