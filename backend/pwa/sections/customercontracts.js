import { api, session } from '../core/api.js';
import { date, money, qty } from '../core/format.js';
import { badge } from '../ui/kit/badges.js';
import { infoCard } from '../ui/kit/screens/blocks.js';
import { table } from '../ui/kit/table.js';
import { STAGE } from './order-stage.js';

const customer = r => r.customer?.trim() || 'Без заказчика';
const order = r => String(r.productionNo ?? '').trim() || 'Без заказа';
const amount = r => session.canMoney && r.amount != null ? money(r.amount) : '—';
const positions = r => table({
  label: 'Состав договора',
  empty: { title: 'В договоре пока нет позиций' },
  columns: [
    { label: 'Позиция' }, { label: 'Количество', num: true },
    ...(session.canMoney ? [{ label: 'Сумма', num: true, money: true }] : []),
  ],
  rows: (r.lines || []).map(line => ({ cells: [
    [line.title || '—', line.cancelledAt && 'Отменена'].filter(Boolean).join(' · '),
    [line.qty == null ? '—' : qty(line.qty), line.unit].filter(Boolean).join(' '),
    ...(session.canMoney ? [amount(line)] : []),
  ] })),
});

// У каждого договора свой id, в том числе у нескольких договоров одного заказа.
export const customercontracts = {
  id: 'customercontracts',
  kind: 'Договор с заказчиком',
  title: 'Договоры заказчиков',
  canEdit: () => false,
  get: id => api('/salesorders/' + encodeURIComponent(id)),
  list: {
    path: '/salesorders',
    viewKey: 'customercontracts',
    sortDefault: '-contractDate',
    createLabel: false,
    searchPlaceholder: '№ договора, заказчик, № заказа, предмет…',
    emptyText: 'Договоров заказчиков пока нет.',
    registry: {
      label: 'По заказчикам',
      group: customer,
      openLabel: 'Открыть договор',
      cardSection: 'salesorder',
      tabs: r => [
        { label: 'Позиции', render: () => positions(r) },
        { label: 'Основное', render: () => infoCard({ facts: [
          ['Заказчик', customer(r)], ['Предмет', r.title], ['Наша компания', r.companyName],
          ['№ КП', r.offerNo], ['№ заказа', order(r)], ['Срок изготовления', r.productionDeadline && date(r.productionDeadline)],
          ['Сумма', session.canMoney ? amount(r) : null],
        ] }) },
      ],
    },
    columns: [
      { key: 'orderNo', label: '№ договора', sort: 'orderNo', render: r => r.orderNo || '—' },
      { key: 'contractDate', label: 'Дата', sort: 'contractDate', render: r => r.contractDate ? date(r.contractDate) : '—' },
      { key: 'customer', label: 'Заказчик', sort: 'customer', cls: 'clip', render: customer },
      { key: 'productionNo', label: '№ заказа', sort: 'productionNo', render: order },
      { key: 'companyName', label: 'Наша компания', cls: 'clip md-hide', render: r => r.companyName || '—' },
      { key: 'lineCount', label: 'Поз.', cls: 'num right', render: r => qty(r.lineCount) },
      { key: 'amount', label: 'Сумма', cls: 'num right md-hide', money: true, render: amount },
      { key: 'stage', label: 'Этап', sort: 'stage', render: r => badge(STAGE, r.stage) },
    ],
    card: {
      title: r => [r.orderNo, customer(r)].filter(Boolean).join(' · '),
      sub: r => [order(r), r.title].filter(Boolean).join(' · '),
      side: r => [badge(STAGE, r.stage)],
    },
  },
};
