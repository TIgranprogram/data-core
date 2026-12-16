import { h } from '../core/dom.js';
import { catalogPosition, catalogSearchMatches } from '../core/catalog-match.js';
import { card, catArt, empty, tileGrid, typeArt } from '../ui/kit/index.js';
import { basketArticleKey, basketLineFacts, basketLineIdentity, basketMaterialIndex } from './basket-line-facts.js';
import { basketLineTitle } from './basket-line-details.js';
import { materialCardLink } from './material-card-link.js';
import { catalogShelfGroups } from './request-catalog-position.js';
import { metalArt, opensMetalList, pipeArt, UNCATEGORIZED } from './request-cart-catalog.js';
import { compareCatalog } from './request-cart-filters.js';
import { uniquePurchaseRows } from './request-cart-pipe-variants.js';

const key = (item) => String(item.materialId || item.id || '');

function variantProductName(lines) {
  const title = lines[0].productTitle;
  return title && lines.every(line => line.productTitle === title) ? title : null;
}

export function catalogSearch(items, linkedRows, cardEvents) {
  const sources = basketMaterialIndex(items);
  const aliases = new Map();
  const linkedByMaterial = new Map();
  for (const row of linkedRows.values()) {
    if (!row.materialId) continue;
    const id = String(row.materialId);
    if (!linkedByMaterial.has(id)) linkedByMaterial.set(id, []);
    linkedByMaterial.get(id).push(row);
    aliases.set(id, [...(aliases.get(id) || []), basketLineIdentity(row).name]);
  }
  const searchFields = new WeakMap();
  const names = (id) => {
    const item = sources.get(id);
    return [item?.name, item?.fullName, item?.invoiceName, item?.article, ...(aliases.get(id) || [])];
  };
  function pipeVariants(row) {
    const split = new Set();
    const variants = row.pipe.sourceMaterials.flatMap(source => {
      const material = sources.get(source.materialId) || source;
      const lines = (linkedByMaterial.get(source.materialId) || []).filter(line => linkedRows.has(line.id));
      const canonical = basketArticleKey(material.article);
      const groups = new Map();
      for (const line of lines) {
        const facts = basketLineFacts(line, material);
        const code = basketArticleKey(facts.article);
        if (!groups.has(code)) groups.set(code, []);
        groups.get(code).push({ id: line.id, ...facts });
      }
      const codes = [...groups.keys()].filter(Boolean);
      if (canonical ? !codes.some(code => code !== canonical) : codes.length < 2) return [];
      split.add(source.materialId);
      return [...groups].map(([code, group]) => {
        const { name, article, photos, color } = group[0];
        return { ...row, materialId: source.materialId, name, article, photo: null,
          photos: group.length === 1 ? photos : [], color: group.length === 1 ? color : '',
          catalogKey: JSON.stringify([source.materialId, code]), linkedIds: new Set(group.map(line => line.id)),
          variantOnly: true, linkedPipeVariant: true, variantNames: group.map(line => line.name) };
      });
    });
    if (!variants.length) return [row];
    const linkedIds = new Set(split.has(row.materialId) ? [] :
      (linkedByMaterial.get(row.materialId) || []).filter(line => linkedRows.has(line.id)).map(line => line.id));
    return [{ ...row, linkedIds, variantNames: [] }, ...variants];
  }
  function fields(row) {
    if (!searchFields.has(row)) {
      const ids = (row.pipe?.sourceMaterials || [row]).map(key);
      const source = sources.get(row.materialId);
      const base = row.variantProductName ? row.variantNames : row.linkedIds && (!row.pipe || row.linkedPipeVariant)
        ? [source?.fullName, source?.invoiceName, ...row.variantNames] : ids.flatMap(names);
      const size = row.variantProductName && row.variantOnly ? undefined : row.size;
      const text = [...base, row.name, row.article, row.category, row.type, size, row.grade, row.length];
      if (opensMetalList(row.category) || row.pipe || row.category === 'Листы') text.push('Металлопрокат');
      searchFields.set(row, text);
    }
    return searchFields.get(row);
  }
  return {
    variants(row) {
      if (row.pipe) return pipeVariants(row);
      const groups = new Map();
      for (const line of linkedByMaterial.get(row.materialId) || []) {
        if (!linkedRows.has(line.id)) continue;
        const facts = basketLineFacts(line, row);
        const { article } = facts;
        const code = basketArticleKey(article);
        if (!groups.has(code)) groups.set(code, { article, lines: [] });
        groups.get(code).lines.push({ id: line.id, productTitle: String(line.title ?? '').trim(), ...facts });
      }
      const canonical = basketArticleKey(row.article);
      if (!groups.size) return [row];
      const appearance = ({ photos, color }) => ({ photo: null, photos, color });
      if (groups.size === 1 && groups.has(canonical)) {
        const { lines } = groups.get(canonical);
        return lines.length === 1 ? [{ ...row, ...appearance(lines[0]) }] : [row];
      }
      return [
        ...(!groups.has(canonical) ? [{ ...row, linkedIds: new Set(), variantNames: [] }] : []),
        ...[...groups].map(([code, { article, lines }]) => {
          const title = variantProductName(lines);
          return {
            ...row, ...(title ? { name: title, variantProductName: title } : {}), article,
            catalogKey: JSON.stringify([row.materialId, code]), linkedIds: new Set(lines.map(line => line.id)),
            variantOnly: code !== canonical, variantNames: lines.map(line => line.name),
            ...(lines.length === 1 ? appearance(lines[0])
              : code !== canonical ? { photo: null, photos: [], color: '' } : {}),
          };
        }),
      ];
    },
    matches: (row, query) => catalogSearchMatches(fields(row), query),
    position(row) {
      const source = sources.get(row.materialId);
      const title = row.variantProductName;
      const prepared = catalogPosition({ ...source, ...row, ...(title ? {
        fullName: undefined, invoiceName: undefined,
        standardRef: catalogPosition({ name: title }).facets.std || (row.variantOnly ? undefined : source?.standardRef),
        ...(row.variantOnly ? { assortment: undefined, notes: undefined } : {}),
      } : {}) });
      return { ...prepared, row, search: [...prepared.search, ...fields(row)] };
    },
    title(row) {
      const id = row.materialId && String(row.materialId);
      const label = basketLineTitle(basketLineIdentity(row, sources.get(id)));
      if (!id) return h('span', null, label, h('small', { class: 'muted' }, ' · Нет связи с товаром'));
      if (!sources.has(id)) return h('span', null, label, h('small', { class: 'muted' }, ' · Товар недоступен в подборе'));
      return materialCardLink(id, label, cardEvents) || label;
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

export function renderCatalogTiles(navigation, rows, category, search, matchesQuery, choose, nothingFound) {
  const found = rows.filter(row => search.variants(row).some(matchesQuery));
  const select = category ? value => choose(category, value)
    : value => choose(value, value === UNCATEGORIZED || opensMetalList(value) ? '' : null);
  navigation.replaceChildren(found.length ? catalogTiles(found, category ? 'type' : 'category', category, select) : nothingFound());
}
