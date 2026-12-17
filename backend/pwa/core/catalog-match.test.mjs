import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogPosition, catalogSearchMatches, catalogSelection } from './catalog-match.js';

const row = (id, name, article, categoryId = 'fasteners') => ({ id, materialId: id, name, article, categoryId });
const brass = row('nut', 'Гайка шестигранная М10, DIN934', '001');
const long = row('nut', 'Гайка удлинённая М10×1,25, DIN 6334', '002');
const inch = row('nut-105', 'Гайка М10,5', '003');
const larger = row('nut-100', 'Гайка М100', '004');
const shortBolt = row('bolt-short', 'Болт М10×30, ГОСТ 7798', 'A-30');
const longBolt = row('bolt-long', 'Болт М10×300', 'A-300');
const other = row('other', 'Контргайка М10', '004', 'other');
const positions = [brass, long, inch, larger, shortBolt, longBolt, other].map(catalogPosition);

test('C318: поиск слов и точного размера с полной строкой и полями', () => {
  for (const q of ['M10 гайка', 'гайка М 10', 'гайки м10', 'гайку М010']) {
    assert.deepEqual(catalogSelection(positions, { q, cat: 'fasteners' }).items, [brass, long]);
  }
  for (const q of ['М10x30', 'М10 х 030', 'м10*30']) {
    assert.deepEqual(catalogSelection(positions, { q }).items, [shortBolt]);
  }
  assert(catalogSearchMatches(['Скрытое наименование', 'A-003', 'ГОСТ 7798'], '7798 а-00'));
  assert(!catalogSearchMatches('Болт М10×300', 'М10×30'));
  assert(!catalogSearchMatches('Гайка М10,5', 'М10'));
});

test('C318: два пути в гайки, метрическая ось и сохранение двух артикулов', () => {
  const category = { cat: 'fasteners' };
  const pathA = catalogSelection(positions, { ...category, sel: { family: 'nut', thread: 'M10' } });
  const pathB = catalogSelection(positions, { ...category, q: 'M10', sel: { family: 'nut' } });
  assert.deepEqual(pathA.items, pathB.items);
  assert.strictEqual(pathA.items[0], brass);
  assert.strictEqual(pathA.items[1], long);
  assert.deepEqual(pathA.catalogFacets.standard.map(item => item.id).sort(), ['DIN 6334', 'DIN 934']);
  assert.deepEqual(pathA.catalogFacets.pitch.map(item => item.id), ['1.25']);
  assert.deepEqual(pathA.catalogFacets.length, []);
  assert.deepEqual(catalogSelection(positions, { ...category, sel: { family: 'nut', thread: 'M10', std: 'DIN 6334' } }).items, [long]);
});

test('C318: смена семейства снимает только несовместимые зависимые оси', () => {
  const { catalogFacets } = catalogSelection(positions, { cat: 'fasteners', q: 'M10',
    sel: { family: 'nut', thread: 'M10', pitch: '1.25', std: 'DIN 6334' } });
  assert.equal(catalogFacets.family.find(item => item.id === 'bolt').count, 2);
  assert.deepEqual(catalogFacets.family.find(item => item.id === 'nut').keep, ['pitch', 'std']);
  assert.equal(catalogFacets.family.find(item => item.id === 'bolt').keep, undefined);
  const bolts = catalogSelection(positions, { cat: 'fasteners', sel: { family: 'bolt', thread: 'M10' } });
  assert.deepEqual(bolts.items, [shortBolt, longBolt]);
  assert.deepEqual(bolts.catalogFacets.length.map(item => item.id), ['30', '300']);
  assert.deepEqual(bolts.catalogFacets.pitch, []);
});

test('C318: число значений не ограничено страницей, варианты считаются до отображения', () => {
  const rows = Array.from({ length: 48 }, (_, index) => row('bolt-' + index, 'Болт М10×' + (index + 20), 'A' + index));
  const result = catalogSelection(rows.map(catalogPosition), { q: 'М10' });
  assert.equal(result.catalogFacets.family.find(group => group.id === 'bolt').count, 48);
  assert.equal(result.catalogFacets.length.length, 48);
  assert.deepEqual(result.catalogFacets.length.map(choice => Number(choice.id)), rows.map((_, index) => index + 20));
});

test('названия сидений из счёта и каталога совпадают без потери цвета и артикула', () => {
  const item = ['Сидение "АРЕНА" (цвет синий)', 'СКЛ-2026-027'];
  for (const word of ['сиденья', 'сидения', 'сидение', 'сиденье', 'сидени', 'сидений', 'сидениями', 'сиденьями']) {
    assert(catalogSearchMatches(item, word + ' арена син'));
    assert(catalogSearchMatches(['Сиденье'], word));
  }
  assert(!catalogSearchMatches(item, 'сиденья белый'));
  assert(!catalogSearchMatches(item, 'сидения СКЛ-2026-635'));
});
