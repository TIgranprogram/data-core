function catalogCategories(c) {
  const sources = new Set(c.pipeSourceCategoryIds || []);
  return [...(c.categories || []).filter(x => !sources.has(x.id)), ...(c.pipeCategories || [])];
}
export const catTops = (c) => { const all = catalogCategories(c); const ids = new Set(all.map((x) => String(x.id))); return all.filter((x) => !x.parentId || !ids.has(String(x.parentId))); };

export function catalogChoices(c, branchId) {
  const all = catalogCategories(c);
  const byId = new Map(all.map(item => [String(item.id), item]));
  const options = [];
  const parents = new Map();
  for (const item of all) {
    const parent = String(item.parentId ?? '');
    if (!parents.has(parent)) parents.set(parent, []);
    parents.get(parent).push(item);
  }
  const visited = new Set();
  function add(item, parentLabel) {
    const value = String(item.id);
    if (visited.has(value)) return;
    visited.add(value);
    const label = parentLabel ? parentLabel + ' → ' + item.name : item.name;
    options.push({ value, label });
    for (const child of parents.get(value) || []) add(child, label);
  }
  for (const item of catTops(c)) add(item, '');
  for (const item of all) add(item, '');
  options.push({ value: 'none', label: 'Без категории' });

  function inBranch(value) {
    if (!branchId) return true;
    if (branchId === 'none') return value == null || value === 'none';
    for (let id = String(value ?? ''), depth = 0; id && depth < 20; depth++) {
      if (id === branchId) return true;
      id = String(byId.get(id)?.parentId ?? '');
    }
    return false;
  }
  const pipe = (c.pipeCategories || []).find(item => item.id === branchId);
  const suppliers = (c.suppliers || []).filter(item => pipe ? item.pipeCounts?.[branchId] > 0 : (item.cats || []).some(inBranch) || !branchId)
    .map(item => ({ value: String(item.id), label: item.name }));
  return { categories: options, suppliers };
}
