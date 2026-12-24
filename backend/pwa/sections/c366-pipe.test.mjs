import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 · выбор длины хлыста сохраняет толщину, остаток и складскую позицию', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://pipes.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (!url.pathname.endsWith('.js')) return route.abort();
    const body = await readFile(new URL('../' + url.pathname.slice(5), import.meta.url));
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('https://pipes.test/app/');
  const groups = items => page.evaluate(async items => {
    const { catalogRows } = await import('./sections/request-cart-catalog.js');
    const { groupPipeVariants } = await import('./sections/request-cart-pipe-variants.js');
    return groupPipeVariants(catalogRows(items), 'name');
  }, items);
  function pipe(id, thickness, length, assortment = 'Ø40', rectangular = false) {
    return {
      materialId: String(id), name: rectangular ? 'Труба прямоугольная' : 'Труба круглая',
      assortment, metal: 'pipe', materialGrade: 'Ст3', unit: 'м', washed: false, quantity: id * length,
      dims: { ...(rectangular ? { width: 40, height: 20 } : { diameter: 40 }), thickness, length: length * 1000 },
    };
  }
  for (const [label, size, rect] of [['сокращённый', 'Ø40', false], ['полный', 'Ø40', false],
    ['пустой', null, false], ['прямоугольный', '40×20', true]]) {
    await t.test(label, async () => {
      const items = [[2, 3], [2, 6], [3, 3], [3, 6]].map(([wall, length], i) =>
        pipe(i + 1, wall, length, label === 'полный' ? size + '×' + wall : size, rect));
      const rows = await groups(items.reverse());
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0][0].name, rows[1][0].name);
      const actual = rows.map(variants => variants.map(r => [r.materialId, r.pipe.lengthM, r.quantity, r.pipe.unwashedM]));
      actual.sort((a, b) => a[0][0].localeCompare(b[0][0]));
      assert.deepEqual(actual, [[['1', 3, 3, 3], ['2', 6, 12, 12]], [['3', 3, 9, 9], ['4', 6, 24, 24]]]);
    });
  }
  await t.test('полный профиль склада объединяется с тем же размером при разном написании', async () => {
    const short = (id, name, wallMm) => ({
      ...pipe(id, null, 6, name),
      sectionProfile: { shape: 'round', diameterMm: 40, wallMm, state: 'complete', label: 'Ø40×' + wallMm },
    });
    const rows = await groups([
      short(1, 'Труба Ф40', 2), short(2, 'Ø40 мм', 3),
      { ...pipe(3, 2, 6, 'Труба Ø40 x 2'), washed: true },
      { ...pipe(4, 3, 6, 'Ø40х3'), washed: true },
    ]);
    assert.equal(rows.length, 2);
    const pairs = rows.flat().map(r => [r.materialId, r.pipe.unwashedM, r.pipe.washedM]);
    assert.deepEqual(pairs, [['1', 6, 18], ['2', 12, 24]]);
  });
  await t.test('неизвестная толщина не входит в остаток известной', async () => {
    const rows = await groups([pipe(1, null, 6), pipe(2, 2, 6)]);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.flat().map(r => r.quantity).sort((a, b) => a - b), [6, 12]);
  });
  await t.test('одна стенка и длина — общий остаток мытых и немытых труб', async () => {
    const rows = await groups([{ ...pipe(1, 2, 6), washed: true }, pipe(2, 2, 6)]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].length, 1);
    const [row] = rows[0];
    assert.deepEqual([row.materialId, row.quantity, row.pipe.washedM, row.pipe.unwashedM], ['2', 18, 6, 12]);
  });
});
