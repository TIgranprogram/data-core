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
}));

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
    if (path === base + '/lines/' + rows[0].id && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      writes.push({ path, draftVersion: url.searchParams.get('draftVersion'), body });
      if (body.version !== invoice.version) return route.fulfill({ status: 409, json: { message: 'Счёт изменился' } });
      invoice.requests[0] = { ...invoice.requests[0], qty: body.qty, lineAmount: body.lineAmount };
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
  assert.match(page.url(), /draftLines=1/);
  assert.equal(await link.count(), 0);
  const table = panel.getByRole('table', { name: 'Позиции счёта' });
  for (const row of rows) await table.getByText(row.title, { exact: false }).waitFor();
  assert.equal(await table.locator('tbody tr').count(), 7);
  assert.deepEqual(writes, []);
  const evidence = process.env.C309_BASKET_ENTRY_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await page.screenshot({ path: join(evidence, 'invoice-basket-entry-' + theme + '.png'), animations: 'disabled' });
    }
  }
  const first = table.getByRole('row').filter({ hasText: 'Позиция 1' });
  await first.click();
  await panel.getByRole('button', { name: 'Изменить позицию', exact: true }).click();
  const quantity = panel.locator('[name=qty]');
  assert.equal(await quantity.isEditable(), true);
  if (evidence) await page.screenshot({ path: join(evidence, 'invoice-basket-edit-dark.png'), animations: 'disabled' });
  await quantity.fill('11');
  await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await first.getByText('11 шт', { exact: true }).waitFor();
  assert.deepEqual(writes, [{ path: '/api/supply/invoices/' + invId + '/lines/' + rows[0].id, draftVersion: '3',
    body: { qty: 11, lineAmount: 100, version: 3 } }]);
  await page.reload();
  await first.getByText('11 шт', { exact: true }).waitFor();
  assert.equal(await table.locator('tbody tr').count(), 7);
  for (const extra of [{ partial: true }, { status: 'paid', no: 'Оплачен' }, { receiptBoundaryAt: '2026-12-11' }, { no: 'ФД-1' }, { paymentsTotal: 1 }]) {
    invoice = { ...structuredClone(draft), ...extra };
    await page.goto(href);
    await page.reload();
    await table.waitFor();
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
  await table.waitFor();
  assert.equal(await link.count(), 0);
  await page.goto(href + '&draftLines=1');
  await table.waitFor();
  await first.click();
  assert.equal(await link.count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Изменить позицию', exact: true }).count(), 0);
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
});
