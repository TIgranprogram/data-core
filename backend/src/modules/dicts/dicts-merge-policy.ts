import { FINANCIAL_ARTICLE_KEYS } from '../expense-articles/financial-article-writer';
import { norm, type DictDef, type Doc } from './dicts.defs';

const id = (v: unknown) => String(v ?? '').trim().toLowerCase();
const codes = (value: unknown) => [...new Set(String(value ?? '').split(/[,;\n]/).map(id).filter(Boolean))].sort();
const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(id))].sort() : [];

/** Группировка по значению хранения, а не по отображаемому имени родителя. */
export function mergeScope(key: string, doc: Doc) {
  switch (key) {
    case 'productFacetValues': return JSON.stringify([id(doc.parentId), id(doc.purposePhraseId), id(doc.installTypeId), ids(doc.elementIds)]);
    case 'productFacets': return id(doc.category);
    case 'passportPhrases': return JSON.stringify([id(doc.parentId), id(doc.section)]);
    case 'productGroups': return JSON.stringify([id(doc.parentId), id(doc.passportCategory), id(doc.passportKindId)]);
    case 'productSections': case 'passportKinds': return id(doc.passportCategory);
    case 'passportSortament': return JSON.stringify([id(doc.material), doc.incomplete === true]);
    case 'worktypes': return id(doc.departmentId);
    case 'passportMaterials': return JSON.stringify([id(doc.kind) || 'material', id(doc.unit), id(doc.sizeTemplate)]);
    case 'passportDefects': return JSON.stringify(codes(doc.applies));
    case 'attachmentTypes': return JSON.stringify(codes(doc.formats));
    case 'productParts': return JSON.stringify(codes(doc.categories));
    case 'colors': return id(doc.hex);
    case 'passportElements': return JSON.stringify([id(doc.kind), codes(doc.categories)]);
    default: return '';
  }
}

export function dictionaryMergeBlocked(d: DictDef): string | null {
  if (FINANCIAL_ARTICLE_KEYS.has(d.key)) return 'Объединение финансовых статей недоступно — используйте перенос или архив';
  if (d.key === 'passportPhrases') return 'Объединение текстов паспорта недоступно: связи дерева и сохранённые ссылки переносятся не полностью';
  if (['passportCategories', 'passportInstall', 'passportStandards', 'productFacets'].includes(d.key) || d.untracked) {
    return 'Объединение недоступно: справочник не переносит все связанные записи';
  }
  return null;
}

export function rowMergeBlocked(d: DictDef, doc: Doc) {
  return dictionaryMergeBlocked(d)
    ?? (doc.deletedAt || doc.mergedInto || doc.isActive === false ? 'Запись удалена, объединена или неактивна' : null)
    ?? (['productFacetValues', 'productGroups'].includes(d.key) && !id(doc.parentId) ? 'У записи не указан родитель' : null)
    ?? (d.key === 'passportSortament' && !id(doc.material) ? 'У размера не указан материал' : null);
}

export function dictionaryDuplicateKey(d: DictDef, doc: Doc) {
  // У размера сохраняется его нормализация (Ø/∅, x/×), у остальных — общая нормализация названий.
  const scope = d.key === 'productGroups' || d.key === 'productFacetValues' ? id(doc.parentId)
    : mergeScope(d.key, doc);
  return JSON.stringify([scope, d.key === 'passportSortament' ? d.dupKey!(doc) : norm(d.name(doc))]);
}
