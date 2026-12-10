import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4310';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const request = { id: 'request-1', title: 'Заявка на стенд', status: 'open', lines: [] };
const product = { id: 'product-501', name: 'Экспозиционный стенд', sku: 'ЭКС-0501' };
const catalog = [...Array.from({ length: 500 }, (_, index) => ({ id: `earlier-${index}`, name: `Адаптер ${index}`, sku: `АД-${index}` })), product];
const user = { id: 'c310-user', role: 'admin', displayName: 'Проверка проектирования', sections: ['design', 'products'] };
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { searchResponse, theme = 'light' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const searches = [], writes = [];
  let record = request;
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice('/app/'.length) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/showcase') {
      const query = url.searchParams.get('search') || '';
      const limit = Number(url.searchParams.get('limit')) || 50;
      const page = Number(url.searchParams.get('page')) || 1;
      searches.push({ query, page, limit });
      const rows = catalog.filter((item) => [item.name, item.sku].some((value) => value.toLowerCase().includes(query.toLowerCase())));
      const result = { json: { items: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit } };
      const response = searchResponse ? await searchResponse(query, result) : result;
      return response ? route.fulfill(response) : route.abort('connectionfailed');
    }
    if (path === '/api/product-requests/count') return route.fulfill({ json: { open: record.status === 'open' ? 1 : 0 } });
    if (path === '/api/product-requests') return route.fulfill({ json: { items: [record], total: 1 } });
    if (path === `/api/product-requests/${request.id}`) return route.fulfill({ json: record });
    if (path.startsWith('/api/') && req.method() !== 'GET') {
      const body = req.postDataJSON();
      writes.push({ method: req.method(), path, body });
      if (path === `/api/product-requests/${request.id}/reject` && req.method() === 'POST') {
        record = { ...record, status: 'rejected', productId: body.productId };
        return route.fulfill({ json: record });
      }
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(`${origin}/app/#design?tab=requests&of=prodreq&open=${request.id}`);
  const card = page.locator('aside[data-k="drawer"]').filter({ hasText: request.title });
  const dialog = page.locator('form[role="dialog"]').filter({ hasText: 'Это дубль существующего' });
  async function open() {
    await card.getByRole('button', { name: 'Ещё действия' }).click();
    await card.getByRole('menuitem', { name: 'Это дубль существующего' }).click();
    await dialog.waitFor();
    return dialog.getByRole('combobox', { name: 'Изделие' });
  }
  return { page, dialog, card, open, searches, writes };
}

async function screenshot(page, name) {
  const dir = process.env.DC_C310_EVIDENCE;
  if (dir) await page.locator('.modal-back').screenshot({ path: join(dir, `${name}.png`) });
}

test('«Это дубль» находит изделие 501 по точному артикулу и отправляет его ID', async (t) => {
  const { page, open, dialog, card, searches, writes } = await fixture(t);
  const input = await open();
  await input.fill(product.sku);
  const result = dialog.getByRole('option', { name: `${product.name} ${product.sku}` });
  await result.waitFor();
  await screenshot(page, 'D05-light-sku');
  await result.click();
  await dialog.getByRole('button', { name: 'Привязать' }).click();
  const link = card.getByRole('link', { name: 'Изделие в «Продукции»' });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), `#products?open=${product.id}`);
  assert.deepEqual(writes, [{ method: 'POST', path: `/api/product-requests/${request.id}/reject`, body: { productId: product.id } }]);
  assert.ok(searches.some(({ query }) => query === product.sku));
  assert.ok(searches.every(({ limit }) => limit <= 60), 'Каталог не загружается большой страницей');
});

test('Поиск по названию даёт выбор, правка сбрасывает ID, отмена не пишет', async (t) => {
  const { page, open, dialog, searches, writes } = await fixture(t, { theme: 'dark' });
  const input = await open();
  const submit = dialog.getByRole('button', { name: 'Привязать' });
  await submit.click();
  await dialog.getByText('Выберите изделие из списка.').waitFor();
  assert.deepEqual(searches, []);
  await input.fill('Экспозиционный');
  await dialog.getByRole('option', { name: `${product.name} ${product.sku}` }).waitFor();
  await screenshot(page, 'D05-dark-name');
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.equal(await input.inputValue(), product.name);
  await input.fill('Чужое название');
  await dialog.getByText('Изделий не найдено. Уточните название или артикул.').waitFor();
  await submit.click();
  await dialog.getByText('Выберите изделие из списка.').waitFor();
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(writes, []);
});

test('Ошибка сети видна, а запоздалый результат не заменяет новый поиск', async (t) => {
  let releaseSlow;
  const slowReady = new Promise((resolve) => { releaseSlow = resolve; });
  const searchResponse = async (query, result) => {
    if (query === 'Адаптер') await slowReady;
    return query === 'обрыв' ? null : result;
  };
  const { page, open, dialog, searches, writes } = await fixture(t, { searchResponse });
  t.after(releaseSlow);
  const input = await open();
  const slowRequested = page.waitForRequest((req) => new URL(req.url()).searchParams.get('search') === 'Адаптер');
  await input.fill('Адаптер');
  await slowRequested;
  await input.fill('обрыв');
  await dialog.getByText('Поиск изделий не загрузился. Измените запрос, чтобы повторить.').waitFor();
  await screenshot(page, 'D05-light-network-error');

  await input.fill('ЭКС');
  await input.fill(product.sku);
  const option = dialog.getByRole('option', { name: `${product.name} ${product.sku}` });
  await option.waitFor();
  const slowFinished = page.waitForEvent('requestfinished', (req) => new URL(req.url()).searchParams.get('search') === 'Адаптер');
  releaseSlow();
  await slowFinished;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await option.isVisible(), true);
  assert.equal(await dialog.getByRole('option', { name: /Адаптер/ }).count(), 0);
  assert.deepEqual([...new Set(searches.map(({ query }) => query))], ['Адаптер', 'обрыв', product.sku]);

  await option.click();
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(writes, []);
});
