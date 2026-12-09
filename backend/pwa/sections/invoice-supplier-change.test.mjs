import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metaBody, permissions } from './invoice-workspace-state.js';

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
