import assert from 'node:assert/strict';
import test from 'node:test';
import { createStockRetry } from './stock-mobile-retry.js';

const batch = '/stock/batch';
const receipt = '/supply/requests/123/receive';
const partial = { qty: 7, partial: true };
const issue = { type: 'out', lines: [{ materialId: 'bolt', qty: 2 }], issuedTo: 'Монтаж' };
const confirmed = { batchId: 'batch-1', type: 'out', items: [] };

function scenario() {
  let seq = 0;
  const retry = createStockRetry(() => String(++seq));
  const calls = [];
  const submit = (body, reply, path = batch) => retry(path, body, (_, command) => {
    calls.push(command);
    if (reply === undefined) throw Object.assign(new Error('Нет ответа'), { status: 504 });
    return reply;
  });
  return { calls, submit };
}

test('C366 · 89–90 · повтор сохраняет исходную корзину, двойное нажатие отправляет один пакет', async () => {
  const { calls, submit } = scenario();
  const body = structuredClone(issue);
  const first = submit(body);
  const second = submit(body);
  body.lines[0].qty = 8;
  await Promise.all([assert.rejects(first, { status: 504 }), assert.rejects(second, { status: 504 })]);
  assert.deepEqual(calls, [{ ...issue, clientUid: '1' }]);
  assert.equal(await submit({ issuedTo: 'Монтаж', type: 'out', lines: [{ qty: 2, materialId: 'bolt' }] }, confirmed), confirmed);
  assert.deepEqual(calls[1], calls[0]);
  await submit(issue, confirmed);
  assert.equal(calls[2].clientUid, '2');
});

test('C366 · 89–90 · смена операции, материала, количества или получателя и возврат назад', async () => {
  const { calls, submit } = scenario();
  for (const body of [
    issue,
    { ...issue, type: 'in' },
    { ...issue, lines: [{ materialId: 'nut', qty: 2 }] },
    { ...issue, lines: [{ materialId: 'bolt', qty: 3 }] },
    { ...issue, issuedTo: 'Сборка' },
    { ...issue, salesOrderId: '1', salesOrderLineId: 'a' },
    { ...issue, salesOrderId: '1', salesOrderLineId: 'b' },
  ]) await assert.rejects(submit(body), { status: 504 });
  await submit(issue, confirmed);
  assert.deepEqual(calls.map(c => c.clientUid), ['1', '2', '3', '4', '5', '6', '7', '1']);
});

test('C366 · 89 · пустой или несоответствующий ответ не подтверждает приёмку', async () => {
  const { calls, submit } = scenario();
  const body = { type: 'in', lines: issue.lines };
  const ok = { ...confirmed, type: 'in' };
  for (const reply of [null, {}, confirmed, { ...ok, queued: true }, { ...ok, batchId: '' }]) {
    await assert.rejects(submit(body, reply), { writeOutcomeUnknown: true });
  }
  await submit(body, ok);
  assert.ok(calls.every(c => c.clientUid === '1'));
});

test('C366 · 91 · повтор при остатке меньше принятой части сохраняет исходный partial', async () => {
  const { calls, submit } = scenario();
  await assert.rejects(submit(partial, undefined, receipt));
  await assert.rejects(submit({ qty: 7, partial: false }, { id: '456' }, receipt), { writeOutcomeUnknown: true });
  await submit({ qty: 7, partial: false }, { id: '123', qty: 3 }, receipt);
  assert.deepEqual(calls, Array(3).fill({ qty: 7, partial: true, clientUid: '1' }));
});

test('C366 · 91 · одинаковые части до и после подтверждения, другая заявка и другое количество', async () => {
  const { calls, submit } = scenario();
  const half = { qty: 5, partial: true };
  await assert.rejects(submit(half, undefined, receipt));
  await submit(half, { id: '456' }, '/supply/requests/456/receive');
  await assert.rejects(submit({ ...half, qty: 4 }, undefined, receipt));
  const remaining = { qty: 5, partial: false };
  await submit(remaining, { _id: '123' }, receipt);
  await submit(remaining, { id: '123' }, receipt);
  assert.deepEqual(calls.map(c => c.clientUid), ['1', '2', '3', '1', '4']);
  assert.equal(calls[3].partial, true);
  assert.equal(calls[4].partial, false);
});
