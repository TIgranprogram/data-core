import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { PRIORITY, supplyKey } from '../ui/kit/badges.js';
import { confirmDlg, field, modal, select, toast, withConfirm } from '../ui/kit/index.js';
import { bulkOrder } from './request-step.js';
import { canMoveBasketRequests, collectBasketAction } from './request-basket-moves.js';
import { applyRequestRows } from './request-bulk-result.js';

const forOrder = (row) => supplyKey(row) === 'requested' && !row.paid && !row.invoiceId;
const forReceipt = (row) => supplyKey(row) === 'paid';
const all = (predicate) => (rows) => session.canEdit && rows.length > 0 && rows.every(predicate);
const allForOrder = all(forOrder);
const allForReceipt = all(forReceipt);

function report(label, { succeededIds, failures }, undo) {
  toast(label + ': ' + succeededIds.length, {
    error: failures.length > 0,
    sub: failures.length ? 'Ошибок: ' + failures.length + '. ' + failures[0] : undefined,
    undo: succeededIds.length ? undo : undefined,
  });
}

async function changePriority(rows) {
  const prior = rows[0].priority || 'normal';
  const options = [['', 'Выберите приоритет'], ...Object.entries(PRIORITY).map(([value, item]) => [value, item.label])];
  const input = select({ label: 'Приоритет', options, value: rows.every((row) => (row.priority || 'normal') === prior) ? prior : '' });
  const priority = await modal({
    title: 'Сменить приоритет', okText: 'Сохранить',
    body: h('div', null, h('p', null, 'Выбрано заявок: ' + rows.length), field('Приоритет', input)),
    onOk: () => { if (!input.value) throw new Error('Выберите приоритет'); return input.value; },
  });
  if (!priority) return;
  const result = await applyRequestRows(rows, (row) => api('/supply/requests/' + row.id, {
    method: 'PATCH', body: { priorityLabel: PRIORITY[priority].label },
  }));
  report('Приоритет «' + PRIORITY[priority].label + '» установлен', result);
  return result;
}

async function trashRequests(rows) {
  const confirmed = await confirmDlg('Удалить выбранные заявки?', 'Заявок в корзину: ' + rows.length + '. Их можно восстановить из корзины.', { okText: 'В корзину', danger: true });
  if (!confirmed) return;
  const result = await withConfirm(() => applyRequestRows(rows, (row) => api('/supply/requests/' + row.id, { method: 'DELETE' })));
  if (!result) return;
  const removed = new Set(result.succeededIds);
  report('Заявок перемещено в корзину', result, async () => {
    const restored = await withConfirm(() => applyRequestRows(rows.filter((row) => removed.has(row.id)), (row) =>
      api('/supply/requests/' + row.id + '/restore', { method: 'POST' })));
    if (restored) {
      report('Заявок восстановлено', restored);
      window.dispatchEvent(new Event('data-changed'));
    }
  });
  return result;
}

export const requestBulk = {
  always: true,
  can: (row) => session.canEdit && (forOrder(row) || forReceipt(row)),
  hint: (rows) => rows.some(forOrder) && rows.some(forReceipt) ? 'Выберите заявки одного статуса' : '',
  actions: [
    { label: 'Заказал у поставщика', visible: allForOrder, run: bulkOrder },
    { label: rows => collectBasketAction(rows)?.label, visible: canMoveBasketRequests, run: rows => collectBasketAction(rows)?.run() },
    { label: 'Сменить приоритет', visible: allForOrder, run: changePriority },
    { label: 'Удалить в корзину', danger: true, visible: (rows) => session.isAdmin && allForOrder(rows), run: trashRequests },
    { label: 'Принять на склад', visible: allForReceipt, run: async (rows) => {
      const { acceptRequestSelection } = await import('./ops.js');
      return acceptRequestSelection('Принять на склад: ' + rows.length, rows);
    } },
  ],
};
