import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4392';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const oid = value => String(value).padStart(24, '0');
const invId = oid(601), supplierId = oid(410), basketId = oid(37);
const operationId = '6a365d31-cd1b-4282-a35e-77313b80e700';
const rows = Array.from({ length: 7 }, (_, index) => ({
  id: oid(index + 1), invoiceId: invId, status: 'ordered', supplierId, supplierName: 'Учебный поставщик',
  num: 900 + index, title: 'Позиция ' + (index + 1), qty: index + 1, priceHint: (index + 1) * 100, unit: 'шт',
  invoiceStatus: 'draft', invoiceCanAttach: true,
  basketOrder: { id: basketId, operationId, name: 'Заглушки', requestCount: 7 },
  photo: { url: '/uploads/fixture.svg', thumb: '/uploads/fixture.svg' },
}));
const catalog = { id: oid(500), materialId: oid(500), name: 'Новый крепёж', categoryName: 'Метизы', typeName: 'Гайки', unit: 'шт' };

test('Ссылка из карточки счёта открывает редактирование своих семи строк, защищённые состояния её скрывают', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(6500);
  const user = { id: oid(700), role: 'manager', sections: ['requests'], canMoney: true, requestCartCreate: true };
  const draft = { id: invId, status: 'draft', version: 3, no: '', supplierId, supplierName: rows[0].supplierName, requests: structuredClone(rows), amount: 2800,
    basketContext: { kind: 'order', basketId, operationId } };
  let invoice = structuredClone(draft);
  const writes = [], reads = [], errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(user => {
    if (!localStorage.getItem('dca_user')) localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/uploads/fixture.svg') return route.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="green"/></svg>' });
    if (path === '/api/stock/lookup') return route.fulfill({ json: items([catalog]) });
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c309-test' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/supply/baskets/' + basketId + '/orders/' + operationId) {
      reads.push(path);
      return route.fulfill({ json: { id: basketId, name: 'Заглушки', operationId, requests: invoice.requests } });
    }
    if (path === '/api/supply/baskets/' + basketId) {
      reads.push(path);
      return route.fulfill({ status: 404 });
    }
    const base = '/api/supply/invoices/' + invId;
    if (path === base) return route.fulfill({ json: invoice });
    if (path === base + '/draft-basket' && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      writes.push({ path, body });
      if (body.version !== invoice.version) return route.fulfill({ status: 409, json: { message: 'Счёт изменился' } });
      const qtyById = new Map(body.edits.map(edit => [edit.requestId, edit.qty]));
      invoice.requests = invoice.requests.filter(row => !body.removeIds.includes(row.id))
        .map(row => qtyById.has(row.id) ? { ...row, qty: qtyById.get(row.id) } : row);
      for (const item of body.items) invoice.requests.push({ ...rows[0], id: oid(25), num: 925, title: catalog.name, ...item });
      invoice.version++;
      return route.fulfill({ json: invoice });
    }
    if (!['GET', 'HEAD'].includes(req.method())) writes.push({ unexpected: req.method(), path });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      return route.fulfill({ json: items(invoice.requests.filter(row => !status || status.split(',').includes(row.status))) });
    }
    return route.fulfill({ json: items([]) });
  });
  const href = origin + '/app/#requests?view=board&of=invoicecard&open=' + invId;
  await page.goto(href);
  const panel = page.getByRole('dialog'), link = panel.getByRole('link', { name: 'Открыть в корзине', exact: true });
  await link.waitFor();
  assert.equal(await panel.locator('.drawer-kind').innerText(), 'Счёт');
  await link.click();
  await panel.getByRole('heading', { name: 'Заглушки', exact: true }).waitFor();
  assert.equal(await panel.locator('.drawer-kind').innerText(), 'Корзина');
  assert.deepEqual(reads, ['/api/supply/baskets/' + basketId + '/orders/' + operationId]);
  assert.match(page.url(), /of=requestcart/);
  assert.equal(await link.count(), 0);
  const table = panel.getByRole('table', { name: 'Корзина', exact: true });
  const save = panel.getByRole('button', { name: 'Сохранить корзину', exact: true });
  const qtyOf = title => panel.getByLabel('Количество: №900 · ' + title, { exact: true });
  await save.waitFor();
  await panel.getByRole('button', { name: 'Действия корзины', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Добавить позицию', exact: true }).waitFor();
  assert.equal(await panel.locator('[data-invoice-workspace]').count(), 0);
  assert.equal(await table.locator('tbody tr').count(), 7);
  assert.equal(await table.locator('img').count(), 7);
  assert.ok(await table.locator('img').evaluateAll(async images => {
    await Promise.all(images.map(image => image.decode()));
    return images.every(image => image.naturalWidth > 0);
  }), 'миниатюры действительно загрузились');
  assert.equal(await table.getByRole('checkbox').count(), 7);
  assert.deepEqual(writes, []);
  const evidence = process.env.C309_BASKET_ENTRY_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await page.screenshot({ path: join(evidence, 'ordered-basket-' + theme + '.png'), animations: 'disabled' });
    }
  }
  await qtyOf('Позиция 1').fill('10');
  await table.getByRole('button', { name: 'Увеличить количество: №900 · Позиция 1', exact: true }).click();
  await table.getByRole('button', { name: 'Убрать: №901 · Позиция 2', exact: true }).click();
  await panel.getByRole('button', { name: 'Добавить позицию', exact: true }).click();
  await panel.getByRole('button', { name: /^Метизы/ }).click();
  await panel.getByRole('button', { name: /^Гайки/ }).click();
  await panel.getByRole('button', { name: 'В корзину: ' + catalog.name, exact: true }).click();
  await panel.getByRole('button', { name: 'Готово', exact: true }).click();
  const saved = page.waitForResponse(response => response.url().endsWith('/draft-basket') && response.request().method() === 'PATCH');
  await save.click();
  assert.equal((await saved).status(), 200);
  await save.waitFor({ state: 'hidden' });
  assert.deepEqual(writes, [{ path: '/api/supply/invoices/' + invId + '/draft-basket',
    body: { basketId, operationId, version: 3, edits: [{ requestId: rows[0].id, expectedQty: 1, qty: 11 }],
      removeIds: [rows[1].id], items: [{ materialId: catalog.id, qty: 1 }] } }]);
  await page.reload();
  await qtyOf('Позиция 1').waitFor();
  assert.equal(await qtyOf('Позиция 1').inputValue(), '11');
  assert.equal(await panel.getByLabel('Количество: №902 · Позиция 3', { exact: true }).inputValue(), '3',
    'соседняя строка счёта не изменена');
  assert.equal(await table.locator('tbody tr').count(), 7);
  await table.getByText(catalog.name, { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Действия корзины', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Открыть счёт', exact: true }).click();
  await link.waitFor();
  await panel.getByRole('button', { name: 'Закрыть', exact: true }).click();
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  await ordered.getByRole('button', { name: 'Открыть в редакторе корзины', exact: true }).click();
  await qtyOf('Позиция 1').waitFor();
  assert.equal(await qtyOf('Позиция 1').inputValue(), '11');
  assert.equal(await panel.getByLabel('Количество: №902 · Позиция 3', { exact: true }).inputValue(), '3',
    'повторный вход с доски сохраняет соседнюю строку');
  for (const extra of [{ partial: true }, { status: 'paid', no: 'Оплачен' }, { receiptBoundaryAt: '2026-12-11' }, { no: 'ФД-1' }, { paymentsTotal: 1 }]) {
    invoice = { ...structuredClone(draft), ...extra };
    await page.goto(href);
    await page.reload();
    await panel.getByRole('table', { name: 'Позиции счёта' }).waitFor();
    assert.equal(await link.count(), 0, JSON.stringify(extra));
  }
  invoice = { ...structuredClone(draft), basketContext: { kind: 'invoice' } };
  await page.goto(href);
  await page.reload();
  await panel.getByRole('link', { name: 'Изменить позиции счёта', exact: true }).click();
  await panel.getByRole('heading', { name: 'Позиции счёта', exact: true }).waitFor();
  await page.goto(href);
  invoice = structuredClone(draft);
  Object.assign(user, { role: 'user', canMoney: false });
  await page.evaluate(user => localStorage.setItem('dca_user', JSON.stringify(user)), user);
  await page.reload();
  await panel.getByRole('table', { name: 'Позиции счёта' }).waitFor();
  assert.equal(await link.count(), 0);
  await page.goto(href + '&draftLines=1');
  await panel.getByRole('table', { name: 'Позиции счёта' }).waitFor();
  assert.equal(await link.count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Изменить позицию', exact: true }).count(), 0);
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
});
