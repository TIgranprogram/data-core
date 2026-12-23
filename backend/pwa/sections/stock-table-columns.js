import { h } from '../core/dom.js';
import { qty, date } from '../core/format.js';
import { stockDimensions as d, stockAvailability, stockZero } from './stock-dimension-columns.js';

/** У лепесткового круга второе число — посадка. Старые dims для кругов не подставляем. */
function wheelParameters({ wheelKind, outerDiameter, wheelThickness, bore, grit } = {}) {
  return [[wheelKind, grit].filter(Boolean).join(' · '),
    outerDiameter && `Ø ${outerDiameter} мм`, wheelThickness && `Толщина ${wheelThickness} мм`,
    bore && `Посадка ${bore} мм`].filter(Boolean).join('\n') || '—';
}

/** Разные параметры типов материала, общий учёт без преобразования единиц. */
export function stockTableColumns(kind, photo, scope, type) {
  const wheels = kind === 'main' && /^(круг|диск)$/iu.test(type);
  const name = { ...d.source, key: 'name', label: 'Наименование', cls: 'clip name-2 stock-name' };
  // В общей выборке редкие размеры идут под категорией, как параметры кругов.
  const details = item => {
    if (wheels) return [];
    if (item.wheelSpecs) return wheelParameters(item.wheelSpecs).split('\n');
    return [item.dims?.diameter > 0 && `Ø ${d.diameter.render(item)} мм`,
      item.dims?.depth > 0 && `Глубина ${d.depth.render(item)} мм`].filter(Boolean);
  };
  const category = { key: 'categoryName', label: 'Категория', sort: 'categoryName', cls: 'stock-category',
    render: item => h('div', null, item.categoryName || '—', details(item).map(line => h('div', { class: 'small nowrap' }, line))),
    export: item => [item.categoryName, ...details(item)].filter(Boolean).join('\n') || '—' };
  let params = kind === 'pipe' ? [d.section, d.material, d.grade, d.wash, d.pipeLength]
    : kind === 'sheet' ? [d.material, d.grade, d.surface, d.thickness, d.width, d.length, d.offcut]
      : kind === 'wood' ? [name, category, d.width, d.height, d.thickness, d.length]
        : [name, category, d.material, d.grade, d.section, d.thickness, d.width, d.height, d.length];
  if (wheels) {
    params = [name, category, { key: 'wheelSpecs', label: 'Параметры', cls: 'stock-wheel', render: item => wheelParameters(item.wheelSpecs) }];
  } else if (kind === 'main' && scope) {
    params = params.filter(column => ['name', 'categoryName'].includes(column.key) || scope.some(item =>
      column.key === 'material' ? d.material.render(item) !== 'Не указан' : column.key === 'materialGrade' ? !!item.materialGrade
        : column.key === 'sectionProfile' ? !!item.sectionProfile : !(column === d.thickness && item.wheelSpecs) && Number(item.dims?.[column.key]) > 0));
    params = params.map(column => column === d.thickness ? { ...column, render: item => item.wheelSpecs ? '—' : column.render(item) } : column);
    if (!scope.some(item => Object.values(item.dims || {}).some(value => Number(value) > 0) || item.sectionProfile)
      && scope.some(item => /труб|лист|доск|брус|фанер|плит|профил/i.test(item.categoryName || ''))) {
      params.push({ key: 'dimensionsState', label: 'Размеры', render: item => /труб|лист|доск|брус|фанер|плит|профил/i.test(item.categoryName || '') ? 'Размеры не указаны' : '—' });
    }
  }
  return [{ key: 'pic', label: '', pic: true, render: item => photo(item.photos?.[0]) }, ...params,
    { key: 'unit', label: 'Ед. учёта', render: item => item.unit || '—' },
    { key: 'quantity', label: 'Остаток', sort: 'quantity', cls: 'num right', render: item => qty(item.quantity) },
    { key: 'reservedQty', label: 'Бронь', sort: 'reservedQty', cls: 'num right', render: item => qty(item.reservedQty || 0) },
    { key: 'free', label: 'Свободно', sort: 'free', cls: 'num right', render: item => qty(item.free ?? item.quantity - (item.reservedQty || 0)) },
    { key: 'status', label: 'Наличие', render: stockAvailability },
    ...(['pipe', 'sheet'].includes(kind) ? [name] : []),
    ...(!scope || kind !== 'main' || scope.some(row => row.minQuantity) ? [{ key: 'minQuantity', label: 'Мин.', sort: 'minQuantity', cls: 'num right', render: item => item.minQuantity ? qty(item.minQuantity) : '' }] : []),
    ...(!scope || kind !== 'main' || scope.some(row => row.lastCountedAt) ? [{ key: 'lastCountedAt', label: 'Пересчёт', sort: 'lastCountedAt', render: item => item.lastCountedAt ? date(item.lastCountedAt) : '' }] : []),
  ];
}
export const stockRowClass = item => stockZero(item) ? 'muted' : '';
