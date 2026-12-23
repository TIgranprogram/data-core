// node --test backend/pwa/sections/salesorders-next.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

const { distribution, nextStep } = await import('./salesorders-next.js');

test('C348: список различает добавление, выбор, ожидание и точную доску договора', () => {
  const row = { stage: 'new', key: '36-26', lineCount: 11, orderIds: ['a'], counts: { design: 1 } };
  assert.equal(nextStep({ ...row, lineCount: 0 }).btn.label, '+ Позиция');
  assert.equal(nextStep({ ...row, emptyContractCount: 1 }).btn.label, '+ Позиция');
  const some = { ...row, waitingDesignCount: 1, unassignedCount: 4 };
  assert.match(nextStep(some).text, /Распределите 3 поз/);
  assert.equal(nextStep({ ...some, waitingDesignCount: 4 }).btn.label, 'Открыть заказ');
  assert.equal(nextStep(row).btn.href, '#design?orderId=a');
  assert.equal(nextStep({ ...row, orderIds: ['a', 'b'] }).btn.href, '#salesorders?open=36-26');
});

test('C348: действующие позиции каждого договора, ожидание отдельно от выбора', () => {
  const done = { stage: 'closed', lines: [{ unassigned: true }] };
  const service = { lineType: 'service' };
  const waiting = { lineType: 'new_product', unassigned: true };
  const product = { productId: 'p' };
  const choice = { unassigned: true };
  const state = (...lines) => distribution({ orders: [done, { stage: 'new', lines }] });
  assert.equal(state({ cancelledAt: '2026-12-17' }).ready, false);
  const mixed = state(waiting, service, choice, product);
  assert.deepEqual(mixed.choice, [choice]);
  assert.deepEqual(mixed.waiting, [waiting]);
  assert.equal(state({ ...product, matchStatus: 'auto' }).ready, false);
  assert.equal(state(waiting).ready, false);
  assert.equal(state(product, service).ready, true);
});

test('готов и отгружено ведут к паспортам заказа', () => {
  const ready = nextStep({ stage: 'ready', key: '21-26', orderIds: ['abc'] });
  assert.equal(ready.text, 'Паспорта заказа');
  assert.equal(ready.btn.label, 'Паспорта заказа');
  assert.match(ready.btn.href, /salesorders\?open=21-26&tab=pass/);

  const many = nextStep({ stage: 'shipped', key: '21-26', orderIds: ['a', 'b'] });
  assert.equal(many.text, 'Паспорта заказа');
  assert.match(many.btn.href, /salesorders\?open=/);

  const none = nextStep({ stage: 'ready', id: 'x' });
  assert.equal(none.btn.label, 'Паспорта заказа');
  assert.match(none.btn.href, /salesorders/);
});

test('частичная отгрузка по-прежнему зовёт досдачу', () => {
  const s = nextStep({ stage: 'partly', key: '7' });
  assert.match(s.text, /остаток/);
  assert.equal(s.btn.label, 'Отгрузка');
});

test('C366: следующий шаг согласует названия с количеством', () => {
  const hint = (counts, stage = 'production') => nextStep({ stage, orderIds: ['a'], lineCount: 1, counts }).text;
  assert.match(hint({ inWork: 1 }), /1 задание в работе/);
  assert.match(hint({ inWork: 22 }), /22 задания в работе/);
  assert.match(hint({ inWork: 11 }), /11 заданий в работе/);
  assert.match(hint({ requests: 2 }), /2 заявки/);
  assert.match(hint({ design: 1 }, 'new'), /1 задача в работе/);
});
