import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertOperation, metaBody, permissions } from './invoice-workspace-state.js';

const rights = { canEdit: true, canMoney: true, role: 'manager' };
const invoice = { status: 'paid', supplierId: 'old', contractId: 'old-contract', requests: [] };
const draft = { no: '17', date: '2026-12-07', fileIds: [], contractId: 'old-contract', supplierId: 'new' };

test('оплаченный счёт: смена поставщика требует причину и снимает прежний договор', () => {
  assert.throws(() => metaBody(invoice, draft, rights), /причину смены поставщика/);
  const body = metaBody(invoice, { ...draft, reason: 'Ошибка в первичном счёте' }, rights);
  assert.equal(body.supplierId, 'new');
  assert.equal(body.contractId, '');
  assert.equal(body.reason, 'Ошибка в первичном счёте');
  assert.equal(metaBody(invoice, { ...draft, supplierId: 'old' }, rights).supplierId, undefined);
});

test('причина отдельного счёта не отправляется вместе со сменой поставщика', () => {
  const form = { ...draft, reason: 'Исправлена первичка', duplicateReason: 'Разные поставки' };
  assert.equal(metaBody(invoice, form, rights).duplicateReason, undefined);
  assert.equal(metaBody(invoice, { ...form, supplierId: 'old' }, rights).duplicateReason, 'Разные поставки');
});

test('после фактической оплаты и приёмки поставщик не отправляется в правке', () => {
  for (const extra of [{ paymentAccountingVersion: 1, paidAmount: 100 }, { receiptBoundaryAt: '2026-12-08' }]) {
    const locked = { ...invoice, ...extra };
    assert.equal(permissions(locked, rights).finance, false);
    assert.equal(metaBody(locked, draft, rights).supplierId, undefined);
  }
});

test('отдельное исправление доступно только администратору целого счёта с оплатой или приёмкой', () => {
  const admin = { ...rights, role: 'admin' };
  const issued = { ...invoice, status: 'issued' };
  const locked = { ...issued, receiptBoundaryAt: '2026-12-08' };
  for (const eligible of [locked, { ...issued, requests: [{ status: 'received' }] },
    { ...issued, paymentAccountingVersion: 1, paidAmount: 10 }]) {
    assert.equal(permissions(eligible, admin).correctSupplier, true);
    assert.equal(permissions(eligible, { ...rights, user: { isOwner: true } }).correctSupplier, true);
    assert.equal(permissions(eligible, rights).correctSupplier, false);
    assert.equal(permissions(eligible, { ...admin, canMoney: false }).correctSupplier, false);
  }
  for (const ineligible of [issued, invoice, { ...issued, financialLocked: true },
    { ...locked, partial: true }, { ...locked, status: 'cancelled' }, { ...locked, requiresPaymentDate: true },
    { ...locked, paymentState: 'date_required' }, { ...locked, undatedPaymentEvidence: { state: 'pending' } },
    { ...locked, reconciliationRequired: true }, { ...locked, paymentState: 'reconciliation' }]) {
    assert.equal(permissions(ineligible, admin).correctSupplier, false);
  }
});

test('частичный приход блокирует исправление и прямой вход, полный приход с оплатой не блокирует', () => {
  const admin = { ...rights, role: 'admin' };
  const paid = { ...invoice, paymentAccountingVersion: 1, paidAmount: 10 };
  const partial = { ...paid, requests: [{ status: 'ordered', qty: 1, receivedQty: 1 }] };
  const blocked = permissions(partial, admin);
  assert.equal(blocked.correctSupplier, false);
  assert.match(blocked.correctSupplierBlock, /Завершите приёмку/);
  assert.equal(permissions(partial, rights).correctSupplierBlock, '');
  assert.throws(() => assertOperation(partial, admin, 'correctSupplier'), /Завершите приёмку/);
  const completed = { ...paid, requests: [{ status: 'received', qty: 1, receivedQty: 2 }] };
  assert.equal(permissions(completed, admin).correctSupplier, true);
  assert.doesNotThrow(() => assertOperation(completed, admin, 'correctSupplier'));
});
