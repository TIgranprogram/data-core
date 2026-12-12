import { h } from '../core/dom.js';
import { current, patch } from '../core/router.js';
import { catalogFacetQuery, parseFt } from '../core/facets.js';
import { enhanceSelect, facetFilter, field, select, stack } from '../ui/kit/index.js';
import { catalogChoices } from './supplier-catalog-categories.js';

const ORDERS = [
  ['name', 'Название А–Я'],
  ['price', 'Цена по возрастанию'],
  ['-price', 'Цена по убыванию'],
  ['priceDate', 'Дата цены по возрастанию'],
  ['-priceDate', 'Дата цены по убыванию'],
];
const PRICES = [['', 'Любая'], ['noPrice', 'Без цены'], ['stale', 'Устарела или без даты']];
const LINKS = [['', 'Любая'], ['unmatched', 'Без связи со складом']];
export const catalogFilterKeys = ['catId', 'subId', 'supplierId', 'offerState', 'priceState', 'linkState', 'flag', 'ft'];

export function catalogOrder(params) {
  return [params.sort, params.ord].find(key => ORDERS.some(([value]) => value === key)) || 'name';
}

function offerState(P) {
  if (P.supplierId === 'none') return 'none';
  return P.offerState === 'offers' ? 'offers' : '';
}

function conditions(P) {
  return {
    priceState: P.priceState || (['noPrice', 'stale'].includes(P.flag) ? P.flag : ''),
    linkState: P.linkState || (P.flag === 'unmatched' ? P.flag : ''),
  };
}

export function catalogQuery(P) {
  const offer = offerState(P);
  const { priceState, linkState } = conditions(P);
  const order = catalogOrder(P);
  return {
    view: offer === 'offers' ? 'offers' : 'all',
    ...(P.q ? { search: P.q } : {}),
    ...(P.supplierId ? { supplierId: P.supplierId } : {}),
    ...(P.subId || P.catId ? { categoryId: P.subId || P.catId } : {}),
    ...(order.startsWith('-') ? { dir: 'desc' } : {}),
    ...(offer !== 'none' && ['noPrice', 'stale'].includes(priceState) ? { [priceState]: '1' } : {}),
    ...(offer !== 'none' && linkState === 'unmatched' ? { unmatched: '1' } : {}),
  };
}

export function catalogListQuery(params) {
  return { ...catalogQuery(params), catalogFacets: '1', ...catalogFacetQuery(params.ft) };
}

export function catalogExportQuery(params) {
  const { view, dir, ...query } = catalogListQuery(params);
  return query;
}

export function catalogFilterCount(P) {
  const technical = Object.values(parseFt(P.ft)).filter(Boolean).length;
  const category = P.subId || P.catId;
  const offer = offerState(P);
  if (offer === 'none') return Number(Boolean(category)) + 1 + technical;
  const { priceState, linkState } = conditions(P);
  return [category, offer, P.supplierId, priceState, linkState].filter(Boolean).length + technical;
}

export const hasCatalogFilters = P => catalogFilterCount(P) > 0;

export function catalogSortControl() {
  const label = 'Сортировка';
  const control = select({ label, options: ORDERS, onChange: value => patch({
    ord: value === 'name' ? undefined : value, sort: undefined, all: '1', page: undefined,
  }) });
  return { el: field(label, control), update: P => { control.value = catalogOrder(P); } };
}

export function catalogFilterControls(getCounts) {
  const change = update => patch({ ...update, all: '1', page: undefined });
  const technical = facetFilter({ catalogue: true, inline: false,
    onChange: ({ ft }) => change({ ft: ft || undefined }),
  });
  const control = (label, options, onChange) => select({ label, options, onChange });
  const category = control('Категория', [['', 'Все категории']], catId => {
    const { supplierId } = current().params;
    const available = previousCounts && catalogChoices(previousCounts, catId).suppliers;
    change({ catId: catId || undefined, subId: undefined, ft: undefined,
      supplierId: supplierId === 'none' || available?.some(item => item.value === supplierId) ? supplierId : undefined });
  });
  const supplier = control('Поставщик', [['', 'Все поставщики']], supplierId => change({ supplierId: supplierId || undefined }));
  const offer = control('Предложения', [['', 'Все позиции'], ['offers', 'С предложениями'], ['none', 'Без предложений']], value => {
    const P = current().params;
    change(value === 'none'
      ? { supplierId: 'none', offerState: undefined, priceState: undefined, linkState: undefined, flag: undefined }
      : { supplierId: P.supplierId === 'none' ? undefined : P.supplierId, offerState: value || undefined });
  });
  const changeCondition = (key, value) => {
    const { priceState, linkState } = conditions(current().params);
    change({ priceState: priceState || undefined, linkState: linkState || undefined, [key]: value || undefined, flag: undefined });
  };
  const price = control('Цена', PRICES, value => changeCondition('priceState', value));
  const link = control('Связь со складом', LINKS, value => changeCondition('linkState', value));
  const supplierField = field('Поставщик', supplier);
  const priceField = field('Цена', price);
  const linkField = field('Связь со складом', link);
  const el = stack(field('Категория', category), field('Предложения', offer), supplierField, priceField, linkField, technical.el);
  let sequence = 0;
  let previousBranch;
  let previousCounts;
  function setOptions(el, options, selected, fallback) {
    const choices = options.some(item => item.value === selected) || !selected
      ? options : [...options, { value: selected, label: fallback }];
    el.replaceChildren(...choices.map(({ value, label }) => h('option', { value }, label)));
    el.value = selected;
    enhanceSelect(el);
  }
  async function update(P) {
    const turn = ++sequence;
    technical.update({ ...P, categoryId: P.subId || P.catId });
    const state = offerState(P);
    const branch = P.subId || P.catId || '';
    const supplierId = state === 'none' ? '' : P.supplierId || '';
    const values = conditions(P);
    offer.value = state;
    price.value = values.priceState;
    link.value = values.linkState;
    supplierField.hidden = priceField.hidden = linkField.hidden = state === 'none';
    const counts = await getCounts().catch(() => null);
    if (!counts || turn !== sequence) return;
    if (counts !== previousCounts || branch !== previousBranch || (supplierId && ![...supplier.options].some(item => item.value === supplierId))) {
      const { categories, suppliers } = catalogChoices(counts, branch);
      setOptions(category, [{ value: '', label: 'Все категории' }, ...categories], branch, 'Выбранная категория');
      setOptions(supplier, [{ value: '', label: 'Все поставщики' }, ...suppliers], supplierId,
        counts.suppliers?.find(item => item.id === supplierId)?.name || 'Выбранный поставщик');
      previousCounts = counts;
      previousBranch = branch;
    } else {
      category.value = branch;
      supplier.value = supplierId;
    }
  }
  return {
    el, quick: technical.quick, applied: technical.applied, update, receive: technical.receive,
    reset: technical.reset, destroy: () => { sequence++; technical.destroy(); },
  };
}
