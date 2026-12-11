// Ключ поставщика отделён от ключей счетов; неизвестный поставщик не угадывается.
export function supplierGroup(row) {
  const name = String(row.supplierName || '').trim();
  const key = row.supplierId ? `supplier:id:${row.supplierId}` : name ? `supplier:name:${name.toLocaleLowerCase('ru')}` : 'supplier:none';
  return { key, label: name || (row.supplierId ? 'Поставщик без названия' : 'Без поставщика'), alwaysGroup: true, ...(key === 'supplier:none' ? { sortLast: true } : {}) };
}

export function groupBySupplier(rows, groupOf = supplierGroup) {
  const groups = new Map();
  for (const row of rows) {
    const group = groupOf(row);
    if (!groups.has(group.key)) groups.set(group.key, { ...group, rows: [] });
    groups.get(group.key).rows.push(row);
  }
  const unassigned = groups.get('supplier:none');
  groups.delete('supplier:none');
  return [...groups.values(), ...(unassigned ? [unassigned] : [])];
}

// В общей корзине группа определяется только сохранённым идентификатором.
export const basketGroups = rows => groupBySupplier(rows, row => supplierGroup(row.supplierId ? row : {}));

export function basketSupplierLabel(group, suppliers) {
  const id = group.rows[0].supplierId;
  const partner = id && suppliers?.find(item => item.id === id && (item.shortName || item.name));
  return partner ? (partner.shortName || partner.name) : group.label;
}
