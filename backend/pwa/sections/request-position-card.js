import { basketLineCaption, basketLinePicture } from './basket-line-details.js';
import { PREFIX, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, money, qty } from '../core/format.js';
import { PRIORITY, badge, supplyKey } from '../ui/kit/badges.js';
import { boardCard } from '../ui/kit/screens/blocks.js';

export const requestHeading = (row) => (row.num ? '№' + row.num + ' · ' : '') + (row.title || row.materialName || row.name || '—');

/** Общая строка позиции в заявках и корзине. */
export function requestPositionBody(row, { title = requestHeading(row), order = '', quantity, showSupplier = true, showInvoice = true, moneyText, details } = {}) {
  const photo = typeof row.photo === 'string' ? row.photo : row.photo?.thumb || row.photo?.url;
  return boardCard({
    title: basketLinePicture(details, title),
    pic: !details && photo ? h('img', { class: 't-pic', src: PREFIX + photo, alt: '', loading: 'lazy', draggable: 'false',
      onerror: (event) => event.target.remove() }) : null,
    sub: [
      quantity ?? (qty(row.qty) + ' ' + (row.unit || '')).trim(), details ? basketLineCaption(details) : null, showSupplier ? row.supplierName : '',
      order, showInvoice ? (row.invoiceNo ? 'Счёт № ' + row.invoiceNo : (['ordered', 'paid'].includes(supplyKey(row)) ? 'Нет № счёта' : '')) : '',
      showInvoice && row.invoiceDate ? date(row.invoiceDate) : '', moneyText ?? (row.priceHint && session.canMoney ? money(row.priceHint) : ''),
    ].filter(Boolean).join(' · '),
    flags: [row.priority === 'urgent' ? badge(PRIORITY, 'urgent') : null],
  });
}
