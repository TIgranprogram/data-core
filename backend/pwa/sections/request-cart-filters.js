import { h } from '../core/dom.js';
import { actions, button, field, select } from '../ui/kit/index.js';
import { opensMetalList } from './request-cart-catalog.js';

export const compareCatalog = (a, b) => String(a).localeCompare(String(b), 'ru', { numeric: true });
export const catalogFacetValue = (row, key) => key === 'material' ? row.pipe?.material : row[key];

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

export function catalogFilters({ category, rows, values, sort, matchesQuery, matchesFilters, changeFilter, changeSort, clear }) {
  const profile = category === 'Профили';
  const compare = (key, a, b) => compareCatalogFacet(category, key, a, b);
  const controls = new Map();
  const valuesFor = (key, source) => [...new Set(source.map(row => catalogFacetValue(row, key))
    .filter(value => value != null && value !== '').map(String))].sort((a, b) => compare(key, a, b));
  const labelFor = (key, value) => {
    if (profile && key === 'thickness') return Number(value).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
    if (profile && key === 'size') return value.replaceAll('.', ',');
    return value;
  };
  const facetOptions = (key, options) => [['', 'Все'], ...options.map(value => [value, labelFor(key, value)])];
  const facet = (key, label) => {
    const options = valuesFor(key, rows);
    if (options.length < 2 && !(key === 'material' && options.length)) return null;
    const control = select({ label, value: values[key] || '', options: facetOptions(key, options),
      onChange: value => changeFilter(key, value) });
    if (profile) controls.set(key, control);
    return field(label, control);
  };
  const refresh = profile ? () => {
    const searched = rows.filter(matchesQuery);
    for (const [key, control] of controls) {
      const compatible = valuesFor(key, searched.filter(row => matchesFilters(row, key)));
      const selected = values[key] || '';
      // При пустой выдаче сохраняем выбор, чтобы его можно было снять клавиатурой.
      if (selected && !compatible.includes(selected)) {
        compatible.push(selected);
        compatible.sort((a, b) => compare(key, a, b));
      }
      const options = facetOptions(key, compatible);
      if (options.length === control.options.length && options.every(([value], index) => control.options[index].value === value)) continue;
      control.replaceChildren(...options.map(([value, text]) => h('option', { value }, text)));
      control.value = selected;
    }
  } : null;
  const hasStock = rows.some(row => row.quantity != null);
  const sorting = [['name', 'Название А–Я'], ['-name', 'Название Я–А'],
    ...(rows.some(row => row.size) ? [['size', 'По сечению']] : []),
    ...(rows.some(row => row.thickness != null) ? [['thickness', 'По толщине']] : []),
    ...(profile && valuesFor('length', rows).length > 1 ? [['length', 'По длине']] : []),
    ...(hasStock ? [['stock', 'По остатку']] : [])];
  const el = actions(
    opensMetalList(category) ? facet('type', profile ? 'Тип профиля' : 'Вид') : null,
    category === 'Трубы' ? facet('material', 'Материал') : null, facet('unit', 'Единица'),
    facet('grade', 'Марка'), category === 'Трубы' ? null : facet('size', 'Сечение'), facet('thickness', 'Толщина, мм'),
    profile ? facet('length', 'Длина, мм') : null,
    hasStock ? field('Наличие', select({ label: 'Наличие', value: values.availability || '',
      options: [['', 'Все'], ['in', 'Есть на складе'], ['out', 'Нет на складе']],
      onChange: value => changeFilter('availability', value) })) : null,
    field('Сортировка', select({ label: 'Сортировка', value: sort, options: sorting, onChange: changeSort })),
    button({ label: 'Сбросить фильтры', kind: 'ghost', onClick: clear }),
  );
  el.classList.add('k-cart-filters');
  return { el, refresh };
}
