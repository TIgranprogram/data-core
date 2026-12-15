import { api, canUseRequestCart, session } from '../core/api.js';
import { date, money } from '../core/format.js';
import { patch } from '../core/router.js';
import { actions, button, confirmDlg, hint, iconButton, link, stack, toast, toastError } from '../ui/kit/index.js';
import { supplyKey } from '../ui/kit/badges.js';
import { draggable } from '../ui/kit/drag.js';
import { openStep } from './request-step.js';
import { busyBtn } from '../ui/kit/busy.js';
import { renderBasketLines } from './request-basket-lines.js';
import { basketDragHandle, basketPath, basketShell, toFormation } from './request-baskets.js';
import { requestInvoiceOperation } from './invoice-workspace-state.js';
import { invoiceActions, invoiceBasketAction } from './request-invoice-actions.js';
import { invoiceMergeGroup, registerMergeTarget } from './request-invoice-merge.js';

function needsInvoice(row) {
  if (typeof row.invoiceCanAttach === 'boolean') return row.invoiceCanAttach;
  return supplyKey(row) === 'ordered' && !row.invoiceNo && !row.invoiceCanReceive && !row.invoiceRequiresPaymentDate
    && row.invoicePaymentState !== 'date_required';
}

function openInvoice(id) {
  patch({ of: 'invoicecard', open: id, new: undefined, draftLines: undefined });
}

function attachInvoice(row) {
  requestInvoiceOperation(row.invoiceId, 'attach');
  openInvoice(row.invoiceId);
}

function returnNotice(rows, detach, reason) {
  const invoiceIds = [...new Set(rows.map(row => row.invoiceId).filter(Boolean))];
  const text = detach ? 'Перетащите корзину, чтобы отвязать счёт.'
    : (reason || 'Возврат этой партии недоступен. Обновите доску и проверьте состав корзины.');
  return hint(invoiceIds.length === 1 ? [text, ' ', link({ label: 'Открыть счёт', onClick: () => openInvoice(invoiceIds[0]) })] : text);
}

function attachButton(row) {
  return button({ label: 'Привязать счёт', size: 'S', onClick: event => {
    event.preventDefault();
    attachInvoice(row);
  } });
}

function supplierInvoices(group, changed, { external = false } = {}) {
  const invoices = new Map();
  for (const row of group.rows) {
    if (!row.invoiceId) continue;
    if (!invoices.has(row.invoiceId)) invoices.set(row.invoiceId, []);
    invoices.get(row.invoiceId).push(row);
  }
  if (!invoices.size) return {};
  const all = [...invoices.values()];
  const singleDraft = all.length === 1 && session.canEdit && session.canMoney && all[0].every(row => !row.invoicePartial && needsInvoice(row));
  if (singleDraft) {
    const rows = all[0], row = rows[0];
    if (!external) return { side: attachButton(row) };
    const basket = invoiceBasketAction(rows);
    const attach = iconButton({ icon: '📎︎', label: 'Привязать счёт', size: 'S', onClick: () => attachInvoice(row) });
    attach.classList.replace('btn-ghost', 'btn-primary');
    const edit = basket && iconButton({ icon: '✎', label: basket.label, size: 'S', cls: 'request-basket-edit', onClick: basket.run });
    return { side: [edit, attach].filter(Boolean) };
  }
  return { body: stack(...all.map(rows => {
    const row = rows[0];
    const label = row.invoiceNo ? 'Счёт № ' + row.invoiceNo : 'Счёт без номера';
    if (!external && session.canEdit && session.canMoney && rows.every(row => !row.invoicePartial && needsInvoice(row))) return actions(hint(label), attachButton(row));
    const invoice = invoiceActions(rows);
    const open = link({ label: 'Открыть счёт', onClick: () => openInvoice(row.invoiceId) });
    const buttons = actions(...(invoice.length ? invoice.map(action => button({
      label: action.label, kind: action.kind, size: 'S', title: action.title, onClick: async event => {
        const done = busyBtn(event.currentTarget, null, { delay: 250 });
        try { if (await action.run(rows) === true) changed(); }
        catch (error) { toastError(error); }
        finally { done(); }
      },
    })) : [open]));
    buttons.classList.add('request-basket-invoice-actions');
    return stack(!external ? hint(label + (row.invoiceDate ? ' от ' + date(row.invoiceDate) : '')) : null,
      row.invoiceRequiresPaymentDate || row.invoicePaymentState === 'date_required' ? hint('Оплата подтверждена — заполнить дату', 'warn') : null,
      buttons);
  })) };
}

function returnControl(origin, changed, detach) {
  let busy = false, confirmed = false, closeWarning;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      if (detach && !confirmed) {
        const amount = Number.isFinite(detach.amount) ? ' на ' + money(detach.amount) : '';
        confirmed = await confirmDlg('Отвязать счёт и переместить?',
          `Счёт № ${detach.no}${amount} попадёт в корзину документов. Заявки (${origin.requestCount}) вернутся в «Формировать» с теми же номерами.`,
          { okText: 'Отвязать счёт и переместить', cancelText: 'Отмена', danger: true });
        if (!confirmed) return;
      }
      closeWarning?.();
      closeWarning = undefined;
      const body = { operationId: origin.operationId,
        ...(detach ? { detachInvoice: { id: detach.invoiceId, version: detach.version } } : {}) };
      const result = await api(basketPath(origin.id) + '/return-order', { method: 'POST', body, noWait: true });
      if (result?.basketId !== origin.id || result?.operationId !== origin.operationId || !Array.isArray(result?.requestIds)
          || result.requestIds.length !== origin.requestCount) throw new Error('Сервер не подтвердил возврат всей операции.');
      toast('Операция вернулась в «Формировать»');
      toFormation();
    } catch (error) {
      const retry = !error.status || error.status >= 500 || error.status === 408 || error.status === 429;
      if (retry) closeWarning = toast('Возврат не подтверждён. Перетащите корзину повторно.', { tone: 'warn', notice: false });
      else {
        confirmed = false;
        toastError(error, 'вернуть корзину в «Формировать»');
        if (error.status === 409) changed();
      }
    } finally {
      busy = false;
    }
  };
}

function bindStageDrag(el, routes, handleSel) {
  const keys = Object.keys(routes);
  const targetSelectors = keys.map(key => '.col[data-key="' + key + '"]');
  if (routes.received) targetSelectors.push('#requests-status-tab-received');
  if (!keys.length) return;
  el.dataset.basketDrag = '1';
  draggable(el, {
    handleSel, targetSel: targetSelectors.join(', '),
    scroller: () => el.closest('.board'), scrollAxis: 'x',
    canDrop: target => el.closest('.design-board-area')?.contains(target),
    onDrop: target => routes[target.id === 'requests-status-tab-received' ? 'received' : target.dataset.key](),
  });
}

function invoiceRoutes(rows, stage) {
  const first = rows[0];
  if (!session.canEdit || !first?.invoiceId || !rows.every(row => row.invoiceId === first.invoiceId && !row.invoicePartial)) return {};
  const pay = stage === 'ordered' && session.canMoney && rows.every(needsInvoice) ? () => attachInvoice(first)
    : stage === 'ordered' && session.canMoney ? () => openStep(first, 'paid') : null;
  const receive = invoiceActions(rows).find(action => action.label === 'Принять');
  return { ...(pay ? { paid: pay } : {}), ...(receive ? { received: receive.run } : {}) };
}

const originKey = (origin) => origin?.id && origin.operationId ? origin.id + ':' + origin.operationId : '';
function productHeader(origin, rows) {
  if (rows.every(row => (row.basketOrder?.productId || null) === (origin.productId || null))) return origin;
  return { ...origin, productId: undefined, productName: undefined, productSku: undefined };
}

function rowProduct(row, header) {
  const product = row.basketOrder;
  const label = [product?.productSku, product?.productName].filter(Boolean).join(' — ');
  return !header.productId && label ? hint(label) : null;
}

const boardReturn = () => session.canEdit && session.sees('requests') && canUseRequestCart();

/** Один видимый якорь возврата на исходную операцию. Сервер проверяет операцию целиком. */
function returnAnchor(origin, columnRows) {
  return columnRows.find(row => row.invoiceId && originKey(row.basketOrder) === originKey(origin))?.invoiceId || null;
}

function returnParts(origin, rows, changed) {
  const returnable = rows.every(row => row.basketOrder?.canReturn === true);
  const detach = !returnable ? origin.returnWithDetach : null;
  const notice = !returnable ? returnNotice(rows, detach, origin.returnBlockedReason) : null;
  const run = returnable || detach ? returnControl(origin, changed, detach) : null;
  return { notice, run };
}

export function orderedInvoiceGroup(row) {
  if (!row.invoiceId || supplyKey(row) !== 'ordered') return null;
  return {
    key: 'ordered-invoice:' + row.invoiceId,
    render: (rows, column, changed, columnRows) => {
      const first = rows[0], invoice = { id: first.invoiceId };
      const groups = new Map();
      for (const item of rows) {
        const key = originKey(item.basketOrder);
        const members = groups.get(key) || [];
        members.push(item);
        groups.set(key, members);
      }
      const blocks = [...groups].map(([key, members]) => {
        const origin = members[0].basketOrder;
        const merge = column.key === 'ordered' ? invoiceMergeGroup(members, rows, columnRows, changed) : null;
        const heading = origin ? productHeader(origin, members) : invoice;
        const lines = renderBasketLines(heading, {
          rowFoot: item => rowProduct(item, heading),
          entries: members.map(item => ({ ...item, linked: true })), movable: false, showInvoice: false,
          compactBoard: true, foldGroups: column.key,
          ...(merge ? {
            stageDrag: (element, entries, handleSel) => merge.bind(element, entries, handleSel),
          } : {}),
        });
        if (!key) return lines;
        const isAnchor = boardReturn() && !members.some(row => row.invoicePartial) && returnAnchor(origin, columnRows) === first.invoiceId;
        const { notice, run } = isAnchor ? returnParts(origin, members, changed) : {};
        const shell = basketShell(heading, { column: column.key, entries: members, count: members.length, total: origin.requestCount, foldScope: first.invoiceId,
          metaDetail: notice, body: stack(run ? hint('Перетащите исходную корзину, чтобы вернуть всю операцию.') : null, lines) });
        if (run) bindStageDrag(shell, { requested: run }, basketDragHandle);
        shell.dataset.basketOrder = origin.operationId;
        return shell;
      });
      const { side, body } = supplierInvoices({ rows }, changed, { external: true });
      const title = first.invoiceNo ? 'Счёт № ' + first.invoiceNo : 'Счёт без номера';
      const visibleAmounts = rows.map(item => item.priceHint).filter(value => typeof value === 'number' && Number.isFinite(value));
      const total = session.canMoney && visibleAmounts.length ? money(visibleAmounts.reduce((sum, value) => sum + value, 0)) : null;
      const visible = total ? 'Видимые позиции: ' + total : rows.some(item => item.invoicePartial) ? 'Видимые позиции' : null;
      const description = [first.supplierName, first.invoiceDate ? date(first.invoiceDate) : null, visible].filter(Boolean).join(' · ');
      const shell = basketShell(invoice, { title, description, foldLabel: 'счёт', foldScope: 'invoice', column: column.key, count: rows.length,
        headAction: side, body: stack(body, ...blocks) });
      shell.dataset.orderedInvoice = first.invoiceId;
      if (column.key === 'ordered') registerMergeTarget(shell, rows, changed);
      bindStageDrag(shell, invoiceRoutes(rows, column.key), '[data-ordered-invoice] > .k-headbar, [data-ordered-invoice] > .t-meta');
      return shell;
    },
  };
}

export function basketOrderGroup(row, rowFoot) {
  const origin = row.basketOrder;
  if (!origin?.id || !origin.operationId || !['ordered', 'paid'].includes(supplyKey(row))) return null;
  return {
    key: 'basket:' + origin.id + ':' + origin.operationId,
    render: (rows, column, changed, columnRows) => {
      const canMoveBack = column.key === 'ordered' && boardReturn() && !returnAnchor(origin, columnRows);
      const returnable = canMoveBack && rows.every(item => item.basketOrder?.canReturn === true);
      const detachable = canMoveBack && !returnable ? origin.returnWithDetach : null;
      const notice = canMoveBack && !returnable ? returnNotice(rows, detachable, origin.returnBlockedReason) : null;
      const returnAction = returnable || detachable ? returnControl(origin, changed, detachable) : null;
      const heading = productHeader(origin, rows);
      const shell = basketShell(heading, { column: column.key, entries: rows, count: rows.length, total: origin.requestCount, metaDetail: notice,
        body: renderBasketLines(origin, {
          entries: rows.map(item => ({ ...item, linked: true })), movable: false, showInvoice: false, compactBoard: true,
          groupInvoice: group => supplierInvoices(group, changed),
          stageDrag: (element, entries, handleSel) => bindStageDrag(element, invoiceRoutes(entries, column.key), handleSel),
          rowFoot: item => stack(rowProduct(item, heading), !item.invoiceId && session.canEdit ? rowFoot(item, { changed }) : null),
        }),
      });
      bindStageDrag(shell, {
        ...(rows.length === origin.requestCount ? invoiceRoutes(rows, column.key) : {}),
        ...(returnAction ? { requested: returnAction } : {}),
      }, basketDragHandle);
      shell.dataset.basketOrder = origin.operationId;
      return shell;
    },
  };
}
