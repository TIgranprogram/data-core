import assert from 'node:assert/strict';
import test from 'node:test';
import { rememberStep, steps } from './work-schedule-shared.js';

test('подтверждённый факт Ганта переживает запоздавший ответ диаграммы', t => {
  t.after(() => steps.clear());
  const original = { stepId: 'target', rev: 3, startedAt: null, finishedAt: null };
  const sibling = { stepId: 'neighbor', rev: 3, startedAt: null, finishedAt: null };
  const started = { ...original, rev: 4, startedAt: '2026-12-14T07:11:00.000Z' };
  const finished = { ...started, rev: 5, finishedAt: '2026-12-14T07:12:00.000Z' };

  rememberStep(original, []);
  rememberStep(sibling, []);
  rememberStep(started, []);
  rememberStep(finished, []);
  assert.equal(rememberStep(original, []), finished);
  assert.equal(rememberStep(started, []), finished);
  assert.equal(steps.get('target').bar, finished);
  assert.equal(steps.get('neighbor').bar, sibling);

  const subsequent = { ...finished, rev: 6, end: '2026-12-15' };
  assert.equal(rememberStep(subsequent, []), subsequent);
  assert.equal(steps.get('target').bar, subsequent);
});
