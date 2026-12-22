import { normSearch } from '../core/facets.js';

// Размер дополняет только подпись. Название в заявке и ключ выбора остаются прежними.
export function catalogSizeLabel(row, name = row.name, fallback = '') {
  const size = text(row.size) || text(row.assortment) || text(fallback);
  if (!size || row.pipe || row.variantOnly) return name;
  const title = normSearch(name), key = normSearch(size);
  if (!key) return name;
  for (let i = title.indexOf(key); i >= 0; i = title.indexOf(key, i + 1)) {
    if (!/[\d.]/.test(title[i - 1]) && !/[\d.]/.test(title[i + key.length])) return name;
  }
  return name + ' · ' + size;
}

const text = value => String(value ?? '').trim();
export const basketArticleKey = value => text(value).toLocaleUpperCase('ru');

export function basketMaterialIndex(items = []) {
  return new Map(items.filter(item => item.materialId || item.id)
    .map(item => [String(item.materialId || item.id), item]));
}

function materialColor(material) {
  const colors = new Set((material?.colors || []).map(text).filter(Boolean));
  return text(material?.color) || (colors.size === 1 ? colors.values().next().value : '');
}

// Актуальное название только для точно связанного товара. Текст заявки остаётся в документе.
export function basketLineIdentity(row, material) {
  const saved = (row.linked ? text(row.title) || text(row.materialName) : '') || text(row.name) || 'Позиция';
  const editable = !row.pipe && !row.variantOnly && !row.cuttingLocked && !row.invoiceNo && !row.paid && !row.paidAt &&
    (!row.invoiceStatus || row.invoiceStatus === 'draft') && (!row.status || ['requested', 'ordered'].includes(row.status));
  const sameItem = editable && (!row.linked || text(row.article) || row.catalogName) && row.materialId && material?.metal !== 'pipe' &&
    String(row.materialId) === String(material?.materialId || material?.id || '') &&
    (!row.article || basketArticleKey(row.article) === basketArticleKey(material?.article)) &&
    (!row.unit || !material?.unit || text(row.unit) === text(material.unit)) &&
    (!row.color || text(row.color) === materialColor(material));
  const name = (sameItem && text(material?.name)) || (editable && !material && text(row.catalogName)) || saved;
  const number = row.linked && row.num ? '№' + row.num : '';
  return { name, number, ...(sameItem && material.assortment ? { size: material.assortment } : {}) };
}

export function basketLineLabel(row, material) {
  const { name, number } = basketLineIdentity(row, material);
  return number ? number + ' · ' + name : name;
}

function photoOf(value) {
  if (typeof value === 'string') return value ? { thumb: value } : null;
  return value?.url || value?.thumb ? value : null;
}

/** Готовые снимки строки, включая разрешённое сервером фото материала. */
export function positionPhotos(row, additional = []) {
  return [row.photo, ...(row.photos || []), row.materialPhoto, row.photoThumb, ...additional]
    .map(photoOf).filter(Boolean);
}

export function basketLineFacts(row, material) {
  const ownArticle = text(row.article);
  const picked = row.variantOnly ? undefined : row.pipe?.sourceMaterials?.find(item => String(item.materialId) === String(row.materialId));
  const materialArticle = text(material?.article) || text(picked?.article);
  const article = row.pipe && !row.linked ? materialArticle || ownArticle : ownArticle || materialArticle;
  const matches = !ownArticle || !materialArticle || basketArticleKey(ownArticle) === basketArticleKey(materialArticle);
  const fallback = matches ? material : null;
  const color = text(row.color) || materialColor(fallback);
  const photos = [row.photo, ...(row.photos || []), fallback?.photo, ...(fallback?.photos || []), fallback?.photoThumb]
    .map(photoOf).filter(Boolean);
  return { ...basketLineIdentity(row), article, color, photos };
}
