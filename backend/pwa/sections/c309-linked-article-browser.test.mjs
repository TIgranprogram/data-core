import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const assets = new URL('../', import.meta.url);
const pairs = [
  ['М8', '000000000000000000000008', [[1151, 'КЧ28ЧС'], [1148, 'КЧ28СС']]],
  ['М10', '000000000000000000000010', [[1150, 'КЧ38ЧК'], [1149, 'КЧ38СК']]],
];

test('C309: поиск и правка четырёх вариантов связанных заявок по артикулу', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(4000);
  const items = pairs.map(([size, id]) => ({
    id, materialId: id, name: 'Колпачок под болт ' + size, article: size === 'М8' ? 'КЧ28СС' : 'КАНОН-М10',
    unit: 'шт', categoryName: 'Метизы', category: 'Метизы',
    openPurchases: [{status: 'requested', qty: 1000, unit: 'шт'}, {status: 'requested', qty: 1000, unit: 'шт'}],
  }));
  const koosh = { id: '000000000000000000000016', name: 'Пластиковый коуш (16 мм)', article: 'С13-16СС', categoryName: 'Канаты', unit: 'шт' };
  items.push(koosh);
  const linkedRequests = pairs.flatMap(([size, materialId, rows]) => rows.map(([num, article]) => ({
    id: 'request-' + num, num, article: num === 1148 ? '' : article, materialId, title: 'Колпачок под болт ' + size,
    qty: 1000, unit: 'шт', status: 'requested',
  })));
  linkedRequests.push({ id: 'request-1154', num: 1154, materialId: koosh.id, title: 'Пластиковый открытый коуш для каната диаметром 16 мм.', qty: 100, status: 'requested', unit: 'шт' });
  const writes = [];
  await page.route('**/*', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<html lang="ru"><body></body></html>' });
    if (path.startsWith('/app/') && path.endsWith('.js')) {
      return route.fulfill({ contentType: 'application/javascript', body: await readFile(new URL(path.slice(5), assets)) });
    }
    if (req.method() !== 'GET') writes.push([req.method(), path]);
    if (path === '/api/stock/lookup') return route.fulfill({ json: { items } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('http://localhost:4280/app/');
  await page.evaluate(async linkedRequests => {
    const { session } = await import('/app/core/api.js');
    session.user = { role: 'admin' };
    const { requestCart } = await import('/app/sections/request-cart.js');
    const form = await requestCart.form.build({ id: 'cart-test', revision: 1, rows: [], linkedRequests });
    document.body.append(form.el);
    const save = document.createElement('button');
    document.body.append(save);
    form.bindSave((enabled, label, action) => {
      save.textContent = label;
      save.disabled = !enabled;
      save.onclick = action || null;
    });
    window.readVerifiedCart = () => form.read();
  }, linkedRequests);
  await page.getByRole('button', { name: /Добавить позицию/ }).click();
  await page.getByText('Метизы', { exact: true }).click();
  await page.getByRole('button', { name: 'Все позиции категории' }).click();
  const search = page.getByPlaceholder('Название или артикул');
  const source = page.getByRole('link', { name: /№1154/ });
  assert.equal(await source.getAttribute('href'), '#stock?open=' + koosh.id);
  const title = linkedRequests.at(-1).title;
  await search.fill(title);
  await page.getByRole('button', { name: 'Искать во всех категориях' }).click();
  assert.equal(await search.inputValue(), title);
  const found = page.getByRole('row').filter({ hasText: 'С13-16СС' });
  assert.equal(await found.getByRole('textbox').filter({ visible: true }).inputValue(), '100');
  await page.getByRole('button', { name: 'К категории' }).click();
  assert.equal(await search.inputValue(), title);
  await search.fill('КАНОН-М10');
  const canonical = page.getByRole('row').filter({ hasText: 'КАНОН-М10' });
  await canonical.getByRole('button', { name: /В корзину/ }).waitFor();
  assert.equal(await canonical.getByRole('combobox').count(), 0);
  for (const [, , rows] of pairs) {
    for (const [num, article] of rows) {
      await search.fill(article);
      const result = page.getByRole('row').filter({ hasText: article });
      await result.waitFor();
      assert.equal(await result.getByText(/Уже в заявках/).count(), 0);
      const counter = result.getByRole('textbox').filter({ visible: true });
      assert.equal(await counter.inputValue(), '1000', 'Количество для заявки №' + num);
      if (num === 1151) {
        await counter.fill('997');
        await counter.press('Tab');
      }
    }
  }
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  const { values } = await page.evaluate(() => window.readVerifiedCart());
  assert.deepEqual(values, { revision: 1, linkedEdits: [{
    requestId: 'request-1151', expectedQty: 1000, expectedSupplierId: null, qty: 997,
  }] });
  assert.deepEqual(writes, []);
});
