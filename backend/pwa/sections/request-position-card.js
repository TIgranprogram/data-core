import { basketLineCaption, basketLinePicture, positionThumbnail } from './basket-line-details.js';
import { session } from '../core/api.js';
import { date, money, qty } from '../core/format.js';
import { PRIORITY, badge, supplyKey } from '../ui/kit/badges.js';
import { boardCard } from '../ui/kit/screens/blocks.js';

export const requestHeading = (row) => (row.num ? '№' + row.num + ' · ' : '') + (row.title || row.materialName || row.name || '—');

// При частичной приёмке qty хранит остаток, после последней партии — её количество.
export function requestQuantity(row) {
  const received = Number(row.receivedQty);
  const amount = row.status === 'received' && Number.isFinite(received) && received > 0 ? received : row.qty;
  return (qty(amount) + ' ' + (row.unit || '')).trim();
}

export function requestRemovalText(row) {
  const question = `Удалить заявку ${requestHeading(row)}?`;
  if (row.receivedTo === 'direct') return question;
  const received = Number(row.receivedQty);
  const full = row.status === 'received';
  if (!full && !(Number.isFinite(received) && received > 0)) return question;
  const ordered = Number(row.receiptOrderedQty) || received + Number(row.qty);
  const amount = !full && Number.isFinite(ordered) && ordered > received
    ? ` Принято ${qty(received)} из ${qty(ordered)}${row.unit ? ' ' + row.unit : ''}.` : '';
  return question + amount + ' Приход на склад по ней останется — при необходимости отмените его в «Движениях».';
}

/** Общая строка позиции в заявках и корзине. */
export function requestPositionBody(row, { title = requestHeading(row), order = '', quantity, showSupplier = true, showInvoice = true, moneyText, details } = {}) {
  return boardCard({
    title: details ? basketLinePicture(details, title, row) : title,
    pic: !details ? positionThumbnail(row, 't-pic') : null,
    sub: [
      quantity ?? (qty(row.qty) + ' ' + (row.unit || '')).trim(), details ? basketLineCaption(details) : null, showSupplier ? row.supplierName : '',
      order, showInvoice ? (row.invoiceNo ? 'Счёт № ' + row.invoiceNo : (['ordered', 'paid'].includes(supplyKey(row)) ? 'Нет № счёта' : '')) : '',
      showInvoice && row.invoiceDate ? date(row.invoiceDate) : '', moneyText ?? (row.priceHint && session.canMoney ? money(row.priceHint) : ''),
    ].filter(Boolean).join(' · '),
    flags: [row.priority === 'urgent' ? badge(PRIORITY, 'urgent') : null],
  });
}
