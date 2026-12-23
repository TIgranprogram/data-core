import { money } from '../core/format.js';
import { foreignInvoice, invoiceCurrency, needsPaymentDate, paymentStateLabel, sourceMoney } from './invoice-workspace-state.js';

const missing = 'Не указано';

// partial — ограничение видимости строк. Оплату сообщает сервер по доступной части счёта.
function payment(invoice, canMoney) {
  if (!canMoney) return { key: 'unknown', label: 'Сведения об оплате недоступны' };
  const state = invoice.paymentState;
  if (invoice.maxHistory || state === 'historical') return { key: 'historical', label: 'Оплачено и принято ранее' };
  if (needsPaymentDate(invoice)) return { key: 'date_required', label: paymentStateLabel(invoice) };
  if (invoice.reconciliationRequired || state === 'reconciliation') return { key: 'reconciliation', label: paymentStateLabel(invoice) };
  if (['unpaid', 'partial', 'paid'].includes(state)) return { key: state, label: paymentStateLabel(invoice) };
  return { key: 'unknown', label: 'Оплата не указана' };
}

export function invoicePaymentDisplay(invoice, canMoney) {
  const state = payment(invoice, canMoney);
  if (!canMoney) return { ...state, currency: null, amount: null, paid: null, balance: null };
  const foreign = foreignInvoice(invoice);
  const currency = invoice.currency ? invoiceCurrency(invoice) : missing;
  const rubles = value => Number.isFinite(value) ? money(value) : missing;
  const original = value => Number.isFinite(value) ? sourceMoney(value, invoice) : missing;
  const amount = foreign ? original(invoice.sourceAmount) : rubles(invoice.amount);
  const undated = state.key === 'date_required';
  return {
    ...state, currency,
    amount: invoice.accountingState === 'unresolved' ? amount + ' · Нужен пересчёт' : amount,
    paid: undated ? 'Подтверждено без даты' : rubles(invoice.paidAmount),
    balance: undated ? 'Дата не заполнена' : state.key === 'reconciliation' ? state.label
      : foreign ? original(invoice.sourceBalance) : rubles(invoice.balanceDue),
  };
}

// Совпадение названий не доказывает общность поставщика. Номера различают группы на экране.
function distinguishNames(groups) {
  const nameKey = name => name.toLocaleLowerCase('ru').replace(/\s+/gu, ' ');
  const used = new Set();
  const numbers = new Map();
  for (const { label } of groups) {
    const key = nameKey(label);
    if (used.has(key)) numbers.set(key, 1);
    used.add(key);
  }
  for (const group of groups) {
    const key = nameKey(group.label);
    let next = numbers.get(key);
    if (!next) continue;
    while (used.has(key + ' · ' + next)) next++;
    group.label += ' · ' + next;
    used.add(nameKey(group.label));
    numbers.set(key, next + 1);
  }
}

// Только загруженные строки в порядке первого появления. Итог по фильтру остаётся у сервера.
export function invoicePaymentGroups(items, canMoney) {
  const suppliers = new Map();
  for (const invoice of items) {
    const key = invoice.supplierId ? 'supplier:' + invoice.supplierId : 'invoice:' + invoice.id;
    const label = invoice.supplierName?.trim();
    if (!suppliers.has(key)) suppliers.set(key, { key, label, groups: new Map() });
    const supplier = suppliers.get(key);
    supplier.label ||= label;
    const state = payment(invoice, canMoney);
    if (!supplier.groups.has(state.key)) supplier.groups.set(state.key, { ...state, items: [] });
    supplier.groups.get(state.key).items.push(invoice);
  }
  const groups = Array.from(suppliers.values(), supplier => ({
    key: supplier.key, label: supplier.label || 'Поставщик не указан', groups: [...supplier.groups.values()],
  }));
  distinguishNames(groups);
  return groups;
}
