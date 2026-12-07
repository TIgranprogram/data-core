import { catalogGroups } from './catalog-groups.js';

const sections = new Set(catalogGroups.map(row => row.type));
export const catalogSection = name => sections.has(name);

export function catalogGroup(row, section) {
  return catalogGroups.some(source => source.type === section && source.group === row.name && source.groupNo === String(row.groupNo));
}

export function catalogDictRows(key, rows, sectionRefs = []) {
  if (key === 'productSections') return rows.filter(row => catalogSection(row.name));
  const names = new Map(sectionRefs.map(ref => [String(ref.value), ref.label]));
  return rows.filter(row => catalogGroup(row, names.get(String(row.parentId))));
}
