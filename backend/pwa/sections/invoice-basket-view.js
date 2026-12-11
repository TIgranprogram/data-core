import { api, session } from '../core/api.js';
import { current } from '../core/router.js';
import { money } from '../core/format.js';
import { hint, link, stack } from '../ui/kit/index.js';
import { getInvoice } from './invoice-workspace-api.js';
import { invoiceCurrency, sourceMoney } from './invoice-workspace-state.js';
import { renderBasketLines } from './request-basket-lines.js';
import { basketShell } from './request-baskets.js';

function invoiceHref(id) {
  const route = current();
  const params = new URLSearchParams({ ...route.params, of: 'invoicecard', open: id });
  params.delete('fill');
  params.delete('new');
  return '#' + (route.section === 'invoicebasket' ? 'requests' : route.section) + '?' + params;
}

async function getBasketView(id) {
  const invoice = await getInvoice(id);
  const source = invoice.basketContext;
  if (source?.kind === 'order') {
    try {
      const basket = await api('/supply/baskets/' + encodeURIComponent(source.basketId) + '/orders/' + encodeURIComponent(source.operationId));
      return { invoice, basket, id };
    } catch (error) {
      if (![403, 404].includes(error.status)) throw error;
      return { invoice, id, sourceUnavailable: true };
    }
  }
  return { invoice, id };
}

function rowMoney(row, invoice) {
  if (!session.canMoney) return '';
  const currency = row.currency || invoice?.currency || 'RUB';
  if (currency !== 'RUB') {
    const amount = row.sourceGrossAmount ?? row.sourceLineAmount;
    return amount == null ? '' : sourceMoney(amount, row.currency ? row : invoice);
  }
  const amount = row.lineAmount ?? row.priceHint;
  return amount == null ? '' : money(amount);
}

function body({ invoice, basket, sourceUnavailable }) {
  const source = basket || { id: invoice.id };
  const rows = basket ? basket.requests : invoice.requests;
  const entries = (rows || []).filter(row => !row.deletedAt && row.status !== 'cancelled').map(row => ({ ...row, linked: true }));
  const lines = renderBasketLines(source, { entries, movable: false, showInvoice: false, lineMoney: row => rowMoney(row, basket ? null : invoice) });
  return stack(
    sourceUnavailable ? hint('Исходная корзина недоступна. Показаны доступные позиции счёта.') : null,
    basketShell(source, {
      column: 'invoicebasket', count: entries.length,
      ...(basket ? {} : { title: 'По поставщикам', description: '', foldLabel: 'позиции' }),
      body: entries.length ? lines : hint('Доступных позиций нет.'),
    }),
  );
}

export const invoiceBasket = {
  id: 'invoicebasket', title: 'Позиции счёта', noun: 'состав', popout: false,
  get: getBasketView,
  card: {
    heading: ({ basket }) => basket ? 'Корзина счёта' : 'Позиции счёта',
    headStats: ({ id }) => link({ label: 'К счёту', href: invoiceHref(id) }),
    noHistory: true,
    editable: () => false,
    view: () => [],
    extra: body,
  },
};
