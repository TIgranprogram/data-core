import { normSearch } from '../core/facets.js';

const number = '\\d+(?:\\.\\d+)?';
const sectionPattern = new RegExp(`(?<![\\d.])(${number})х(${number})((?:х${number}){0,2})(?:\\s*(мм|м)(?!\\p{L}))?`, 'gu');
const lengthPattern = new RegExp(`(?<![\\d.])(${number})\\s*м(?!\\p{L})|(?:дл(?:ина)?|l)\\s*=?\\s*(${number})\\s*мм(?!\\p{L})`, 'gu');
const thicknessPattern = new RegExp(`толщ(?:ина|\\.|ины)?\\s*[:=]?\\s*(${number})(?:\\s*мм)?`, 'gu');
const typePattern = /(?:^|[^\p{L}\d])(пнп|ппн|пн|пс|пп|пу|пм|ud|сd|сw|uw|uа)(?!\p{L})/gu;
const typeLabels = { ud: 'UD', 'сd': 'CD', 'сw': 'CW', uw: 'UW', 'uа': 'UA' };

function positive(value) {
  const parsed = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function only(values) {
  const distinct = new Set(values.filter(value => value != null));
  return distinct.size === 1 ? distinct.values().next().value : undefined;
}

function kind(value) {
  return only([...normSearch(value).matchAll(typePattern)].map(([, code]) => typeLabels[code] || code.toUpperCase()));
}

function dimensions(value) {
  const text = normSearch(value);
  const sections = [], lengths = [], thicknesses = [];
  for (const [, w, h, extra, unit] of text.matchAll(sectionPattern)) {
    const width = positive(w), height = positive(h);
    if (!width || !height || unit === 'м' && !extra) continue;
    sections.push(`${width}×${height}`);
    const tail = extra.split('х').slice(1).map(positive);
    if (unit === 'м' && tail.length) {
      const metres = tail.pop();
      if (metres) lengths.push(metres * 1000);
    }
    for (const dimension of tail) {
      if (dimension >= 1000) lengths.push(dimension);
      else if (dimension <= 10 && dimension * 2 < Math.min(width, height)) thicknesses.push(dimension);
    }
  }
  for (const [, metres, millimetres] of text.matchAll(lengthPattern)) {
    lengths.push(positive(metres ? Number(metres) * 1000 : millimetres));
  }
  for (const [, thickness] of text.matchAll(thicknessPattern)) thicknesses.push(positive(thickness));
  return { size: only(sections), thickness: only(thicknesses), length: only(lengths) };
}

/** Сечение включает две оси, толщина и длина остаются независимыми признаками. */
export function catalogProfile(item, name) {
  const assigned = item.typeName?.trim();
  const generic = /^профил(?:ь|и)(?: строительн(?:ый|ые))?$/u.test(normSearch(assigned));
  const type = kind(assigned) || (assigned && !generic ? assigned : undefined) || kind(name) || kind(item.name);
  const dims = item.dims || {};
  const width = positive(dims.width), height = positive(dims.height);
  const spec = dimensions(item.assortment);
  const title = dimensions(name);
  const storedTitle = name === item.name ? {} : dimensions(item.name);
  return {
    type,
    size: (width && height ? `${width}×${height}` : undefined) || spec.size || title.size || storedTitle.size,
    thickness: positive(dims.thickness) ?? spec.thickness ?? title.thickness ?? storedTitle.thickness,
    length: positive(dims.length) ?? spec.length ?? title.length ?? storedTitle.length,
  };
}
