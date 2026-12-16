import test from 'node:test';
import { canOpen } from '../core/route-access.js';
import assert from 'node:assert/strict';
import { amountOf, estimatedPrice, totalOf, lineBody, percentage, projectReview } from './offers/project-model.js';

const sample = { sourceKey: '9-a', sourceNo: '9', name: 'Навес', quantity: '1,235', unit: 'шт', article: 'А', basePrice: '1 234,56', markupPct: 0 };
test('Два №9 не смешиваются. Артикул и сведения поставщика не подменяют внутренний код', () => {
  const lines = [sample, { ...sample, sourceKey: '9-б', productId: 'b' }].map(lineBody);
  assert.deepEqual(lines.map(l => [l.sourceKey, l.productId, l.markupPct]), [['9-a', null, 0], ['9-б', 'b', 0]]);
  assert.ok(lines.every(l => !('article' in l) && !('sourceNo' in l)));
  assert.equal(lines[0].quantity, 1.235);
  assert.equal(lines[0].basePrice, 1234.56);
});
test('Без цены и неполный итог', () => {
  const blank = lineBody({ ...sample, basePrice: '' });
  assert.equal(blank.basePrice, null);
  assert.equal(amountOf(blank), null);
  assert.equal(totalOf([blank], 10), null);
  assert.equal(totalOf([blank, { basePrice: 15, quantity: 3, markupPct: 10 }], 10), 54.45);
});
test('Две наценки и дробное количество округляются по очереди', () => {
  assert.deepEqual(amountOf({ basePrice: 0.05, markupPct: 10, quantity: 1.5 }, 10), { price: 0.07, sum: 0.11 });
  assert.deepEqual(amountOf({ basePrice: 1.95, markupPct: -50, quantity: 1.5 }, 200), { price: 2.94, sum: 4.41 });
});
test('Невалидные значения не становятся нулём или пропуском', () => {
  for (const x of ['-51', '200.01', 'десять', '', '0,123', '1e2']) assert.throws(() => percentage(x));
  for (const extra of [{ priceUrl: 'javascript:alert(1)' }, { priceUrl: 'https://test:abc@example.test' }, { quantity: 0 }, { quantity: '2,0001' }, { basePrice: 0 }, { basePrice: '1,004' }, { name: '' }]) {
    assert.throws(() => lineBody({ ...sample, ...extra }));
  }
});
test('Прямая ссылка проекта требует прав КП, денег и правки менеджером', () => {
  const role = { user: { role: 'manager', sections: ['offers'] }, canMoney: true, canEdit: true, role: 'manager' };
  const allowed = (changes, params = {}) => canOpen({ ...role, ...changes }, 'offerproject', 'offers', params);
  assert.equal(allowed({}), true);
  assert.equal(allowed({ role: 'admin' }), true);
  assert.equal(allowed({ role: 'director' }), false);
  assert.equal(allowed({ role: 'director', user: { isOwner: true } }), true);
  assert.equal(allowed({ canMoney: false }), false);
  assert.equal(allowed({ canEdit: false }), false);
  assert.equal(allowed({ user: { sections: ['products'] } }), false);
  assert.equal(allowed({}, { new: '1' }), false);
});
test('Повтор после обрыва только при прежней версии и с тем же телом', () => {
  const before = { customer: 'Заказчик', companies: [{ companyId: 'п', markupPct: 0 }], lines: [sample], version: 1 };
  const sent = { ...before, lines: [{ ...sample, markupPct: 12 }] };
  const review = projectReview(before, sent);
  assert.equal(review.matches(before), false);
  assert.equal(review.matches(sent), true);
  assert.equal(review.compare(before).mayRetry, true);
  assert.equal(review.compare({ ...before, version: 2 }).mayRetry, false);
  assert.equal(review.compare({ ...before, issued: {} }).mayRetry, false);
  assert.equal(review.compare({ ...sent, version: 2 }).savedValues, true);
  assert.equal(review.compare({ ...sent, companies: [] }).savedValues, false);
});

test('Оценка только для заполненной цены с меткой в начале замечания', () => {
  const item = lineBody({ ...sample, review: ' АНАЛОГ · проверить' });
  assert.equal(estimatedPrice(item), true);
  assert.equal(estimatedPrice({ ...item, review: 'аналог · ' }), true);
  assert.equal(estimatedPrice({ ...item, basePrice: null }), false);
  assert.equal(estimatedPrice({ ...item, review: 'Найти аналог · сверить' }), false);
  assert.equal(estimatedPrice({ ...item, review: '' }), false);
});
