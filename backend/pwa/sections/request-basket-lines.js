import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { paintOrder } from '../core/order-color.js';
import { current } from '../core/router.js';
import { actions, button, card, confirmDlg, link, section, stack, toast, toastError } from '../ui/kit/index.js';
import { busyBtn } from '../ui/kit/busy.js';
import { bindBasketRequestDrag, canMoveBasketRequests, chooseRequestBasket } from './request-basket-moves.js';
import { purchasePositionButton } from './request-basket-purchase-menu.js';
import { requestHeading, requestPositionBody } from './request-position-card.js';
import { pipeOrder } from './request-cart-pipe-input.js';
import { basketGroups } from './request-supplier-groups.js';

let overflowSequence = 0;

export function basketEntries(basket) {
  const catalog = (basket.rows || []).map((row, basketRowIndex) => ({ ...row, basketRowIndex }));
  const linked = (basket.linkedRequests || []).map(row => ({ ...row, linked: true, status: 'requested' }));
  return [...catalog, ...linked];
}

export function requestHref(row, fill) {
  const { params } = current();
  const search = new URLSearchParams(Object.entries({ ...params, of: undefined, open: row.id, fill, new: undefined, draftLines: undefined })
    .filter(([, value]) => value != null && value !== ''));
  return '#requests?' + search;
}

function control(label, title, action) {
  const el = button({ label, title, size: 'S', onClick: async event => {
    event.preventDefault();
    const idle = busyBtn(el, null, { delay: 250 });
    try { await action(); }
    catch (error) { toastError(error, label); }
    finally { idle(); }
  } });
  el.setAttribute('aria-label', title);
  return el;
}

async function setLinkedSupplier(row, supplier, onRefresh) {
  const id = supplier?.id ?? null;
  if ((row.supplierId || null) === id && (id || !row.supplierName)) return;
  const name = supplier?.label || 'Без поставщика';
  if (!(await confirmDlg('Изменить поставщика?', requestHeading(row) + ' · ' + name, { okText: 'Изменить' }))) return;
  try {
    await api('/supply/requests/' + encodeURIComponent(row.id), { method: 'PATCH', body: id ? { supplierId: id } : { supplierName: '' } });
    toast('Поставщик изменён');
  } catch (error) { toastError(error, 'изменить поставщика'); return; }
  try { await onRefresh?.(); }
  catch (error) { toastError(error, 'обновить корзину'); }
}

export function renderBasketLines(basket, {
  limit = Infinity, onOrder, onRefresh, movable = true, details = false,
  supplierMenu = details, suppliers, canChangeSupplier = movable, entries = basketEntries(basket), groupInvoice, rowFoot, stageDrag, showInvoice = true, lineMoney,
} = {}) {
  const groups = basketGroups(entries);
  const source = { id: basket.id, revision: basket.revision };
  const canMove = rows => movable && canMoveBasketRequests(rows);
  function bind(el, rows, order, handleSel) {
    const canTransfer = canMove(rows);
    if (!canTransfer && !(movable && order)) return;
    el.dataset.basketDrag = '1';
    bindBasketRequestDrag(el, canTransfer ? rows : [], source, order, handleSel);
  }
  function move(rows, label) {
    return control('Переместить', 'Переместить: ' + label, async () => {
      await chooseRequestBasket(rows, source);
      await onRefresh?.();
    });
  }
  return stack(...groups.map(group => {
    const linked = group.rows.filter(row => row.linked);
    const orderGroup = details && onOrder && groups.length > 1
      ? control('В «Заказать»', 'В «Заказать»: ' + group.label, () => onOrder({ group })) : null;
    const moveGroup = details && linked.length > 1 && canMove(linked) ? move(linked, group.label) : null;
    const renderRow = row => {
      const pair = pipeOrder(row, row.qty);
      const quantity = pair ? `${pair.pieces} шт · ${pair.metres} м` : undefined;
      const name = requestHeading(row);
      const canChange = supplierMenu && canChangeSupplier && canMoveBasketRequests([row]);
      const title = !row.linked ? name : supplierMenu
        ? purchasePositionButton({ ...row, name }, {
          suppliers,
          extraActions: [
            canChange ? { label: 'Другой поставщик', href: requestHref(row, 'edit') } : null,
            { label: 'Открыть заявку', href: requestHref(row) },
          ],
          setSupplier: canChange ? supplier => setLinkedSupplier(row, supplier, onRefresh) : undefined,
        })
        : link({ label: name, href: requestHref(row) });
      const foot = details && row.linked && canMove([row]) ? [
        move([row], name),
        onOrder ? control('В «Заказать»', 'В «Заказать»: ' + name, () => onOrder({ linked: [row] })) : null,
      ] : rowFoot?.(row);
      const line = stack(...requestPositionBody(row, { title, quantity, showSupplier: false, showInvoice, moneyText: lineMoney?.(row) }));
      const position = card({ size: 'M', variant: 'table', body: line, actions: foot });
      const command = row.linked ? { linked: [row] } : { catalog: row };
      bind(line, row.linked ? [row] : [], onOrder ? () => onOrder(command) : undefined);
      stageDrag?.(line, [row]);
      return position;
    };
    const rows = group.rows.slice(0, limit).map(renderRow);
    if (group.rows.length > limit) {
      const remaining = group.rows.slice(limit);
      const label = `Показать ещё ${remaining.length}`;
      const overflow = stack();
      overflow.id = 'basket-group-overflow-' + (++overflowSequence);
      overflow.hidden = true;
      const toggle = button({ label, kind: 'ghost', size: 'S', onClick: () => {
        if (!overflow.firstChild) overflow.append(...remaining.map(renderRow));
        overflow.hidden = !overflow.hidden;
        toggle.textContent = overflow.hidden ? label : 'Свернуть';
        toggle.setAttribute('aria-expanded', String(!overflow.hidden));
      } });
      toggle.setAttribute('aria-controls', overflow.id);
      toggle.setAttribute('aria-expanded', 'false');
      rows.push(actions(toggle), overflow);
    }
    const invoice = groupInvoice?.(group);
    const panel = section({ title: group.label, cls: 'request-basket-group', tone: 'neutral', open: true, plain: true,
      side: invoice?.side || (orderGroup || moveGroup ? actions(orderGroup, moveGroup) : null),
      body: [invoice?.body, ...rows] });
    bind(panel.querySelector('summary'), linked.length === group.rows.length ? linked : [],
      onOrder ? () => onOrder({ group }) : undefined, '.k-sec-head');
    stageDrag?.(panel.querySelector('summary'), group.rows, '.k-sec-head');
    return paintOrder(panel, group.sortLast ? null : group.key);
  }));
}
