import { canOpen } from '../core/route-access.js';
import { canEditSection, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { actions, button, catalogShelves, hint, link, searchBox, select, stack } from '../ui/kit/index.js';
import { openCard } from '../ui/kit/card.js';
import { materialCardLink } from './material-card-link.js';
import { stock } from './stock.js';
import { lookupRequestCatalog, opensMetalList, syncCatalogPhotos } from './request-cart-catalog.js';
import { catalogSizeLabel } from './basket-line-facts.js';
import { cartPosition, cartToolbar } from './request-cart-layout.js';

function openCatalogPosition(event, { id, copy = false, category, refreshed, closed, useExisting }) {
  const parent = event.currentTarget.closest('.drawer');
  let saved, card;
  const form = {
    ...stock.form,
    closeAfterCreate: true,
    initial: () => copy ? stock.form.initial(id) : { name: '', unit: 'шт', categoryName: category || '', photos: [] },
    fields: record => stock.form.fields(record, copy ? id : null, useExisting && (async candidate => {
      await useExisting(candidate);
      card.close();
      closed?.();
    }), { categoryName: category }),
    create: async body => (saved = await stock.form.create(body, copy, { linkSource: false })),
    update: async (key, body, record) => (saved = await stock.form.update(key, body, record)),
  };
  return card = openCard({ ...stock, newTitle: copy ? 'Создать похожую позицию' : stock.newTitle, form },
    { id: copy ? undefined : id, mode: id && !copy ? 'view' : 'create', fill: id && !copy ? 'edit' : undefined, parent },
    { changed() {}, close() { closed?.(); if (saved) void refreshed?.(id ? undefined : saved); } });
}

export function catalogCreatePosition(category, { refreshed, opened, closed, useExisting } = {}) {
  if (!canOpen(session, 'stock') || !canEditSection(stock)) return null;
  return button({ label: '+ Создать позицию', kind: 'primary', size: 'S',
    onClick: event => {
      const card = openCatalogPosition(event, { category, refreshed, closed, useExisting });
      opened?.(card);
    } });
}

export function catalogPositionActions(row, { alternatives, useExisting, cardEvents }) {
  if (!canOpen(session, 'stock') || !row.materialId) return null;
  const editable = canEditSection(stock);
  const sources = alternatives.flatMap(variant => (variant.pipe?.sourceMaterials || [variant]).map(item => ({ ...item, length: variant.pipe?.lengthM })));
  const choose = sources.length > 1;
  let id = choose ? '' : row.materialId;
  const open = (copy, event) => openCatalogPosition(event, { id, copy, refreshed: cardEvents.refreshed, useExisting });
  const view = h('span', null, materialCardLink(id, undefined, cardEvents));
  const edit = editable ? button({ label: 'Редактировать', size: 'S', disabled: !id, onClick: event => open(false, event) }) : null;
  const copy = editable ? button({ label: 'Создать похожую', size: 'S', disabled: !id, onClick: event => open(true, event) }) : null;
  const source = choose ? select({ label: 'Конкретная позиция склада', options: [
    ['', 'Выберите позицию'], ...sources.map(item => [item.materialId, [item.name, item.length && item.length + ' м', item.article, item.unit].filter(Boolean).join(' · ') || item.materialId]),
  ], value: '', onChange: value => { id = value; view.replaceChildren(...(id ? [materialCardLink(id, undefined, cardEvents)] : [])); if (editable) edit.disabled = copy.disabled = !id; } }) : null;
  return h('div', null, source, actions(view, edit, copy));
}

export function regularCatalogLine(row, { openPosition, focusTarget, signals, input, actionCell, quick, columns, toggle, focus }) {
  const position = row.catalogKey || row.materialId;
  const expanded = openPosition === position;
  const name = catalogSizeLabel(row);
  const trigger = button({ label: name, kind: 'ghost', size: 'S', cls: 'k-catalog-disclosure',
    onClick: () => toggle(expanded ? null : position) });
  trigger.replaceChildren(h('strong', null, row.name), name.slice(row.name.length));
  trigger.setAttribute('aria-label', name);
  trigger.setAttribute('data-catalog-disclosure', '');
  trigger.setAttribute('aria-expanded', String(expanded));
  if (focusTarget?.position === position) focus(trigger);
  const line = { cells: [stack(cartPosition(row, null, trigger), ...signals), row.unit || '—', input.el, actionCell] };
  if (!expanded) return line;
  const details = [
    row.grade && 'Марка ' + row.grade,
    row.thickness != null && 'Толщина ' + row.thickness + ' мм',
    Number.isFinite(row.quantity) && 'На складе ' + row.quantity.toLocaleString('ru-RU') + ' ' + (row.unit || ''),
  ].filter(Boolean);
  return [line, h('tr', { class: 'cart-review-detail' }, h('td', { colspan: columns.length },
    stack(details.length ? hint(details.join(' · ')) : hint('Дополнительных сведений нет'), quick())))];
}

export async function refreshCatalogItems(onLoaded, onError) {
  try {
    const { items = [] } = await lookupRequestCatalog();
    onLoaded(items);
  } catch (error) { onError(error); }
}

// Поздний ответ списка сохраняет более свежие фото открытых за это время
// карточек, но не теряет изменения остальных позиций.
export function catalogCardEvents({ active, loaded, viewed, failed }) {
  let pending;
  return {
    async refreshed(created) {
      const previews = pending = new Map();
      try {
        await refreshCatalogItems(items => {
          if (pending !== previews || !active()) return;
          if (previews.size) syncCatalogPhotos(items, [...previews.values()]);
          loaded(items, created);
        }, error => { if (pending === previews && active()) failed(error); });
      } finally {
        if (pending === previews) pending = null;
      }
    },
    viewed(item) {
      if (!active()) return;
      pending?.set(String(item.materialId || item.id), item);
      viewed(item);
    },
  };
}

export function supplierPricesLink() {
  return canOpen(session, 'suppliercatalog') ? link({ label: 'Прайсы поставщиков', href: '#suppliercatalog' }) : null;
}

export function catalogHeader({ title, back, query, onSearch, blank, showPrices, allowCreate, category, refresh, useExisting }) {
  const prices = showPrices ? supplierPricesLink() : null;
  const create = allowCreate ? catalogCreatePosition(category, { refreshed: refresh, useExisting }) : null;
  const search = blank ? null : searchBox({ label: 'Поиск по каталогу', placeholder: 'Название или артикул', value: query, onSearch });
  return { el: cartToolbar(title, back, search?.el, create || prices ? actions(create, prices) : null), search };
}

const shelves = [
  ['Металлопрокат', /труб|лист|металл|прокат|швеллер|балк|арматур|уголок/i],
  ['Крепёж и комплектующие', /креп|метиз|фурнит|комплект|подшип/i],
  ['Расходники и материалы', /расход|краск|хими|древ|пиломат|пласт|электр|резин|упаков/i],
];

export function catalogShelfGroups(sorted, makeTile) {
  const groups = new Map();
  for (const entry of sorted) {
    const shelf = opensMetalList(entry[0]) ? 'Металлопрокат' : shelves.find(([, pattern]) => pattern.test(entry[0]))?.[0] || 'Другие категории';
    if (!groups.has(shelf)) groups.set(shelf, []);
    groups.get(shelf).push(entry);
  }
  return catalogShelves([...shelves.map(([title]) => title), 'Другие категории']
    .filter(title => groups.has(title)).map(title => [title, groups.get(title).map(makeTile)]));
}

export const catalogMaterialMatches = (row, id) => row.materialId === id || row.pipe?.sourceMaterials?.some(source => source.materialId === id);

export const openStockMaterial = id => stock.open(id);
