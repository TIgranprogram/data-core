import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.C318_DEPS_ROOT || fileURLToPath(new URL('../../../', import.meta.url));
const { chromium } = await import(pathToFileURL(resolve(root, 'tools/design-checks/node_modules/playwright-core/index.mjs')));
const { findBrowser } = await import(pathToFileURL(resolve(root, 'tools/browser-path.mjs')));
const origin = 'http://127.0.0.1:4318';
const assetBase = new URL('../', import.meta.url);
const fasteners = { id: 'metal', name: 'Метизы' };
const other = { id: 'other', name: 'Прочее' };
const make = (id, name, article, categoryId = 'metal') => ({ id, name, article, categoryId, unit: 'шт', quantity: 3 });
const rows = [
  make('n1', 'Гайка шестигранная М10, DIN934', '001'),
  make('n2', 'Гайка удлинённая М10×1,25, DIN 6334', '002'),
  make('n3', 'Гайка М10,5', '003'), make('n4', 'Гайка М100', '004'),
  make('b1', 'Болт М10×30, ГОСТ 7798', 'A-30'), make('b2', 'Болт М10×300', 'A-300'),
  make('p1', 'Труба профильная 20×30×2', 'P-20', 'other'),
];
const doc = '<!doctype html><meta charset="utf-8"><input id="q" aria-label="Найти позицию"><main></main>';
const picked = page => page.evaluate(() => window.chosen);

test('C318: подбор склада, зона, каскад и точные ID', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(2500);
  await page.addInitScript(() => {
    localStorage.setItem('dca_user', JSON.stringify({ id: 'test-c318', role: 'manager' }));
    localStorage.setItem('dc-stock-zone-test-c318', 'isolated-zone');
    localStorage.setItem('dca_access', 'synthetic');
  });
  const calls = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: doc });
    if (url.pathname === '/api/stock/categories') {
      calls.push(url);
      return route.fulfill({ json: { items: [fasteners, other] } });
    }
    if (url.pathname === '/api/stock/items') {
      calls.push(url);
      const page = Number(url.searchParams.get('page'));
      return route.fulfill({ json: { items: page === 1 ? rows.slice(0, 3) : rows.slice(3), total: rows.length } });
    }
    if (extname(url.pathname) === '.js') {
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('.' + url.pathname, assetBase)) });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async () => {
    const { stockPick } = await import('/sections/stock-ops-pick.js');
    window.chosen = [];
    const picker = stockPick({ op: 'out', input: document.querySelector('#q'), add: row => window.chosen.push(row.id) });
    document.querySelector('main').append(picker.el);
  });
  try { await page.locator('[data-step=category] button').filter({ hasText: 'Метизы' }).click(); }
  catch (error) { console.log(calls.map(String), await page.locator('main').innerHTML()); throw error; }
  await page.getByRole('button', { name: /Гайки/ }).click();
  await page.locator('[data-fk="v:thread:M10"]').click();
  const pickRows = page.locator('.k-row');
  assert.equal(await pickRows.count(), 2);
  await pickRows.filter({ hasText: '001' }).press('Enter');
  const search = page.getByRole('textbox', { name: 'Найти позицию' });
  await search.fill('M10');
  await pickRows.filter({ hasText: '002' }).click();
  await search.fill('M10');
  await page.getByRole('button', { name: /Болты и анкеры/ }).click();
  assert.equal(await pickRows.count(), 2);
  await search.fill('М10×30');
  assert.equal(await pickRows.count(), 1);
  await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual(await picked(page), ['n1', 'n2', 'b1']);
  assert.deepEqual(calls.map(url => [url.pathname.split('/').at(-1), url.searchParams.get('zoneId'), url.searchParams.get('page')]),
    [['categories', 'isolated-zone', null], ['items', 'isolated-zone', '1'], ['items', 'isolated-zone', '2']]);
  await page.evaluate(async ({ only, category }) => {
    const { stockPick, rememberPick } = await import('/sections/stock-ops-pick.js');
    const input = document.createElement('input');
    input.setAttribute('aria-label', 'Поиск рабочего');
    document.body.append(input);
    rememberPick('in', { id: 'outside', name: 'Недоступный материал' });
    const picker = stockPick({
      op: 'in', input, add: row => window.chosen.push(row.id),
      workerScope: { categories: async () => [category], items: async () => [only] },
    });
    document.querySelector('main').replaceChildren(picker.el);
  }, { only: rows[1], category: fasteners });
  const workerSearch = page.getByRole('textbox', { name: 'Поиск рабочего' });
  await workerSearch.fill('гайки м10');
  await page.locator('.k-row').filter({ hasText: '002' }).click();
  await workerSearch.fill('Неизвестный материал');
  await page.getByText('Позиции не найдены', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: /Создать|Недоступный материал/ }).count(), 0);
  assert.deepEqual(await picked(page), ['n1', 'n2', 'b1', 'n2']);
  assert.equal(calls.length, 3, 'подбор рабочего не обращается к общей выборке');
});




test('C318: каталог поставщиков передаёт серверные признаки и использует полный счётчик', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(2500);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: doc });
    if (extname(url.pathname) === '.js') {
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('.' + url.pathname, assetBase)) });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + '/app/#suppliercatalog?catId=metal&q=M10&supplierId=supplier&page=4');
  await page.evaluate(async () => {
    const { supplierCatalog } = await import('/sections/supplier-catalog.js');
    const { catalogExportQuery, catalogFilterControls } = await import('/sections/supplier-catalog-filters.js');
    const { current, onChange } = await import('/core/router.js');
    const count = (id, label, count, keep) => ({ id, label, count, keep });
    const data = {
      family: [count('nut', 'Гайки', 53), count('bolt', 'Болты и анкеры', 30)], type: [],
      thread: [count('M10', 'М10', 53), count('M8', 'М8', 3)],
      standard: [count('DIN 934', 'DIN 934', 42), count('DIN 6334', 'DIN 6334', 11)],
    };
    const controls = catalogFilterControls(async () => null);
    document.querySelector('main').append(controls.quick, controls.el);
    function load(params) {
      window.sent = supplierCatalog.list.query(params);
      window.exportQuery = catalogExportQuery(params);
      controls.update(params);
      controls.receive({ items: [{ id: 'one-present-page' }], catalogFacets: data });
    }
    onChange(({ params }) => load(params));
    load(current().params);
  });
  const nuts = page.getByRole('button', { name: 'Гайки, позиций: 53', exact: true });
  await nuts.click();
  const standard = page.locator('[data-fk="v:std:DIN 934"]');
  await standard.click();
  assert.deepEqual(await page.evaluate(() => window.sent), {
    view: 'all', search: 'M10', supplierId: 'supplier', categoryId: 'metal',
    catalogFacets: '1', catalogFamily: 'nut', catalogStandard: 'DIN 934',
  });
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).has('page'), false);
  assert.deepEqual(await page.evaluate(() => window.exportQuery), {
    search: 'M10', supplierId: 'supplier', categoryId: 'metal',
    catalogFacets: '1', catalogFamily: 'nut', catalogStandard: 'DIN 934',
  });
  await page.getByRole('button', { name: 'Болты и анкеры, позиций: 30', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.catalogFamily), 'bolt');
  assert.equal(await page.evaluate(() => 'catalogStandard' in window.sent), false);
});
