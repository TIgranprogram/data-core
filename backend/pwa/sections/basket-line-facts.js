const text = value => String(value ?? '').trim();
export const basketArticleKey = value => text(value).toLocaleUpperCase('ru');

export function basketMaterialIndex(items = []) {
  return new Map(items.filter(item => item.materialId || item.id)
    .map(item => [String(item.materialId || item.id), item]));
}

export function basketLineIdentity(row) {
  const name = (row.linked ? text(row.title) || text(row.materialName) : '') || text(row.name) || 'Позиция';
  const number = row.linked && row.num ? '№' + row.num : '';
  return { name, number };
}

export function basketLineLabel(row) {
  const { name, number } = basketLineIdentity(row);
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
  const article = row.linked ? ownArticle || materialArticle : materialArticle || ownArticle;
  const matches = !ownArticle || !materialArticle || basketArticleKey(ownArticle) === basketArticleKey(materialArticle);
  const fallback = matches ? material : null;
  const colors = new Set((fallback?.colors || []).map(text).filter(Boolean));
  const color = text(row.color) || text(fallback?.color) || (colors.size === 1 ? colors.values().next().value : '');
  const photos = [row.photo, ...(row.photos || []), fallback?.photo, ...(fallback?.photos || []), fallback?.photoThumb]
    .map(photoOf).filter(Boolean);
  return { ...basketLineIdentity(row), article, color, photos };
}
