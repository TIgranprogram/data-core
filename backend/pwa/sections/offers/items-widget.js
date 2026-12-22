import { money, parseNum } from '../../core/format.js';

export const num = (v) => { const n = parseNum(String(v ?? '')); return Number.isFinite(n) ? n : 0; };
export const hasPrice = l => parseNum(l.unitPrice) >= 0;
export function validPrice(l) {
  if (!String(l.unitPrice ?? '').trim() || hasPrice(l)) return true;
  l._price.setAttribute('aria-invalid', 'true');
  l._price.focus();
  return false;
}
export const lineSum = (l) => l.sourceLine?.lineAmount ?? (hasPrice(l) ? Math.round(num(l.quantity) * num(l.unitPrice) * 100) / 100 : null);

function subtotal(rows) {
  const priced = rows.filter(l => lineSum(l) != null);
  const missing = rows.length - priced.length;
  const value = priced.length || !rows.length ? money(priced.reduce((s, l) => s + Math.round(lineSum(l) * 100), 0) / 100) : '—';
  return value + (missing ? ' · без цены: ' + missing : '');
}

export function totalLabel(rows) {
  const included = rows.filter(l => l.scopeState !== 'excluded');
  return 'Итого: ' + subtotal(rows) + (included.length < rows.length ? ' · без исключённых: ' + subtotal(included) : '');
}
export const columns = [
  { label: 'Фото', pic: true }, { label: 'Позиция' }, { label: 'Кол-во / ед.' },
  { label: 'Цена / сумма', num: true }, { label: '' },
];

export function serializeItem(l) {
  const o = { productName: String(l.productName || '').trim(), quantity: num(l.quantity), unit: String(l.unit || '').trim() || 'шт' };
  if (hasPrice(l)) o.unitPrice = num(l.unitPrice);
  for (const k of ['productId', 'productSku', 'description', 'color', 'size', 'photoUrl']) if (l[k]) o[k] = String(l[k]).trim();
  for (const k of ['sourceRowKey', 'sourceLine', 'scopeState', 'exclusionReason', 'exclusionConfirmedAt', 'exclusionEventDate', 'matchStatus', 'lineKind', 'photoMm', 'rowMm', 'pageBreakBefore']) if (l[k] !== undefined) o[k] = l[k];
  return o;
}
