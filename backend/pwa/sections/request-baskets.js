import { api, canUseRequestCart, session } from '../core/api.js';
import { go, patch } from '../core/router.js';
import { h } from '../core/dom.js';
import { actions, card, confirmDlg, failBlock, hint, iconButton, stack, toast, toastError } from '../ui/kit/index.js';
import { basketCode, basketCommandId, bindBasketRequestDrag } from './request-basket-moves.js';
import { basketEntries, keepBasketScroll, renderBasketLines } from './request-basket-lines.js';
import { formationInvoiceDrop } from './request-invoice-merge.js';
import { basketPath, basketsPath, editBasketMetadata, productLabel, saveBasketForProduct } from './request-basket-product.js';
import { bulkLines } from './request-cart-output.js';
import { requestDragCaption } from './request-drag-frame.js';

export { basketsPath, basketPath };
export const basketTitle = basket => basket?.name || 'Корзина';
function basketBoardTitle(basket, entries) {
  const name = basket.name?.trim();
  const keyOf = value => value.toLocaleLowerCase('ru').replace(/\s+/gu, ' ');
  const customName = name && keyOf(name) !== 'корзина' ? name : '';
  const suppliers = new Map();
  for (const row of entries) {
    const supplier = row.supplierName?.trim();
    if (!supplier) continue;
    const key = keyOf(supplier);
    if (customName && key === keyOf(customName)) continue;
    if (!suppliers.has(key)) suppliers.set(key, supplier);
  }
  return [customName, [...suppliers.values()].join(', ')].filter(Boolean).join(' · ') || basketTitle(basket);
}

export const basketSubtitle = basket => ['№' + basketCode(basket), productLabel(basket.productSku, basket.productName)].filter(Boolean).join(' · ');

export const basketDragHandle = '.request-basket-shell > .k-headbar, .request-basket-shell > .t-meta';
let basketShellSequence = 0;
const foldedBaskets = new Set();

function isBasketFolded(key) {
  try { return sessionStorage.getItem(key) === '1' || foldedBaskets.has(key); }
  catch { return foldedBaskets.has(key); }
}

function setBasketFolded(key, folded) {
  if (folded) foldedBaskets.add(key); else foldedBaskets.delete(key);
  try { if (folded) sessionStorage.setItem(key, '1'); else sessionStorage.removeItem(key); }
  catch { /* Состояние остаётся до перезагрузки вкладки. */ }
}

export function basketShell(basket, { count, total = count, body, actions: actionItems = [], headAction, metaDetail, column = 'requested', entries = [], title = basketBoardTitle(basket, entries), description = basketSubtitle(basket), foldedDescription = description, foldLabel = 'корзину', foldScope = '' } = {}) {
  const positions = typeof count === 'number' ? 'Позиций: ' + count + (total > count ? ' из ' + total : '') : null;
  const hasBody = !!body || actionItems.some(Boolean);
  const preference = ['dc-basket-fold', session.user?.id || session.user?._id || 'local', column,
    basket.id, basket.operationId || '', ...(foldScope ? [foldScope] : [])].join(':');
  const contentId = hasBody ? 'request-basket-content-' + (++basketShellSequence) : null;
  let folded = hasBody && isBasketFolded(preference);
  const subtitle = text => [text, positions].filter(Boolean).join(' · ');
  const foldMeta = foldedDescription !== description ? h('span', null, subtitle(folded ? foldedDescription : description)) : null;
  let region;
  const toggle = hasBody ? iconButton({
    icon: h('span', { class: 'form-sec-chev', 'aria-hidden': 'true' }, '›'),
    label: 'Свернуть ' + foldLabel, size: 'S', cls: 'request-basket-fold', onClick: toggleBasket,
  }) : null;
  function toggleBasket() {
    folded = !folded;
    setBasketFolded(preference, folded);
    keepBasketScroll(shell, show);
  }
  function show() {
    const label = (folded ? 'Раскрыть ' : 'Свернуть ') + foldLabel;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-expanded', String(!folded));
    toggle.title = label;
    region.hidden = folded;
    if (foldMeta) foldMeta.textContent = subtitle(folded ? foldedDescription : description);
    if (metaDetail) metaDetail.hidden = !folded;
  }
  const controls = actions(headAction, toggle);
  controls.classList.add('request-basket-head-controls');
  const meta = foldMeta || subtitle(description);
  const shell = card({ size: 'M', title, tone: 'info', cls: 'request-basket-shell',
    meta: metaDetail ? [meta, metaDetail] : meta, variant: 'table',
    body: hasBody ? stack(body, actionItems.some(Boolean) ? actions(...actionItems) : null) : null,
    headAction: toggle || headAction ? controls : null });
  if (toggle) {
    region = shell.querySelector(':scope > .k-card-body');
    region.id = contentId;
    toggle.setAttribute('aria-controls', contentId);
    shell.addEventListener('click', event => {
      const header = event.target.closest('.k-headbar, .t-meta');
      if (header?.parentElement !== shell || event.defaultPrevented ||
          event.target.closest('button, a, input, select, textarea, label, [role="button"]')) return;
      toggleBasket();
    });
    show();
  }
  return shell;
}

export const editBasket = basket => patch({ of: 'requestcart', open: basket.id, new: undefined, fill: 'edit' }, { replace: false });
export const viewBasket = basket => patch({ of: 'requestcart', open: basket.id, new: undefined, fill: undefined }, { replace: false });

export function serializeBasket(rows, numberOf) {
  return rows.map(({ rowId, materialId, name, qty, article, unit, category, type, grade, supplierId, supplierName, orderLengthM, pipe, note }) => ({
    ...(rowId ? { rowId } : {}), materialId, name, qty: numberOf(qty), article, unit, category, type, grade, supplierId, supplierName, orderLengthM, note,
    ...(pipe ? { pipe: { unitMode: pipe.unitMode, lengthM: pipe.lengthM, material: pipe.material } } : {}),
  }));
}

export const canEditBasket = () => session.sees('requests') && (session.canEdit || canUseRequestCart());
export const canOrderBasket = () => session.canEdit && session.sees('requests') && canUseRequestCart();
const orderPrefix = () => 'dc-requestcart-order:' + (session.user?.id || session.user?._id || 'local') + ':';
const orderKey = id => orderPrefix() + id;
const orderLabel = 'В «Заказать»';
const retryLabel = 'Проверить перевод в «Заказать»';

function pendingOrder(id) {
  try {
    const body = JSON.parse(localStorage.getItem(orderKey(id)));
    return body?.operationId && Array.isArray(body.items) ? body : null;
  } catch { return null; }
}

export const hasPendingBasketOrder = basket => canOrderBasket() && !!pendingOrder(basket.id);

function pendingBasketIds() {
  if (!canOrderBasket()) return [];
  const prefix = orderPrefix();
  try {
    return Object.keys(localStorage).filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length)).filter(id => id && pendingOrder(id));
  } catch { return []; }
}

export async function loadSharedBasket(id) {
  try { return await api(basketPath(id), { fresh: true }); }
  catch (error) {
    // Полный перевод мог завершиться до потери ответа. Квитанция всё ещё доступна повтором.
    if (error.status === 404 && hasPendingBasketOrder({ id })) return { id, rows: [] };
    throw error;
  }
}

function basketItems(rows, numberOf) {
  const suppliers = new Map(rows.map(row => [row.materialId, row.supplierId]));
  return bulkLines(rows, numberOf).map(line => ({
    ...line, ...(suppliers.get(line.materialId) ? { supplierId: suppliers.get(line.materialId) } : {}),
  }));
}

export function toOrderColumn() {
  go('requests', { status: 'ordered', view: 'board' }, { replace: true });
  window.dispatchEvent(new Event('data-changed'));
  requestAnimationFrame(() => document.querySelector('.col[data-key="ordered"]')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
}

async function refreshBasket(basket, ctx, onGone = toOrderColumn) {
  try {
    const latest = await api(basketPath(basket.id), { fresh: true });
    await ctx.setRow(latest);
    return latest;
  } catch (error) {
    if (error.status !== 404) throw error;
    onGone();
    return null;
  }
}

async function orderBasket(basket, ctx, numberOf, { group, linked, catalog } = {}) {
  if (!canOrderBasket()) return;
  const previous = pendingOrder(basket.id);
  const rows = linked ?? (catalog ? [catalog] : group?.rows ?? basketEntries(basket));
  const supplierId = group?.rows[0].supplierId;
  const selection = linked ? 'requests' : catalog ? 'catalog' : !group ? 'all' : supplierId ? 'supplier' : 'unassigned';
  const requestIds = rows.filter(row => row.linked).map(row => row.id);
  const items = basketItems(rows.filter(row => !row.linked), numberOf);
  if (!previous && !rows.length) return;

  let receipt;
  try {
    const done = await ctx.run(async () => {
      const stored = pendingOrder(basket.id);
      if (stored && stored.operationId !== previous?.operationId) throw new Error('В другом окне уже начат перевод этой корзины. Проверьте его.');
      const body = stored || {
        revision: basket.revision, operationId: basketCommandId(), selection,
        ...(supplierId ? { supplierId } : {}), ...(catalog ? { rowIndex: catalog.basketRowIndex } : {}),
        items, ...(requestIds.length ? { requestIds } : {}),
      };
      try { localStorage.setItem(orderKey(basket.id), JSON.stringify(body)); }
      catch { throw new Error('Браузер не смог сохранить команду. Освободите место и повторите.'); }
      const result = await api(basketPath(basket.id) + '/order', { method: 'POST', body, noWait: true });
      if (result?.operationId !== body.operationId || !Number.isInteger(result.remaining)
          || result.remaining < 0 || !Number.isInteger(result.revision)) {
        throw new Error('Сервер не подтвердил перевод. Проверьте отправку повтором.');
      }
      receipt = result;
    });
    if (!done) return;
  } catch (error) {
    if (error.status > 0 && error.status < 500 && ![408, 429].includes(error.status)) {
      localStorage.removeItem(orderKey(basket.id));
      if (error.status === 409) {
        await refreshBasket(basket, ctx);
        toast('Корзина изменилась. Проверьте актуальные позиции перед переводом.', { tone: 'warn' });
        return;
      }
    }
    await ctx.setRow(basket);
    throw error;
  }

  localStorage.removeItem(orderKey(basket.id));
  if (!receipt.remaining) {
    toOrderColumn();
    toast('Корзина переведена в «Заказать»');
  } else {
    toast('Позиции переведены в «Заказать»');
    await refreshBasket(basket, ctx);
  }
}

export function basketLines(basket, limit, ctx, numberOf, details = true) {
  const movable = !hasPendingBasketOrder(basket);
  const canOrder = !!ctx && canOrderBasket() && movable;
  return renderBasketLines(basket, {
    showSizes: details && movable,
    compactBoard: !details,
    limit, details, movable,
    onOrder: canOrder ? command => orderBasket(basket, ctx, numberOf, command) : undefined,
    onInvoiceDrop: canOrder && !details ? command => formationInvoiceDrop(basket, command, rows => rows.flatMap(row => basketItems([row], numberOf))) : undefined,
    foldGroups: details ? undefined : 'requested',
    onRefresh: ctx ? () => refreshBasket(basket, ctx, toFormation) : undefined,
  });
}

export function basketActions(basket, numberOf) {
  if (hasPendingBasketOrder(basket)) return [{
    label: retryLabel, primary: true, run: (_row, ctx) => orderBasket(basket, ctx, numberOf),
  }];
  const canOrder = canOrderBasket();
  const whole = canOrder ? {
    label: orderLabel + ' всю корзину', primary: true,
    disabled: !basketEntries(basket).length,
    run: (_row, ctx) => orderBasket(basket, ctx, numberOf),
  } : null;
  const seesProducts = session.sees('products');
  return [whole, seesProducts && basket.productId && canOrder && basketEntries(basket).length ? {
    label: 'Сохранить для изделия', run: saveBasketForProduct,
  } : null, {
    label: seesProducts ? 'Название и изделие' : 'Название корзины', more: true, run: editBasketMetadata,
  }, canUseRequestCart() && basket.rows?.length ? {
    label: 'Создать заявки',
    more: canOrder,
    run: async (_row, ctx) => {
      if (!(await confirmDlg('Создать заявки?', 'Позиции из этой корзины появятся в «Формировать».', { okText: 'Создать заявки' }))) return;
      const done = await ctx.run(async () => {
        const items = basketItems(basket.rows, numberOf);
        const submit = async () => {
          const result = await api(`${basketPath(basket.id)}/submit`, { method: 'POST', body: { revision: basket.revision, items } });
          if (result?.total !== items.length || result?.items?.length !== items.length) throw new Error('Сервер не подтвердил все заявки');
        };
        try { await submit(); }
        catch (e) {
          // После потери ответа сверяем квитанцию повтором того же POST, не чтением черновика.
          if (e.status > 0 && e.status < 500) throw e;
          await submit();
        }
      }).catch(e => { ctx.changed(); throw e; });
      if (done) toFormation();
    },
  } : null, {
    label: 'Удалить корзину', more: true,
    run: async (_row, ctx) => {
      if (!(await confirmDlg('Удалить корзину?', basket.linkedRequests?.length ? 'Связанные заявки вернутся в «Формировать».' : 'Будет удалена корзина.', { okText: 'Удалить', danger: true }))) return;
      const done = await ctx.run(() => api(basketPath(basket.id), { method: 'DELETE', query: { revision: basket.revision } }));
      if (done) toFormation();
    },
  }];
}

export function toFormation() {
  go('requests', { status: 'requested', view: 'board' }, { replace: true });
  window.dispatchEvent(new Event('data-changed'));
}

// Блок черновиков не смешивается со счётчиками и массовыми действиями заявок.
export function mountSharedBaskets() {
  const el = stack();
  el.classList.add('request-board-baskets');
  el.hidden = true;
  let seq = 0;
  const reload = async () => {
    const request = ++seq;
    try {
      const { items = [] } = await api(basketsPath, { fresh: true });
      if (request !== seq) return;
      const recovery = new Set(pendingBasketIds());
      const cards = items.map(basket => {
        const pending = recovery.delete(basket.id);
        let saving = false;
        const ctx = { async run(run) {
          if (saving) return false;
          saving = true;
          try { await run(); return true; } finally { saving = false; }
        }, setRow: reload, changed: reload };
        const edit = canEditBasket() && !pending;
        const headAction = iconButton({ icon: edit ? '✎' : '›', size: 'S', cls: edit ? 'request-basket-edit' : undefined,
          label: pending ? retryLabel : edit ? 'Открыть и редактировать корзину' : 'Открыть корзину',
          onClick: () => edit ? editBasket(basket) : viewBasket(basket) });
        const entries = basketEntries(basket);
        const position = basketShell(basket, { entries, count: entries.length,
          body: basketLines(basket, 2, ctx, Number, false), headAction });
        position.dataset.supplyBasket = basket.id;
        position.dataset.basketRevision = basket.revision;
        if (!pending && canOrderBasket() && entries.length) {
          position.dataset.dragCaption = requestDragCaption('Корзина №' + basketCode(basket), entries.length);
          bindBasketRequestDrag(position, [], basket, () => orderBasket(basket, ctx, Number), basketDragHandle);
        }
        return position;
      });
      for (const id of recovery) cards.push(basketShell({ id }, {
        headAction: iconButton({ icon: '›', label: retryLabel, size: 'S', onClick: () => viewBasket({ id }) }) }));
      el.hidden = !cards.length;
      keepBasketScroll(el, () => el.replaceChildren(...(items.length ? [hint(`Общие корзины: ${items.length}`)] : []), ...cards));
    } catch (e) {
      if (request !== seq) return;
      el.hidden = false;
      el.replaceChildren(failBlock(e, reload, { text: 'Общие корзины не загрузились' }));
    }
  };
  return { el, reload, destroy: () => { seq++; } };
}
