import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('./book-measurements.js', import.meta.url), 'utf8').replace(/^import .*;$/gm, '');
const { bookMeasurementKeys, bookOrderContext, measurementValue, productMeasurementPatch } = await import('data:text/javascript,' + encodeURIComponent(source));

test('общие переходы открывают те же четыре поля, не задевая прочие строки', () => {
  assert.deepEqual(bookMeasurementKeys('dimensions'), ['length', 'width', 'height']);
  assert.deepEqual(bookMeasurementKeys('weightKg'), ['weight']);
  assert.deepEqual(bookMeasurementKeys('seatWidth'), ['seatWidth']);
});

test('число разбирается с запятой, пустое начальное поле можно заполнить', () => {
  assert.equal(measurementValue(' 73,80 '), 73.8);
  assert.equal(measurementValue('430'), 430);
  for (const raw of ['', ' ', '-3', '0', 'NaN', 'Infinity', '0x10', '1e8', '3,4,5']) {
    assert.throws(() => measurementValue(raw));
  }
});

test('запрос условный, в отправляемом блоке ровно одно изменение, масса отдельно', () => {
  const product = { dimensions: { length: 430, width: 430, height: 501, unit: 'мм' }, weightKg: 73.8 };
  assert.deepEqual(productMeasurementPatch('length', product, 431, 430), {
    dimensions: { length: 431, width: 430, height: 501, unit: 'мм' },
    expectedMeasurements: { dimensions: product.dimensions },
  });
  assert.deepEqual(productMeasurementPatch('weight', product, 74.2, 73.8), {
    weightKg: 74.2, expectedMeasurements: { weightKg: 73.8 },
  });
  assert.deepEqual(productMeasurementPatch('width', { dimensions: null }, 200, null), {
    dimensions: { length: null, width: 200, height: null, unit: 'мм' },
    expectedMeasurements: { dimensions: null },
  });
  assert.throws(() => productMeasurementPatch('length', product, 431, 429), /изменилось/);
  assert.throws(() => productMeasurementPatch('length', { dimensions: { length: 430, unit: 'см' } }, 431, 430), /единица/);
});

test('состояние позиции проверяется и из контекста заказа, и по ссылкам экземпляра', () => {
  assert.deepEqual(bookOrderContext({ salesOrderId: 'o', incomeId: 'i' }), { orderId: 'o', incomeId: 'i' });
  assert.deepEqual(bookOrderContext({}, { salesOrderId: 'o', incomeId: 'i' }), { orderId: 'o', incomeId: 'i' });
});
