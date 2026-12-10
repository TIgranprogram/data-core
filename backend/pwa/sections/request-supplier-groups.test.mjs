import assert from 'node:assert/strict';
import { test } from 'node:test';
import { supplierGroup, groupBySupplier } from './request-supplier-groups.js';

test('корзина: позиции одного поставщика вместе, неизвестный отдельно, одноимённые организации не склеиваются', () => {
  const rows = [
    { supplierId: 'org-1', supplierName: 'Металл', id: 'a' },
    { supplierName: '   ', id: 'b' },
    { supplierId: 'org-2', supplierName: 'Металл', id: 'c' },
    { supplierId: 'org-1', supplierName: 'Металл', id: 'd' },
  ];
  const groups = groupBySupplier(rows);
  assert.deepEqual(groups.map(g => [g.label, g.rows.map(r => r.id)]), [
    ['Металл', ['a', 'd']], ['Металл', ['c']], ['Без поставщика', ['b']],
  ]);
  assert.equal(new Set(groups.map(g => g.key)).size, 3);
});

test('доска: группа поставщика имеет отдельный ключ от карточки счёта', () => {
  const g = supplierGroup({ supplierId: 'same-id', supplierName: 'Металл' });
  assert.notEqual(g.key, 'same-id');
  assert.equal(g.label, 'Металл');
  assert.equal(g.alwaysGroup, true);
  const unassigned = supplierGroup({});
  assert.equal(unassigned.label, 'Без поставщика');
  assert.equal(unassigned.alwaysGroup, true);
  assert.equal(unassigned.sortLast, true);
});
