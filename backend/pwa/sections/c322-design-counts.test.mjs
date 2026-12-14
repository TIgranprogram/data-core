import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./design.js', import.meta.url), 'utf8')
  .replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '');
const list = vm.runInNewContext(source + '\ndesign.list;', {
  DESIGN_STATUS: Object.fromEntries(['queue', 'work', 'paused', 'done', 'cancelled'].map(value => [value, { label: value }])),
  ORDER_PRIORITY: {},
  withRequestsTab() {},
  designTaskCard() {},
  designComposition() {},
  discussionBlock() {},
  designPhotoHistory() {},
  photosBlock() {},
  stickersBlock() {},
  visibleStickers() {},
});
const status = list.filters.find(filter => filter.key === 'status');
const questions = list.filters.find(filter => filter.key === 'needsAnswer');
const response = { total: 1, items: [{ id: 'target' }], counts: { queue: 2, work: 3, paused: 1, done: 4, cancelled: 7, all: 17, needsAnswer: 1 } };

test('«Без отменённых» считает только запрошенные статусы', async () => {
  const option = (await status.options()).find(item => item.label === 'Без отменённых');
  assert.equal(option.value, 'queue,work,done,paused');
  assert.equal(status.count(response, option.value), 10);
  assert.equal(status.count(response, 'cancelled'), 7);
  assert.equal(status.count(response, status.defaultValue), 5);
});

test('при отборе вопросов только текущий статус получает точный итог выдачи', () => {
  const filtered = list.normalize?.(response, { status: 'work', needsAnswer: '1' }) ?? response;
  assert.equal(status.count(filtered, 'work'), 1);
  assert.equal(status.count(filtered, 'cancelled'), undefined);
  assert.equal(status.count(filtered, status.defaultValue), undefined);
  assert.equal(questions.count(filtered, '1'), 1);
  const restored = list.normalize?.(response, { status: 'work' }) ?? response;
  assert.equal(status.count(restored, 'work'), 3);
  assert.equal(response.counts.cancelled, 7);
});
