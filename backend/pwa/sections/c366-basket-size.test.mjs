import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 · размеры в сохранённой корзине привязаны к ID, а не порядку', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [], calls = [];
  const name = 'Соединитель';
  const items = ['40×20', '60×30', '80×40', null, '90×50'].map((assortment, i) => ({
    materialId: String(i + 1).padStart(24, '0'), name: i === 2 ? name + ' 80×40' : name, unit: 'шт', assortment,
  }));
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://basket.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (url.pathname === '/api/stock/items') {
      calls.push(url.searchParams.get('ids'));
      if (calls.length === 2) await delayed;
      return route.fulfill({ json: { items: [...items].reverse() } });
    }
    if (!url.pathname.startsWith('/app/') || !url.pathname.endsWith('.js')) return route.abort();
    const body = await readFile(new URL('../' + url.pathname.slice(5), import.meta.url));
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('https://basket.test/app/');
  await page.evaluate(async items => {
    const { session } = await import('./core/api.js');
    const { basketLines } = await import('./sections/request-baskets.js');
    const { cartReview } = await import('./sections/request-cart-layout.js');
    const rows = items.map(({ name, materialId, unit }, i) => ({ name, materialId, unit, qty: i + 1 }));
    rows[4].article = 'Отличается';
    session.user = { role: 'manager', sections: ['requests', 'stock'] };
    window.renderBasket = stock => {
      session.user = { role: 'manager', sections: stock ? ['requests', 'stock'] : ['requests'] };
      document.body.replaceChildren(basketLines({ id: 'one', rows }, Infinity, null, Number));
    };
    document.body.replaceChildren(cartReview(rows, { numberOf: Number, catalogItems: [...items].reverse() }));
  }, items);
  const sizes = () => page.locator('body').innerText().then(s => s.match(/\d+×\d+/g));
  assert.deepEqual(await sizes(), ['40×20', '60×30', '80×40']);
  await page.evaluate(() => window.renderBasket(true));
  await page.getByText('Соединитель · 60×30', { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await sizes(), ['40×20', '60×30', '80×40']);
  const response = page.waitForResponse('**/stock/items?*', { timeout: 5000 });
  await page.evaluate(() => { window.renderBasket(true); window.renderBasket(false); });
  release();
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await sizes(), ['80×40']);
  const ids = [items[0], items[1], items[3], items[4]].map(x => x.materialId).join(',');
  assert.deepEqual(calls, [ids, ids]);
  assert.deepEqual(errors, []);
});
