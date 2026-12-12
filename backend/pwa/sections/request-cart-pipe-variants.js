import { h } from '../core/dom.js';
import { normSearch } from '../core/facets.js';
import { button, chipsFilter, select, stack } from '../ui/kit/index.js';
import { MAX_VARIANT_BUTTONS } from './request-cart-catalog.js';
import { pipeWashStock } from './request-cart-pipe-input.js';
import { lastPurchaseText } from './request-cart-open-orders.js';
import { pipeCommitments } from './request-cart-pipes.js';

export const pipeFamilyKey = row => row.linkedPipeVariant ? row.catalogKey : JSON.stringify([row.type, normSearch(row.name), row.pipe.material]);

/** Строки списка — закупочные типоразмеры. Вариант остаётся конкретной
 * складской позицией со своей мерной длиной, маркой, единицей и остатком. */
export function groupPipeVariants(rows, sort) {
  const groups = new Map();
  for (const row of rows) {
    const key = pipeFamilyKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const values = [...groups.values()];
  // Сортировка таблицы меняет порядок сортаментов, выбор длины остаётся стабильным.
  for (const variants of values) variants.sort((a, b) =>
    (a.pipe.lengthM ?? Infinity) - (b.pipe.lengthM ?? Infinity) || a.materialId.localeCompare(b.materialId));
  const balance = variants => variants.reduce((sum, { pipe, linkedPipeVariant }) =>
    linkedPipeVariant ? sum : sum + pipe.washedM + pipe.unwashedM + pipe.unknownM, 0);
  return sort === 'stock' ? values.sort((a, b) => balance(b) - balance(a)) : values;
}

export function uniquePurchaseRows(rows) {
  const seen = new Set();
  return rows.filter(row => {
    if (!row.pipe) return true;
    const family = pipeFamilyKey(row);
    if (seen.has(family)) return false;
    seen.add(family);
    return true;
  });
}

function variantOptions(variants) {
  const grades = new Set(variants.map(row => row.grade));
  const standards = new Set(variants.map(row => row.pipe.standard));
  const units = new Set(variants.map(row => row.unit));
  const details = variants.map(row => [
    grades.size > 1 ? row.grade || 'Без марки' : null,
    standards.size > 1 ? row.pipe.standard || 'Без стандарта' : null,
    units.size > 1 ? row.unit || 'Единица не указана' : null,
  ].filter(Boolean));
  const lengths = variants.map(row => row.pipe.lengthM ? row.pipe.lengthM.toLocaleString('ru-RU') + ' м' : 'Не указана');
  const labels = lengths.map((length, i) => [length, ...details[i]].join(' · '));
  return variants.map((row, i) => {
    const meta = details[i];
    if (labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i])) {
      if (units.size <= 1 && row.unit) meta.push(row.unit);
      meta.push(row.article || row.materialId);
    }
    return [row.materialId, [lengths[i], ...meta].join(' · '), meta.join(' · ')];
  });
}

const format = (value, unit) => Number.isFinite(value) ? value.toLocaleString('ru-RU', { maximumFractionDigits: 6 }) + ' ' + unit : '—';

function stockTotals(row) {
  const { washedM, unwashedM, unknownM, stockUnknown, unitMode, lengthM } = row.pipe;
  const metres = stockUnknown ? null : washedM + unwashedM + unknownM;
  const equivalent = unitMode === 'metres' && lengthM > 0 && metres != null;
  const pieces = metres === 0 ? 0 : unitMode === 'pieces' && !stockUnknown ? row.quantity : equivalent ? metres / lengthM : null;
  return { pieces: format(pieces, 'шт'), metres: format(metres, 'м'), equivalent };
}

export function pipeVariantView(variants, row, { expanded, toggle, pick, colspan, editor, signals }) {
  const trigger = button({ label: row.name, kind: 'ghost', size: 'S', cls: 'k-pipe-disclosure',
    title: 'Длина хлыста и наличие', onClick: toggle });
  trigger.setAttribute('aria-expanded', String(expanded));
  trigger.setAttribute('aria-label', row.name);
  if (!expanded) return { trigger };
  const options = variantOptions(variants);
  const label = 'Длина хлыста: ' + row.name;
  const distinct = new Set(variants.map(variant => variant.pipe.lengthM));
  const compact = options.length > 1 && options.length <= MAX_VARIANT_BUTTONS &&
    distinct.size === options.length && variants.every(variant =>
      variant.pipe.lengthM > 0 && variant.grade === row.grade && variant.pipe.standard === row.pipe.standard && variant.unit === row.unit);
  const chooser = compact ? chipsFilter({ label, pressed: true, cls: 'k-variant-values', value: row.materialId, onChange: pick,
    items: options.map(([key, label]) => ({ key, label })) }) : null;
  const length = chooser?.el || (options.length === 1 ? h('strong', null, options[0][1])
    : select({ label, options, value: row.materialId, onChange: pick }));
  const variantDetails = !compact && options.length > 1 ? options.find(([id]) => id === row.materialId)?.[2] : null;
  const stock = (label, value) => [h('dt', null, label), h('dd', null, value === '—' ? value : value + ' м')];
  const totals = stockTotals(row), last = lastPurchaseText(row);
  const total = (unit, value, title) => h('td', { 'data-stock-total': unit, title }, h('strong', null, value));
  const summary = h('tr', { 'data-pipe-stock': true }, h('td', { rowspan: 3 }, h('div', null,
    options.length > 1 || !editor ? h('section', { 'data-pipe-length': true }, h('h3', null, 'Длина хлыста'), length) : null,
    variantDetails ? h('small', { class: 'muted', 'data-pipe-variant-detail': true }, variantDetails) : null,
    editor ? h('div', { 'data-length-editor': true }, editor) : null,
    h('section', null, h('h3', null, 'На складе'), h('dl', null,
      stock('Мытые', pipeWashStock(row, true)), stock('Немытые', pipeWashStock(row, false)),
      row.pipe.unknownM > 0 ? stock('Мойка не указана', row.pipe.unknownM.toLocaleString('ru-RU')) : null)))),
  h('td', { 'data-stock-label': true }, 'Всего на складе'),
  total('pieces', totals.pieces, totals.equivalent ? 'Количество хлыстов в пересчёте по метражу' : undefined),
  total('metres', totals.metres), h('td', { colspan: colspan - 4 }));
  const commitments = pipeCommitments(row);
  const commitment = (key, label) => h('tr', { 'data-pipe-commitment': key },
    h('td', null, label), h('td', null, format(commitments[key].pieces, 'шт')),
    h('td', null, format(commitments[key].metres, 'м')), h('td', { colspan: colspan - 4 }));
  const detail = document.createDocumentFragment();
  detail.append(summary, commitment('reserved', 'Бронь'), commitment('ordered', 'Заказано'));
  if (signals.some(Boolean) || last) detail.append(h('tr', { 'data-pipe-history': true }, h('td', { colspan },
    stack(...signals, last ? h('p', null, last) : null))));
  return { trigger, detail, length: chooser ? length.querySelector('.active') : length };
}
