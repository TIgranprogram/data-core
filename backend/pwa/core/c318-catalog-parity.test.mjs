import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { catalogPosition, catalogSearchMatches, catalogSelection } from './catalog-match.js';
import { chooseCatalogFamily, TYPE_FAMILIES } from './facets.js';

const backend = new URL('../../', import.meta.url);
const require = createRequire(backend);
require('ts-node').register({
  project: fileURLToPath(new URL('tsconfig.json', backend)),
  transpileOnly: true,
});
const {
  stockCatalogFacets,
  selectStockCatalog,
  STOCK_FAMILY_RULES,
  stockSearchMatcher,
  stockSearchTokens,
} = require(fileURLToPath(new URL('src/common/catalog/catalog-selection.ts', backend)));

const rows = [
  { id: 'nut-934', name: 'Гайка шестигранная М10 DIN 934', article: '000101', materialId: 'common', family: 'nut' },
  { id: 'nut-6334', name: 'Гайка удлинённая М10 DIN 6334', article: '000102', materialId: 'common', family: 'nut' },
  { id: 'nut-large', name: 'Гайка М100 ГОСТ 5915-70', article: 'N100', family: 'nut' },
  { id: 'nut-fractional', name: 'Гайка М10,5', article: 'N105', family: 'nut' },
  { id: 'bolt-short', name: 'Болт М10×30 DIN 933', article: 'B030', family: 'bolt' },
  { id: 'bolt-long', name: 'Болт М10х300 DIN 933', article: 'B300', family: 'bolt' },
  { id: 'eye-bolt', name: 'Рым-болт М10', article: 'RB10', family: 'rig' },
  { id: 'eye-nut', name: 'Рым-гайка М10', article: 'RN10', family: 'rig' },
  { id: 'ring-screw', name: 'Винт-кольцо М10', article: 'VR10', family: 'rig' },
  { id: 'nut-pitch', name: 'Гайка М10×1,25 DIN 439', article: '000103', family: 'nut' },
  { id: 'bolt-chain', name: 'Болт М10 × 30 × 2 × 4', article: 'B234', family: 'bolt' },
  { id: 'profile-chain', name: 'Профиль 80 x 20 x 2 x 4', article: 'P804', family: 'sheet' },
];

test('C318: браузер и сервер одинаково группируют метизы и отличают такелаж от обычного крепежа', () => {
  const rules = list => list.map(({ id, label, re }) => [id, label, re.source, re.flags]);
  assert.deepEqual(rules(STOCK_FAMILY_RULES), rules(TYPE_FAMILIES));
  for (const row of rows) {
    const position = catalogPosition(row);
    assert.equal(position.row, row);
    const frontend = position.facets.family;
    const frontendId = typeof frontend === 'string' ? frontend : frontend?.id;
    const backendId = stockCatalogFacets(row).family?.id;
    assert.equal(frontendId, row.family, row.id + ' — браузер');
    assert.equal(backendId, row.family, row.id + ' — сервер');
  }
});

test('C318: общий набор проверяет слова, границы резьбы, размер и исходный артикул', () => {
  const examples = [
    ['гайка м10', ['nut-934', 'nut-6334', 'eye-nut', 'nut-pitch']],
    ['М10 гайка', ['nut-934', 'nut-6334', 'eye-nut', 'nut-pitch']],
    ['гайки m 10', ['nut-934', 'nut-6334', 'eye-nut', 'nut-pitch']],
    ['м10*30', ['bolt-short', 'bolt-chain']],
    ['М10х300', ['bolt-long']],
    ['М10×30×2×4', ['bolt-chain']],
    ['80х20х2х4', ['profile-chain']],
    ['DIN 6334', ['nut-6334']],
    ['ГОСТ 5915', ['nut-large']],
    ['000102', ['nut-6334']],
  ];
  for (const [query, expected] of examples) {
    const server = stockSearchMatcher(stockSearchTokens(query));
    const browserIds = rows.filter(row => catalogSearchMatches([row.name, row.article], query)).map(row => row.id);
    const serverIds = rows.filter(row => server([row.name, row.article])).map(row => row.id);
    assert.deepEqual(browserIds, expected, query + ' — браузер');
    assert.deepEqual(serverIds, expected, query + ' — сервер');
  }
});

test('C318: выбранные семьи и стандарты дают те же строки и числа в обоих контурах', () => {
  const selected = rows.filter(row => stockSearchMatcher(stockSearchTokens('М10'))([row.name, row.article]));
  const browser = catalogSelection(rows.map(catalogPosition), { q: 'М10', sel: { family: 'nut', std: 'DIN 6334' } });
  const server = selectStockCatalog(selected, { family: 'nut', standard: 'DIN 6334' }, true);
  assert.deepEqual(browser.items.map(row => row.id), ['nut-6334']);
  assert.deepEqual(server.rows.map(row => row.id), ['nut-6334']);
  const comparable = data => Object.fromEntries(Object.entries(data).map(([axis, values]) => [
    axis, values.map(({ id, count }) => [id, count]).sort(([a], [b]) => a.localeCompare(b)),
  ]));
  assert.deepEqual(comparable(browser.catalogFacets), comparable(server.catalogFacets));
});

test('C318: другой тип учитывает выбранный стандарт, а смена семейства доступна', () => {
  const positions = rows.map(catalogPosition);
  const query = { q: 'М10', sel: { family: 'nut', thread: 'M10', std: 'DIN 6334' } };
  const selected = rows.filter(row => stockSearchMatcher(stockSearchTokens(query.q))([row.name, row.article]));
  const selection = { family: 'nut', thread: 'M10', standard: 'DIN 6334' };
  const client = catalogSelection(positions, query).catalogFacets;
  const server = selectStockCatalog(selected, selection, true).catalogFacets;
  const entries = types => types.map(({ id, count }) => [id, count]);
  assert.deepEqual({ client: entries(client.type), server: entries(server.type) }, {
    client: [['гайка удлиненная', 1]], server: [['гайка удлиненная', 1]],
  });
  for (const { id, count } of client.type) {
    assert.equal(catalogSelection(positions, { ...query, sel: { ...query.sel, type: id } }).items.length, count);
    assert.equal(selectStockCatalog(selected, { ...selection, type: id }, false).rows.length, count);
  }
  assert.ok(client.family.some(({ id, count }) => id === 'bolt' && count > 0));
  assert.ok(server.family.some(({ id, count }) => id === 'bolt' && count > 0));
});

test('C318: дробные размеры сортируются численно в обоих контурах', () => {
  const fixtures = [
    { id: 'five', name: 'Болт М10×4,5' },
    { id: 'quarter', name: 'Болт М10×4,25' },
  ];
  const select = { family: 'bolt' };
  const client = catalogSelection(fixtures.map(catalogPosition), { sel: select }).catalogFacets;
  const server = selectStockCatalog(fixtures, select, true).catalogFacets;
  assert.deepEqual(client.length.map(({ id }) => id), ['4.25', '4.5']);
  assert.deepEqual(server.length.map(({ id }) => id), ['4.25', '4.5']);
});

test('C318: похожие буквы типа и стандарта объединяют счётчик, сохраняя исходные строки', () => {
  const fixtures = [
    { id: 'one', name: 'Гайка М10', article: 'X-001', typeName: 'Гайка низкая A', standardRef: 'DIN 934A' },
    { id: 'two', name: 'Гайка М10', article: 'Х-001', typeName: 'Гайка низкая А', standardRef: 'DIN 934А' },
    { id: 'other', name: 'Гайка М10', article: 'X-002', typeName: 'Гайка низкая Б', standardRef: 'DIN 934Б' },
  ];
  const positions = fixtures.map(catalogPosition);
  const toCounts = values => values.map(({ count }) => count).sort();
  const browser = catalogSelection(positions, { sel: { family: 'nut' } }).catalogFacets;
  const server = selectStockCatalog(fixtures, { family: 'nut' }, true).catalogFacets;
  for (const choices of [browser, server]) {
    assert.deepEqual(toCounts(choices.type), [1, 2]);
    assert.deepEqual(toCounts(choices.standard), [1, 2]);
  }
  for (const suffix of ['A', 'А']) {
    const type = 'гайка низкая ' + suffix.toLowerCase();
    const standard = 'DIN 934' + suffix;
    const expected = fixtures.slice(0, 2);
    assert.deepEqual(catalogSelection(positions, { sel: { type, std: standard } }).items, expected);
    assert.deepEqual(selectStockCatalog(fixtures, { type, standard }, false).rows, expected);
  }
});

test('C318: число другой семьи совпадает с переходом и сохранением совместимой длины', () => {
  const fixtures = [
    { id: 'bolt30', name: 'Болт М10×30' },
    { id: 'screw30', name: 'Винт М10×30' },
    { id: 'screw40', name: 'Винт М10×40' },
    { id: 'nut934', name: 'Гайка М10 DIN 934' },
    { id: 'nut985', name: 'Гайка М10 DIN 985' },
  ];
  const positions = fixtures.map(catalogPosition);
  const sel = { family: 'bolt', thread: 'M10', length: '30' };
  const client = catalogSelection(positions, { sel }).catalogFacets.family;
  const server = selectStockCatalog(fixtures, sel, true).catalogFacets.family;
  const counts = groups => Object.fromEntries(groups.map(({ id, count }) => [id, count]));
  assert.deepEqual({ client: counts(client), server: counts(server) }, {
    client: { bolt: 1, vint: 1, nut: 2 }, server: { bolt: 1, vint: 1, nut: 2 },
  });
  for (const { id, count, keep } of client.filter(group => group.id !== 'bolt')) {
    const next = chooseCatalogFamily(sel, id, keep);
    assert.equal(next.thread, 'M10');
    assert.equal(next.length, id === 'vint' ? '30' : undefined);
    assert.equal(catalogSelection(positions, { sel: next }).items.length, count);
    assert.equal(selectStockCatalog(fixtures, next, false).rows.length, count);
  }
  assert.equal(chooseCatalogFamily(sel, 'bolt').family, undefined);
});
