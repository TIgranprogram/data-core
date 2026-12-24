import { h } from '../core/dom.js';
import { infoCard } from '../ui/kit/screens/blocks.js';
import { posPic } from '../ui/kit/pos-pic.js';
import { table } from '../ui/kit/table.js';
import { session } from '../core/api.js';
import { date, money, qty } from '../core/format.js';
import { isService, needsChoice, nextStep, waitingDesign } from './salesorders-next.js';

// API возвращает total = 0 и для позиций без цены. Учитываем явно заданный ноль.
const priced = x => x.unitPrice != null || x.sourceLine?.lineAmount != null || (x.total != null && x.total !== 0);
export function totalOf(r) {
  if (!session.canMoney) return null;
  const unknown = r.total == null || (r.total === 0 && r.items?.length && !r.items.some(priced));
  return unknown ? 'без цены' : money(r.total);
}

export function offerPicture(value) {
  const url = '/' + String(value || '').replace(/^\//, '');
  const valid = /^\/uploads\/[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(url) && !url.includes('..');
  return posPic(valid ? { url } : null, 'sm');
}

export const offerRegistry = (STATUS, actions) => ({
  actions, subgroup: r => r.objectName?.trim(), countLabel: ' КП',
  label: 'По заказчикам', group: (r) => r.customer?.trim() || 'Без заказчика',
  tabs: (r) => [
    { label: 'Позиции', render: () => table({
      foot: session.canMoney && r.total != null ? [h('tr', null,
        h('th', { colspan: 4, scope: 'row', class: 'right' }, 'Итого'),
        h('td', { class: 'num right' }, h('b', null, totalOf(r))))] : [],
      label: 'Состав КП', empty: { title: 'В КП пока нет позиций' },
      columns: [{ label: 'Фото', pic: true, cls: 'pic-cell part-thumb' }, { label: 'Позиция', wrap: true }, { label: 'Количество', num: true },
        { label: 'Цена', num: true, money: true }, { label: 'Сумма', num: true, money: true }],
      rows: (r.items || []).map((x) => ({ cells: [
        offerPicture(x.photoUrl),
        [x.productName, x.size, x.scopeState === 'excluded' ? 'Исключена из состава' : ''].filter(Boolean).join(' · '),
        [qty(x.quantity), x.unit].filter(Boolean).join(' '),
        session.canMoney && x.unitPrice != null ? money(x.unitPrice) : '—',
        session.canMoney && priced(x) ? money(x.total ?? x.sourceLine?.lineAmount ?? Number(x.quantity) * Number(x.unitPrice)) : '—',
      ] })),
    }) },
    { label: 'Основное', render: () => infoCard({ facts: [
      ['КП', r.title || r.number], ['Объект', r.objectName], ['Дата', date(r.date)], ['Заказчик', r.customer], ['Наша фирма', r.companyName],
      ['Статус', STATUS[r.status]?.label], ['Сумма', session.canMoney ? totalOf(r) : null],
    ] }) },
  ],
});

// Этап договора не отражает готовность отдельных позиций.
function registryLineState(l, o) {
  const cancelled = l.cancelledAt ? 'Отменена' : o.stage === 'cancelled' ? 'Договор отменён' : '';
  const shipped = Number(l.shipped), total = Number(l.qty);
  if (!Number.isFinite(shipped) || shipped <= 0) return cancelled || lineProgress(l);
  const known = Number.isFinite(total) && total > 0;
  if (!cancelled && known && shipped === total) return 'Отгружено';
  const fact = 'Отгружено ' + qty(shipped) + (known ? ' из ' + qty(total) : '');
  const state = cancelled || (known && shipped < total ? lineProgress(l) : '');
  return state && state !== '—' ? fact + ' · ' + state : fact;
}

function remaining(l, o) {
  if (l.cancelledAt || o.stage === 'cancelled' || !Number.isFinite(l.qty) || l.qty <= 0 ||
      !Number.isFinite(l.shipped) || l.shipped < 0 || l.shipped > l.qty) return '—';
  return [qty(l.qty - l.shipped), l.unit].filter(Boolean).join(' ');
}

function lineProgress(l) {
  if (isService(l)) return 'Услуга';
  const work = { waiting: 'Ожидает запуска', work: 'В изготовлении',
    done: 'Задачи изделия выполнены', cancelled: 'Задачи изделия отменены' }[l.workState];
  const state = ({ queue: 'В очереди на проектирование', work: 'Проектирование', paused: 'Проектирование приостановлено',
    done: 'Спроектировано', cancelled: 'Проектирование отменено' })[l.designState];
  if (l.workState === 'cancelled' && ['queue', 'work', 'paused'].includes(l.designState)) return state + ' · ' + work;
  if (work) return work;
  if (state) return state;
  if (waitingDesign(l)) return 'Требуется проектирование';
  if (needsChoice(l)) return 'Требуется подбор изделия';
  return l.designState === 'pending' ? 'Ожидает проектирования' : '—';
}

// Счётчики есть в строке списка, но отсутствуют в деталях. Не переносим их на другой состав заказа.
function registryStep(r, row) {
  if (r.stage === 'closed') return 'Заказ закрыт';
  if (r.stage === 'cancelled') return 'Заказ отменён';
  const contracts = new Set((r.orders || []).map(o => o.id));
  if (!r.key || r.key !== row?.key || r.stage !== row.stage || r.lineCount !== row.lineCount ||
      row.orderIds?.length !== contracts.size || !row.orderIds.every(id => contracts.has(id))) {
    return 'Обновите список заказов';
  }
  return nextStep({ ...row, ...r }).text || 'Проверьте этап заказа';
}

export const orderRegistry = (names) => ({
  openLabel: 'Открыть заказ',
  label: 'По заказчикам', group: (r) => names(r.customers) || 'Без заказчика',
  tabs: (r, row) => [
    { label: 'Позиции', render: () => table({
      label: 'Состав заказа', cls: 'order-registry-lines', empty: { title: 'В заказе пока нет позиций' },
      columns: [
        { label: 'Фото', pic: true, cls: 'pic-cell part-thumb' },
        ...(r.orders?.length > 1 ? [{ label: 'Договор', wrap: true }] : []),
        { label: r.orders?.length === 1 && r.orders[0].orderNo ? 'Позиция · договор ' + r.orders[0].orderNo : 'Позиция', wrap: true },
        { label: 'Количество', num: true }, { label: 'Осталось отгрузить', num: true },
        { label: 'Состояние позиции', wrap: true },
      ],
      rows: (r.orders || []).flatMap((o) => (o.lines || []).map((l) => ({ cells: [
        posPic(l.photo, 'sm', { fallback: [] }), ...(r.orders.length > 1 ? [o.orderNo || '—'] : []), l.title, [qty(l.qty), l.unit].filter(Boolean).join(' '), remaining(l, o), registryLineState(l, o),
      ] }))),
    }) },
    { label: 'Основное', render: () => infoCard({ max: 9, facts: [
      ['№ заказа', r.productionNo || '—'], ['Заказчик', names(r.customers)], ['Договоры', names(r.orderNos)],
      ['Срок', date(r.deadline) || '—'], ['Этап', r.stageLabel || '—'],
      ['Предмет договора', names([...new Set((r.orders || []).map(o => o.title).filter(Boolean))])],
      ['Ответственный', names([...new Set((r.orders || []).map(o => o.responsible).filter(v => typeof v === 'string' && v))])],
      ['Наша фирма', names(r.companyNames)], ['Сумма', session.canMoney && r.amount != null ? money(r.amount) : null],
    ] }) },
    { label: 'Следующий шаг', render: () => infoCard({ facts: [['Следующий шаг', registryStep(r, row)]] }) },
  ],
});
