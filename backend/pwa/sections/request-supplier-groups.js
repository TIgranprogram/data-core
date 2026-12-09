// Ключ поставщика отделён от ключей счетов; неизвестный поставщик не угадывается.
export function supplierGroup(row) {
  const name = String(row.supplierName || '').trim();
  const key = row.supplierId ? `supplier:id:${row.supplierId}` : name ? `supplier:name:${name.toLocaleLowerCase('ru')}` : 'supplier:none';
  return { key, label: name || (row.supplierId ? 'Поставщик без названия' : 'Поставщик не выбран'), alwaysGroup: true };
}

export function groupBySupplier(rows) {
  const groups = new Map();
  for (const row of rows) {
    const group = supplierGroup(row);
    if (!groups.has(group.key)) groups.set(group.key, { ...group, rows: [] });
    groups.get(group.key).rows.push(row);
  }
  const unassigned = groups.get('supplier:none');
  groups.delete('supplier:none');
  return [...groups.values(), ...(unassigned ? [unassigned] : [])];
}
