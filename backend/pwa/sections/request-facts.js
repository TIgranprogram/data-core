import { materialCardLink } from './material-card-link.js';
import { productLink } from './product-link.js';
import { grp, section, table } from '../ui/kit/index.js';
import { h } from '../core/dom.js';
import { session } from '../core/api.js';
import { date, money, qty } from '../core/format.js';
import { badge, COST_CENTER, PRIORITY, SUPPLY_STATUS, supplyKey } from '../ui/kit/badges.js';
import { orderTag } from './requests.js';

export const FACTS = ['Количество', 'Поставщик', 'Сумма с НДС', 'Куда', 'Заказ / заказчик', 'Примечание', 'Ответственный'];
/** Все сведения заявки парами (группы — заголовки grp) для infoCard. */
export const requestPairs = (r) => [
  grp('Заявка'),
  ['Статус', h('div', null, badge(SUPPLY_STATUS, supplyKey(r)), r.priority && r.priority !== 'normal' ? badge(PRIORITY, r.priority) : '')],
  ['Количество', `${qty(r.qty)} ${r.unit || ''}`.trim()],
  ['Куда', [COST_CENTER[r.costCenter] || (r.salesOrderId ? COST_CENTER.order : ''), r.costObject].filter(Boolean).join(' · ')],
  ['Категория', r.categoryName],
  ['Ответственный', r.responsible],
  ['Заказ / заказчик', r.salesOrderId ? h('a', { href: '#salesorders?open=' + r.salesOrderId }, r.orderLabel || orderTag(r)) : r.orderLabel],
  ['Получено', r.status === 'received' ? (r.receivedTo === 'direct' ? 'без склада — сразу в работу / по назначению' : 'на склад') : ''],
  ['Принято', r.receivedQty > 0 ? `${qty(r.receivedQty)} ${r.unit || ''}`.trim() : ''],
  grp('Деньги'),
  ['Сумма с НДС', session.canMoney && r.priceHint ? money(r.priceHint) : ''], ['Статья расхода', session.canMoney ? r.articleName : ''],
  ['В каталоге сейчас', session.canMoney && r.catalogCurrentPrice != null
    ? h('span', { class: 'hint', title: 'Текущая цена в каталоге поставщика — заявка не меняется' },
        money(r.catalogCurrentPrice) + ' ₽',
        r.catalogPriceHistory?.length > 1
          ? section({ title: 'История цены', tone: 'neutral', body: table({ columns: [{ label: 'Дата' }, { label: 'Цена', num: true }, { label: 'Откуда' }],
              rows: r.catalogPriceHistory.map((e) => ({ cells: [date(e.date), money(e.price) + ' ₽', { v: e.source === 'excel' ? 'Excel' : 'заявка', cls: 'muted' }] })) }) })
          : null
      )
    : ''],
  grp('Счёт и поставщик'),
  ['Поставщик', r.supplierName || 'Без поставщика'],
    ...(!r.invoiceId ? [
    ['Наша компания', r.companyName],
    ['Тип счёта', r.invoiceType],
    ['№ счёта', r.invoiceNo],
    ['Дата счёта', r.invoiceDate ? date(r.invoiceDate) : ''],
  ] : []),
  ['Доставка', r.deliveryNote],
  grp('Товар'),
  ['Артикул', r.article],
  ['Цвет', r.color],
  ['Короткое (склад)', r.materialId && r.materialName && r.materialName !== r.title ? r.materialName : ''],
  ['Позиция склада', materialCardLink(r.materialId, r.materialName || 'Открыть товар')],
  ['Ссылка', productLink(r.productUrl)],
  grp('Дополнительно'),
  ['Примечание', r.notes],
];
