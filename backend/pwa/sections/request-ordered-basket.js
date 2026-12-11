import { api, canUseRequestCart, session } from '../core/api.js';
import { getInvoice, getInvoiceBasketOrder } from './invoice-workspace-api.js';
import { permissions } from './invoice-workspace-state.js';
import { bulkLines } from './request-cart-output.js';

const prefix = 'order';

export function orderedBasketKey(source, invoiceId) {
  return [prefix, source.basketId, source.operationId, invoiceId].join(':');
}

export function orderedBasketRef(key) {
  if (!String(key || '').startsWith(prefix + ':')) return null;
  const [, basketId, operationId, invoiceId, extra] = key.split(':');
  if (!basketId || !operationId || !invoiceId || extra !== undefined) throw new Error('Некорректная ссылка на заказанную корзину');
  return { basketId, operationId, invoiceId };
}

export function orderedBasketRoute(source, invoiceId) {
  return { of: 'requestcart', open: orderedBasketKey(source, invoiceId), fill: 'edit', draftLines: undefined, new: undefined };
}

function checkSource(invoice, ref) {
  const source = invoice.basketContext;
  if (source?.kind !== 'order' || String(source.basketId) !== ref.basketId || source.operationId !== ref.operationId) {
    throw new Error('Состав счёта изменился. Откройте корзину с доски заново.');
  }
}

function fromInvoice(key, invoice, source, ref) {
  checkSource(invoice, ref);
  const byId = new Map((source.requests || []).map(row => [String(row.id), row]));
  const supplier = { supplierId: invoice.supplierId || null, supplierName: invoice.supplierName || '' };
  const lines = (invoice.requests || []).filter(row => !row.deletedAt && row.status !== 'cancelled');
  const financeSupported = (!invoice.currency || invoice.currency === 'RUB') && !invoice.vatMode &&
    !Object.keys(invoice.financialLines || {}).length;
  return {
    ...source, ...supplier, id: key, basketId: ref.basketId, operationId: ref.operationId,
    invoiceId: ref.invoiceId, revision: invoice.version, orderedEditor: true,
    orderedEditable: permissions(invoice, session).basketEditable && !!supplier.supplierId && financeSupported,
    orderedCanAdd: canUseRequestCart() && !lines.some(row => row.salesOrderId || row.salesOrderLineId),
    rows: [], linkedRequests: lines.map(row => ({ ...byId.get(String(row.id)), ...row, ...supplier })),
  };
}

export async function readOrderedBasket(key, ref = orderedBasketRef(key)) {
  const invoice = await getInvoice(ref.invoiceId);
  checkSource(invoice, ref);
  const source = await getInvoiceBasketOrder(invoice);
  return fromInvoice(key, invoice, source, ref);
}

export async function saveOrderedBasket(base, body) {
  const ref = orderedBasketRef(base.id);
  const saved = await api('/supply/invoices/' + encodeURIComponent(ref.invoiceId) + '/draft-basket', {
    method: 'PATCH', noWait: true, body: { basketId: ref.basketId, operationId: ref.operationId, ...body },
  });
  return fromInvoice(base.id, saved, base, ref);
}

export function orderedBasketChanges(base, rows, linkedEdits, numberOf) {
  const items = bulkLines(rows, numberOf).map(({ materialId, qty, note }) => ({
    materialId, qty, ...(note ? { notes: note } : {}),
  }));
  if (items.some(item => item.notes?.length > 2000 || !Number.isFinite(item.qty))) return null;
  return {
    version: base.revision,
    edits: linkedEdits.filter(edit => !edit.detach && edit.qty !== undefined)
      .map(({ requestId, expectedQty, qty }) => ({ requestId, expectedQty, qty })),
    removeIds: linkedEdits.filter(edit => edit.detach).map(edit => edit.requestId),
    items,
  };
}
