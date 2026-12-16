import { captureRequestSession, session } from '../core/api.js';
import { patch } from '../core/router.js';
import { orderedBasketRoute } from './request-ordered-basket.js';
import { supplyKey } from '../ui/kit/badges.js';
import { busyBtn } from '../ui/kit/busy.js';
import { toast, toastError } from '../ui/kit/index.js';
import { getInvoice } from './invoice-workspace-api.js';
import { permissions, requestInvoiceOperation, takeInvoiceOperation } from './invoice-workspace-state.js';

export function invoiceBasketAction(rows) {
  const id = rows[0]?.invoiceId;
  if (!id || !session.canEdit || !session.canMoney || !rows.every(row => row.invoiceId === id
    && row.invoiceStatus === 'draft' && row.invoiceCanAttach === true && !row.invoicePartial
    && !String(row.invoiceNo ?? '').trim() && !row.invoiceRequiresPaymentDate && !row.invoicePaymentState
    && !row.paid && !row.paidAt && !(Number(row.receivedQty) > 0) && !(Number(row.receiptOrderedQty) > 0))) return null;
  return { label: 'Открыть в редакторе корзины',
    run: async event => {
      const locationBefore = location.hash;
      const request = captureRequestSession();
      const done = busyBtn(event.currentTarget, null, { delay: 250 });
      try {
        const invoice = await getInvoice(id, { fresh: true, signal: request.signal });
        request.check();
        if (location.hash !== locationBefore) return false;
        if (invoice?.id !== id || !permissions(invoice, session).basketEditable) {
          toast('Состав черновика больше недоступен для правки', { tone: 'warn' });
          return false;
        }
        // На доске могут быть загружены только строки исходной корзины.
        takeInvoiceOperation(id);
        patch(orderedBasketRoute(invoice.basketContext, id), { replace: false });
      } catch (error) {
        if (!error.sessionCancelled) toastError(error, 'открыть состав черновика');
      } finally { done(); }
      return false;
    } };
}

/** Любой вход оплаты ведёт в единую правую форму; переход сам деньги не записывает. */
export function invoiceActions(rs) {
  const id = rs[0]?.invoiceId;
  if (!id || !session.canEdit) return [];
  const keys = rs.map(supplyKey);
  const open = () => patch({ of: 'invoicecard', open: id, new: undefined, draftLines: undefined, fill: undefined });
  if (rs.some(r => r.invoicePartial || r.maxHistory)) return [{ key: 'open', label: 'Открыть счёт', kind: 'ghost', title: 'Видимые позиции счёта', run: open }];
  const pending = rs.some(r => r.invoiceRequiresPaymentDate || r.invoicePaymentState === 'date_required');
  const list = [];
  if (!pending && session.canMoney && rs.some(r => r.invoiceStatus === 'draft' && r.invoiceCanAttach === true)) {
    list.push({ label: 'Привязать счёт', kind: 'primary', run: () => { requestInvoiceOperation(id, 'attach'); open(); return false; } });
    return list;
  }
  const canPay = keys.includes('ordered') && rs.some(r => r.invoiceStatus === 'issued' || (!r.invoiceStatus && r.invoiceCanAttach !== true && r.invoiceCanReceive !== false));
  if ((pending || canPay) && session.canMoney) list.push({ label: pending ? 'Заполнить дату' : 'Добавить оплату', kind: 'primary', title: pending ? 'Заполнить фактическую дату подтверждённой оплаты' : 'Внести фактическую дату и сумму', run: () => { requestInvoiceOperation(id, 'payment'); open(); return false; } });
  if (rs.some(row => row.invoiceCanReceive ?? (supplyKey(row) === 'paid'))) list.push({ key: 'receive', label: 'Принять', kind: list.length ? 'secondary' : 'primary', title: 'Открыть счёт и принять позиции на склад', run: open });
  list.push({ key: 'open', label: 'Открыть счёт', kind: 'ghost', title: 'Все позиции и реквизиты счёта', run: open });
  return list;
}
