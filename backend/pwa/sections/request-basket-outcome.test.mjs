import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewBasketWrite } from './request-basket-outcome.js';

const row = { id: 'target', materialId: 'common', article: 'a', qty: 6, supplierId: 'provider' };
const neighbor = { ...row, id: 'neighbor', article: 'b', qty: 3 };
const draft = { id: 'basket', state: 'draft', revision: 14, linkedRequests: [row, neighbor] };
const command = { revision: 14, linkedEdits: [{ requestId: 'target', expectedQty: 6, expectedSupplierId: 'provider', qty: 9 }] };

test('сверка разрешает только прежний qty-only PATCH на прежней редакции и по точному ID', () => {
  const review = reviewBasketWrite(draft, command);
  assert.deepEqual(review.compare({ ...draft, linkedRequests: [neighbor, row] }), {
    facts: [{ label: 'Артикул a · Количество', current: '6', asked: '9' }], mayRetry: true, savedValues: false,
  });
  assert.equal(review.matches(structuredClone(command)), true);
  assert.equal(review.matches({ ...command, revision: 15 }), false);
  assert.equal(review.matches({ ...command, linkedEdits: [{ ...command.linkedEdits[0], qty: 10 }] }), false);
  assert.equal(review.matches({ ...command, linkedEdits: [...command.linkedEdits, { ...command.linkedEdits[0], requestId: 'neighbor' }] }), false);
  assert.equal(review.matches({ ...command, rows: [] }), false);
  const sent = structuredClone(command);
  const frozen = reviewBasketWrite(draft, sent);
  sent.linkedEdits[0].qty = 37;
  assert.equal(frozen.matches(sent), false);
  assert.equal(frozen.matches(command), true);
});

test('результат с новыми данными доступен для чтения, ручной повтор закрыт', () => {
  const review = reviewBasketWrite(draft, command);
  const current = { ...draft, revision: 15, linkedRequests: [neighbor, { ...row, qty: 9 }] };
  assert.deepEqual(review.compare(current), {
    facts: [{ label: 'Артикул a · Количество', current: '9', asked: '9' }], mayRetry: false, savedValues: true,
  });
  for (const fresh of [
    { ...draft, revision: 15 },
    { ...draft, state: 'submitted' },
    { ...draft, id: 'other' },
    { ...draft, linkedRequests: [row, { ...neighbor, qty: 9 }] },
    { ...draft, linkedRequests: [row, { ...neighbor, supplierId: null }] },
    { ...draft, linkedRequests: [row, { ...neighbor, notes: 'чужая правка' }] },
    { ...draft, linkedRequests: [{ ...row, qty: 8 }, neighbor] },
    { ...draft, linkedRequests: [neighbor] },
    { ...draft, linkedRequests: [row, row] },
    { ...draft, linkedRequests: [row, { id: neighbor.id, qty: neighbor.qty }] },
  ]) assert.notEqual(review.compare(fresh).mayRetry, true);
});

test('вложенные строки, отвязка и назначение поставщика оставляют только сверку', () => {
  for (const body of [
    { ...command, rows: [] },
    { ...command, linkedEdits: [{ ...command.linkedEdits[0], detach: true }] },
    { ...command, linkedEdits: [{ ...command.linkedEdits[0], supplierId: null }] },
    { ...command, linkedEdits: [{ ...command.linkedEdits[0], expectedSupplierId: null }] },
  ]) assert.notEqual(reviewBasketWrite(draft, body).compare(draft).mayRetry, true);
  assert.equal(reviewBasketWrite({ ...draft, orderedEditor: true }, command), undefined);
  assert.equal(reviewBasketWrite({ ...draft, state: 'submitted' }, command), undefined);
  assert.equal(reviewBasketWrite(null, command), undefined);
});
