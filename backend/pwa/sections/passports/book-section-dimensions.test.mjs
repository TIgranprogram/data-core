import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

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

test('редактор связанного черновика сохраняет пару по источнику выбранного рисунка', async () => {
  const target = { photoId: 'original', kind: 'foundation', installationTypeId: 'embedded' };
  const changed = { length: 325.5, width: 329, photoId: 'original' };
  const liveTemplate = { document: { sectionDimensions: pair, sectionDimensionsTarget: target }, defaults: { sectionDimensions: pair } };
  const calls = [];
  const context = vm.createContext({
    measurementValue,
    h: () => ({}),
    numberOf: () => '',
    statusOf: r => r.status,
    session: { sees: () => true },
    assertBookMeasurementWritable: async () => ({ check() {}, signal: undefined }),
    api: async (path, opts) => calls.push({ path, method: opts.method, body: JSON.parse(JSON.stringify(opts.body)) }),
    loadBookTemplate: async (productId) => { calls.push({ read: productId }); return liveTemplate; },
    saveBookTemplate: async (source, update, defaults, opts) => {
      assert.equal(source, liveTemplate);
      assert.equal(defaults, liveTemplate.defaults);
      calls.push({ template: true, update: JSON.parse(JSON.stringify(update)), expected: JSON.parse(JSON.stringify(opts.expected)) });
    },
  });
  vm.runInContext(source.replace(/^export /gm, '') + '\nglobalThis.caption = sectionDimensionCaption;', context);
  const open = picture => context.caption({
    S: { r: { ...row, id: 'draft', productId: 'product', status: 'draft', fromProduct: true, updatedAt: 'previous', sectionDimensionsTarget: target } },
    can: true,
    isCurrent: () => true,
    editable: (_, editor) => editor,
  }, 'foundation', { photoId: 'original', url: '/uploads/a.png', ...picture });
  const own = open({ fromProduct: false });
  assert.equal(own.scope, 'Только в черновике');
  await own.save('["325,5","329"]');
  assert.deepEqual(calls, [{
    path: '/passports/draft', method: 'PATCH',
    body: { sectionDimensions: changed, expectedSectionDimensionsTarget: target, expectedUpdatedAt: 'previous' },
  }]);
  calls.length = 0;
  const inherited = open({ fromProduct: true });
  assert.equal(inherited.scope, 'В изделии');
  await inherited.save('["325,5","329"]');
  assert.deepEqual(calls, [
    { read: 'product' },
    { template: true, update: { sectionDimensions: changed }, expected: { sectionDimensionsTarget: target } },
  ]);
});
