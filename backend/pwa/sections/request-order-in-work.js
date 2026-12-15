import { api, captureRequestSession, session } from '../core/api.js';
import { supplyKey } from '../ui/kit/badges.js';
import { boardCheckbox } from '../ui/kit/board-partition.js';
import { toastError } from '../ui/kit/toast.js';

const pending = new Set();
const mongoId = /^[a-f\d]{24}$/iu;

export const isOrderInWork = rows => rows.length > 0 && rows.every(row => row.orderInWork === true);

function orderWorkIdentity(rows) {
  if (!session.canEdit || !session.sees('requests') || !rows.length ||
      rows.some(row => supplyKey(row) !== 'ordered' || row.invoicePartial)) return null;
  const invoiceId = rows[0].invoiceId;
  if (invoiceId) return mongoId.test(invoiceId) && rows.every(row => row.invoiceId === invoiceId &&
    (!row.invoiceStatus || ['draft', 'issued'].includes(row.invoiceStatus))) ? { invoiceId } : null;
  if (rows.some(row => row.invoiceId || !mongoId.test(row.id || ''))) return null;
  return { requestIds: [...new Set(rows.map(row => row.id))].sort() };
}

export function orderInWorkBox(rows, refresh) {
  const identity = orderWorkIdentity(rows);
  if (!identity) return null;
  let checked = isOrderInWork(rows);
  let mixed = !checked && rows.some(row => row.orderInWork === true);
  const key = identity.invoiceId || identity.requestIds.join(',');
  const input = boardCheckbox({ checked, dataset: { boardControl: 'work:' + key, orderInWork: '' },
    title: 'Показать карточку в зоне «В работе»', label: 'В работе' });
  input.indeterminate = mixed;
  input.addEventListener('change', async () => {
    const orderInWork = input.checked;
    if (pending.has(key) || !orderWorkIdentity(rows)) { input.checked = checked; input.indeterminate = mixed; return; }
    const request = captureRequestSession('PATCH');
    const focused = document.activeElement === input;
    input.disabled = true;
    pending.add(key);
    try {
      const saved = await api('/supply/requests/order-in-work', { method: 'PATCH', noWait: true, signal: request.signal,
        body: { ...identity, orderInWork } });
      request.check();
      if (saved?.orderInWork !== orderInWork) throw new Error('Сервер не подтвердил отметку.');
      checked = orderInWork;
      mixed = false;
    } catch (error) {
      input.checked = checked;
      input.indeterminate = mixed;
      if (!error.sessionCancelled) {
        toastError(error, 'изменить отметку «В работе»');
        await refresh?.();
      }
    } finally {
      pending.delete(key);
      input.disabled = false;
      if (focused && input.isConnected && document.activeElement === document.body) input.focus({ preventScroll: true });
    }
  });
  return input;
}
