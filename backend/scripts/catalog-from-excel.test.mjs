import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planCatalog } from './catalog-from-excel.js';
import { catalogGroups } from '../pwa/sections/products/catalog-groups.mjs';

const rows = JSON.parse(readFileSync(new URL('./catalog-excel.json', import.meta.url), 'utf8'));
const sections = [...new Set(catalogGroups.map(x => x.type))].map((name, i) => ({ id: 's' + i, name }));
const groups = catalogGroups.map(g => ({ id: g.groupNo, groupNo: g.groupNo, name: g.group, parentId: sections.find(s => s.name === g.type).id }));
const sandbox = rows.find(row => row.sku === '5601');

test('Снимок Excel сохраняет самостоятельные строки групп и принадлежность артикула 5601', () => {
  assert.equal(rows.length, 246);
  assert.equal(new Set(rows.map(r => r.sku)).size, rows.length);
  assert.equal(sections.length, 3);
  assert.equal(groups.length, 25);
  assert.deepEqual(groups.filter(g => !rows.some(r => r.groupNo === g.groupNo)).map(g => g.groupNo), ['13','37','55','57','58','59']);
  assert.equal(sandbox.group, 'Песочницы');
  assert.equal(sandbox.groupNo, '56');
});

test('Одно название и схожие артикулы не переносят изделия. Повторный запуск идемпотентен', () => {
  const product = { id: 'a', sku: '5601', name: 'Песочница', type: 'Иное', group: 'Иное' };
  const unrelated = { ...product, id: 'b', sku: '56_01' };
  const plan = (...products) => planCatalog([sandbox], catalogGroups, sections, groups, products);
  assert.equal(plan(unrelated).moves.length, 0);
  assert.deepEqual(plan(unrelated).missing, ['5601']);
  const moves = plan(product, unrelated).moves;
  assert.equal(moves.length, 1);
  assert.equal(moves[0].id, 'a');
  assert.equal(plan({ ...product, ...moves[0].next }, unrelated).moves.length, 0);
  assert.equal(plan(product, { ...product, id: 'c' }).conflicts.length, 1);
  assert.equal(planCatalog([sandbox], catalogGroups, sections, groups, [], [product], true).creates.length, 0);
});
