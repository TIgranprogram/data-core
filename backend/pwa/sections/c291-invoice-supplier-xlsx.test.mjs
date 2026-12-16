import test from 'node:test';
import assert from 'node:assert/strict';
import { cartSpreadsheet, supplierRequestRows } from './request-cart-output.js';

test('C291: Excel для поставщика — 12 строк ПРОММЕТИЗ без цен и статусов', () => {
  const requests = [
    { num: 1133, title: 'Фартук брезентовый', qty: 10, unit: 'шт', status: 'ordered' },
    { num: 1134, title: 'Перчатки трикотажные', qty: 200, unit: 'уп', status: 'ordered' },
    { num: 1135, title: 'Винт M10х50', qty: 500, unit: 'шт', status: 'ordered' },
    { num: 1136, title: 'Винт M10х40', qty: 500, unit: 'шт', status: 'ordered' },
    { num: 1137, title: 'Болт M6х20', qty: 200, unit: 'шт', status: 'ordered' },
    { num: 1138, title: 'Гайка с пластиковой вставкой, M6', qty: 200, unit: 'шт', status: 'ordered' },
    { num: 1139, title: 'Болт M10х20', qty: 500, unit: 'шт', status: 'ordered' },
    { num: 1140, title: 'Шайба M12', qty: 1000, unit: 'шт', status: 'ordered' },
    { num: 1141, title: 'Шайба M14', qty: 1000, unit: 'шт', status: 'ordered' },
    { num: 1142, title: 'Шайба M16', qty: 1000, unit: 'шт', status: 'ordered' },
    { num: 1143, title: 'Шайба увеличенная M6', qty: 500, unit: 'шт', status: 'ordered' },
    { num: 1144, title: 'Шайба увеличенная M14', qty: 500, unit: 'шт', status: 'ordered' },
    { num: 1145, title: 'Отменённая', qty: 1, unit: 'шт', status: 'cancelled' },
    { num: 1146, title: 'Удалённая', qty: 1, unit: 'шт', status: 'ordered', deletedAt: '2026-12-07' },
  ];
  const rows = supplierRequestRows(requests);
  assert.deepEqual(rows[0], ['Наименование', 'Артикул', 'Единица', 'Количество', 'Марка', 'Длина хлыста, м', 'Штуки', 'Метры', 'Поставщик']);
  assert.equal(rows.length, 13);
  assert.deepEqual(rows[2], ['Перчатки трикотажные', '', 'уп', 200, '', '', '', '', 'Без поставщика']);
  assert.deepEqual(rows[6], ['Гайка с пластиковой вставкой, M6', '', 'шт', 200, '', '', 200, '', 'Без поставщика']);
  const flat = JSON.stringify(rows);
  assert.equal(flat.includes('ordered'), false);
  assert.equal(flat.includes('price'), false);
  assert.equal(flat.includes('paid'), false);
  assert.equal(flat.includes('Отменённая'), false);
  assert.equal(flat.includes('Удалённая'), false);
});

test('C308: исходное количество поставщика после двух приёмок, исторически неизвестное пусто', () => {
  const base = { title: 'Болт', unit: 'шт', qty: 6, status: 'received' };
  const rows = supplierRequestRows([{ ...base, orderedQty: 10 }, { ...base, orderedQty: null }]);
  assert.deepEqual(rows.slice(1).map(row => [row[0], row[3], row[6]]), [['Болт', 10, 10], ['Болт', '', '']]);
});

test('C335: актуальное название в корзине и Excel только для того же варианта', () => {
  const item = { id: 'm1', name: 'Новое название', article: '001245', colors: ['Серый'], unit: 'шт' };
  const row = { materialId: item.id, name: 'Снимок', qty: 3, article: '001245', color: 'Серый', unit: 'шт' };
  const cells = (patch, material = item) => cartSpreadsheet([{ ...row, ...patch }], Number, [], [material]).lines[0].cells.slice(0, 2);
  assert.deepEqual(cells({}), [item.name, '001245']);
  assert.deepEqual(cells({ article: '000123' }), [row.name, '000123']);
  for (const patch of [{ unit: 'уп' }, { color: 'Белый' }, { materialId: 'm2' }, { invoiceNo: '71' },
    { invoiceStatus: 'issued' }, { paid: true }, { status: 'received' }, { variantOnly: true }, { cuttingLocked: true }]) {
    assert.deepEqual(cells(patch), [row.name, row.article]);
  }
  assert.deepEqual(cells({}, { ...item, colors: ['Чёрный', 'Серый'] }), [row.name, row.article]);
});
