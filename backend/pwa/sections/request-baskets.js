import { api, canUseRequestCart } from '../core/api.js';
import { h } from '../core/dom.js';
import { go, patch } from '../core/router.js';
import { actions, button, card, confirmDlg, failBlock, hint, stack } from '../ui/kit/index.js';
import { pic } from '../ui/kit/stock-pic.js';
import { groupBySupplier } from './request-supplier-groups.js';
import { pipeOrder } from './request-cart-pipe-input.js';
import { bulkLines } from './request-cart-output.js';

export const basketsPath = '/supply/baskets';
export const basketPath = id => `${basketsPath}/${encodeURIComponent(id)}`;
export const basketTitle = basket => `Корзина из каталога · ${basket.id.slice(-6).toUpperCase()}`;

export const editBasket = basket => patch({ of: 'requestcart', open: basket.id, new: undefined, fill: 'edit' }, { replace: false });
export const viewBasket = basket => patch({ of: 'requestcart', open: basket.id, new: undefined, fill: undefined }, { replace: false });

export function serializeBasket(rows, numberOf) {
  return rows.map(({ materialId, name, qty, article, unit, category, type, grade, supplierId, supplierName, orderLengthM, pipe }) => ({
    materialId, name, qty: numberOf(qty), article, unit, category, type, grade, supplierId, supplierName, orderLengthM,
    ...(pipe ? { pipe: { unitMode: pipe.unitMode, lengthM: pipe.lengthM, material: pipe.material } } : {}),
  }));
}

export function basketLines(basket, limit = Infinity) {
  const rows = basket.rows || [];
  return stack(...groupBySupplier(rows.slice(0, limit)).map(group => h('div', null,
    h('strong', null, group.label),
    ...group.rows.map(row => {
      const order = pipeOrder(row, row.qty);
      const quantity = order ? `${order.pieces} шт · ${order.metres} м` : `${row.qty} ${row.unit || ''}`.trim();
      const line = h('span', null, row.name, ' — ', quantity);
      return row.photo ? actions(pic(row.photo), line) : h('div', null, line);
    }))), rows.length > limit ? hint(`Ещё ${rows.length - limit} поз.`) : null);
}

export function basketActions(basket, numberOf) {
  return [canUseRequestCart() ? {
    label: 'Создать заявки',
    disabled: !basket.rows?.length,
    run: async (_row, ctx) => {
      if (!(await confirmDlg('Создать заявки?', 'Позиции из этой корзины появятся в «Формировать».', { okText: 'Создать заявки' }))) return;
      const done = await ctx.run(async () => {
        const suppliers = new Map(basket.rows.map(row => [row.materialId, row.supplierId]));
        const items = bulkLines(basket.rows, numberOf).map(line => ({ ...line,
          ...(suppliers.get(line.materialId) ? { supplierId: suppliers.get(line.materialId) } : {}),
        }));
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
      if (!(await confirmDlg('Удалить корзину?', 'Будет удалён только черновик. Заявки и номенклатура не изменятся.', { okText: 'Удалить', danger: true }))) return;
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
  const el = h('div', { hidden: true });
  let seq = 0;
  const reload = async () => {
    const request = ++seq;
    try {
      const { items = [] } = await api(basketsPath);
      if (request !== seq) return;
      el.hidden = !items.length;
      el.replaceChildren(hint(`Общие корзины: ${items.length}`), ...items.map(basket => card({ size: 'M',
        title: basketTitle(basket), meta: `Позиций: ${basket.rows?.length ?? 0}`,
        variant: 'table', body: basketLines(basket, 5),
        actions: [button({ label: 'Открыть', size: 'S', onClick: () => viewBasket(basket) }),
          button({ label: 'Редактировать', size: 'S', onClick: () => editBasket(basket) })] })));
    } catch (e) {
      if (request !== seq) return;
      el.hidden = false;
      el.replaceChildren(failBlock(e, reload, { text: 'Общие корзины не загрузились' }));
    }
  };
  return { el, reload, destroy: () => { seq++; } };
}
