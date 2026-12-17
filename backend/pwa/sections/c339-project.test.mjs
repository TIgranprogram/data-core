import test from 'node:test';
import assert from 'node:assert/strict';
import { amountOf, canDownloadIssuedZip, canIssue, percentage, projectReview, templateBody, totalOf } from './offers/project-model.js';

const sample = { layout: 'compact', photoSide: 'right', accent: '#245182', fontSize: '9',
  payment: '  По договору  ', delivery: 'До склада', warranty: '', details: 'Строка 1\nСтрока 2' };

test('Отдельная наценка фирмы после строки, округление единицы перед количеством', () => {
  const lines = Array.from({ length: 42 }, () => ({ quantity: 3, basePrice: 12.35, markupPct: 10 }));
  assert.deepEqual(['0', '0,2', '0.3', '1', '3'].map(v => amountOf(lines[0], percentage(v)).price),
    [13.59, 13.62, 13.63, 13.73, 14]);
  assert.deepEqual(['0', '0,2', '0.3'].map(v => totalOf(lines, percentage(v))), [1712.34, 1716.12, 1717.38]);
});

test('Шаблон фирмы не переносит версию, чужие поля, согласование и внутренние заметки', () => {
  const t = templateBody({ ...sample, approved: true, companyId: 'other', version: 8, review: 'только для проверки' });
  assert.deepEqual(t, { ...sample, fontSize: 9, payment: 'По договору' });
  for (const bad of [null, { fontSize: 12.1 }, { accent: 'blue' }, { photoSide: 'top' }, { layout: 'x' }, { payment: '<p>' },
    { payment: '1'.repeat(1000), delivery: '2'.repeat(1000), warranty: '3'.repeat(1000) }]) {
    assert.throws(() => templateBody(bad && { ...sample, ...bad }));
  }
});

test('После обрыва отличаем изменения шаблона и не повторяем запись при новой версии', () => {
  const first = { version: 1, lines: [], companies: [{ companyId: 'A', markupPct: 0, template: sample }] };
  const sent = { ...first, companies: [{ ...first.companies[0], template: { ...sample, payment: 'После приёмки' } }] };
  const check = projectReview(first, sent);
  assert.equal(check.compare(first).savedValues, false);
  assert.equal(check.compare(first).mayRetry, true);
  assert.equal(check.compare({ ...first, version: 2 }).mayRetry, false);
  assert.equal(check.compare({ ...sent, version: 2 }).savedValues, true);
});

test('Для создания КП нужна готовность проекта и согласование каждой выбранной фирмы', () => {
  const valid = { ready: true, companies: [{ approved: true }, { approved: true }, { approved: true }] };
  assert.equal(canIssue(valid), true);
  for (const other of [{ ready: false }, { companies: [] }, { companies: [{ approved: true }, {}] }, { issued: { items: [] } }]) {
    assert.equal(canIssue({ ...valid, ...other }), false);
  }
});

test('ZIP только для согласованного выпуска со снимками всех фирм, прежние КП без общего архива', () => {
  const firm = { approved: true, template: sample };
  const p = { issued: { items: [{}, {}] }, lines: [{}], ready: true, companies: [firm, firm] };
  assert.equal(canDownloadIssuedZip(p), true);
  for (const old of [{}, { approved: true }, { template: sample }, { ...firm, approved: false }]) {
    assert.equal(canDownloadIssuedZip({ ...p, companies: [firm, old] }), false);
  }
  assert.equal(canDownloadIssuedZip({ ...p, ready: false }), false);
  assert.equal(canDownloadIssuedZip({ ...p, issued: null }), false);
});

test('Ровно 3000 знаков с заголовками и переносами допустимы, реквизиты считаются отдельно', () => {
  const t = { ...sample, payment: 'а'.repeat(1000), delivery: 'б'.repeat(1000), warranty: 'в'.repeat(970), details: 'г'.repeat(1000) };
  assert.equal(templateBody(t).warranty.length, 970);
  assert.throws(() => templateBody({ ...t, warranty: t.warranty + 'в' }), /3001 знаков из 3000/);
});
