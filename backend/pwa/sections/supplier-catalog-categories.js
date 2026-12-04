function catalogCategories(c) {
  const sources = new Set(c.pipeSourceCategoryIds || []);
  return [...(c.categories || []).filter(x => !sources.has(x.id)), ...(c.pipeCategories || [])];
}
export const catTops = (c) => { const all = catalogCategories(c); const ids = new Set(all.map((x) => String(x.id))); return all.filter((x) => !x.parentId || !ids.has(String(x.parentId))); };
export const totalOf = (c) => (c.suppliers || []).reduce((a, s) => a + (s.count || 0), 0) + (c.noSupplier || 0);
export function catalogChoices(c, P) {
  const tops = catTops(c).map((x) => ({ value: x.id, label: x.name, n: x.count }));
  if (c.noCategory) tops.push({ value: 'none', label: 'Без категории', n: c.noCategory });
  const categories = catalogCategories(c);
  const subs = P.catId ? categories.filter((x) => String(x.parentId) === P.catId).map((x) => ({ value: x.id, label: x.name, n: x.count })) : [];
  // поставщики — только те, у кого есть позиции в выбранной ветке категорий (не весь список пачкой)
  const pick = P.subId || P.catId;
  let branch = null;
  if (pick === 'none') branch = new Set(['none']);
  else if (pick) {
    branch = new Set([pick]);
    for (let grew = true; grew;) { grew = false; for (const x of categories) if (branch.has(String(x.parentId)) && !branch.has(x.id)) { branch.add(x.id); grew = true; } }
  }
  const pipe = (c.pipeCategories || []).find(x => x.id === pick);
  const sups = (c.suppliers || []).filter((s) => !branch || (s.cats || []).some((k) => branch.has(k))).map((s) => ({ value: s.id, label: s.name, n: pipe ? s.pipeCounts[pick] : s.count }));
  const noSupplier = pipe ? pipe.noSupplier : c.noSupplier;
  if (noSupplier > 0) sups.push({ value: 'none', label: 'Без предложений', n: noSupplier });
  return { catId: tops, subId: subs, supplierId: sups };
}
