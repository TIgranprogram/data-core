import { api, canUseRequestCart, session } from '../core/api.js';
import { date, money } from '../core/format.js';
import { patch } from '../core/router.js';
import { actions, button, confirmDlg, hint, link, stack, toast, toastError } from '../ui/kit/index.js';
import { supplyKey } from '../ui/kit/badges.js';
import { draggable } from '../ui/kit/drag.js';
import { openStep } from './request-step.js';
import { busyBtn } from '../ui/kit/busy.js';
import { renderBasketLines } from './request-basket-lines.js';
import { basketDragHandle, basketPath, basketShell, toFormation } from './request-baskets.js';
import { requestInvoiceOperation } from './invoice-workspace-state.js';
import { invoiceActions } from './request-invoice-actions.js';

function needsInvoice(row) {
  if (typeof row.invoiceCanAttach === 'boolean') return row.invoiceCanAttach;
  return supplyKey(row) === 'ordered' && !row.invoiceNo && !row.invoiceCanReceive && !row.invoiceRequiresPaymentDate
    && row.invoicePaymentState !== 'date_required';
}

function openInvoice(id) {
  patch({ of: 'invoicecard', open: id, new: undefined });
}

function attachInvoice(row) {
  requestInvoiceOperation(row.invoiceId, 'attach');
  openInvoice(row.invoiceId);
}

function returnNotice(rows, detach) {
  const withNumber = rows.filter(row => row.invoiceId && row.invoiceNo);
  if (!withNumber.length) return null;
  const invoiceIds = [...new Set(withNumber.map(row => row.invoiceId))];
  const text = detach ? 'Перетащите корзину, чтобы отвязать счёт.'
    : invoiceIds.length === 1 ? 'Возврат недоступен после внесения номера счёта.' : 'Возврат недоступен после внесения номеров счетов.';
  return hint(invoiceIds.length === 1 ? [text, ' ', link({ label: 'Открыть счёт', onClick: () => openInvoice(invoiceIds[0]) })] : text);
}

function attachButton(row) {
  return button({ label: 'Привязать счёт', size: 'S', onClick: event => {
    event.preventDefault();
    attachInvoice(row);
  } });
}

function supplierInvoices(group, changed) {
  const invoices = new Map();
  for (const row of group.rows) {
    if (!row.invoiceId) continue;
    if (!invoices.has(row.invoiceId)) invoices.set(row.invoiceId, []);
    invoices.get(row.invoiceId).push(row);
  }
  if (!invoices.size) return {};
  const all = [...invoices.values()];
  const singleDraft = all.length === 1 && session.canEdit && session.canMoney && all[0].every(needsInvoice);
  if (singleDraft) return { side: attachButton(all[0][0]) };
  return { body: stack(...all.map(rows => {
    const row = rows[0];
    const label = row.invoiceNo ? 'Счёт № ' + row.invoiceNo : 'Счёт без номера';
    if (session.canEdit && session.canMoney && rows.every(needsInvoice)) return actions(hint(label), attachButton(row));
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
    return stack(hint(label + (row.invoiceDate ? ' от ' + date(row.invoiceDate) : '')),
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
  if (!session.canEdit || !first?.invoiceId || !rows.every(row => row.invoiceId === first.invoiceId)) return {};
  const pay = stage === 'ordered' && session.canMoney && rows.every(needsInvoice) ? () => attachInvoice(first)
    : stage === 'ordered' && session.canMoney ? () => openStep(first, 'paid') : null;
  const receive = invoiceActions(rows).find(action => action.label === 'Принять');
  return { ...(pay ? { paid: pay } : {}), ...(receive ? { received: receive.run } : {}) };
}

export function basketOrderGroup(row, rowFoot) {
  const origin = row.basketOrder;
  if (!origin?.id || !origin.operationId || !['ordered', 'paid'].includes(supplyKey(row))) return null;
  return {
    key: 'basket:' + origin.id + ':' + origin.operationId,
    render: (rows, column, changed) => {
      const canMoveBack = column.key === 'ordered' && session.canEdit && session.sees('requests') && canUseRequestCart();
      const returnable = canMoveBack && rows.every(item => item.basketOrder?.canReturn === true);
      const detachable = canMoveBack && !returnable ? origin.returnWithDetach : null;
      const notice = canMoveBack && !returnable ? returnNotice(rows, detachable) : null;
      const returnAction = returnable || detachable ? returnControl(origin, changed, detachable) : null;
      const shell = basketShell(origin, { column: column.key, count: rows.length, total: origin.requestCount, metaDetail: notice,
        body: renderBasketLines(origin, {
          entries: rows.map(item => ({ ...item, linked: true })), movable: false, showInvoice: false,
          groupInvoice: group => supplierInvoices(group, changed),
          stageDrag: (element, entries, handleSel) => bindStageDrag(element, invoiceRoutes(entries, column.key), handleSel),
          rowFoot: item => !item.invoiceId && session.canEdit ? rowFoot(item, { changed }) : null,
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
