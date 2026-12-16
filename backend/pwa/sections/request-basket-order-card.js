import { api, canUseRequestCart, session } from '../core/api.js';
import { date, money } from '../core/format.js';
import { h } from '../core/dom.js';
import { patch } from '../core/router.js';
import { actions, button, confirmDlg, hint, iconButton, link, stack, toast, toastError } from '../ui/kit/index.js';
import { supplyKey } from '../ui/kit/badges.js';
import { draggable } from '../ui/kit/drag.js';
import { openStep } from './request-step.js';
import { busyBtn } from '../ui/kit/busy.js';
import { compactBasketLine, renderBasketLines } from './request-basket-lines.js';
import { basketDragHandle, basketPath, basketShell, toFormation } from './request-baskets.js';
import { basketCode } from './request-basket-moves.js';
import { requestInvoiceOperation } from './invoice-workspace-state.js';
import { invoiceActions, invoiceBasketAction } from './request-invoice-actions.js';
import { freeInvoiceDrop, invoiceMergeGroup, registerMergeTarget } from './request-invoice-merge.js';
import { requestDragCaption, requestDragFrame } from './request-drag-frame.js';
import { orderInWorkBox } from './request-order-in-work.js';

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

function supplierInvoices(group, changed, { external = false, paidHeader = false } = {}) {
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
    const invoice = invoiceActions(rows).filter(action => !paidHeader || !['open', 'receive'].includes(action.key));
    const open = link({ label: 'Открыть счёт', onClick: () => openInvoice(row.invoiceId) });
    const buttons = invoice.length || !paidHeader ? actions(...(invoice.length ? invoice.map(action => button({
      label: action.label, kind: action.kind, size: 'S', title: action.title, onClick: async event => {
        const done = busyBtn(event.currentTarget, null, { delay: 250 });
        try { if (await action.run(rows) === true) changed(); }
        catch (error) { toastError(error); }
        finally { done(); }
      },
    })) : [open])) : null;
    buttons?.classList.add('request-basket-invoice-actions');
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

function bindStageDrag(el, routes, handleSel, invoiceDrop) {
  const keys = Object.keys(routes);
  const targetSelectors = keys.map(key => '.col[data-key="' + key + '"]');
  if (routes.received) targetSelectors.push('#requests-status-tab-received');
  if (invoiceDrop) targetSelectors.push(invoiceDrop.selector);
  if (!targetSelectors.length) return;
  el.dataset.basketDrag = '1';
  draggable(el, {
    frame: requestDragFrame(el),
    handleSel, targetSel: targetSelectors.join(', '),
    scroller: () => el.closest('.board'), scrollAxis: 'x',
    canDrop: target => el.closest('.design-board-area')?.contains(target) &&
      (!invoiceDrop || !target.matches(invoiceDrop.selector) || invoiceDrop.canDrop(target)),
    onReject: target => { if (invoiceDrop && target.matches(invoiceDrop.selector)) invoiceDrop.onReject(target); },
    onDrop: target => invoiceDrop && target.matches(invoiceDrop.selector) ? invoiceDrop.onDrop(target) : routes[target.id === 'requests-status-tab-received' ? 'received' : target.dataset.key](),
  });
}

function invoiceRoutes(rows, stage) {
  const first = rows[0];
  if (!session.canEdit || !first?.invoiceId || !rows.every(row => row.invoiceId === first.invoiceId && !row.invoicePartial)) return {};
  const pay = stage === 'ordered' && session.canMoney && rows.every(needsInvoice) ? () => attachInvoice(first)
    : stage === 'ordered' && session.canMoney ? () => openStep(first, 'paid') : null;
  const receive = invoiceActions(rows).find(action => action.key === 'receive');
  return { ...(pay ? { paid: pay } : {}), ...(receive ? { received: receive.run } : {}) };
}

function paidLineSource(source) {
  return source?.id ? ['Корзина №' + basketCode(source), source.name, source.productSku, source.productName].filter(Boolean).join(' · ') : '';
}

export function paidInvoiceGroup(row, hrefFor) {
  if (!row.invoiceId || supplyKey(row) !== 'paid') return null;
  return {
    key: 'paid-invoice:' + row.invoiceId,
    render: (rows, column, changed) => {
      const first = rows[0], invoice = { id: first.invoiceId };
      const title = first.invoiceNo ? 'Счёт № ' + first.invoiceNo : 'Счёт без номера';
      const number = link({ href: hrefFor(invoice.id), label: title, title: 'Открыть счёт' });
      number.dataset.dragLink = '';
      number.draggable = false;
      const action = invoiceActions(rows).find(item => item.key === 'receive');
      const accept = action && iconButton({ icon: '📥︎', label: action.label, title: action.title, size: 'S', onClick: action.run });
      if (action?.kind === 'primary') accept.classList.replace('btn-ghost', 'btn-primary');
      const partial = rows.some(item => item.invoicePartial);
      const amounts = rows.map(item => item.priceHint).filter(Number.isFinite);
      const fullAmount = partial ? null : rows.find(item => Number.isFinite(item.invoiceAmount))?.invoiceAmount;
      const total = !session.canMoney ? null : fullAmount != null ? money(fullAmount)
        : amounts.length ? 'Видимые позиции: ' + money(amounts.reduce((sum, value) => sum + value, 0)) : null;
      const description = [first.supplierName, first.invoiceDate ? date(first.invoiceDate) : null,
        total || (partial ? 'Видимые позиции' : null)].filter(Boolean).join(' · ');
      const sources = rows.map(item => paidLineSource(item.basketOrder));
      const sharedSource = sources.every(source => source === sources[0]) ? sources[0] : '';
      const { body } = supplierInvoices({ rows }, changed, { external: true, paidHeader: true });
      const shell = basketShell(invoice, { title, description, foldLabel: 'счёт', foldScope: 'invoice',
        column: column.key, count: rows.length, headAction: accept, body: stack(body,
          first.invoiceDeliveryDate ? hint('Доставка ' + date(first.invoiceDeliveryDate)) : null,
          first.invoiceNote ? hint(first.invoiceNote) : null,
          sharedSource ? hint(sharedSource) : null,
          ...rows.map((item, index) => compactBasketLine({ ...item, linked: true }, { showInvoice: false,
            rowFoot: !sharedSource && sources[index] ? () => hint(sources[index]) : undefined,
            bindDrag: partial ? undefined : line => bindStageDrag(line, invoiceRoutes([item], column.key)),
          }))) });
      shell.querySelector(':scope > .k-headbar .t-title').replaceChildren(number);
      shell.dataset.paidInvoice = invoice.id;
      shell.dataset.dragCaption = requestDragCaption(title, rows.length);
      bindStageDrag(shell, invoiceRoutes(rows, column.key), basketDragHandle);
      return shell;
    },
  };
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

function invoiceOrigins(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = originKey(row.basketOrder);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function sharedDraftLines(invoice, rows, origins, column, changed, columnRows) {
  const merges = new Map([...origins].map(([key, members]) => [key, invoiceMergeGroup(members, rows, columnRows, changed)]));
  const shownOperations = new Set();
  return renderBasketLines(invoice, {
    entries: rows.map(row => ({ ...row, linked: true })), movable: false, showInvoice: false,
    compactBoard: true, foldGroups: column.key, showGroupCount: true,
    rowFoot: row => rowProduct(row, invoice),
    stageDrag: (element, selected, handleSel) => {
      const key = originKey(selected[0]?.basketOrder);
      if (selected.every(row => originKey(row.basketOrder) === key)) merges.get(key)?.bind(element, selected, handleSel);
    },
    groupInvoice: ({ rows: supplierRows }) => {
      const handles = [];
      for (const [key, members] of invoiceOrigins(supplierRows)) {
        const origin = members[0].basketOrder;
        const names = members.map(row => row.num ? '№' + row.num : (row.title || row.materialName || 'Без номера'));
        const title = 'Заявки: ' + names.join(', ');
        const caption = names[0] + (names.length > 1 ? '…' : '');
        // Одна позиция переносится за саму строку. Номера старых корзин не выводим.
        if (members.length > 1 && members.length < supplierRows.length && merges.get(key)) {
          const handle = h('span', { class: 'small', title,
            'data-drag-caption': requestDragCaption(caption, names.length) }, names.join(', '));
          merges.get(key).bind(handle, members);
          handles.push(handle);
        }
        if (!origin || shownOperations.has(key) || !boardReturn() || rows.some(row => row.invoicePartial) ||
            returnAnchor(origin, columnRows) !== invoice.id) continue;
        shownOperations.add(key);
        const { run } = returnParts(origin, origins.get(key), changed);
        if (!run) continue;
        const label = 'Вернуть всю корзину в «Формировать», позиций: ' + origin.requestCount;
        const whole = h('span', { class: 'small', role: 'group', 'aria-label': label + '. ' + title,
          title: label + '. ' + title, 'data-drag-caption': requestDragCaption('Возврат всей корзины', origin.requestCount) },
          '↩ Вся корзина · ' + origin.requestCount + ' поз. · ' + caption);
        bindStageDrag(whole, { requested: run });
        handles.push(whole);
      }
      if (!handles.length) return null;
      const body = stack(hint('Перетащите нужную группу'), ...handles);
      body.hidden = true;
      const side = iconButton({ icon: '⇄', size: 'S', label: 'Перенести группу заявок', onClick: event => {
        event.preventDefault();
        side.closest('details').open = true;
        body.hidden = !body.hidden;
        side.setAttribute('aria-expanded', String(!body.hidden));
      } });
      side.setAttribute('aria-expanded', 'false');
      return { side, body };
    },
  });
}

export function orderedInvoiceGroup(row) {
  if (!row.invoiceId || supplyKey(row) !== 'ordered') return null;
  return {
    key: 'ordered-invoice:' + row.invoiceId,
    render: (rows, column, changed, columnRows, refresh) => {
      const first = rows[0], invoice = { id: first.invoiceId };
      const groups = invoiceOrigins(rows);
      const sharedDraft = groups.size > 1 && rows.every(item => item.invoiceStatus === 'draft' && !String(item.invoiceNo ?? '').trim());
      const blocks = sharedDraft ? [sharedDraftLines(invoice, rows, groups, column, changed, columnRows)] : [...groups].map(([key, members]) => {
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
        if (run) {
          shell.dataset.dragCaption = requestDragCaption('Корзина №' + basketCode(origin), origin.requestCount);
          bindStageDrag(shell, { requested: run }, basketDragHandle);
        }
        shell.dataset.basketOrder = origin.operationId;
        return shell;
      });
      const { side, body } = supplierInvoices({ rows }, changed, { external: true });
      const title = first.invoiceNo ? 'Счёт № ' + first.invoiceNo : 'Счёт без номера';
      const visibleAmounts = rows.map(item => item.priceHint).filter(value => typeof value === 'number' && Number.isFinite(value));
      const total = session.canMoney && visibleAmounts.length ? money(visibleAmounts.reduce((sum, value) => sum + value, 0)) : null;
      const visible = total ? 'Видимые позиции: ' + total : rows.some(item => item.invoicePartial) ? 'Видимые позиции' : null;
      const description = [first.invoiceDate ? date(first.invoiceDate) : null, visible].filter(Boolean).join(' · ');
      const withSupplier = [first.supplierName, description].filter(Boolean).join(' · ');
      const shell = basketShell(invoice, { title, description, foldLabel: 'счёт', foldScope: 'invoice', column: column.key, count: rows.length,
        ...(sharedDraft ? { foldedDescription: withSupplier } : { description: withSupplier }),
        headAction: [...(side || []), orderInWorkBox(rows, refresh)], body: stack(body, ...blocks) });
      shell.dataset.orderedInvoice = first.invoiceId;
      shell.dataset.dragCaption = requestDragCaption([title, first.supplierName].filter(Boolean).join(' · '), rows.length);
      if (column.key === 'ordered') registerMergeTarget(shell, rows, changed);
      bindStageDrag(shell, invoiceRoutes(rows, column.key), '[data-ordered-invoice] > .k-headbar, [data-ordered-invoice] > .t-meta');
      return shell;
    },
  };
}

export function basketOrderGroup(row, rowFoot) {
  const origin = row.basketOrder;
  if (!origin?.id || !origin.operationId || !['ordered', 'paid'].includes(supplyKey(row))) return null;
  const flag = supplyKey(row) === 'ordered' && !row.invoiceId ? ':' + (row.orderInWork === true) : '';
  return {
    key: 'basket:' + origin.id + ':' + origin.operationId + flag,
    render: (rows, column, changed, columnRows, refresh) => {
      const firstPart = columnRows.find(item => originKey(item.basketOrder) === originKey(origin));
      const canMoveBack = column.key === 'ordered' && boardReturn() && rows.some(item => item.id === firstPart?.id) &&
        !returnAnchor(origin, columnRows);
      const returnable = canMoveBack && rows.every(item => item.basketOrder?.canReturn === true);
      const detachable = canMoveBack && !returnable ? origin.returnWithDetach : null;
      const notice = canMoveBack && !returnable ? returnNotice(rows, detachable, origin.returnBlockedReason) : null;
      const returnAction = returnable || detachable ? returnControl(origin, changed, detachable) : null;
      const heading = productHeader(origin, rows);
      const drop = entries => column.key === 'ordered' && boardReturn() ? freeInvoiceDrop(entries, origin) : null;
      const shell = basketShell(heading, { column: column.key, entries: rows, count: rows.length, total: origin.requestCount, metaDetail: notice,
        foldScope: flag ? 'work:' + rows[0].id : '',
        headAction: column.key === 'ordered' ? orderInWorkBox(rows, refresh) : null,
        body: renderBasketLines(origin, {
          entries: rows.map(item => ({ ...item, linked: true })), movable: false, showInvoice: false, compactBoard: true,
          groupInvoice: group => supplierInvoices(group, changed),
          stageDrag: (element, entries, handleSel) => bindStageDrag(element, invoiceRoutes(entries, column.key), handleSel, drop(entries)),
          rowFoot: item => stack(rowProduct(item, heading), !item.invoiceId && session.canEdit ? rowFoot(item, { changed }) : null),
        }),
      });
      shell.dataset.dragCaption = requestDragCaption('Корзина №' + basketCode(origin), returnAction ? origin.requestCount : rows.length);
      bindStageDrag(shell, {
        ...(rows.length === origin.requestCount ? invoiceRoutes(rows, column.key) : {}),
        ...(returnAction ? { requested: returnAction } : {}),
      }, basketDragHandle, rows.length === origin.requestCount ? drop(rows) : null);
      shell.dataset.basketOrder = origin.operationId;
      return shell;
    },
  };
}
