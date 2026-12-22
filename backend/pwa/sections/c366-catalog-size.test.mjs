import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = new URL('../', import.meta.url);
const items = ['40×20', '60×30', null, '80×40'].map((assortment, i) => ({
  id: String(i + 10).padStart(24, '0'), materialId: String(i + 1).padStart(24, '0'),
  name: i === 3 ? 'Соединитель 80×40' : 'Соединитель', unit: 'шт', quantity: 7,
  categoryName: 'Фурнитура', typeName: 'Соединитель', article: null, assortment,
}));

test('C366 · размеры одноимённых позиций при подборе и в корзине', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin !== 'https://catalog.test' || route.request().method() !== 'GET') return route.abort();
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
    if (path.endsWith('/stock/lookup')) return route.fulfill({ json: { items } });
    if (!path.startsWith('/app/') || !path.endsWith('.js')) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(path.slice(5), root)) });
  });
  await page.goto('https://catalog.test/app/');
  const matches = await page.evaluate(async items => {
    const { standaloneRequestCart } = await import('./sections/request-cart.js');
    const { session } = await import('./core/api.js');
    const { catalogRows } = await import('./sections/request-cart-catalog.js');
    const { catalogSearch } = await import('./sections/request-catalog-search.js');
    session.user = { id: 'synthetic', role: 'admin', canMoney: true };
    const form = await standaloneRequestCart.form.build({}, {});
    document.querySelector('main').append(form.el);
    form.bindSave((ok, label, run) => { window.toCart = run; });
    const rows = catalogRows(items);
    const search = catalogSearch(rows, []);
    return rows.filter(r => search.matches(r, '60×30')).map(x => x.materialId);
  }, items);
  assert.deepEqual(matches, [items[1].materialId]);
  await page.getByText('Фурнитура', { exact: true }).first().click();
  await page.getByText('Соединитель', { exact: true }).first().click();
  const trigger = page.locator('[data-catalog-disclosure]');
  assert.equal(await trigger.count(), items.length);
  const names = () => page.locator('main tbody tr td:first-child').allInnerTexts();
  const catalog = await names();
  for (let i = 0; i < items.length; i++) {
    const row = trigger.nth(i).locator('xpath=ancestor::tr');
    await row.locator('input').first().fill(String(i + 2));
    await row.getByText('В корзину', { exact: true }).first().click();
  }
  const draft = await page.evaluate(() => Object.values(localStorage).map(v => {
    try { return JSON.parse(v).rows; } catch { return null; }
  }).find(Boolean));
  assert.deepEqual(draft.map(x => [x.materialId, Number(x.qty)]), items.map((it, i) => [it.materialId, i + 2]));
  await page.evaluate(() => window.toCart());
  const cart = await names();
  assert.deepEqual(errors, []);
  for (const [label, rows] of [['Подбор', catalog], ['Корзина', cart]]) await t.test(label, () => {
    const positions = rows.filter(r => r.includes('Соединитель')).map(r => r.trim());
    assert.equal(positions.length, 4);
    assert.match(positions[0], /40×20/);
    assert.match(positions[1], /60×30/);
    assert.equal(positions[2], 'Соединитель');
    assert.equal(positions[3], 'Соединитель 80×40');
  });
});
