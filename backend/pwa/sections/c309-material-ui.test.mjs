import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4309';
const materialId = '000000000000000000000042';
const legacyUrl = 'javascript:' + 'x'.repeat(280);
const newUrl = 'https://requests.example/item?q=' + 'x'.repeat(280);
const offerUrl = 'https://two.example/part?ref=' + 'z'.repeat(280);

test('C309: отдельные источники ссылок, права и восстановление категории после снятия выбора', async (t) => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const calls = [];
  await page.route(origin + '/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="/app/ui/tokens.css"><link rel="stylesheet" href="/app/ui/base.css"><link rel="stylesheet" href="/app/ui/kit/kit.css"><main style="width:522px"></main>' });
    if (pathname.startsWith('/app/')) {
      const file = new URL('../' + pathname.slice(5), import.meta.url);
      return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: await readFile(file) });
    }
    calls.push(pathname);
    if (pathname.endsWith('/product-links/' + materialId)) {
      return route.fulfill({ json: { items: [
        { requestId: 'old', num: 25, productUrl: legacyUrl, supplierId: 'supplier1', supplierName: 'Первый' },
        { requestId: 'new', num: 26, productUrl: newUrl },
      ], page: 1, total: 2 } });
    }
    if (pathname === '/api/supply/requests') {
      assert.equal(searchParams.get('materialId'), materialId);
      assert.equal(route.request().method(), 'GET');
      const item = (id, invoiceId, qty, invoiceDate, extra) => ({
        id, invoiceId, qty, invoiceDate, materialId, unit: 'шт', invoiceNo: invoiceId,
        status: 'received', invoiceStatus: 'paid', supplierName: 'Учебный поставщик', ...extra,
      });
      const items = [
        item('1', 'М-03', 50, '2026-03-02'), item('2', 'С-09', 540, '2026-09-14', { invoiceStatus: 'draft' }),
        item('3', 'Н-11', 80, '2026-11-30'), item('4', 'Н-11', 4, '2026-11-30'),
        item('5', 'Архив', 30, null, { status: 'cancelled' }), item('6', 'Другой цвет', 84, null, { materialId: 'other' }),
      ];
      return route.fulfill({ json: { items, page: 1, total: items.length, limit: 100 } });
    }
    if (pathname === '/api/supply/catalog/items') {
      assert.equal(searchParams.get('materialId'), materialId);
      return route.fulfill({ json: { items: [
        { id: 'offer1', supplierName: 'Первый', article: 'A01', productUrl: 'https://one.example/part' },
        { id: 'offer2', supplierName: 'Второй', article: 'B02', productUrl: offerUrl },
      ], page: 1, total: 2 } });
    }
    if (pathname === '/api/stock/items/' + materialId) return route.fulfill({ json: { id: materialId, categoryName: 'Текущая категория' } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async (id) => {
    const { session } = await import('/app/core/api.js');
    const { materialInvoices, materialOfferSection, materialRequestLinks } = await import('/app/sections/material-card-sources.js');
    const { buildForm } = await import('/app/ui/kit/form.js');
    const { wireCategory } = await import('/app/sections/request-fill.js');
    session.user = { role: 'manager', sections: ['stock', 'requests', 'suppliercatalog'] };
    session.access = 'synthetic';
    document.querySelector('main').append(materialInvoices({ id }), materialOfferSection({ id }), materialRequestLinks({ id }));
    const form = buildForm([
      { key: 'materialId', type: 'hidden' },
      { key: 'categoryName', label: 'Категория товара', mount: wireCategory },
    ], { categoryName: 'Ручная категория' });
    document.querySelector('main').append(form.el);
  }, materialId);
  assert.deepEqual(calls, [], 'Блоки правой панели загружаются по раскрытию');
  await page.getByText('Счета по позиции', { exact: true }).click();
  const invoices = page.getByRole('link', { name: /^Счёт №/ });
  await invoices.first().waitFor();
  assert.deepEqual(await invoices.allTextContents(), ['Счёт № Н-11', 'Счёт № С-09', 'Счёт № М-03']);
  assert.equal(await invoices.nth(1).getAttribute('href'), '#requests?tab=invoices&of=invoicecard&open=' + encodeURIComponent('С-09'));
  await page.getByText('80 шт + 4 шт', { exact: true }).waitFor();
  await page.getByText(/14.09.2026.*Черновик/).first().waitFor();
  await page.getByText('Предложения поставщиков', { exact: true }).click();
  await page.getByRole('link', { name: 'https://one.example/part' }).waitFor();
  await page.getByRole('link', { name: offerUrl }).waitFor();
  await page.getByRole('button', { name: 'Добавить предложение' }).waitFor();
  await page.getByText('Ссылки из заявок', { exact: true }).click();
  await page.getByRole('link', { name: 'Заявка №25' }).waitFor();
  assert.equal(await page.getByRole('link', { name: legacyUrl }).count(), 0);
  await page.getByText(legacyUrl, { exact: true }).waitFor();
  await page.getByText('Без поставщика', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: newUrl }).getAttribute('href'), newUrl);

  assert.equal(await page.getByRole('link', { name: offerUrl }).getAttribute('href'), offerUrl);
  const widths = await page.evaluate(() => ['light', 'dark'].flatMap((theme) => {
    document.documentElement.dataset.theme = theme;
    return Array.from(document.querySelectorAll('main > details')).map((group) => group.scrollWidth <= group.clientWidth + 1);
  }));
  assert.deepEqual(widths, [true, true, true, true, true, true], 'Все группы помещаются в 522 px в обеих темах');

  const category = page.getByLabel('Категория товара');
  await page.locator('input[type=hidden]').evaluate((input, id) => {
    input.value = id;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, materialId);
  await page.waitForFunction(() => document.querySelector('input[name=categoryName]').value === 'Текущая категория');
  assert.equal(await category.isDisabled(), true);
  await page.locator('input[type=hidden]').evaluate((input) => {
    input.value = '';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(await category.inputValue(), 'Ручная категория');
  assert.equal(await category.isEnabled(), true);

  const before = calls.length;
  const denied = await page.evaluate(async (id) => {
    const { session } = await import('/app/core/api.js');
    const { materialRequestLinks, materialInvoices } = await import('/app/sections/material-card-sources.js');
    session.user = { role: 'user', sections: ['suppliercatalog'] };
    document.querySelector('main').replaceChildren(materialRequestLinks({ id }));
    return materialInvoices({ id }) === null;
  }, materialId);
  assert.ok(denied);
  await page.getByText('Ссылки из заявок', { exact: true }).click();
  await page.getByText('Доступ к источнику ограничен', { exact: true }).waitFor();
  assert.equal(calls.length, before);
});
