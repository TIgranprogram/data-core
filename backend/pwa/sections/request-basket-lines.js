import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { paintOrder } from '../core/order-color.js';
import { current } from '../core/router.js';
import { actions, button, card, confirmDlg, iconButton, link, section, stack, toast, toastError } from '../ui/kit/index.js';
import { busyBtn } from '../ui/kit/busy.js';
import { bindBasketRequestDrag, canMoveBasketRequests, chooseRequestBasket } from './request-basket-moves.js';
import { basketDetailsBody, basketLineTitle } from './basket-line-details.js';
import { basketLineFacts, basketLineIdentity, basketLineLabel, catalogSizeLabel } from './basket-line-facts.js';
import { requestPositionBody } from './request-position-card.js';
import { pipeOrder } from './request-cart-pipe-input.js';
import { basketGroups } from './request-supplier-groups.js';
import { requestDragCaption } from './request-drag-frame.js';

let overflowSequence = 0;
const foldedGroups = new Set();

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
  if (!(await confirmDlg('Изменить поставщика?', basketLineLabel(row) + ' · ' + name, { okText: 'Изменить' }))) return;
  try {
    await api('/supply/requests/' + encodeURIComponent(row.id), { method: 'PATCH', body: id ? { supplierId: id } : { supplierName: '' } });
    toast('Поставщик изменён');
  } catch (error) { toastError(error, 'изменить поставщика'); return; }
  try { await onRefresh?.(); }
  catch (error) { toastError(error, 'обновить корзину'); }
}

function clearBasketScrollSpace(scroller) {
  scroller.classList.remove('request-basket-scroll-held');
  scroller.style.setProperty('--basket-scroll-space', '');
  scroller.removeEventListener('scroll', releaseBasketScrollSpace);
}

function releaseBasketScrollSpace({ currentTarget }) {
  if (currentTarget.scrollTop === 0) clearBasketScrollSpace(currentTarget);
}

/** Сохраняет точку клика, когда при сворачивании колонка становится короче. */
export function keepBasketScroll(header, toggle) {
  let scroller = header.closest('.board .col-body');
  if (scroller?.hasAttribute('data-board-zone') && getComputedStyle(scroller).overflowY === 'visible') {
    scroller = scroller.parentElement.closest('.board .col-body');
  }
  if (!scroller) return toggle();
  const scrollTop = scroller.scrollTop;
  toggle();
  clearBasketScrollSpace(scroller);
  const targetHeight = scrollTop + scroller.clientHeight;
  if (scroller.scrollHeight < targetHeight) {
    // scrollHeight никогда не меньше clientHeight. Сначала временно удлиняем
    // содержимое, чтобы измерить высоту свёрнутого списка, затем оставляем только нужное место.
    scroller.classList.add('request-basket-scroll-held');
    scroller.style.setProperty('--basket-scroll-space', targetHeight + 'px');
    const space = 2 * targetHeight - scroller.scrollHeight;
    scroller.style.setProperty('--basket-scroll-space', space + 'px');
    scroller.addEventListener('scroll', releaseBasketScrollSpace);
  }
  scroller.scrollTop = scrollTop;
}

export function compactBasketLine(row, { showInvoice, lineMoney, rowFoot, bindDrag } = {}) {
  const facts = basketLineFacts(row);
  const pair = pipeOrder(row, row.qty);
  const quantity = pair ? `${pair.pieces} шт · ${pair.metres} м` : undefined;
  const name = row.materialId && session.sees('stock')
    ? link({ label: facts.name, href: '#stock?open=' + encodeURIComponent(row.materialId) })
    : h('strong', null, facts.name);
  const number = facts.number ? link({ label: facts.number, href: requestHref(row) }) : null;
  for (const anchor of [number, name]) {
    if (anchor?.matches('a')) { anchor.dataset.dragLink = ''; anchor.draggable = false; }
  }
  const title = h('span', null, number, number ? ' · ' : null, name);
  const line = stack(...requestPositionBody(row, {
    title, quantity, showSupplier: false, showInvoice, moneyText: lineMoney?.(row), details: facts,
  }));
  line.dataset.dragCaption = requestDragCaption(facts.number ? 'Заявка ' + facts.number + ' · ' + facts.name : facts.name, 1);
  line.classList.add('request-basket-position-head');
  bindDrag?.(line, [row]);
  return card({ size: 'M', variant: 'table', body: line, actions: rowFoot?.(row) });
}

// В просмотре уточняем лишь одноимённые строки. Запрос не задерживает открытие корзины.
function basketSizes(entries) {
  if (!session.sees('stock')) return;
  const groups = new Map();
  for (const row of entries) {
    if (row.linked || row.pipe || row.variantOnly || !row.name || !/^[a-f0-9]{24}$/i.test(row.materialId)) continue;
    const key = row.name.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(row.materialId);
  }
  const ids = [...new Set([...groups.values()].filter(group => group.size > 1).flatMap(group => [...group]))];
  const pending = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const lookup = api('/stock/items', { query: { ids: batch.join(','), limit: batch.length } })
      .then(({ items }) => new Map(items.map(item => [item.materialId, item]))).catch(() => new Map());
    for (const id of batch) pending.set(id, lookup);
  }
  return pending;
}

export function renderBasketLines(basket, {
  limit = Infinity, onOrder, onRefresh, movable = true, details = false,
  supplierMenu = details, suppliers, canChangeSupplier = movable, entries = basketEntries(basket), groupInvoice, rowFoot, stageDrag, showInvoice = true, lineMoney, compactBoard = false, onInvoiceDrop, foldGroups,
  showGroupCount = false, showSizes = false,
} = {}) {
  const sizes = showSizes && basketSizes(entries);
  const groups = basketGroups(entries);
  const source = { id: basket.id, revision: basket.revision };
  const canMove = rows => movable && canMoveBasketRequests(rows);
  function bind(el, rows, order, handleSel, command) {
    const canTransfer = canMove(rows);
    const selected = command?.group?.rows || (command?.catalog ? [command.catalog] : rows);
    const raw = selected.filter(row => !row.linked);
    const linked = selected.filter(row => row.linked);
    const formationSelection = movable && session.canEdit && session.sees('requests') && (raw.length || (command?.group && linked.length)) &&
      raw.every(row => Number.isInteger(row.basketRowIndex) && row.basketRowIndex >= 0) &&
      (!linked.length || canMove(linked)) ? { rows: linked, rowIndexes: raw.map(row => row.basketRowIndex),
        ...(command.group ? { supplierId: command.group.rows[0].supplierId || null } : {}) } : undefined;
    if (!canTransfer && !formationSelection && !(movable && order)) return;
    el.dataset.basketDrag = '1';
    bindBasketRequestDrag(el, canTransfer ? rows : [], source, order, handleSel, order ? onInvoiceDrop?.(command) : null, formationSelection);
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
      const command = row.linked ? { linked: [row] } : { catalog: row };
      if (compactBoard) return compactBasketLine(row, { showInvoice, lineMoney, rowFoot,
        bindDrag: stageDrag || (line => bind(line, row.linked ? [row] : [], onOrder ? () => onOrder(command) : undefined, undefined, command)),
      });
      const pair = pipeOrder(row, row.qty);
      const quantity = pair ? `${pair.pieces} шт · ${pair.metres} м` : undefined;
      const name = catalogSizeLabel(row, basketLineLabel(row));
      const canChange = supplierMenu && canChangeSupplier && canMoveBasketRequests([row]);
      const facts = basketLineFacts(row);
      const body = title => stack(...requestPositionBody(row, {
        title, quantity, showSupplier: false, showInvoice, moneyText: lineMoney?.(row), details: facts,
      }));
      const detail = stack();
      detail.hidden = true;
      detail.id = 'basket-details-' + crypto.randomUUID();
      detail.setAttribute('role', 'region');
      detail.setAttribute('aria-label', 'Подробности: ' + name);
      async function reveal() {
        detail.hidden = !detail.hidden;
        toggle.setAttribute('aria-expanded', String(!detail.hidden));
        if (detail.hidden || detail.firstChild) return;
        const { el, load } = basketDetailsBody(row, facts, {
          suppliers,
          extraActions: [
            canChange ? { label: 'Другой поставщик', href: requestHref(row, 'edit') } : null,
            row.linked ? { label: 'Открыть заявку', href: requestHref(row) } : null,
          ],
          setSupplier: canChange ? supplier => setLinkedSupplier(row, supplier, onRefresh) : undefined,
        });
        detail.append(el);
        await load();
      }
      const toggle = row.linked && supplierMenu
        ? button({ label: basketLineTitle(facts), kind: 'ghost', size: 'S', cls: 'k-cart-position-menu', onClick: reveal })
        : iconButton({ icon: h('span', { class: 'form-sec-chev', 'aria-hidden': 'true' }, '›'), label: 'Подробности: ' + name, size: 'S', onClick: reveal });
      if (row.linked && supplierMenu) toggle.setAttribute('aria-label', name);
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-controls', detail.id);
      const label = row.linked ? null : h('strong', null, name);
      if (label && sizes) sizes.get(row.materialId)?.then(items => {
        if (!label.isConnected) return;
        const { size } = basketLineIdentity(row, items.get(row.materialId));
        const title = catalogSizeLabel(row, name, size);
        label.textContent = title;
        toggle.setAttribute('aria-label', 'Подробности: ' + title);
        detail.setAttribute('aria-label', 'Подробности: ' + title);
      });
      const title = row.linked && supplierMenu ? toggle
        : actions(label || link({ label: basketLineTitle(facts), href: requestHref(row) }), toggle);
      const foot = details && row.linked && canMove([row]) ? [
        move([row], name),
        onOrder ? control('В «Заказать»', 'В «Заказать»: ' + name, () => onOrder({ linked: [row] })) : null,
      ] : rowFoot?.(row);
      const line = body(title);
      const position = card({ size: 'M', variant: 'table', body: [line, detail], actions: foot });
      line.addEventListener('click', event => {
        if (!event.target.closest('button,a,input,label,select,textarea')) toggle.click();
      });
      bind(line, row.linked ? [row] : [], onOrder ? () => onOrder(command) : undefined, undefined, command);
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
    const groupKey = foldGroups && JSON.stringify([session.user?.id, foldGroups, basket.id, basket.operationId, group.key]);
    const panel = section({ title: group.label, count: showGroupCount ? group.rows.length : undefined,
      cls: 'request-basket-group', tone: 'neutral', open: !foldedGroups.has(groupKey), plain: true,
      side: invoice?.side || (orderGroup || moveGroup ? actions(orderGroup, moveGroup) : null),
      body: [invoice?.body, ...rows] });
    const summary = panel.querySelector('summary');
    summary.addEventListener('click', event => {
      if (!summary.closest('.board .col-body') || event.defaultPrevented ||
          event.target.closest('button, a, input, select, textarea, label')) return;
      event.preventDefault();
      keepBasketScroll(summary, () => {
        panel.open = !panel.open;
        if (groupKey) { if (panel.open) foldedGroups.delete(groupKey); else foldedGroups.add(groupKey); }
      });
    });
    const groupHandle = compactBoard ? 'summary' : '.form-sec-t';
    if (compactBoard) summary.dataset.dragCaption = requestDragCaption(group.label, group.rows.length);
    if (stageDrag) stageDrag(summary, group.rows, groupHandle);
    else bind(summary, linked.length === group.rows.length ? linked : [],
      onOrder ? () => onOrder({ group }) : undefined, groupHandle, { group });
    return paintOrder(panel, group.sortLast ? null : group.key);
  }));
}
