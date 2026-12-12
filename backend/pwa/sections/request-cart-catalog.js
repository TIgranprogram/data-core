import { normSearch } from '../core/facets.js';
import { api } from '../core/api.js';
import { addPurchasePipe } from './request-cart-pipes.js';
import { requestCatalogType } from './request-cart-types.js';
import { catalogProfile } from './request-cart-profile.js';

export const UNCATEGORIZED = 'Без категории';
export const MAX_VARIANT_BUTTONS = 7;

// После правки номенклатуры или фото не используем результат более раннего запроса.
export const lookupRequestCatalog = () => api('/stock/lookup', { query: { catalog: '1' }, fresh: true });

// В заявках это семейства проката. Учётные категории и ID материалов остаются складскими.
const families = [
  ['Арматура', 'rebar', 'арматура'],
  ['Балки', 'beam', 'балка', 'балки', 'двутавр'],
  ['Квадрат', 'square', 'квадрат'],
  ['Круг', 'round', 'круг', 'кругляк'],
  ['Полоса', 'strip', 'полоса'],
  ['Проволока', 'wire', 'проволока'],
  ['Профили', 'profile', 'профиль', 'профили'],
  ['Сетка', 'mesh', 'сетка'],
  ['Уголок', 'angle', 'уголок'],
  ['Швеллер', 'channel', 'швеллер'],
  ['Шестигранник', 'hex', 'шестигранник'],
];
const familyByNoun = new Map(families.flatMap(([label, , ...nouns]) => nouns.map(noun => [noun, label])));
export const metalArt = new Map(families.map(([label, image]) => [label, 'metal/' + image]));
const otherMetal = 'Прочий прокат';
export const opensMetalList = label => metalArt.has(label) || label === otherMetal;

export const pipeArt = new Map([
  ['Круглые трубы', 'pipe-round'],
  ['Квадратные трубы', 'pipe-square'],
  ['Прямоугольные трубы', 'pipe-rect'],
  ['Сечение не указано', 'pipes'],
]);
function pipeSection(item) {
  const dims = item.dims || {};
  const sides = (a, b) => Number(a) === Number(b) ? 'Квадратные трубы' : 'Прямоугольные трубы';
  if (Number(dims.diameter) > 0) return 'Круглые трубы';
  if (dims.width > 0 && dims.height > 0) return sides(dims.width, dims.height);
  const spec = normSearch([item.typeName, item.assortment, item.name, item.invoiceName].filter(Boolean).join(' '));
  if (/кругл|[ø⌀ф]\s*\d/iu.test(spec)) return 'Круглые трубы';
  if (/квадрат/u.test(spec)) return 'Квадратные трубы';
  if (/прямоугольн/u.test(spec)) return 'Прямоугольные трубы';
  const size = spec.match(/(\d+(?:\.\d+)?)х(\d+(?:\.\d+)?)(х\d+)?/u);
  if (size && (size[3] || /профильн/u.test(spec) || size[1] === size[2])) return sides(size[1], size[2]);
  return 'Сечение не указано';
}

export function catalogRows(items) {
  const rows = [], pipes = new Map(), seen = new Set();
  for (const item of items) {
    const id = item.materialId || item.id;
    if (!id || seen.has(String(id))) continue;
    const materialId = String(id);
    seen.add(materialId);
    const name = item.invoiceName || item.name || 'Позиция';
    const category = item.categoryName?.trim() || UNCATEGORIZED;
    const type = item.metal === 'pipe' ? pipeSection(item) : item.metal === 'sheet'
      ? item.typeName?.trim() || item.materialGrade?.trim() || (category === 'Листы' ? requestCatalogType(item, name) : category)
      : requestCatalogType(item, name);
    let group = category;
    if (item.metal === 'pipe') group = 'Трубы';
    else if (item.metal === 'sheet') group = 'Листы';
    else if (/^(металл|металлопрокат)$/iu.test(category)) {
      group = familyByNoun.get(normSearch(type).split(' ')[0]) || familyByNoun.get(normSearch(name).split(' ')[0]) || otherMetal;
    }
    const row = { materialId, name, article: item.article, unit: item.unit, category: group, type,
      lastPurchase: item.lastPurchase, openPurchases: item.openPurchases || [], grade: item.materialGrade, size: item.assortment, thickness: item.dims?.thickness, quantity: item.quantity,
      ...(group === 'Профили' ? catalogProfile(item, name) : {}) };
    if (group === 'Трубы') addPurchasePipe(pipes, item, row);
    else rows.push({ ...row, color: item.color, photo: item.photo, photos: item.photos });
  }
  for (const { row } of pipes.values()) rows.push(row);
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }) || (a.pipe?.lengthM ?? 0) - (b.pipe?.lengthM ?? 0));
}
