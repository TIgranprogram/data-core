import { api, ApiError, canUseRequestCart, captureRequestSession, session } from '../core/api.js';
import { stockScopeKey } from '../core/stock-list.js';
import { supplierDialog } from './request-supplier-pick.js';
import { toast, toastError } from '../ui/kit/index.js';
import { getInvoice, getInvoiceBasketOrder, writeInvoice } from './invoice-workspace-api.js';
import { permissions } from './invoice-workspace-state.js';
import { confirmsOrderedWrite, orderedOutcome, orderedRows, validRevision } from './request-ordered-outcome.js';
import { bulkLines } from './request-cart-output.js';

const prefix = 'order';
const draftPrefix = 'invoice-draft:';
const unresolved = new WeakMap();
const invoiceRows = new WeakMap();
const canWriteOrdered = (rights = session) => rights.sees('requests') && rights.canEdit && rights.canMoney;
const actorScope = user => JSON.stringify([user?.organizationId ?? null, user?.baseRole || user?.role,
  ...['warehouseIds', 'stockCategoryIds', 'sections'].map(key => Array.isArray(user?.[key]) ? [...user[key]].sort() : null)]);
const invoicePath = ref => '/supply/invoices/' + encodeURIComponent(ref.invoiceId);
const orderPath = ref => '/supply/baskets/' + encodeURIComponent(ref.basketId) + '/orders/' + encodeURIComponent(ref.operationId);
const fullDraftSource = { name: 'Состав черновика' };

function orderedWriteScope() {
  const request = captureRequestSession('PATCH');
  const scope = stockScopeKey();
  const actor = session.realUser;
  return {
    actorId: actor?.id, actorScope: actorScope(actor), signal: request.signal,
    check() {
      request.check();
      if (stockScopeKey() !== scope) throw new ApiError('Доступ к складу изменился. Откройте корзину заново.', 403);
    },
  };
}

export function orderedBasketKey(source, invoiceId) {
  return [prefix, source.basketId, source.operationId, invoiceId].join(':');
}

export function orderedBasketRef(key) {
  if (String(key || '').startsWith(draftPrefix)) {
    const invoiceId = key.slice(draftPrefix.length);
    if (!/^[a-f0-9]{24}$/i.test(invoiceId)) throw new Error('Некорректная ссылка на черновик счёта');
    return { invoiceId: invoiceId.toLowerCase(), fullDraft: true };
  }
  if (!String(key || '').startsWith(prefix + ':')) return null;
  const [, basketId, operationId, invoiceId, extra] = key.split(':');
  if (!basketId || !operationId || !invoiceId || extra !== undefined) throw new Error('Некорректная ссылка на заказанную корзину');
  return { basketId, operationId, invoiceId };
}

export function orderedBasketRoute(source, invoiceId) {
  const open = source?.basketId && source.operationId ? orderedBasketKey(source, invoiceId) : draftPrefix + invoiceId;
  return { of: 'requestcart', open, fill: 'edit', draftLines: undefined, new: undefined };
}

function checkSource(invoice, ref) {
  if (ref.fullDraft) {
    const lines = orderedRows(invoice?.requests);
    if (invoice?.id !== ref.invoiceId || invoice.partial || !validRevision(invoice.version) || !lines?.size ||
      [...lines.values()].some(row => row.invoiceId !== ref.invoiceId)) {
      throw new Error('Полный состав черновика недоступен. Откройте счёт с доски заново.');
    }
    return;
  }
  const source = invoice?.basketContext;
  if (invoice?.id !== ref.invoiceId || source?.kind !== 'order' || String(source.basketId) !== ref.basketId || source.operationId !== ref.operationId) {
    throw new Error('Состав счёта изменился. Откройте корзину с доски заново.');
  }
}

function fromInvoice(key, invoice, source, ref, rights = session) {
  checkSource(invoice, ref);
  const byId = new Map((source.requests || []).map(row => [String(row.id), row]));
  const supplier = { supplierId: invoice.supplierId || null, supplierName: invoice.supplierName || '' };
  const lines = (invoice.requests || []).filter(row => !row.deletedAt && row.status !== 'cancelled');
  const financeSupported = (!invoice.currency || invoice.currency === 'RUB') && !invoice.vatMode &&
    !Object.keys(invoice.financialLines || {}).length;
  const orderSource = ref.fullDraft && invoice.basketContext?.kind === 'order' ? invoice.basketContext : null;
  const basket = {
    ...source, ...supplier, id: key, basketId: ref.basketId, operationId: ref.operationId, fullDraft: ref.fullDraft, orderSource,
    invoiceId: ref.invoiceId, revision: invoice.version, orderedEditor: true,
    orderedEditable: !orderSource && canWriteOrdered(rights) && permissions(invoice, rights).basketEditable && !!supplier.supplierId && financeSupported,
    orderedCanAdd: canUseRequestCart() && !lines.some(row => row.salesOrderId || row.salesOrderLineId),
    rows: [], linkedRequests: lines.map(row => ({ ...byId.get(String(row.id)), ...row, ...supplier })),
  };
  invoiceRows.set(basket, invoice.requests);
  return basket;
}

export async function readOrderedBasket(key, ref = orderedBasketRef(key)) {
  const scope = captureRequestSession();
  const invoice = await getInvoice(ref.invoiceId);
  scope.check();
  checkSource(invoice, ref);
  const source = ref.fullDraft ? fullDraftSource : await getInvoiceBasketOrder(invoice);
  scope.check();
  return fromInvoice(key, invoice, source, ref);
}

async function readFreshOrder(key, scope) {
  const ref = orderedBasketRef(key);
  scope.check();
  const options = { fresh: true, signal: scope.signal };
  const actor = await api('/auth/me', options);
  scope.check();
  if (!scope.actorId || actor?.id !== scope.actorId) throw new ApiError('Сеанс изменился. Откройте корзину заново.', 403);
  const rights = Object.create(session, { user: { value: actor } });
  if (!rights.sees('requests')) throw new ApiError('Нет доступа к разделу «Заявки».', 403);
  const invoice = await api(invoicePath(ref), options);
  scope.check();
  checkSource(invoice, ref);
  if (ref.fullDraft) {
    const result = fromInvoice(key, invoice, fullDraftSource, ref, rights);
    result.orderProof = [...orderedRows(invoice.requests).values()].every(row =>
      row.status === 'ordered' && row.supplierId === invoice.supplierId);
    result.orderedEditable &&= actor.canMoney === true && actorScope(actor) === scope.actorScope;
    return result;
  }
  const source = await api(orderPath(ref), options);
  scope.check();
  const lines = orderedRows(invoice.requests), members = orderedRows(source?.requests);
  if (source?.id !== ref.basketId || source.operationId !== ref.operationId || !lines?.size || !members || !validRevision(invoice.version)) {
    throw new Error('Сервер не вернул полный состав и версию корзины.');
  }
  const orderProof = [...lines].every(([id, row]) => {
    const member = members.get(id);
    return member?.qty === row.qty && row.invoiceId === ref.invoiceId && row.supplierId === invoice.supplierId &&
      (!row.article || !member.article || member.article === row.article);
  }) && [...members].every(([id, row]) => row.invoiceId !== ref.invoiceId || lines.has(id));
  const result = fromInvoice(key, invoice, source, ref, rights);
  result.orderProof = orderProof;
  result.orderedEditable &&= actor.canMoney === true && actorScope(actor) === scope.actorScope;
  return result;
}

export function reviewOrderedWrite(base) {
  const state = unresolved.get(base);
  if (!state) return;
  return {
    read: () => readFreshOrder(base.id, state.scope),
    compare(fresh) {
      const result = state.review.compare(fresh);
      state.checked = result.mayRetry === true;
      return result;
    },
    matches(candidate) {
      const allowed = state.checked && state.review.matches(candidate);
      state.checked = false;
      state.replay = allowed;
      return allowed;
    },
  };
}

function unconfirmedWrite(cause) {
  const error = new ApiError('Сервер не подтвердил сохранение состава корзины.');
  error.writeOutcomeUnknown = true;
  error.cause = cause;
  return error;
}

export async function saveOrderedBasket(base, body) {
  const ref = orderedBasketRef(base.id);
  const pending = unresolved.get(base);
  const scope = pending?.scope || orderedWriteScope();
  scope.check();
  if (!canWriteOrdered()) throw new ApiError('Правка состава корзины недоступна.', 403);
  if (pending) {
    const replay = pending.replay;
    pending.replay = false;
    if (!replay || !pending.review.matches(body) || !pending.review.compare(await readFreshOrder(base.id, scope)).mayRetry) {
      throw new ApiError('Состав корзины изменился. Проверьте текущие значения.', 409);
    }
    scope.check();
    if (!canWriteOrdered()) throw new ApiError('Правка состава корзины недоступна.', 403);
  }
  let saved;
  try {
    saved = await api(invoicePath(ref) + (ref.fullDraft ? '/draft-composition' : '/draft-basket'), {
      method: 'PATCH', noWait: true, signal: scope.signal,
      body: ref.fullDraft ? body : { basketId: ref.basketId, operationId: ref.operationId, ...body },
    });
    scope.check();
  } catch (error) {
    if (error?.sessionCancelled) throw error;
    if (!error?.writeOutcomeUnknown && error?.status !== 0 && !(error?.status >= 500 && error?.status < 600)) throw error;
    const state = { scope, review: orderedOutcome(base, body) };
    unresolved.set(base, state);
    throw error.writeOutcomeUnknown ? error : unconfirmedWrite(error);
  }
  try {
    checkSource(saved, ref);
    if (!confirmsOrderedWrite(base, invoiceRows.get(base), saved, body)) {
      throw new Error('Сервер не подтвердил отправленный состав корзины');
    }
    const result = fromInvoice(base.id, saved, { ...base, requests: base.linkedRequests }, ref);
    unresolved.delete(base);
    return result;
  } catch (error) {
    unresolved.set(base, { scope, review: orderedOutcome(base, body) });
    throw unconfirmedWrite(error);
  }
}

export function orderedBasketChanges(base, rows, linkedEdits, numberOf) {
  const items = bulkLines(rows, numberOf).map(({ materialId, qty, note }) => ({
    materialId, qty, ...(note ? { notes: note } : {}),
  }));
  if (items.some(item => item.notes?.length > 2000 || !Number.isFinite(item.qty))) return null;
  return {
    version: base.revision,
    edits: linkedEdits.filter(edit => !edit.detach && edit.qty !== undefined)
      .map(({ requestId, expectedQty, qty }) => ({ requestId, expectedQty, qty })),
    removeIds: linkedEdits.filter(edit => edit.detach).map(edit => edit.requestId),
    items,
  };
}

// Смена относится ко всему черновику. Не смешиваем её с правкой состава.
export async function changeDraftSupplier(base, ctx, dirty, form) {
  if (!base.orderedEditable || !canWriteOrdered() || unresolved.has(base)) return;
  if (dirty) return toast('Сначала сохраните изменения состава корзины', { tone: 'warn' });
  let saved = false, fresh;
  try {
    const scope = orderedWriteScope();
    await ctx.run(async () => {
      const supplier = await supplierDialog({
        title: 'Сменить поставщика', okText: 'Сменить', exclude: base.supplierId,
        note: 'Сейчас — ' + base.supplierName + '. Изменятся все позиции черновика. Прежний договор будет снят.',
        submit: choice => choice,
      });
      if (!supplier) return;
      form.inert = true;
      scope.check();
      const invoice = await getInvoice(base.invoiceId, { fresh: true, signal: scope.signal });
      scope.check();
      const rights = permissions(invoice, session);
      if (invoice.id !== base.invoiceId || invoice.version !== base.revision || invoice.supplierId !== base.supplierId ||
          !rights.basketEditable || !rights.meta || !canWriteOrdered()) {
        throw new Error('Черновик изменился или недоступен. Откройте корзину заново.');
      }
      const updated = await writeInvoice(invoice, session, 'meta', { supplierId: supplier.value, draftVersion: base.revision });
      scope.check();
      if (updated?.id !== invoice.id || updated.supplierId !== supplier.value) {
        throw new Error('Смена поставщика не подтверждена. Обновите счёт перед повтором.');
      }
      saved = true;
      fresh = await readFreshOrder(base.id, scope);
      if (!fresh.orderProof || fresh.supplierId !== supplier.value) throw new Error('Поставщик изменился');
    });
    if (!saved) return;
    scope.check();
    await ctx.setRow(fresh);
    await ctx.edit();
    toast('Поставщик изменён: ' + fresh.supplierName);
  } catch (error) {
    if (error.sessionCancelled) return;
    if (saved || error.writeOutcomeUnknown) {
      ctx.changed();
      await ctx.reload();
      toast('Проверьте поставщика в обновлённом счёте', { tone: 'warn' });
    } else toastError(error, 'сменить поставщика');
  } finally { form.inert = false; }
}
