import { canOpen } from '../core/route-access.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { actions, button, hint, link, select, stack } from '../ui/kit/index.js';
import { openCard } from '../ui/kit/card.js';
import { stock } from './stock.js';
import { cartPosition } from './request-cart-layout.js';

export function catalogPositionActions(row, { alternatives, refreshed }) {
  if (!session.sees('stock') || !session.canEdit || !row.materialId) return null;
  const sources = alternatives.flatMap(variant => (variant.pipe?.sourceMaterials || [variant]).map(item => ({ ...item, length: variant.pipe?.lengthM })));
  const choose = sources.length > 1;
  let id = choose ? '' : row.materialId;
  const open = (copy, event) => {
    const parent = event.currentTarget.closest('.drawer');
    let saved;
    const form = {
      ...stock.form,
      closeAfterCreate: true,
      initial: () => stock.form.initial(id),
      fields: record => stock.form.fields(record, copy ? id : null),
      create: async body => (saved = await stock.form.create(body, true)),
      update: async (key, body, record) => (saved = await stock.form.update(key, body, record)),
    };
    openCard({ ...stock, newTitle: 'Создать похожую позицию', form },
      { id: copy ? undefined : id, mode: copy ? 'create' : 'view', fill: copy ? undefined : 'edit', parent },
      { changed() {}, close() { if (saved) void refreshed(); } });
  };
  const edit = button({ label: 'Редактировать', size: 'S', disabled: !id, onClick: event => open(false, event) });
  const copy = button({ label: 'Создать похожую', size: 'S', disabled: !id, onClick: event => open(true, event) });
  const source = choose ? select({ label: 'Конкретная позиция склада', options: [
    ['', 'Выберите позицию'], ...sources.map(item => [item.materialId, [item.name, item.length && item.length + ' м', item.article, item.unit].filter(Boolean).join(' · ') || item.materialId]),
  ], value: '', onChange: value => { id = value; edit.disabled = copy.disabled = !id; } }) : null;
  return h('div', null, source, actions(edit, copy));
}

export function regularCatalogLine(row, { openPosition, focusTarget, signals, input, actionCell, quick, columns, toggle, focus }) {
  const expanded = openPosition === row.materialId;
  const trigger = button({ label: row.name, kind: 'ghost', size: 'S', cls: 'k-catalog-disclosure',
    onClick: () => toggle(expanded ? null : row.materialId) });
  trigger.replaceChildren(h('strong', null, row.name));
  trigger.setAttribute('aria-label', row.name);
  trigger.setAttribute('data-catalog-disclosure', '');
  trigger.setAttribute('aria-expanded', String(expanded));
  if (focusTarget?.position === row.materialId) focus(trigger);
  const line = { cells: [stack(cartPosition(row, null, trigger), ...signals), row.unit || '—', input.el, actionCell] };
  if (!expanded) return line;
  const details = [
    row.article && 'Артикул ' + row.article,
    row.grade && 'Марка ' + row.grade,
    row.thickness != null && 'Толщина ' + row.thickness + ' мм',
    Number.isFinite(row.quantity) && 'На складе ' + row.quantity.toLocaleString('ru-RU') + ' ' + (row.unit || ''),
  ].filter(Boolean);
  return [line, h('tr', { class: 'cart-review-detail' }, h('td', { colspan: columns.length },
    stack(details.length ? hint(details.join(' · ')) : hint('Дополнительных сведений нет'), quick())))];
}

export async function refreshCatalogItems(onLoaded, onError) {
  try {
    const { items = [] } = await api('/stock/lookup', { query: { catalog: '1' }, fresh: true });
    onLoaded(items);
  } catch (error) { onError(error); }
}

export function supplierPricesLink() {
  return canOpen(session, 'suppliercatalog') ? link({ label: 'Прайсы поставщиков', href: '#suppliercatalog' }) : null;
}
