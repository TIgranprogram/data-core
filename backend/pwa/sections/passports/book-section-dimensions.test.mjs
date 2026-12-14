import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./book-section-dimensions.js', import.meta.url), 'utf8').replace(/^import .*;$/gm, '');
const { measurementValue } = await import('data:text/javascript,' + encodeURIComponent(
  readFileSync(new URL('./book-measurements.js', import.meta.url), 'utf8').replace(/^import .*;$/gm, '')));
const { sectionDimensionDisplay, sectionDimensionChange, sameSectionTarget } = await import('data:text/javascript,' + encodeURIComponent(
  'const measurementValue = ' + measurementValue.toString() + ';\n' + source));

const pair = { length: 328, width: 328, photoId: 'original' };
const row = { sectionDimensions: pair, sectionDimensionsTarget: { photoId: 'original', kind: 'foundation' },
  length: 430, width: 430, height: 501 };

test('подпись следует за photoId и kind из серверной проекции, включая наследуемый рисунок', () => {
  assert.deepEqual(sectionDimensionDisplay(row, 'foundation', { photoId: 'original', url: '/uploads/a.png', fromProduct: true }), { photoId: 'original', pair });
  assert.equal(sectionDimensionDisplay(row, 'foundation', { id: 'original', photoId: 'replaced', url: '/uploads/b.png' }), null);
  assert.equal(sectionDimensionDisplay(row, 'foundation', { id: 'original', url: '/uploads/b.png' }), null);
  assert.equal(sectionDimensionDisplay(row, 'mounting', { photoId: 'original', url: '/uploads/a.png' }), null);
  assert.equal(sectionDimensionDisplay(row, 'foundation', { photoId: 'original' }), null);
  assert.equal(sectionDimensionDisplay(row, 'foundation', { photoId: 'original', url: '/uploads/a.png' })?.pair.length, 328);
});

test('устаревшая пара и отсутствие исходника не подменяются габаритами изделия', () => {
  const picture = { photoId: 'replaced', url: '/uploads/b.png' };
  const replaced = { ...row, sectionDimensionsTarget: { photoId: 'replaced', kind: 'mounting' } };
  assert.deepEqual(sectionDimensionDisplay(replaced, 'mounting', picture), { photoId: 'replaced', pair: null });
  assert.equal(sectionDimensionDisplay({ ...replaced, sectionDimensionsTarget: null }, 'mounting', picture), null);
  assert.deepEqual(sectionDimensionDisplay({ ...replaced, sectionDimensions: null }, 'mounting', picture), { photoId: 'replaced', pair: null });
});

test('несимметричная пара сохраняется с исходным ID; обе пустые снимают подпись', () => {
  assert.deepEqual(sectionDimensionChange('["328,5","211"]', 'schema'), { length: 328.5, width: 211, photoId: 'schema' });
  assert.equal(sectionDimensionChange('[""," "]', 'schema'), null);
  for (const raw of ['["","328"]', '["-2","328"]', '["0","328"]']) assert.throws(() => sectionDimensionChange(raw, 'schema'));
});

test('смена установки, рисунка или вида инвалидирует прочитанную цель', () => {
  const target = { photoId: 'original', kind: 'foundation', installationTypeId: 'embedded' };
  assert.equal(sameSectionTarget({ ...target }, target), true);
  assert.equal(sameSectionTarget({ ...target, installationTypeId: 'on-surface' }, target), false);
  assert.equal(sameSectionTarget({ ...target, installationTypeId: null }, target), false);
  assert.equal(sameSectionTarget({ ...target, kind: 'mounting' }, target), false);
  assert.equal(sameSectionTarget({ ...target, photoId: 'next' }, target), false);
});
