import { h } from '../core/dom.js';
import { catalogSelection } from '../core/catalog-match.js';
import { parseFt } from '../core/facets.js';
import { plural } from '../core/format.js';
import { actions, button, chipsFilter, facetFilter, field, hint, select } from '../ui/kit/index.js';
import { MAX_VARIANT_BUTTONS, opensMetalList, UNCATEGORIZED } from './request-cart-catalog.js';

export const compareCatalog = (a, b) => String(a).localeCompare(String(b), 'ru', { numeric: true });
export const catalogFacetValue = (row, key) => key === 'material' ? row.pipe?.material : row[key];
const profileAxes = ['size', 'thickness', 'length'];

export function compareCatalogFacet(category, key, a, b) {
  if (category !== 'Профили') return compareCatalog(a, b);
  if (key === 'thickness' || key === 'length') return Number(a) - Number(b);
  if (key !== 'size') return compareCatalog(a, b);
  const [aw, ah] = a.split('×').map(Number);
  const [bw, bh] = b.split('×').map(Number);
  return aw - bw || ah - bh;
}

export function sortCatalogRows(rows, category, sort) {
  const name = (a, b) => compareCatalog(a.name, b.name);
  return rows.sort((a, b) => {
    if (sort === 'size') {
      if (a.size == null || b.size == null) return Number(a.size == null) - Number(b.size == null) || name(a, b);
      return compareCatalogFacet(category, 'size', a.size, b.size) || name(a, b);
    }
    if (sort === 'thickness' || sort === 'length') return (a[sort] ?? Infinity) - (b[sort] ?? Infinity) || name(a, b);
    if (sort === 'stock') return (Number(b.quantity) || 0) - (Number(a.quantity) || 0) || name(a, b);
    return sort === '-name' ? name(b, a) : name(a, b);
  });
}

export function catalogFilters({ cascade, category, rows, values, sort, matchesQuery, matchesFilters, changeFilter, changeSort, clear }) {
  const profile = category === 'Профили';
  const status = profile ? hint('') : null;
  status?.setAttribute('role', 'status');
  const compare = (key, a, b) => compareCatalogFacet(category, key, a, b);
  const controls = new Map();
  const valuesFor = (key, source) => [...new Set(source.map(row => catalogFacetValue(row, key))
    .filter(value => value != null && value !== '').map(String))].sort((a, b) => compare(key, a, b));
  const axes = profile ? profileAxes : [];
  const withoutLater = key => axes.includes(key) ? axes.slice(axes.indexOf(key)) : [key];
  const compatible = (key, source) => valuesFor(key, source.filter(row => matchesFilters(row, withoutLater(key))));
  const pick = (key, value) => {
    values[key] = value;
    const laterAxes = withoutLater(key).slice(1).filter(axis => values[axis]);
    const searched = laterAxes.length ? rows.filter(matchesQuery) : [];
    for (const later of laterAxes) if (!compatible(later, searched).includes(values[later])) delete values[later];
    changeFilter(key, value);
  };
  const labelFor = (key, value) => {
    if (profile && key === 'thickness') return Number(value).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
    if (profile && key === 'size') return value.replaceAll('.', ',');
    return value;
  };
  const facetOptions = (key, options) => [['', 'Все'], ...options.map(value => [value, labelFor(key, value)])];
  const facet = (key, label, compactLabel = label) => {
    const options = valuesFor(key, rows);
    if (profile && values[key] && (options.length < 2 || !options.includes(values[key]))) delete values[key];
    if (options.length < 2 && !(key === 'material' && options.length)) return null;
    if (axes.includes(key) && options.length <= MAX_VARIANT_BUTTONS) {
      const chooser = chipsFilter({ value: values[key] || '', pressed: true, cls: 'k-variant-values',
        items: facetOptions(key, options).map(([key, label]) => ({ key, label })), onChange: value => pick(key, value) });
      controls.set(key, available => {
        const selected = values[key] || '';
        chooser.set(selected);
        for (const item of chooser.el.children) {
          const value = item.dataset.key;
          item.disabled = value !== '' && value !== selected && !available.includes(value);
        }
      });
      return field(compactLabel, chooser.el, { cls: 'k-cart-variant-field' });
    }
    const control = select({ label, value: values[key] || '', options: facetOptions(key, options),
      onChange: value => pick(key, value) });
    if (profile) controls.set(key, available => {
      const selected = values[key] || '';
      // При пустой выдаче сохраняем выбор, чтобы его можно было снять клавиатурой.
      if (selected && !available.includes(selected)) {
        available.push(selected);
        available.sort((a, b) => compare(key, a, b));
      }
      const next = facetOptions(key, available);
      if (next.length !== control.options.length || next.some(([value], index) => control.options[index].value !== value)) {
        control.replaceChildren(...next.map(([value, text]) => h('option', { value }, text)));
      }
      control.value = selected;
    });
    return field(label, control);
  };
  const refresh = profile ? total => {
    const searched = rows.filter(matchesQuery);
    for (const [key, update] of controls) update(compatible(key, searched));
    const text = 'Подходит: ' + total + ' ' + plural(total, 'позиция', 'позиции', 'позиций');
    if (status.textContent !== text) status.textContent = text;
  } : null;
  const hasStock = rows.some(row => row.quantity != null);
  const sorting = [['name', 'Название А–Я'], ['-name', 'Название Я–А'],
    ...(rows.some(row => row.size) ? [['size', 'По сечению']] : []),
    ...(rows.some(row => row.thickness != null) ? [['thickness', 'По толщине']] : []),
    ...(profile && valuesFor('length', rows).length > 1 ? [['length', 'По длине']] : []),
    ...(hasStock ? [['stock', 'По остатку']] : [])];
  const el = actions(
    opensMetalList(category) ? facet('type', profile ? 'Тип профиля' : 'Вид') : null,
    category === 'Трубы' ? facet('material', 'Материал') : null, cascade ? null : facet('unit', 'Единица'),
    cascade ? null : facet('grade', 'Марка'), cascade || category === 'Трубы' ? null : facet('size', 'Сечение', 'Сечение, мм'),
    cascade ? null : facet('thickness', 'Толщина, мм'),
    profile ? facet('length', 'Длина, мм') : null,
    hasStock ? field('Наличие', select({ label: 'Наличие', value: values.availability || '',
      options: [['', 'Все'], ['in', 'Есть на складе'], ['out', 'Нет на складе']],
      onChange: value => changeFilter('availability', value) })) : null,
    field('Сортировка', select({ label: 'Сортировка', value: sort, options: sorting, onChange: changeSort })),
    button({ label: 'Сбросить фильтры', kind: 'ghost', cls: 'k-catalog-clear', onClick: clear }),
  );
  el.classList.add('k-cart-filters');
  return { el, refresh, status };
}

export function cartCatalogCascade(repaint) {
  let ft, positions;
  const control = facetFilter({ catalogue: true, onChange: patch => { ft = patch.ft; repaint(); } });
  return {
    control,
    get active() { return Boolean(positions); },
    reset() { ft = undefined; },
    prepare(rows, search, category) {
      positions = null;
      if (!category || category === UNCATEGORIZED || category === 'Листы' || opensMetalList(category)) return false;
      const all = rows.flatMap(search.variants).map(search.position);
      if (all.length < 2 || !all.some(position => position.facets.thread)) return false;
      positions = all;
      return true;
    },
    select({ category, query, picked, availability, accepts }) {
      if (!positions) return null;
      const selection = catalogSelection(positions.filter(({ row }) => accepts(row)), { q: picked ? '' : query, sel: parseFt(ft) });
      control.update({ categoryId: category, q: query, ft, availability });
      control.receive(selection);
      return selection.items;
    },
  };
}

export function filteredCatalogRows({ search, rows, category, sort, matchesQuery, matchesFilters, cascade }) {
  return sortCatalogRows(cascade ?? rows.flatMap(search.variants).filter(row => matchesQuery(row) && matchesFilters(row)), category, sort);
}
