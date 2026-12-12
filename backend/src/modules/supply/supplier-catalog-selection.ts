import { Types } from 'mongoose';
import {
  createStockCatalogCollector, stockSearchMatcher, stockSearchTokens,
  type StockCatalogRow, type StockCatalogSelection,
} from '../../common/catalog/catalog-selection';

type Dimension = { type: string; value: number };
export type CatalogSearchRow = StockCatalogRow & {
  _id: Types.ObjectId;
  k: 'o' | 'm';
  categoryId?: Types.ObjectId | string | null;
  dimensions?: (Dimension | null)[];
  note?: string;
  notes?: string;
  internalCode?: string;
  internalArticle?: string;
  pdmAliases?: string[];
  materialGrade?: string;
  linked?: { name?: string; assortment?: string; dimensions?: (Dimension | null)[] };
};
type PageKey = Pick<CatalogSearchRow, '_id' | 'k'>;

/** На всех кандидатах читаем только поля подбора. Фото, цены и историю разворачивает страница. */
export const SUPPLIER_CATALOG_SEARCH_FIELDS = {
  name: 1, fullName: 1, invoiceName: 1, article: 1, sku: 1, internalCode: 1, internalArticle: 1, pdmCode: 1, pdmAliases: 1,
  categoryId: 1, typeName: 1, materialKind: 1, standardRef: 1, dimensions: 1,
  assortment: 1, materialGrade: 1, note: 1, notes: 1,
} as const;

/** Правила старого поиска по структурным размерам действуют в обоих режимах каталога. */
export function supplierSearchDimensions(search: string) {
  const size = /^(\d+(?:[.,]\d+)?)\s*[×xх*]\s*(\d+(?:[.,]\d+)?)(?:\s*[×xх*]\s*(\d+(?:[.,]\d+)?))?$/iu.exec(search);
  if (!size) return null;
  const axes = size.slice(1).filter(Boolean);
  const pattern = axes.map(n => {
    const [whole, fraction] = n.replace(',', '.').split('.');
    const decimal = fraction?.replace(/0+$/, '');
    return decimal ? whole + '[.,]' + decimal + '0*' : whole + '(?:[.,]0+)?';
  }).join('\\s*[×xх*]\\s*');
  const text = new RegExp('(?:^|[^0-9.,]|(?<![0-9])[.,])' + pattern + '(?![0-9]|[.,][0-9])', 'i');
  const values = axes.map((n, idx) => ({ type: ['width', 'height', 'thickness'][idx], value: Number(n.replace(',', '.')) }));
  return { text, values };
}

function matchesDimensions(row: CatalogSearchRow, query: NonNullable<ReturnType<typeof supplierSearchDimensions>>) {
  const sources = row.k === 'o' && row.linked ? [row, row.linked] : [row];
  if ([row.article, row.note].some(value => query.text.test(value ?? ''))) return true;
  return sources.some(source => {
    if (query.text.test(source.name ?? '') || query.text.test(source.assortment ?? '')) return true;
    const stored = Array.isArray(source.dimensions) ? source.dimensions : [];
    return query.values.every(axis => stored.some(value => value?.type === axis.type && value.value === axis.value));
  });
}

/** Проекция фактических размеров своей строки без переноса свойств между вариантами. */
function catalogFacetsRow(row: CatalogSearchRow): StockCatalogRow {
  if (!Array.isArray(row.dimensions) || !row.dimensions.length) return row;
  const dims: NonNullable<StockCatalogRow['dims']> = {};
  for (const axis of row.dimensions) {
    if ((axis?.type === 'diameter' || axis?.type === 'length') && Number.isFinite(axis.value)) dims[axis.type] = axis.value;
  }
  return { ...row, dims };
}

export async function collectSupplierCatalogPage(
  candidates: AsyncIterable<CatalogSearchRow>,
  options: {
    selection: StockCatalogSelection; includeCounts: boolean; search: string; categoryHits: Set<string>;
    skip: number; limit: number; stopAtLimit?: boolean;
  },
) {
  const collector = createStockCatalogCollector(options.selection, options.includeCounts);
  const matches = options.search ? stockSearchMatcher(stockSearchTokens(options.search)) : null;
  const dimensions = supplierSearchDimensions(options.search);
  const rows: PageKey[] = [];
  let total = 0;
  for await (const row of candidates) {
    if (matches) {
      const terms = [row.name, row.fullName, row.invoiceName, row.article, row.sku, row.pdmCode, row.internalCode, row.internalArticle,
        ...(Array.isArray(row.pdmAliases) ? row.pdmAliases : []), row.assortment, row.materialGrade, row.typeName, row.standardRef, row.note, row.notes];
      if (!matches(terms) && !(row.categoryId && options.categoryHits.has(String(row.categoryId))) &&
          !(dimensions && matchesDimensions(row, dimensions))) continue;
    }
    if (!collector.accept(catalogFacetsRow(row))) continue;
    if (++total > options.skip && rows.length < options.limit) {
      rows.push({ _id: row._id, k: row.k });
      if (options.stopAtLimit && rows.length === options.limit) break;
    }
  }
  return { rows, total, catalogFacets: collector.catalogFacets() };
}
