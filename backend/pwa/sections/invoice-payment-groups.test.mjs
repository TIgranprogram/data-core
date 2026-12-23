import test from 'node:test';
import assert from 'node:assert/strict';
import { invoicePaymentDisplay, invoicePaymentGroups } from './invoice-payment-groups.js';

const show = invoice => invoicePaymentDisplay(invoice, true);

test('C366 · 86 · поставщики разделены по ID, порядок первых строк и ссылки сохраняются', () => {
  const rows = Object.freeze([
    { id: '1', supplierId: 'a', supplierName: 'Крепёж', paymentState: 'partial' },
    { id: '2', supplierId: 'b', supplierName: 'Крепёж', paymentState: 'unpaid' },
    { id: '3', supplierId: 'a', supplierName: 'Крепёж', paymentState: 'paid' },
    { id: '4', supplierId: 'a', supplierName: 'Иное написание', paymentState: 'partial' },
    { id: '5', supplierId: 'c', supplierName: 'Крепёж · 1', paymentState: 'paid' },
    { id: '6', supplierName: 'Крепёж' },
    { id: '7', supplierName: 'Крепёж' },
    { id: '8' },
  ].map(Object.freeze));
  const result = invoicePaymentGroups(rows, true);
  assert.deepEqual(result.map(s => s.label), ['Крепёж · 2', 'Крепёж · 3', 'Крепёж · 1', 'Крепёж · 4', 'Крепёж · 5', 'Поставщик не указан']);
  assert.deepEqual(result.map(s => s.groups.map(g => g.items.map(i => i.id))), [
    [['1', '4'], ['3']], [['2']], [['5']], [['6']], [['7']], [['8']],
  ]);
  assert.equal(result[0].groups[0].items[1], rows[3]);
  assert.equal(result[0].groups[0].key, 'partial');
  assert.deepEqual(invoicePaymentGroups([], true), []);
});

test('C366 · 86 · приёмка и видимость строк не определяют оплату', () => {
  const received = { status: 'paid', receivedAt: '2026-12-01', partial: true, requests: [{ status: 'received' }] };
  for (const [paymentState, label] of [['unpaid', 'Не оплачен'], ['partial', 'Частично оплачен'], ['paid', 'Оплачен']]) {
    assert.equal(show({ ...received, paymentState }).label, label);
  }
  for (const paymentState of [undefined, null, '', 'нестандартное']) {
    assert.equal(show({ ...received, paymentState }).label, 'Оплата не указана');
  }
  assert.equal(show({ status: 'issued', partial: true }).key, 'unknown');
});

test('C366 · 86 · особые состояния сохраняют смысл и не показывают неподтверждённый остаток', () => {
  const invoice = { paymentState: 'paid', paidAmount: 100, balanceDue: 0 };
  for (const fields of [{ requiresPaymentDate: true }, { paymentState: 'date_required' }]) {
    const view = show({ ...invoice, ...fields });
    assert.equal(view.key, 'date_required');
    assert.equal(view.paid, 'Подтверждено без даты');
    assert.equal(view.balance, 'Дата не заполнена');
  }
  for (const fields of [{ reconciliationRequired: true }, { paymentState: 'reconciliation' }]) {
    assert.equal(show({ ...invoice, ...fields }).balance, 'Требует сверки');
  }
  assert.equal(show({ ...invoice, maxHistory: true }).key, 'historical');
  assert.equal(show({ paymentState: 'historical' }).label, 'Оплачено и принято ранее');
});

test('C366 · 86 · ноль, пустое значение и скрытая сумма различаются', () => {
  const known = show({ amount: 27, balanceDue: 0, paidAmount: 27, currency: 'RUB' });
  assert.equal(known.balance, '0,00 ₽');
  assert.equal(known.amount, '27,00 ₽');
  for (const value of [null, undefined, '', NaN, Infinity]) {
    const view = show({ amount: value, paidAmount: value, balanceDue: value });
    assert.deepEqual([view.amount, view.paid, view.balance, view.currency], Array(4).fill('Не указано'));
  }
});

test('C366 · 86 · валютные суммы и остаток берутся из источника без пересчёта по курсу', () => {
  const row = { currency: 'USD', amount: 900, sourceAmount: 10, sourceBalance: 3, balanceDue: 270, paidAmount: 630 };
  const display = show(row);
  assert.equal(display.balance, '3,00 USD');
  assert.equal(display.paid, '630,00 ₽');
  assert.equal(display.amount, '10,00 USD');
  assert.equal(show({ ...row, sourceBalance: null }).balance, 'Не указано');
  const unit = show({ ...row, currency: 'UE', currencyName: 'единица', accountingState: 'unresolved' });
  assert.equal(unit.currency, 'единица');
  assert.equal(unit.amount, '10,00 единица · Нужен пересчёт');
  assert.equal(unit.balance, '3,00 единица');
});

test('C366 · 86 · без права на суммы не читаются финансовые свойства и не разделяются состояния', () => {
  const rows = ['1', '2'].map(id => ({
    id, supplierId: 's', supplierName: 'Склад', get paymentState() { throw new Error('Скрыто'); },
    get amount() { throw new Error('Скрыто'); }, get currency() { throw new Error('Скрыто'); },
  }));
  const [supplier] = invoicePaymentGroups(rows, false);
  assert.equal(supplier.groups.length, 1);
  assert.equal(supplier.groups[0].key, 'unknown');
  assert.equal(supplier.groups[0].items.length, 2);
  assert.deepEqual(invoicePaymentDisplay(rows[0], false), {
    key: 'unknown', label: 'Сведения об оплате недоступны', currency: null, amount: null, paid: null, balance: null,
  });
});
