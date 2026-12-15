import { api, canUseRequestCart } from '../core/api.js';
import { h } from '../core/dom.js';
import { current, patch } from '../core/router.js';
import { button, confirmDlg, hint, openPopMenu, stack, toast, toastError } from '../ui/kit/index.js';
import { basketActions, basketLines, basketPath, basketSubtitle, basketTitle, canEditBasket, canOrderBasket, hasPendingBasketOrder, loadSharedBasket, serializeBasket, toFormation } from './request-baskets.js';
import { orderedBasketChanges, orderedBasketRef, orderedBasketRoute, readOrderedBasket, reviewOrderedWrite, saveOrderedBasket } from './request-ordered-basket.js';
import { renderBasketLines } from './request-basket-lines.js';
import { canMoveBasketRequests, chooseRequestBasket } from './request-basket-moves.js';
import { confirmCart, discardCart, freezeCart, readCart, storageUnavailable, storedRequest, unconfirmedCarts } from './request-cart-drafts.js';
import { lookupRequestCatalog } from './request-cart-catalog.js';
import { reviewBasketWrite } from './request-basket-outcome.js';
import { bulkLines } from './request-cart-output.js';

const newUid = () => globalThis.crypto?.randomUUID?.() || Array.from(
  globalThis.crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0'),
).join('');

export function prepareCartSubmission(key, draft, numberOf) {
  if (draft.pending) return { draft };
  const items = bulkLines(draft.rows, numberOf);
  if (items.some(item => item.note?.length > 2000 || !Number.isFinite(item.qty))) {
    toast('Разделите заказ: слишком много длин или слишком большое количество для одной позиции', { error: true });
    return {};
  }
  const next = { ...draft, pending: { clientUid: newUid(), items } };
  try { freezeCart(key, next); }
  catch {
    const active = readCart(key);
    return { draft: active.pending?.clientUid === next.pending.clientUid ? active : null, storageError: true };
  }
  return { draft: next };
}

export function readBasketEdits(basket, rows, linkedEdits, numberOf) {
  if (linkedEdits.some(edit => edit.qty === null)) return { errors: true };
  if (basket.orderedEditor) {
    const values = orderedBasketChanges(basket, rows, linkedEdits, numberOf);
    if (!values) toast('Уточните раскрой или количество новых позиций', { error: true });
    return values ? { values } : { errors: true };
  }
  return { values: { revision: basket.revision,
    ...(rows.length || basket.rows?.length ? { rows: serializeBasket(rows, numberOf) } : {}),
    ...(linkedEdits.length ? { linkedEdits } : {}) } };
}

export async function discardPendingFromBrowser(key, uid) {
  if (!(await confirmDlg('Убрать отправку из списка?',
    'Запись исчезнет из этого браузера. Если заявки уже созданы, они сохранятся.',
    { okText: 'Убрать отправку', danger: true }))) return false;
  try { discardCart(key, uid); }
  catch (error) { toastError(error, 'убрать отправку из браузера'); return false; }
  toast('Отправка убрана из списка');
  return true;
}

export function pendingCartButtons(key, currentUid, { includeActive, disabled, open }) {
  const waiting = unconfirmedCarts(key);
  if (includeActive) {
    const active = readCart(key);
    if (active.pending && !waiting.some(cart => cart.pending.clientUid === active.pending.clientUid)) waiting.push(active);
  }
  const others = waiting.filter(cart => cart.pending.clientUid !== currentUid);
  return others.map((cart, index) => button({
    label: 'Проверить отправку' + (others.length > 1 ? ' №' + (index + 1) : '') + ' (' + cart.pending.items.length + ')',
    disabled,
    onClick: () => open(cart),
  }));
}

export function discardPendingButton(key, draft, disabled, onDiscard) {
  return button({ label: 'Убрать из списка', kind: 'ghost', disabled, onClick: async () => {
    if (await discardPendingFromBrowser(key, draft.pending.clientUid)) onDiscard(draft);
  } });
}

export function basketEditorActions(basket, ctx, numberOf, dirty, editedBasket, plainExcel) {
  function commands(source) {
    if (!source || !ctx) return [];
    if (source.orderedEditor) return [{
      label: 'Открыть счёт',
      run: () => patch({ of: 'invoicecard', open: source.invoiceId, fill: undefined, draftLines: undefined }, { replace: false }),
    }];
    const linked = (source.linkedRequests || []).map(row => ({ ...row, status: 'requested' }));
    const movable = canMoveBasketRequests(linked);
    const perPosition = linked.some(row => canMoveBasketRequests([row])) ||
      (canOrderBasket() && (source.rows?.length || linked.length));
    return [
      perPosition && { label: 'Действия по поставщикам и позициям', run: () => ctx.reload() },
      movable && { label: 'Переместить все связанные заявки', run: async () => {
        if (await chooseRequestBasket(linked, source, ctx.reload)) await ctx.reload();
      } },
      ...basketActions(source, numberOf).filter(action => action && !action.disabled)
        .map(action => ({ label: action.label, danger: action.label === 'Удалить корзину', run: () => action.run(source, ctx) })),
    ].filter(Boolean);
  }
  async function perform(label) {
    try {
      let source = basket;
      if (dirty()) {
        const save = await confirmDlg('Сохранить изменения корзины?', 'Чтобы выполнить «' + label + '», сохраните текущий состав.', { okText: 'Сохранить и продолжить' });
        if (!save) return;
        source = await ctx.saveForm();
        if (!source) return;
      }
      const selected = commands(source).find(command => command.label === label);
      if (selected) await selected.run();
      else toast('Действие больше недоступно для этого состава', { tone: 'warn' });
    } catch (error) { toastError(error, label); }
  }
  const control = button({ label: 'Действия корзины', size: 'S', kind: 'ghost', onClick: event => {
    const items = commands(basket && dirty() ? editedBasket() : basket).map(({ label, danger }) => ({ label, danger, onSelect: () => perform(label) }));
    if (plainExcel) items.push({ label: 'Excel без фото', onSelect: plainExcel });
    openPopMenu({ anchor: event.currentTarget, align: 'start', side: 'down', groups: [{ items }] });
  } });
  control.setAttribute('aria-haspopup', 'menu');
  return control;
}

export function linkedBasketDraft(basket, numberOf) {
  const originals = basket?.linkedRequests || [];
  const rows = new Map(originals.map(row => [row.id, { ...row, linked: true }]));
  function collect() {
    return originals.flatMap(row => {
      const current = rows.get(row.id);
      const expected = { requestId: row.id, expectedQty: row.qty ?? null, expectedSupplierId: row.supplierId || null };
      if (!current) return [{ ...expected, detach: true }];
      const qty = numberOf(current.qty);
      const supplierId = current.supplierId || null;
      const fields = { ...(qty !== expected.expectedQty ? { qty } : {}),
        ...(supplierId !== expected.expectedSupplierId ? { supplierId } : {}) };
      return Object.keys(fields).length ? [{ ...expected, ...fields }] : [];
    });
  }
  return { rows, collect };
}

export function requestCartSection(makeForm, numberOf, storageKey, { catalogEntry = false } = {}) {
  const loadCatalog = async () => (await lookupRequestCatalog()).items || [];
  const editableBasket = basket => !!basket && (basket.orderedEditor ? basket.orderedEditable : !hasPendingBasketOrder(basket));
  const subtitle = basket => basket.fullDraft ? basket.supplierName : basketSubtitle(basket.orderedEditor ? { ...basket, id: basket.basketId } : basket);
  return {
    id: 'requestcart', title: 'Корзина', newTitle: 'Корзина', noun: 'заявки',
    kind: basket => basket?.orderedEditor ? 'Корзина' : '',
    canEdit: () => current().params.open ? canEditBasket() : canUseRequestCart(),
    get: key => {
      const ref = orderedBasketRef(key);
      return ref ? readOrderedBasket(key, ref) : loadSharedBasket(key);
    },
    card: {
      heading: basketTitle, subheading: subtitle, editTitle: basketTitle, editSub: subtitle, view: () => [], noHistory: true,
      editLabel: 'Редактировать', editable: editableBasket,
      extra: (basket, ctx) => basket.orderedEditor
        ? stack(basket.orderedEditable ? null : hint(basket.orderSource
          ? 'В счёте остались позиции одной корзины. Откройте её для редактирования.'
          : 'Правка состава недоступна. Уточните состояние в карточке счёта.'),
          renderBasketLines(basket, { movable: false, showInvoice: false }))
        : basketLines(basket, Infinity, ctx, numberOf),
      actions: basket => basket.orderedEditor
        ? [
          basket.orderSource && { label: 'Открыть исходную корзину', run: () => patch(orderedBasketRoute(basket.orderSource, basket.invoiceId), { replace: false }) },
          { label: 'Открыть счёт', run: () => patch({ of: 'invoicecard', open: basket.invoiceId, fill: undefined, draftLines: undefined }, { replace: false }) },
        ].filter(Boolean)
        : basketActions(basket, numberOf),
    },
    form: {
      saveLabel: 'Создать заявки',
      editable: editableBasket,
      build: async (base, ctx) => {
        if (location.origin === 'http://localhost:3102' && current().params.demo === 'pipe-reserve') {
          const sample = { id: 'demo-pipe', name: 'Труба 80×40×2', assortment: '80×40×2', metal: 'pipe', unit: 'м',
            dims: { width: 80, height: 40, thickness: 2, length: 6000 }, quantity: 90, washed: false,
            reservedQty: 12, openPurchases: [{ status: 'ordered', qty: 24, unit: 'м' }] };
          return makeForm([sample], '', { rows: [], pending: null }, null, true);
        }
        if (base?.id) {
          const shared = { rows: structuredClone(base.rows || []), pending: null };
          const supplierLookup = base.orderedEditor ? Promise.resolve(undefined)
            : api('/partners', { query: { type: 'supplier', limit: 500 } }).then(({ items }) => items || [], () => null);
          const [catalog, suppliers] = await Promise.all([loadCatalog().catch(error => error), supplierLookup]);
          return makeForm(Array.isArray(catalog) ? catalog : [], '', shared,
            Array.isArray(catalog) ? null : catalog, false, base, ctx, suppliers);
        }
        const key = storageKey();
        let draft = readCart(key);
        if (!catalogEntry) {
          if (draft.pending) {
            try { freezeCart(key, draft); }
            catch { /* Старая команда остаётся доступной из активного ключа. */ }
          } else if (!draft.rows.length) draft = unconfirmedCarts(key)[0] || draft;
        }
        let catalog;
        try { catalog = await loadCatalog(); }
        catch (error) {
          if (!catalogEntry && !draft.rows.length) throw error;
          return makeForm([], key, draft, error, false, null, ctx);
        }
        return makeForm(catalog, key, draft, null, false, null, ctx);
      },
      toBody: values => values,
      writeOutcomeReview(base, body) {
        if (base?.orderedEditor) return reviewOrderedWrite(base);
        const review = reviewBasketWrite(base, body);
        if (review) return { ...review, read: () => api(basketPath(base.id), { fresh: true }) };
      },
      update: (id, body, base) => base?.orderedEditor
        ? saveOrderedBasket(base, body)
        : api(basketPath(id), { method: 'PATCH', body, noWait: true }),
      async create({ request, key }) {
        const persisted = storedRequest(key, request.clientUid);
        if (!persisted || JSON.stringify(persisted.items) !== JSON.stringify(request.items)) throw new Error(storageUnavailable);
        const result = await api('/supply/requests/bulk', { method: 'POST', body: persisted });
        if (result?.total !== request.items.length || result?.items?.length !== request.items.length) {
          throw new Error('Не получено подтверждение всех заявок');
        }
        confirmCart(key, request.clientUid);
        return result;
      },
      afterSave(_saved, { isNew }) {
        if (!isNew) return false;
        toFormation();
        return true;
      },
    },
  };
}
