import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const assets = new URL('../', import.meta.url);

test('Excel корзины сохраняет исходные названия и артикулы связанных заявок', async t => {
  const materials = [
    { id: 'm8', name: 'Колпачок М8', article: 'КЧ28СС' },
    { id: 'm10', name: 'Колпачок М10', article: 'КЧ38СК' },
    { id: 'scoop', name: 'Ковш', article: '001245' },
  ].map(item => ({ ...item, materialId: item.id, unit: 'шт', category: 'Комплектующие' }));
  const requests = [
    [1154, 'scoop', '№7 · Ковш для каната', '001245'],
    [1149, 'm10', 'Колпачок М10', 'КЧ38СК'],
    [1148, 'm8', 'Колпачок М8', ''],
    [1150, 'm10', 'Колпачок М10', 'КЧ38ЧК'],
  ].map(([num, materialId, title, article]) => ({ id: 'r' + num, num, materialId, title, article,
    qty: num === 1150 ? 1001 : 1000, unit: 'шт' }));
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.addInitScript(() => {
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dca_user', JSON.stringify({ id: 'fixture', role: 'manager', requestCartCreate: true }));
  });
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<html lang="ru"><body></body></html>' });
    if (path.startsWith('/app/') && path.endsWith('.js')) {
      return route.fulfill({ contentType: 'application/javascript', body: await readFile(new URL(path.slice(5), assets)) });
    }
    if (path === '/api/stock/lookup') return route.fulfill({ json: { items: materials } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('http://localhost:4280/app/');
  await page.evaluate(async linkedRequests => {
    const { requestCart } = await import('/app/sections/request-cart.js');
    const form = await requestCart.form.build({ id: 'basket', revision: 1, rows: [], linkedRequests });
    document.body.append(form.el);
  }, requests);
  const started = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать Excel' }).click();
  const download = await started;
  assert.match(download.suggestedFilename(), /\.xlsx$/);
  const bytes = await readFile(await download.path());
  const table = await page.evaluate(async bytes => {
    const { readTableFile } = await import('/app/core/xlsx-read.js');
    return readTableFile(new File([Uint8Array.from(bytes)], 'корзина.xlsx'));
  }, [...bytes]);
  const [header, ...rows] = table.split('\n').map(line => line.split('\t'));
  assert.deepEqual(header.slice(0, 2), ['Наименование', 'Артикул']);
  assert.deepEqual(rows.map(row => row.slice(0, 2)).sort(), [
    ['№7 · Ковш для каната', '001245'], ['Колпачок М10', 'КЧ38СК'],
    ['Колпачок М8', 'КЧ28СС'], ['Колпачок М10', 'КЧ38ЧК'],
  ].sort());
  assert.deepEqual(rows.filter(row => row[0] === 'Колпачок М10').map(row => [row[1], row[3]]).sort(),
    [['КЧ38СК', '1000'], ['КЧ38ЧК', '1001']],
    'одинаковое название и материал не склеивают количество разных артикулов');
});
