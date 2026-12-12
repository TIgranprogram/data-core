import { basketLineCaption, basketLinePicture } from './basket-line-details.js';
import { session } from '../core/api.js';
import { date, money, qty } from '../core/format.js';
import { PRIORITY, badge, supplyKey } from '../ui/kit/badges.js';
import { boardCard } from '../ui/kit/screens/blocks.js';
import { pic } from '../ui/kit/stock-pic.js';

export const requestHeading = (row) => (row.num ? '№' + row.num + ' · ' : '') + (row.title || row.materialName || row.name || '—');

/** Общая строка позиции в заявках и корзине. */
export function requestPositionBody(row, { title = requestHeading(row), order = '', quantity, showSupplier = true, showInvoice = true, moneyText, details } = {}) {
  return boardCard({
    title: basketLinePicture(details, title),
    pic: !details ? pic(row.photo, { cls: 't-pic' }) : null,
    sub: [
      quantity ?? (qty(row.qty) + ' ' + (row.unit || '')).trim(), details ? basketLineCaption(details) : null, showSupplier ? row.supplierName : '',
      order, showInvoice ? (row.invoiceNo ? 'Счёт № ' + row.invoiceNo : (['ordered', 'paid'].includes(supplyKey(row)) ? 'Нет № счёта' : '')) : '',
      showInvoice && row.invoiceDate ? date(row.invoiceDate) : '', moneyText ?? (row.priceHint && session.canMoney ? money(row.priceHint) : ''),
    ].filter(Boolean).join(' · '),
    flags: [row.priority === 'urgent' ? badge(PRIORITY, 'urgent') : null],
  });
}
