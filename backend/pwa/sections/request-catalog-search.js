import { h } from '../core/dom.js';
import { searchTokens } from '../core/facets.js';
import { card, catArt, empty, tileGrid, typeArt } from '../ui/kit/index.js';
import { materialCardLink } from './material-card-link.js';
import { catalogShelfGroups } from './request-catalog-position.js';
import { metalArt, opensMetalList, pipeArt } from './request-cart-catalog.js';
import { compareCatalog } from './request-cart-filters.js';
import { uniquePurchaseRows } from './request-cart-pipe-variants.js';

const key = (item) => String(item.materialId || item.id || '');
const words = (value) => searchTokens(String(value ?? '').replace(/(?<!\d)\.|\.(?!\d)/g, ' '));

export function catalogSearch(items, linkedRows) {
  const sources = new Map(items.map(item => [key(item), item]));
  const aliases = new Map();
  const linkedByMaterial = new Map();
  for (const row of linkedRows.values()) {
    if (!row.materialId) continue;
    const id = String(row.materialId);
    if (!linkedByMaterial.has(id)) linkedByMaterial.set(id, []);
    linkedByMaterial.get(id).push(row);
    aliases.set(id, [...(aliases.get(id) || []), row.name]);
  }
  const tokens = new WeakMap();
  const names = (id) => {
    const item = sources.get(id);
    return [item?.name, item?.fullName, item?.invoiceName, item?.article, ...(aliases.get(id) || [])];
  };
  return {
    variants(row) {
      if (row.pipe) return [row];
      const groups = new Map();
      for (const line of linkedByMaterial.get(row.materialId) || []) {
        if (!linkedRows.has(line.id)) continue;
        const article = String(line.article || '').trim() || row.article;
        const code = String(article || '').trim().toLocaleUpperCase('ru');
        if (!groups.has(code)) groups.set(code, { article, lines: [] });
        groups.get(code).lines.push(line);
      }
      const canonical = String(row.article || '').trim().toLocaleUpperCase('ru');
      if (!groups.size || (groups.size === 1 && groups.has(canonical))) return [row];
      return [
        ...(!groups.has(canonical) ? [{ ...row, linkedIds: new Set(), variantNames: [] }] : []),
        ...[...groups].map(([code, { article, lines }]) => ({
          ...row, article, catalogKey: JSON.stringify([row.materialId, code]), linkedIds: new Set(lines.map(line => line.id)),
          variantOnly: code !== canonical, variantNames: lines.map(line => line.name),
          ...(lines.length === 1 ? { photo: lines[0].photo || lines[0].photos?.[0] || row.photo, photos: [...(lines[0].photos || []), ...(row.photos || [])], color: lines[0].color } : {}),
        })),
      ];
    },
    matches(row, query) {
      const ask = words(query);
      if (!ask.length) return true;
      if (!tokens.has(row)) {
        const ids = (row.pipe?.sourceMaterials || [row]).map(key);
        const base = row.linkedIds ? [sources.get(row.materialId)?.fullName, sources.get(row.materialId)?.invoiceName, ...row.variantNames] : ids.flatMap(names);
        const text = [...base, row.name, row.article, row.category, row.type, row.size, row.grade, row.length];
        if (opensMetalList(row.category) || row.pipe || row.category === 'Листы') text.push('Металлопрокат');
        tokens.set(row, words(text.filter(Boolean).join(' ')));
      }
      return ask.every(part => tokens.get(row).some(word => word.includes(part)));
    },
    title(row) {
      const id = row.materialId && String(row.materialId);
      if (!id) return h('span', null, row.name, h('small', { class: 'muted' }, ' · Нет связи с товаром'));
      if (!sources.has(id)) return h('span', null, row.name, h('small', { class: 'muted' }, ' · Товар недоступен в подборе'));
      return materialCardLink(id, row.name) || h('span', null, row.name);
    },
  };
}

export function catalogSearchEmpty(query, expand) {
  return empty({ kind: 'notFound', title: 'Ничего не найдено', hint: 'Уточните запрос или область поиска.',
    onReset: query.trim() ? expand : null, resetLabel: 'Искать во всех категориях' });
}

export function catalogTiles(rows, key, category, onPick) {
  const counts = new Map();
  for (const row of uniquePurchaseRows(rows)) counts.set(row[key], (counts.get(row[key]) || 0) + 1);
  const makeTile = ([label, count]) => {
    const art = h('span', { 'aria-hidden': 'true' });
    const image = key === 'category' ? metalArt.get(label) : category === 'Трубы' ? pipeArt.get(label) : null;
    if (image) art.append(h('img', { src: new URL('../ui/catalog-art/' + image + '.webp', import.meta.url).href, alt: '' }));
    else art.innerHTML = key === 'category' || category === 'Листы' ? catArt(key === 'category' ? label : category) : typeArt(label, category);
    return card({ size: 'S', artCover: true, art, title: label, meta: 'Позиций: ' + count, onClick: () => onPick(label) });
  };
  const sorted = [...counts].sort(([a], [b]) => compareCatalog(a, b));
  return key === 'category' ? catalogShelfGroups(sorted, makeTile) : tileGrid({ compact: true }, ...sorted.map(makeTile));
}
