import { api, session } from '../core/api.js';
import { newKey } from '../core/write-retry.js';
import { supplyKey } from '../ui/kit/badges.js';
import { draggable } from '../ui/kit/drag.js';
import { field, enhanceSelect, modal, select, toast, toastError } from '../ui/kit/index.js';

const path = '/supply/baskets';
const NEW_BASKET = 'new';
const FORMATION = 'requested';
const ORDER = 'ordered';
const STALE_BASKET = Symbol('stale basket');

export const basketDropSelector = '[data-supply-basket]';

export function basketCommandId() {
  const key = newKey();
  // randomUUID недоступен по HTTP на сетевом адресе.
  return key.includes('-') ? key : [
    key.slice(0, 8), key.slice(8, 12), '4' + key.slice(13, 16),
    '8' + key.slice(17, 20), key.slice(20),
  ].join('-');
}

export const basketCode = (basket) => basket.id.slice(-6).toUpperCase();

export function canMoveBasketRequests(rows) {
  return session.canEdit && session.sees('requests') && rows.length > 0 && rows.every(row =>
    row.id && supplyKey(row) === FORMATION && !row.paid && !row.invoiceId && !row.invoiceNo && !row.invoiceDate && !row.paidAt
    && !(Number(row.receivedQty) > 0) && row.receivedAt == null && row.receivedTo == null);
}

export function basketDropTarget(el) {
  const id = el.dataset.supplyBasket;
  const revision = Number(el.dataset.basketRevision);
  return id && Number.isSafeInteger(revision) && revision > 0 ? { id, revision } : null;
}

export async function moveBasketRequests(rows, source, target, newBasketUid) {
  if (!canMoveBasketRequests(rows) || (target && source?.id === target.id)) return false;
  const requestIds = [...new Set(rows.map(row => row.id))];
  const revisionOf = ({ id, revision }) => ({ id, revision });
  try {
    const result = await api(path + '/request-move', { method: 'POST', body: {
      requestIds, ...(source ? { source: revisionOf(source) } : {}),
      ...(target ? { target: revisionOf(target) } : {}), ...(newBasketUid ? { newBasketUid } : {}),
    } });
    if (result?.requestIds?.length !== requestIds.length || !requestIds.every(id => result.requestIds.includes(id))) {
      throw new Error('Сервер не подтвердил перенос заявок');
    }
    toast('Позиции перемещены');
    return { succeededIds: requestIds, failures: [] };
  } finally {
    window.dispatchEvent(new Event('data-changed'));
  }
}

export function collectBasketAction(rows) {
  if (!canMoveBasketRequests(rows)) return null;
  return { label: `Собрать в корзину (${rows.length})`, run: () => chooseRequestBasket(rows, undefined, undefined, { collect: true }) };
}

export async function chooseRequestBasket(rows, source, onStale, { collect = false } = {}) {
  if (!canMoveBasketRequests(rows)) return false;
  const { items = [] } = await api(path, { fresh: true });
  if (collect) {
    const linked = new Set(items.flatMap(basket => (basket.linkedRequests ?? []).map(row => row.id)));
    if (rows.some(row => linked.has(row.id))) {
      toast('Выберите заявки, которые ещё не входят в корзину.', { tone: 'warn' });
      return false;
    }
  }
  const targets = items.filter(basket => basket.id !== source?.id);
  const label = collect ? 'Корзина' : 'Куда переместить';
  const control = select({ label, value: collect ? NEW_BASKET : '', options: [
    collect ? [NEW_BASKET, 'Новая корзина'] : ['', 'Выберите корзину'],
    ...targets.map(basket => [basket.id, `${basket.name || 'Корзина'} · №${basketCode(basket)}`]),
    ...(!collect ? [[NEW_BASKET, 'Новая корзина']] : []),
    ...(source ? [[FORMATION, 'В «Формировать» без корзины']] : []),
  ] });
  const destination = field(label, control);
  enhanceSelect(control);
  const newUid = basketCommandId();
  const result = await modal({
    title: collect ? `Собрать в корзину (${rows.length})` : 'Переместить позиции',
    body: destination, okText: collect ? 'Собрать' : 'Переместить',
    onOk: async () => {
      if (!control.value) throw new Error('Выберите, куда переместить');
      try {
        return await moveBasketRequests(rows, source, targets.find(basket => basket.id === control.value),
          control.value === NEW_BASKET ? newUid : undefined);
      } catch (error) {
        if (error.status !== 409) throw error;
        return STALE_BASKET;
      }
    },
  });
  if (result === STALE_BASKET) {
    toast('Корзина изменилась. Выберите позиции заново.', { tone: 'warn' });
    await onStale?.();
    return false;
  }
  return result || false;
}

export function bindBasketRequestDrag(el, rows, source, onOrder, handleSel) {
  const canMove = canMoveBasketRequests(rows);
  if (!canMove && !onOrder) return;
  // Группы и строки перехватывают свой жест и не запускают перенос внешней карточки.
  el.dataset.basketDrag = '1';
  const formationTargets = canMove ? [basketDropSelector, '.col[data-key="requested"]'] : [];
  const orderTarget = onOrder ? ['.col[data-key="ordered"]'] : [];
  draggable(el, {
    targetSel: [...formationTargets, ...orderTarget].join(', '), handleSel,
    scroller: () => el.closest('.board'), scrollAxis: 'x',
    canDrop: target => {
      const basket = basketDropTarget(target);
      return basket ? canMove && basket.id !== source.id
        : (canMove && target.dataset.key === FORMATION) || (!!onOrder && target.dataset.key === ORDER);
    },
    onDrop: target => {
      const run = target.dataset.key === ORDER ? onOrder() : moveBasketRequests(rows, source, basketDropTarget(target));
      Promise.resolve(run).catch(toastError);
    },
  });
}
