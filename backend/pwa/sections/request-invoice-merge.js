import { api, session } from '../core/api.js';
import { basketPath } from './request-basket-product.js';
import { supplyKey } from '../ui/kit/badges.js';
import { draggable } from '../ui/kit/drag.js';
import { toastError } from '../ui/kit/index.js';
import { bulkOrder } from './request-step.js';
import { requestDragFrame } from './request-drag-frame.js';
import { basketCommandId, basketDropNotice, basketDropSelector, basketDropTarget, canMoveBasketRequests, moveBasketRequests } from './request-basket-moves.js';

export const mergeInvoiceTarget = '[data-ordered-invoice]';
const dropTargets = new WeakMap();
const invoicePath = id => '/supply/invoices/' + encodeURIComponent(id);
const formation = '.col[data-key="requested"]';
const invoiceDropRejected = () => basketDropNotice('Выберите открытый черновик того же поставщика.', { tone: 'warn', notice: false, ms: 1600 });
const eligible = row => row.id && row.supplierId && row.invoiceId && supplyKey(row) === 'ordered' &&
  row.invoiceStatus === 'draft' && row.invoiceCanAttach === true && !row.invoicePartial &&
  !String(row.invoiceNo ?? '').trim() && !row.invoiceRequiresPaymentDate && !row.invoicePaymentState &&
  !row.paid && !row.paidAt && !(Number(row.receivedQty) > 0) && !(Number(row.receiptOrderedQty) > 0);

function matches(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    new Set(actual).size === actual.length && expected.every(id => actual.includes(id));
}

function isTarget(rows) {
  return rows.length > 0 && rows.every(row => eligible(row) && row.supplierId === rows[0].supplierId);
}

export function registerMergeTarget(element, rows, changed) {
  const first = rows[0];
  if (isTarget(rows)) {
    dropTargets.set(element, { id: first.invoiceId, supplierId: first.supplierId, rows, changed });
  }
}

export async function attachFreeDraft({ targetId, supplierId, requestIds, expectedTarget, origin }) {
  const fresh = await api(invoicePath(targetId), { fresh: true });
  const active = (fresh.requests || []).filter(row => !row.deletedAt && row.status !== 'cancelled');
  const targetRequestIds = active.map(row => row.id);
  if (fresh.id !== targetId || fresh.status !== 'draft' || fresh.supplierId !== supplierId || fresh.partial ||
      String(fresh.no ?? '').trim() || !matches(targetRequestIds, expectedTarget) ||
      !Number.isInteger(fresh.version) || fresh.version < 0) {
    throw Object.assign(new Error('Счёт изменился. Обновите список позиций.'), { status: 409 });
  }
  const body = { version: fresh.version, operationId: basketCommandId(), requestIds, targetRequestIds,
    ...(origin ? { sourceBasketId: origin.id, sourceOperationId: origin.operationId } : {}) };
  return postExact(invoicePath(targetId) + '/attach-free-draft', body, response =>
    response?.targetInvoiceId === targetId && matches(response.requestIds, requestIds) && Number.isInteger(response.version));
}

export function freeInvoiceDrop(rows, origin) {
  const supplierId = rows[0]?.supplierId;
  if (!session.canEdit || !session.canMoney || !supplierId || rows.some(row => row.supplierId !== supplierId || row.invoiceId)) return null;
  if (origin && (!origin.id || !origin.operationId || rows.some(row =>
    row.basketOrder?.id !== origin.id || row.basketOrder?.operationId !== origin.operationId ||
    supplyKey(row) !== 'ordered' || row.invoiceNo || row.invoiceDate || row.invoicePartial || row.maxHistory ||
    row.paid || row.paidAt || Number(row.receivedQty) > 0 || Number(row.receiptOrderedQty) > 0))) return null;
  const inWork = target => origin && target?.supplierId === supplierId &&
    (rows.some(row => row.orderInWork) || target.rows.some(row => row.orderInWork));
  const targetFor = element => {
    const target = dropTargets.get(element);
    return target?.supplierId === supplierId && !inWork(target) ? target : null;
  };
  let busy = false;
  return {
    selector: mergeInvoiceTarget,
    canDrop: element => !busy && targetFor(element) !== null,
    onReject: element => inWork(dropTargets.get(element))
      ? basketDropNotice('Сначала снимите отметку «В работе».', { tone: 'warn', notice: false, ms: 2200 })
      : invoiceDropRejected(),
    async onDrop(element) {
      const target = targetFor(element);
      if (!target || busy) return;
      busy = true;
      try {
        await attachFreeDraft({ targetId: target.id, supplierId, origin, requestIds: rows.map(row => row.id),
          expectedTarget: target.rows.map(row => row.id) });
        basketDropNotice('Добавлено в счёт: ' + rows.length);
      } catch (error) {
        if (error.status === 409 || !error.status || error.status >= 500) target.changed();
        toastError(error, 'добавить заявки в счёт');
      } finally { busy = false; }
    },
  };
}

async function postExact(path, body, valid) {
  const send = async () => {
    const response = await api(path, { method: 'POST', noWait: true, body });
    if (!valid(response)) throw new Error('Сервер не подтвердил перенос.');
    return response;
  };
  try { return await send(); }
  catch (error) {
    if (error.sessionCancelled || (error.status > 0 && error.status < 500 && ![408, 429].includes(error.status))) throw error;
    return send();
  }
}

export async function mergeDraftLines({ sourceId, targetId, origin, moveRequestIds, expectedSource, expectedTarget }) {
  const base = { mode: 'basketDraft', targetId,
    ...(origin ? { sourceBasketId: origin.id, sourceOperationId: origin.operationId } : {}) };
  const subset = moveRequestIds.length !== expectedSource.length;
  const query = { ...base, ...(subset ? { moveRequestIds: moveRequestIds.join(',') } : {}) };
  const preview = await api(invoicePath(sourceId) + '/merge-preview', { fresh: true, query });
  const { source, target } = preview || {};
  if (source?.id !== sourceId || target?.id !== targetId || !matches(source.requestIds, expectedSource) ||
      !matches(target.requestIds, expectedTarget) || ![source.version, target.version].every(value => Number.isInteger(value) && value >= 0)) {
    const error = new Error('Состав счетов изменился. Обновите доску и выберите счета заново.');
    error.status = 409;
    throw error;
  }
  const body = { ...base, operationId: basketCommandId(), sourceVersion: source.version, targetVersion: target.version,
    sourceRequestIds: source.requestIds, targetRequestIds: target.requestIds, ...(subset ? { moveRequestIds } : {}) };
  return postExact(invoicePath(sourceId) + '/merge', body, response => response?.targetInvoiceId === targetId);
}

export function formationInvoiceDrop(basket, command, makeItems) {
  const rows = command.linked || (command.catalog ? [command.catalog] : command.group?.rows) || [];
  const supplierId = rows[0]?.supplierId;
  if (!session.canMoney || !session.canEdit || !supplierId || !rows.every(row => row.supplierId === supplierId)) return null;
  const catalog = rows.filter(row => !row.linked);
  if (catalog.some(row => !Number.isInteger(row.basketRowIndex) || row.basketRowIndex < 0)) return null;
  const targetFor = element => {
    const target = dropTargets.get(element);
    return target?.supplierId === supplierId ? target : null;
  };
  let busy = false;
  return {
    selector: mergeInvoiceTarget,
    canDrop: element => !busy && targetFor(element) !== null,
    async onDrop(element) {
      const target = targetFor(element);
      if (!target || busy) return;
      busy = true;
      try {
        const fresh = await api(invoicePath(target.id), { fresh: true });
        const active = (fresh.requests || []).filter(row => !row.deletedAt && row.status !== 'cancelled');
        if (fresh.id !== target.id || fresh.status !== 'draft' || fresh.supplierId !== supplierId || fresh.partial ||
            String(fresh.no ?? '').trim() || !matches(active.map(row => row.id), target.rows.map(row => row.id)) ||
            !Number.isInteger(fresh.version) || fresh.version < 0) {
          throw Object.assign(new Error('Счёт изменился. Обновите доску и выберите его заново.'), { status: 409 });
        }
        const requestIds = rows.filter(row => row.linked).map(row => row.id);
        const items = makeItems(catalog);
        if (items.length !== catalog.length) throw new Error('Проверьте количество в каждой позиции корзины.');
        const body = {
          mode: 'attachToDraft', revision: basket.revision, operationId: basketCommandId(), selection: command.linked ? 'requests' : command.catalog ? 'catalog' : 'supplier',
          supplierId, targetInvoiceId: target.id, targetVersion: fresh.version, targetRequestIds: active.map(row => row.id), items,
          ...(requestIds.length ? { requestIds } : {}),
          ...(command.catalog ? { rowIndex: catalog[0].basketRowIndex }
            : catalog.length ? { rowIndexes: catalog.map(row => row.basketRowIndex) } : {}),
        };
        await postExact(basketPath(basket.id) + '/order', body, response =>
          response?.operationId === body.operationId && matches(response.invoiceIds, [target.id]) &&
          response.requestIds?.length === rows.length && Number.isInteger(response.remaining) && Number.isInteger(response.revision));
        basketDropNotice('Добавлено в счёт: ' + rows.length);
      } catch (error) {
        if (error.status === 409 || !error.status || error.status >= 500) target.changed();
        toastError(error, 'добавить позиции в счёт');
      }
      finally { busy = false; }
    },
  };
}

function mergeTargets(columnRows, first) {
  const groups = new Map();
  for (const row of columnRows) {
    if (!row.invoiceId || row.invoiceId === first.invoiceId) continue;
    const rows = groups.get(row.invoiceId) || [];
    rows.push(row);
    groups.set(row.invoiceId, rows);
  }
  return [...groups].flatMap(([id, rows]) => {
    return isTarget(rows) && rows[0].supplierId === first.supplierId ? [{ id, rows }] : [];
  });
}

/** Переносится одна полная группа поставщика. Возврат корзины использует отдельный жест. */
export function invoiceMergeGroup(members, invoiceRows, columnRows, changed) {
  const first = members[0], origin = first?.basketOrder;
  if (!first || !session.canEdit || !session.canMoney || !session.sees('requests') ||
      (origin && (!origin.id || !origin.operationId)) ||
      !invoiceRows.every(row => eligible(row) && row.supplierId === first.supplierId)) return null;
  const free = !origin;
  const choices = mergeTargets(columnRows, first);
  let busy = false;

  async function merge(target, selected) {
    const moveRequestIds = selected.map(row => row.id);
    await mergeDraftLines({ sourceId: first.invoiceId, targetId: target.id, origin, moveRequestIds,
      expectedSource: invoiceRows.map(row => row.id), expectedTarget: target.rows.map(row => row.id) });
    basketDropNotice('Позиции перенесены в счёт: ' + moveRequestIds.length);
  }

  async function returnLines(target, selected) {
    const invoice = await api(invoicePath(first.invoiceId), { fresh: true });
    const sourceRequestIds = (invoice.requests || []).filter(row => !row.deletedAt && row.status !== 'cancelled').map(row => row.id);
    if (invoice.id !== first.invoiceId || invoice.status !== 'draft' || invoice.partial ||
        !matches(sourceRequestIds, invoiceRows.map(row => row.id)) || !Number.isInteger(invoice.version) || invoice.version < 0) {
      throw Object.assign(new Error('Счёт изменился. Обновите доску и выберите позиции заново.'), { status: 409 });
    }
    const moveRequestIds = selected.map(row => row.id);
    const body = {
      operationId: basketCommandId(), sourceVersion: invoice.version, sourceRequestIds, moveRequestIds,
      ...(origin ? { sourceBasketId: origin.id, sourceOperationId: origin.operationId } : {}),
      ...(target ? { targetBasketId: target.id, targetRevision: target.revision } : {}),
    };
    await postExact(invoicePath(first.invoiceId) + '/return-basket-lines', body, response =>
      response?.sourceInvoiceId === first.invoiceId && response.operationId === body.operationId &&
      (target || !origin ? response.basketId === (target?.id || null) : response.basketId === origin.id || /^[a-f\d]{24}$/iu.test(response.basketId)) &&
      matches(response.requestIds, moveRequestIds) && (free ? response.revision === null : Number.isInteger(response.revision)));
    basketDropNotice('Возвращено в «Формировать»: ' + moveRequestIds.length);
  }

  async function run(target, selected) {
    if (busy) return;
    busy = true;
    try {
      if (target.matches(mergeInvoiceTarget)) await merge(choices.find(item => item.id === target.dataset.orderedInvoice), selected);
      else await returnLines(basketDropTarget(target), selected);
    } catch (error) {
      if (error.status === 409 || !error.status || error.status >= 500) changed();
      toastError(error, 'перенести позиции');
    } finally { busy = false; }
  }

  return {
    bind(element, selected, handleSel) {
      if (!selected.length || !selected.every(row => members.some(member => member.id === row.id))) return;
      element.dataset.basketDrag = '1';
      const area = () => element.closest('.design-board-area');
      draggable(element, {
        frame: requestDragFrame(element),
        targetSel: [mergeInvoiceTarget, basketDropSelector, formation].join(', '),
        handleSel, canStart: () => !busy,
        scroller: () => element.closest('.col-body'),
        canDrop: target => area()?.contains(target) && (target.matches(mergeInvoiceTarget)
          ? choices.some(item => item.id === target.dataset.orderedInvoice)
          : target.matches(formation) || (!free && !!basketDropTarget(target))),
        onDrop: target => run(target, selected),
        onReject: target => {
          if (target.matches(mergeInvoiceTarget) && target.dataset.orderedInvoice !== first.invoiceId) invoiceDropRejected();
        },
      });
    },
  };
}

export function requestBoardExtraDrag(rows, from, group) {
  if (from !== 'requested' || !canMoveBasketRequests(rows)) return null;
  const invoiceDrop = freeInvoiceDrop(rows);
  return {
    selector: [basketDropSelector, '[data-ordered-invoice]', ...(group ? ['.col[data-key="ordered"]'] : [])].join(', '),
    canDrop: (target) => target.matches('[data-ordered-invoice]') ? invoiceDrop?.canDrop(target) === true
      : target.dataset.key === 'ordered' || !!basketDropTarget(target),
    onReject: target => { if (target.matches('[data-ordered-invoice]')) invoiceDrop?.onReject(target); },
    run: async (target) => {
      if (target.matches('[data-ordered-invoice]')) return invoiceDrop?.onDrop(target);
      if (target.dataset.key !== 'ordered') return moveBasketRequests(rows, undefined, basketDropTarget(target));
      const result = await bulkOrder(rows);
      if (result?.succeededIds?.length) window.dispatchEvent(new Event('data-changed'));
      return result;
    },
  };
}
