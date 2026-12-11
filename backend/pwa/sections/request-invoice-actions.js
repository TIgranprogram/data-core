import { session } from '../core/api.js';
import { patch } from '../core/router.js';
import { orderedBasketRoute } from './request-ordered-basket.js';
import { supplyKey } from '../ui/kit/badges.js';
import { requestInvoiceOperation, takeInvoiceOperation } from './invoice-workspace-state.js';

export function invoiceBasketAction(rows) {
  const id = rows[0]?.invoiceId;
  if (!id || !session.canEdit || !session.canMoney || !rows.every(row => row.invoiceId === id
    && row.invoiceStatus === 'draft' && row.invoiceCanAttach === true && !row.invoicePartial
    && !String(row.invoiceNo ?? '').trim() && !row.invoiceRequiresPaymentDate && !row.invoicePaymentState
    && !row.paid && !row.paidAt && !(Number(row.receivedQty) > 0) && !(Number(row.receiptOrderedQty) > 0))) return null;
  const source = rows[0].basketOrder;
  const sameBasket = source?.id && source.operationId && rows.every(row =>
    row.basketOrder?.id === source.id && row.basketOrder.operationId === source.operationId);
  return { label: sameBasket ? 'Открыть в корзине' : 'Изменить позиции счёта', kind: 'secondary',
    title: sameBasket ? 'Открыть исходную корзину' : 'Редактировать позиции черновика',
    run: () => {
      takeInvoiceOperation(id);
      const target = sameBasket
        ? orderedBasketRoute({ basketId: source.id, operationId: source.operationId }, id)
        : { of: 'invoicecard', open: id, new: undefined, draftLines: '1', fill: undefined };
      patch(target, { replace: false });
      return false;
    } };
}

/** Любой вход оплаты ведёт в единую правую форму; переход сам деньги не записывает. */
export function invoiceActions(rs, { standalone = false } = {}) {
  const id = rs[0]?.invoiceId;
  if (!id || !session.canEdit) return [];
  const keys = rs.map(supplyKey);
  const open = () => patch({ of: 'invoicecard', open: id, new: undefined, draftLines: undefined, fill: undefined });
  if (rs.some(r => r.invoicePartial)) return [{ label: 'Открыть счёт', kind: 'ghost', title: 'Видимые позиции счёта', run: open }];
  const pending = rs.some(r => r.invoiceRequiresPaymentDate || r.invoicePaymentState === 'date_required');
  const list = [];
  if (!pending && session.canMoney && rs.some(r => r.invoiceStatus === 'draft' && r.invoiceCanAttach === true)) {
    list.push({ label: 'Привязать счёт', kind: 'primary', run: () => { requestInvoiceOperation(id, 'attach'); open(); return false; } });
    const basket = standalone ? invoiceBasketAction(rs) : null;
    if (basket) list.push(basket);
    return list;
  }
  const canPay = keys.includes('ordered') && rs.some(r => r.invoiceStatus === 'issued' || (!r.invoiceStatus && r.invoiceCanAttach !== true && r.invoiceCanReceive !== false));
  if ((pending || canPay) && session.canMoney) list.push({ label: pending ? 'Заполнить дату' : 'Добавить оплату', kind: 'primary', title: pending ? 'Заполнить фактическую дату подтверждённой оплаты' : 'Внести фактическую дату и сумму', run: () => { requestInvoiceOperation(id, 'payment'); open(); return false; } });
  if (rs.some(row => row.invoiceCanReceive ?? (supplyKey(row) === 'paid'))) list.push({ label: 'Принять', kind: list.length ? 'secondary' : 'primary', title: 'Открыть счёт и принять позиции на склад', run: open });
  list.push({ label: 'Открыть счёт', kind: 'ghost', title: 'Все позиции и реквизиты счёта', run: open });
  return list;
}
