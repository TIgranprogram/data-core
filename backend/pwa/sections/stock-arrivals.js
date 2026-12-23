// Номер и подпись сами по себе не определяют счёт. Старую строку без
// надёжной привязки оставляем отдельной, даже если нашёлся похожий счёт.
const text = value => String(value ?? '').trim();
const number = r => text(r.invoiceNo).replace(/^сч[её]т\s*№?\s*/i, '').trim();

function identity(r) {
  const scope = [text(r.organizationId), text(r.companyId), text(r.supplierId)];
  const id = text(r.invoiceId);
  if (id) return ['invoice', id, ...scope];
  if (number(r) && scope[1] && scope[2]) return ['legacy', number(r), text(r.invoiceDate), ...scope];
  return ['request', text(r.id), ...scope];
}

export function arrivalGroups(rows) {
  const groups = new Map(), labels = new Map();
  for (const r of rows) {
    const key = JSON.stringify(identity(r));
    if (!groups.has(key)) {
      const label = number(r) ? 'Счёт № ' + number(r) : 'Без номера счёта';
      const supplier = [text(r.supplierName) || 'Поставщик не указан', text(r.companyName)].filter(Boolean).join(' · ');
      const title = label + ' · ' + supplier;
      const group = { key, label, supplier, title, items: [], colorId: text(r.invoiceId) || key };
      groups.set(key, group);
      if (!labels.has(title)) labels.set(title, []);
      labels.get(title).push(group);
    }
    groups.get(key).items.push(r);
  }
  for (const same of labels.values()) {
    if (same.length < 2) continue;
    const numbers = same.map(g => g.items.map(r => text(r.num)).filter(Boolean).sort()[0]);
    const distinct = numbers.every(Boolean) && new Set(numbers).size === same.length;
    const keys = same.map(g => g.key).sort();
    same.forEach((g, i) => {
      const detail = distinct ? 'заявка № ' + numbers[i] : 'группа ' + (keys.indexOf(g.key) + 1);
      g.supplier += ' · ' + detail;
      g.title += ' · ' + detail;
    });
  }
  return [...groups.values()];
}

// Адрес не содержит названий контрагентов. При повторном чтении сверяем
// основание и весь состав независимо от порядка ответа, до открытия формы.
export function arrivalRef(group, row) {
  return JSON.stringify([group.key, group.items.map(r => r.id).sort(), row?.id || null]);
}

export function selectedArrival(groups, ref) {
  if (ref == null) return groups;
  let data;
  try { data = JSON.parse(ref); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const g = groups.find(group => group.key === data[0]);
  if (!g) return [];
  const ids = new Set(g.items.map(r => text(r.id)));
  if (ids.has('') || ids.size !== g.items.length) return [];
  const row = g.items.find(r => r.id === data[2]);
  if (arrivalRef(g, row) !== ref) return [];
  return row ? [{ ...g, items: [row] }] : [g];
}
