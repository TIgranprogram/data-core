import { parseNum } from '../../core/format.js';

export const normalized = value => String(value ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
export const positionName = item => [item.article, item.name].filter(Boolean).join(' · ');
export const hasPosition = (rows, partId, item) => rows.some(r =>
  r.partId === partId && r.lineType === item.lineType && r.refId === item.refId);

export function quantityOf(value) {
  const count = parseNum(value);
  if (!/^\d*([.,]\d{1,6})?$/.test(String(value).trim()) || !(count > 0) || !Number.isFinite(count)) return null;
  const scaled = Math.round(count * 1e6);
  return Number.isSafeInteger(scaled) && scaled / 1e6 === count ? count : null;
}

export const asChoice = (r, choices) => r.alternatives.find(a => a.refId === choices.get(r.key)) || r;

// Для расчёта раскладываем количество в миллионные доли. Ключ места используется только для выбора.
export function totals(rows, choices) {
  const result = new Map();
  for (const r of rows) {
    const item = asChoice(r, choices);
    const key = r.lineType + ':' + item.refId;
    const total = result.get(key) || { name: item.name, article: item.article, unit: item.unit, count: 0, places: 0 };
    const quantity = quantityOf(r.quantity);
    total.count = quantity === null || total.count === null ? null : total.count + Math.round(quantity * 1e6);
    total.places++;
    result.set(key, total);
  }
  return [...result.values()].map(({ count, ...rest }) => ({ ...rest, quantity: count === null ? null : count / 1e6 }));
}

export function builderBody({ version, parts, rows }) {
  return {
    version,
    parts: parts.map(({ id, name, optionId }) => ({ id, name, ...(optionId ? { optionId } : {}) })),
    rows: rows.map(({ key, partId, lineType, refId, quantity, alternatives }) => ({
      key, partId, lineType, refId, quantity: quantityOf(quantity), alternatives: alternatives.map(a => ({ refId: a.refId })),
    })),
  };
}

export function variantBody({ version, rows }, choices) {
  return { version, choices: rows.filter(r => asChoice(r, choices) !== r).map(r => ({ key: r.key, refId: choices.get(r.key) })) };
}
