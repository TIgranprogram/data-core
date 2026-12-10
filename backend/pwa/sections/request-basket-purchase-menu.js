import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, money } from '../core/format.js';
import { button, openPopMenu, stack, toastError } from '../ui/kit/index.js';

async function purchasePrices(path) {
  const suppliers = new Map();
  const limit = 200;
  for (let page = 1; ; page++) {
    const result = await api(path + '/prices', { query: { page, limit } });
    const purchases = result?.items || [];
    for (const purchase of purchases) {
      const id = String(purchase.supplierId || '').toLowerCase();
      if (id && !suppliers.has(id)) suppliers.set(id, { id, name: purchase.supplierName, date: purchase.date, price: purchase.price });
    }
    if (!purchases.length || page * limit >= (result?.total || purchases.length)) break;
  }
  return suppliers;
}

async function purchaseSuppliers(materialId, directory) {
  const path = '/materials/' + encodeURIComponent(materialId);
  const [prices, summary] = await Promise.allSettled([purchasePrices(path), api(path + '/summary')]);
  const suppliers = prices.value ?? new Map();
  // В сводке есть фактические закупки, для которых не записывали цену.
  for (const supplier of summary.value?.suppliers || []) {
    const id = String(supplier.supplierId || '').toLowerCase();
    if (!id || !supplier.count) continue;
    const known = suppliers.get(id);
    if (!known || String(supplier.lastDate || '') > String(known.date || '')) {
      suppliers.set(id, { id, name: supplier.name, date: supplier.lastDate });
    }
  }
  const history = [...suppliers.values()]
    .filter(supplier => (!directory || directory.has(supplier.id)) && (directory?.get(supplier.id) || supplier.name))
    .map(supplier => ({ ...supplier, name: directory?.get(supplier.id) || supplier.name }))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || a.name.localeCompare(b.name, 'ru'));
  return { history, unavailable: prices.status === 'rejected' && summary.status === 'rejected' };
}

function historyLabel(supplier) {
  const details = [supplier.date && date(supplier.date),
    session.canMoney && Number(supplier.price) > 0 ? money(supplier.price) + ' без НДС' : null].filter(Boolean).join(' · ');
  if (!details) return supplier.name;
  const label = stack(h('span', null, supplier.name), h('small', { class: 'muted' }, details));
  label.classList.add('k-cart-purchase-option');
  return label;
}

export async function purchasePositionItems(row, { suppliers, chooseOther, setSupplier, extraActions = [] }) {
  const directory = Array.isArray(suppliers)
    ? new Map(suppliers.filter(supplier => supplier.id && (supplier.shortName || supplier.name))
      .map(supplier => [String(supplier.id).toLowerCase(), supplier.shortName || supplier.name])) : null;
  const { history, unavailable } = row.materialId ? await purchaseSuppliers(row.materialId, directory) : { history: [] };
  const pick = supplier => Promise.resolve().then(() => setSupplier?.(supplier)).catch(toastError);
  const items = history.map(supplier => ({
    label: historyLabel(supplier), onSelect: setSupplier ? () => pick({ id: supplier.id, label: supplier.name }) : undefined,
  }));
  const actions = [
    chooseOther ? { label: 'Выбрать из справочника', onSelect: chooseOther } : null,
    row.supplierId && setSupplier ? { label: 'Без поставщика', onSelect: () => pick(null) } : null,
    row.materialId && session.sees('stock')
      ? { label: 'Открыть карточку позиции', href: '#stock?open=' + encodeURIComponent(row.materialId) } : null,
    ...extraActions,
  ].filter(Boolean);
  const empty = !row.materialId ? 'Позиция без связи с номенклатурой'
    : unavailable ? 'История закупок не загрузилась' : 'Поставщиков в истории пока нет';
  return { items, actions, empty };
}

export function purchasePositionButton(row, options) {
  const control = button({ label: row.name || row.title, kind: 'ghost', size: 'S', cls: 'k-cart-position-menu',
    onClick: async () => {
      const { items, actions, empty } = await purchasePositionItems(row, options);
      if (!control.isConnected) return;
      openPopMenu({ anchor: control, side: 'down', align: 'start', cls: 'k-cart-supplier-history',
        head: items.length ? null : h('div', { class: 'pm-title' }, empty),
        groups: [{ title: 'Поставщики из закупок', items }, { sep: items.length > 0, items: actions }] });
    },
  });
  control.setAttribute('aria-haspopup', 'menu');
  control.setAttribute('aria-expanded', 'false');
  return control;
}