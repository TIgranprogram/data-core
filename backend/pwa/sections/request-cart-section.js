import { api, canUseRequestCart, session } from '../core/api.js';
import { current } from '../core/router.js';
import { confirmDlg, toast, toastError } from '../ui/kit/index.js';
import { basketActions, basketLines, basketPath, basketTitle, toFormation } from './request-baskets.js';
import { confirmCart, discardCart, freezeCart, readCart, unconfirmedCarts } from './request-cart-drafts.js';

export async function discardPendingFromBrowser(key, uid) {
  if (!(await confirmDlg('Убрать отправку из списка?',
    'Запись исчезнет из этого браузера. Если заявки уже созданы, они сохранятся.',
    { okText: 'Убрать отправку', danger: true }))) return false;
  try { discardCart(key, uid); }
  catch (error) { toastError(error, 'убрать отправку из браузера'); return false; }
  toast('Отправка убрана из списка');
  return true;
}

export function requestCartSection(makeForm, numberOf, storageKey) {
  const loadCatalog = async () => (await api('/stock/lookup', { query: { catalog: '1' } })).items || [];
  return {
    id: 'requestcart', title: 'Корзина', newTitle: 'Заявки из каталога', noun: 'заявки',
    canEdit: () => current().params.open ? session.sees('requests') : canUseRequestCart(),
    get: id => api(basketPath(id)),
    card: {
      heading: basketTitle, editTitle: basketTitle, view: () => [], noHistory: true,
      editLabel: 'Редактировать', extra: basket => basketLines(basket),
      actions: basket => basketActions(basket, numberOf),
    },
    form: {
      saveLabel: 'Создать заявки',
      build: async (base, ctx) => {
        if (location.origin === 'http://localhost:3102' && current().params.demo === 'pipe-reserve') {
          const sample = { id: 'demo-pipe', name: 'Труба 80×40×2', assortment: '80×40×2', metal: 'pipe', unit: 'м',
            dims: { width: 80, height: 40, thickness: 2, length: 6000 }, quantity: 90, washed: false,
            reservedQty: 12, openPurchases: [{ status: 'ordered', qty: 24, unit: 'м' }] };
          return makeForm([sample], '', { rows: [], pending: null }, null, true);
        }
        if (base?.id) {

          const shared = { rows: structuredClone(base.rows || []), pending: null };
          try { return makeForm(await loadCatalog(), '', shared, null, false, base, ctx); }
          catch (error) { return makeForm([], '', shared, error, false, base, ctx); }
        }
        const key = storageKey();
        let draft = readCart(key);
        if (draft.pending) freezeCart(key, draft);
        else if (!draft.rows.length) draft = unconfirmedCarts(key)[0] || draft;
        try { return makeForm(await loadCatalog(), key, draft, null, false, null, ctx); }
        catch (error) {
          if (!draft.rows.length) throw error;
          return makeForm([], key, draft, error, false, null, ctx);
        }
      },
      toBody: values => values,
      update: (id, body) => api(basketPath(id), { method: 'PATCH', body }),
      async create({ request, key }) {
        const result = await api('/supply/requests/bulk', { method: 'POST', body: request });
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
