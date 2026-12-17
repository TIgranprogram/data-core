import { familyOf, normSearch, stockPipeProfile } from './facets.js';
import { stockPositionName } from './stock-display.js';

const axes = ['family', 'type', 'thread', 'length', 'pitch', 'std'];
const afterFamily = ['type', 'length', 'pitch', 'std'];
const dependents = { family: afterFamily };
const lengthFamilies = new Set(['bolt', 'screw', 'vint', 'rivet']);
const threadedFamilies = new Set([...lengthFamilies, 'washer', 'nut', 'rig']);
const standard = /(?:DIN|ГОСТ(?:\s+Р)?|GOST|ISO|ИСО|EN)\s*\d+(?:[.-]\d+)*(?:[A-ZА-Я])?(?:\s*[-–]\s*\d{2,4})?/iu;
const nutWord = /^гайк(?:а|и|у|е|ой|ам|ами|ах|ок)?$/u;
const metric = /^м\d+(?:\.\d+)?(?:х\d+(?:\.\d+)?)*$/u;
const dimensions = /^\d+(?:\.\d+)?(?:х\d+(?:\.\d+)?)+$/u;
const compare = (a, b) => a.localeCompare(b, 'ru', { numeric: true });
const numericAxis = new Set(['thread', 'length', 'pitch']);
const numberId = id => Number(id.replace(/^M/, ''));

function normalized(value) {
  return normSearch(value)
    .replace(/([ø⌀ф])\s+(?=\d+(?:\.\d+)?х)/gu, '$1')
    .replace(/(?<![а-яa-z\d.])м\s*(\d+(?:\.\d+)?)/gu, (_, diameter) => 'м' + Number(diameter));
}

function matcher(query) {
  const criteria = normalized(query).split(' ').filter(Boolean).map(token => {
    if (/^сиден(?:[иь](?:[еяюй]|ем|ям[и]?|ях)?)$/u.test(token)) return value => value.includes('сидени') || value.includes('сидень');
    if (nutWord.test(token)) return value => value.includes('гайк');
    const before = metric.test(token) ? 'а-яa-z\\d.' : dimensions.test(token) ? '\\d.' : '';
    if (!before) return value => value.includes(token);
    const literal = token.replace(/\./g, '\\.');
    const exact = new RegExp(`(?<![${before}])${literal}(?!\\d|\\.\\d)`, 'u');
    return value => exact.test(value);
  });
  return fields => {
    if (!criteria.length) return true;
    const value = [].concat(fields).filter(Boolean).map(normalized).join(' ');
    return criteria.every(test => test(value));
  };
}

/** Проверяет доступные строковые поля, не меняя идентификатор позиции. */
export function catalogSearchMatches(value, query) {
  return matcher(query)(value);
}

/** Признаки и поля поиска для исходной строки адаптера. */
export function catalogPosition(row) {
  const title = stockPositionName(row);
  const manual = row.typeName?.trim();
  const source = manual || title;
  const family = familyOf(source);
  const leading = source.split(/,\s|[;,](?!\d)|\s+[mм]\s*\d|\s*\b(?:DIN|ISO|GOST)\s*\d|\s+ГОСТ\s*\d/iu, 1)[0].trim();
  const kind = manual || (family.id !== 'other' ? leading.replace(/\s+(?:[Øø]?\d.*|мм)$/iu, '').trim() : '');
  const typeLabel = kind && kind[0].toLocaleUpperCase('ru') + kind.slice(1);
  const type = kind ? kind.toLocaleLowerCase('ru').replace(/ё/g, 'е') : null;
  const standardValue = (row.standardRef || title.match(standard)?.[0] || '').trim().replace(/\s+/gu, ' ').toUpperCase();
  const std = standardValue.replace(/^(DIN|ГОСТ(?: Р)?|GOST|ISO|ИСО|EN)\s*(?=\d)/u, '$1 ') || null;
  const metricFrom = text => normalized(text).match(/(?<![а-яa-z\d.])м(\d+(?:\.\d+)?)(?:х(\d+(?:\.\d+)?))?(?!\d|\.\d)/u);
  const size = metricFrom(title) || metricFrom(row.assortment);
  const thread = size && threadedFamilies.has(family.id) ? 'M' + size[1] : null;
  const statedPitch = title.match(/шаг(?:ом)?(?:\s+резьбы)?\s*[:=]?\s*(\d+(?:[.,]\d+)?)/iu)?.[1];
  const pitchSource = statedPitch || (family.id === 'nut' ? size?.[2] : null);
  const pitch = pitchSource ? String(Number(pitchSource.replace(',', '.'))) : null;
  const sheet = row.metal === 'sheet' && !['fastener', 'purchased'].includes(row.materialKind);
  const canHaveLength = !['nut', 'washer'].includes(family.id) && !stockPipeProfile(row) && !sheet;
  const nominalLength = canHaveLength ? (row.dims?.length || (lengthFamilies.has(family.id) ? Number(size?.[2]) : 0)) : 0;
  const length = nominalLength > 0 ? String(nominalLength) : null;
  const search = [row.name, row.fullName, row.invoiceName, title, row.article, row.supplierArticle, row.sku, row.internalCode,
    row.pdmCode, ...(Array.isArray(row.pdmAliases) ? row.pdmAliases : []), row.assortment, row.materialGrade, row.notes, row.standardRef, kind];
  return { row, search, facets: { family: family.id, type, thread, length, pitch, std },
    labels: { family: family.label, type: typeLabel, thread: thread?.replace('M', 'М').replace('.', ','),
      length: length?.replace('.', ','), pitch: pitch?.replace('.', ',') } };
}

const valueMatches = (a, b) => a === b || normalized(a) === normalized(b);
const weight = keys => keys.length * 32 + keys.reduce((score, key) => score + (16 >> afterFamily.indexOf(key)), 0);

/** Отбор и счётчики до страниц. Передавать только строки из доступного набора. */
export function catalogSelection(positions, { q = '', cat = '', sel = {} } = {}) {
  const matches = matcher(q);
  const activeAxes = axes.filter(axis => sel[axis]);
  const counts = Object.fromEntries(axes.map(axis => [axis, new Map()]));
  const items = [];
  for (const { row, search, facets, labels } of positions) {
    if ((cat && String(row.categoryId) !== String(cat)) || !matches(search)) continue;
    const unmatched = activeAxes.filter(axis => !valueMatches(sel[axis], facets[axis]));
    if (!unmatched.length) items.push(row);
    for (const axis of axes) {
      const id = facets[axis];
      const dependent = dependents[axis];
      if (!id || unmatched.some(key => key !== axis && !dependent?.includes(key))) continue;
      const label = labels?.[axis] || id;
      const key = normalized(id);
      const entry = counts[axis].get(key) || { id, label, count: 0 };
      if (dependent) {
        const keep = dependent.filter(key => sel[key] && !unmatched.includes(key));
        const score = weight(keep);
        const previous = weight(entry.keep || []);
        if (score > previous) { entry.keep = keep; entry.count = 1; }
        else if (score === previous) entry.count++;
      } else entry.count++;
      counts[axis].set(key, entry);
    }
  }
  const catalogFacets = Object.fromEntries(axes.map(axis => [axis === 'std' ? 'standard' : axis,
    [...counts[axis].values()].sort((a, b) => numericAxis.has(axis) ? numberId(a.id) - numberId(b.id)
      : (axis === 'type' || axis === 'family' ? b.count - a.count : 0) || compare(a.label, b.label))]));
  return { items, catalogFacets };
}
