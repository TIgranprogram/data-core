// «Что дальше» по заказу для карточки доски (ORDERS-BOARD). Чистая функция, без DOM.
// Возвращает { text, tone, btn?: { label, href | stage } }; stage — смена этапа (кнопка только при праве правки).
import { plural } from '../core/format.js';

const q = encodeURIComponent;

export const liveLines = (o) => (o.lines || []).filter(l => !l.cancelledAt);
export const isService = l => l.lineType === 'service' || l.matchStatus === 'none' || ['service', 'work'].includes(l.product?.kind);
export const waitingDesign = l => !isService(l) && l.lineType === 'new_product' && !l.productId && !l.product?.id;
export const needsChoice = l => !isService(l) && !waitingDesign(l)
  && (l.unassigned || l.matched === false || l.matchStatus === 'auto');

/** Учитываем состояние каждой строки договора, а не общее число строк в заказе. */
export function distribution(r) {
  const active = (r.orders || [r]).filter(o => ['new', 'production'].includes(o.stage || 'new')
    && !o.archived && !o.activeArchiveVersion);
  const lines = active.flatMap(liveLines);
  const empty = active.filter(o => !liveLines(o).length);
  const choice = lines.filter(needsChoice);
  const waiting = lines.filter(waitingDesign);
  return { empty, choice, waiting, ready: active.length > 0 && !empty.length && !choice.length && !waiting.length };
}

/** Счётчики с сервера (могут отсутствовать — тогда считаем нулём). */
export function orderCounts(r) {
  const c = r?.counts || {};
  return {
    unassigned: Math.max(0, (Number(r?.unassignedCount) || 0) - (Number(r?.waitingDesignCount) || 0)),
    waiting: Number(r?.waitingDesignCount) || 0,
    design: Number(c.design) || 0,
    requests: Number(c.requests) || 0,
    work: Number(c.inWork ?? c.work) || 0,
    reserved: Number(c.reservations ?? c.reserved) || 0,
    shipments: Number(c.shipments) || 0,
  };
}

export function isLate(r, today = new Date().toISOString().slice(0, 10)) {
  const d = r?.deadline || r?.shipDate;
  return !!d && !['shipped', 'closed', 'cancelled'].includes(r.stage) && String(d).slice(0, 10) < today;
}

/** C075 / C118 W4: на «Готов» и «Отгружено» следующий шаг — паспорта. Вход один: вкладка «Документы» карточки заказа. */
function passportsStep(r, k) {
  const href = `#salesorders?open=${k}&tab=pass`;
  return { text: 'Паспорта заказа', tone: 'muted', btn: { label: 'Паспорта заказа', href } };
}

export function nextStep(r) {
  const k = q(r.key || r.id || '');
  const n = orderCounts(r);
  const open = { label: 'Открыть заказ', href: `#salesorders?open=${k}` };
  let s;
  if (r.stage === 'new' && (!r.lineCount || r.emptyContractCount > 0)) s = { text: 'Добавьте позиции', tone: 'neg', btn: { ...open, label: '+ Позиция', href: open.href + '&tab=add' } };
  else if (n.unassigned > 0 && ['new', 'production'].includes(r.stage)) s = { text: `Распределите ${n.unassigned} поз.: выберите изделие или услугу`, tone: 'neg', btn: { label: 'Распределить', href: `#salesorders?open=${k}&tab=distribute` } };
  else if (n.waiting > 0 && ['new', 'production'].includes(r.stage)) s = { text: `Ждут проектировщика: ${n.waiting}`, tone: 'muted', btn: open };
  else if (r.stage === 'new' && n.design > 0 && r.orderIds?.length === 1) s = { text: `Проектирование: ${n.design} ${plural(n.design, 'задача', 'задачи', 'задач')} в работе`, tone: 'muted', btn: { label: 'В проектирование', href: `#design?orderId=${q(r.orderIds[0])}` } };
  else if (r.stage === 'new') s = { text: 'Проверьте позиции и задачи проектирования', tone: 'muted', btn: open };
  else if (r.stage === 'production' && n.requests > 0) s = { text: `Ждём материалы: ${n.requests} ${plural(n.requests, 'заявка', 'заявки', 'заявок')}`, tone: 'muted', btn: { label: 'Заявки', href: `#requests?q=${k}` } };
  else if (r.stage === 'production' && n.work > 0) s = { text: `Изготовление: ${n.work} ${plural(n.work, 'задание', 'задания', 'заданий')} в работе`, tone: 'muted', btn: r.orderIds?.length === 1 ? { label: 'Работа', href: `#work?orderId=${q(r.orderIds[0])}` } : r.orderIds?.length ? open : { label: 'Работа', href: `#work?q=${k}` } };
  else if (r.stage === 'production' && r.readiness?.ready) s = { text: 'Всё готово — отметьте готовность к отгрузке', tone: 'ok', btn: { label: 'Готов к отгрузке', stage: 'ready' } };
  else if (r.stage === 'production') s = { text: 'Не готово: см. «Готовность» в заказе', tone: 'muted', btn: open };
  else if (r.stage === 'ready') s = passportsStep(r, k);
  else if (r.stage === 'partly') s = { text: 'Отгружено частично — досдайте остаток', tone: 'muted', btn: { label: 'Отгрузка', href: `#salesorders?open=${k}&tab=ship` } };
  else if (r.stage === 'shipped') s = passportsStep(r, k);
  else s = { text: '', tone: 'muted' };
  if (r.stagesDiffer && s.text) s.text += ' (у договоров разные этапы)';
  if (r.priority === 'urgent' && isLate(r)) s.late = 'Срок прошёл';
  return s;
}
