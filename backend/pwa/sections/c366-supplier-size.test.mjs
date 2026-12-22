import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = new URL('../', import.meta.url);
const origin = 'https://supplier81.test';
const sizes = ['40×20', '60×30', '80×40', null];
const items = sizes.map((size, i) => {
  const materialId = String(i + 1).padStart(24, '0');
  const name = i === 2 ? 'Соединитель 80×40' : i === 3 ? 'Крепёж' : 'Соединитель';
  return {
    id: 'm:' + materialId, kind: 'material', materialId, name, materialName: name,
    article: '', materialArticle: '', unit: 'шт', stockQty: 7, priceHint: null,
    supplierId: null, supplierName: '', priceHistory: [], photos: [], ...(size ? { materialSize: size } : {}),
  };
});
const cells = locator => locator.evaluateAll(nodes => nodes.map(tr => [...tr.cells].map(td => td.innerText.trim())));

test('C366 · 81/83 · различаем размеры в прайсах, сравнении и после запоздалого ответа', { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const person = { id: 'c366', username: 'fixture', role: 'admin', sections: ['suppliercatalog'], canMoney: true };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_refresh', 'fixture');
  }, person);

  const started = Promise.withResolvers(), release = Promise.withResolvers(), done = Promise.withResolvers();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/api/supply/catalog/items') {
      const search = url.searchParams.get('search');
      if (search === sizes[0]) {
        started.resolve();
        await release.promise;
      }
      const filtered = search ? items.filter(x => x.materialSize === search) : items;
      await route.fulfill({ json: { items: filtered, total: filtered.length, page: 1, limit: 25 } });
      if (search === sizes[0]) done.resolve();
      return;
    }
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: person });
    if (url.pathname === '/api/supply/catalog/counts') {
      return route.fulfill({ json: { suppliers: [], categories: [], noSupplier: items.length } });
    }
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ json: { items: [], counts: {}, metrics: {}, feed: [], week: [] } });
    }
    const asset = url.pathname.slice('/app/'.length) || 'index.html';
    const type = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' }[asset.split('.').pop()];
    if (!url.pathname.startsWith('/app/') || !type) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: type, body: await readFile(new URL(asset, root)) });
  });

  await page.goto(origin + '/app/#suppliercatalog?all=1&supplierId=none&view=table');
  const rows = page.locator('tbody tr');
  await rows.nth(3).waitFor();
  const catalog = await cells(rows);
  for (const i of [0, 1]) {
    assert.equal(catalog[i].join(' ').split(sizes[i]).length - 1, 1, 'Размер показан один раз в строке');
  }
  assert.ok(catalog[2].every(value => value.split(sizes[2]).length <= 2), 'Не повторяем размер в имени');
  assert.ok(catalog[3].includes('Крепёж'), 'Старый ответ без размера');
  const labels = await page.evaluate(async item => {
    const { supplierCatalog: { list } } = await import('/app/sections/supplier-catalog.js');
    const render = list.columns.find(c => c.key === 'material').render;
    const offer = { ...item, id: 'offer', kind: 'offer', name: 'Позиция поставщика' };
    return [list.gallery.card(item).title, render(offer).textContent, render({ ...offer, name: 'Позиция 40×20' }).textContent];
  }, items[0]);
  assert.match(labels[0], /40×20/);
  assert.match(labels[1], /40×20/);
  assert.equal(labels[2], items[0].materialName);

  for (const i of [0, 1]) await rows.nth(i).getByRole('checkbox').first().check();
  await page.getByText('Сравнить…', { exact: true }).first().click();
  const modal = page.getByRole('dialog');
  await modal.waitFor();
  assert.deepEqual((await cells(modal.locator('tbody tr'))).find(row => row[0] === 'Название'),
    ['Название', items[0].name, items[1].name]);
  const sizeRows = async () => (await cells(modal.locator('tbody tr'))).filter(row => row[0] === 'Размер');
  assert.deepEqual(await sizeRows(), [['Размер', sizes[0], sizes[1]]]);
  await modal.getByText('Показать только различия', { exact: true }).click();
  assert.deepEqual(await sizeRows(), [['Размер', sizes[0], sizes[1]]]);
  await modal.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  await modal.waitFor({ state: 'hidden' });

  // Ответ по первому размеру возвращается только после отрисовки второго.
  const field = page.getByPlaceholder('Название, артикул, категория…');
  await field.fill(sizes[0]);
  await started.promise;
  await field.fill(sizes[1]);
  await page.waitForFunction(size => {
    const rows = document.querySelectorAll('tbody tr');
    return rows.length === 1 && rows[0].innerText.includes(size);
  }, sizes[1]);
  release.resolve();
  await done.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await cells(rows), [catalog[1]]);
  await rows.first().locator('td').filter({ hasText: 'Соединитель' }).first().click();
  await page.waitForFunction(() => location.hash.includes('open='));
  const params = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
  assert.equal(params.get('open'), items[1].materialId);
  assert.equal(params.get('of'), 'stock');
  assert.deepEqual(errors, []);
});
