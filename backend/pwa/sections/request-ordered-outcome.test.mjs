import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmsOrderedWrite, orderedOutcome, orderedRows } from './request-ordered-outcome.js';

const row = (id, article, qty) => ({ id, materialId: 'item', invoiceId: 'invoice', supplierId: 'vendor', status: 'ordered',
  title: 'Гайка М8', unit: 'шт', article, color: 'Синий', qty });
const original = [row('a', '00001', 1), row('b', '00002', 2)];
const base = { id: 'key', invoiceId: 'invoice', supplierId: 'vendor', revision: 3, linkedRequests: original };
const edit = { requestId: 'a', qty: 11, expectedQty: 1 };
const body = { version: 3, edits: [edit], removeIds: [], items: [] };
const result = requests => ({ id: 'invoice', supplierId: 'vendor', status: 'draft', version: 4, requests });
const edited = { ...original[0], qty: 11 };
const returns = (requests, data = {}) => ({ ...result(requests), ...data });
const confirms = (requests, data) => confirmsOrderedWrite(base, original, returns(requests, data), body);

test('подтверждение проверяет сырой ответ и соседний артикул до объединения', () => {
  assert.equal(confirms([edited, original[1]]), true);
  assert.equal(confirms([{ id: 'a', qty: 11 }, original[1]]), false);
  assert.equal(confirms([{ ...edited, article: undefined }, original[1]]), false);
  assert.equal(confirms([{ ...edited, color: undefined }, original[1]]), false);
  assert.equal(confirms([{ ...edited, invoiceId: 'foreign' }, original[1]]), false);
  assert.equal(confirms([{ ...edited, status: 'requested' }, original[1]]), false);
  assert.equal(confirms([{ ...edited, supplierId: 'foreign' }, original[1]]), false);
  assert.equal(confirms([{ ...edited, qty: '11' }, original[1]]), false);
  assert.equal(confirms([edited, { ...original[1], qty: 99 }]), false);
  assert.equal(confirms([edited, edited]), false);
  assert.equal(confirms([edited, original[1]], { version: 3 }), false);
  assert.equal(confirms([edited, original[1]], { id: 'foreign' }), false);
  assert.equal(confirms([edited, original[1]], { partial: true }), false);
});

test('legacy без артикула подтверждается по сырому запросу, а не по обогащению из корзины', () => {
  const historical = [{ ...original[0], article: undefined }, original[1]];
  assert.equal(confirmsOrderedWrite(base, historical, result([{ ...edited, article: undefined }, original[1]]), body), true);
});

test('штатное добавление и удаление подтверждают заметку раскроя и идентичность новой строки', () => {
  const item = { materialId: 'pipe', qty: 3, notes: ' Хлысты: 3 × 6 м ' };
  const sent = { ...body, removeIds: ['b'], items: [item] };
  const newRow = { ...row('c', 'PIPE', 3), materialId: item.materialId, notes: item.notes.trim() };
  const check = candidate => confirmsOrderedWrite(base, original, result([edited, candidate]), sent);
  assert.equal(check(newRow), true);
  assert.equal(check({ ...newRow, notes: undefined }), false);
  assert.equal(check({ ...newRow, materialId: 'other' }), false);
  assert.equal(check({ ...newRow, invoiceId: 'foreign' }), false);
});

test('повтор только для доказанного исходного состояния, тех же строк и действующего права', () => {
  const review = orderedOutcome(base, body);
  const fresh = { ...base, orderedEditable: true, orderProof: true };
  assert.equal(review.matches(structuredClone(body)), true);
  assert.equal(review.matches({ ...body, version: 4 }), false);
  assert.equal(review.compare(fresh).mayRetry, true);
  assert.equal(review.compare({ ...fresh, orderedEditable: false }).mayRetry, false);
  assert.equal(review.compare({ ...fresh, orderProof: false }).mayRetry, undefined);
  assert.equal(review.compare({ ...fresh, linkedRequests: [original[0], { ...original[1], qty: 99 }] }).mayRetry, undefined);
  assert.equal(review.compare({ ...fresh, linkedRequests: [original[0], { ...original[1], color: 'Зелёный' }] }).mayRetry, undefined);
  const applied = review.compare({ ...fresh, revision: 4, linkedRequests: [edited, original[1]] });
  assert.equal(applied.mayRetry, false);
  assert.equal(applied.savedValues, true);
  assert.equal(orderedOutcome(base, { ...body, removeIds: ['b'] }).compare(fresh).mayRetry, undefined);
  assert.equal(orderedOutcome(base, { ...body, items: [{ materialId: 'added', qty: 2 }] }).compare(fresh).mayRetry, undefined);
  assert.equal(orderedRows([{ ...original[0], qty: null }]), null);
});
