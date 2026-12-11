import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c309-related.test';
const assets = new URL('../', import.meta.url);
const app = origin + '/db/app/';
const api = '/db/api';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const items = (rows = []) => ({ items: rows, total: rows.length, page: 1, limit: 25, counts: {}, facets: {} });
const id = value => String(value).padStart(24, 'a');
const supplierId = id(401), orderId = id(402), reserveId = id(403);
const orderNo = '309-26';
const supplierName = 'Учебный поставщик переходов';
const reserveName = 'Учебная бронь C309';
const line = {
  id: id(404), num: 1309, title: 'Вал для учебного заказа', status: 'ordered', statusLabel: 'В работе',
  qty: 6, orderedQty: 10, receiptOrderedQty: 10, receivedQty: 4, unit: 'шт', requestDate: '2026-12-10', priority: 'normal',
  supplierId, supplierName, salesOrderId: orderId, orderLabel: orderNo, priceHint: 12345,
};
const requestName = `№${line.num} · ${line.title}`;
const requestPath = api + '/supply/requests/' + line.id;
const order = {
  key: orderNo, productionNo: orderNo, stage: 'ready',
  orders: [{ id: orderId, stage: 'ready', orderNo, productionNo: orderNo, customer: 'Учебный заказчик', lines: [], supplyRequests: [line] }],
};
const supplier = { id: supplierId, kind: 'supplier', name: supplierName, requests: 1, sum: line.priceHint, related: [line] };
const reserveLine = { id: id(405), name: 'Забронированная втулка', qty: 3, unit: 'шт', left: 3, issued: 0 };
const reservation = { batchId: reserveId, name: reserveName, lines: [reserveLine] };
const reservationPath = api + '/stock/reservations/group/' + reserveId;
const routes = new Map([
  [api + '/production-orders/' + orderNo, order],
  [api + '/production-orders/' + orderId, order],
  [api + '/salesorders/' + orderId, order.orders[0]],
  [api + '/partners', items([supplier])],
  [api + '/partners/' + supplierId, supplier],
  [api + '/stock/reservations', items([reservation])],
  [reservationPath, { lines: [reserveLine], issues: [], requests: [line] }],
  [api + '/supply/requests', items([line])],
  [requestPath, line],
  [api + '/supply/lookups', { suppliers: [], categories: [], companies: [], requestedBy: [] }],
]);

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, from, sections = ['requests', 'salesorders', 'partners', 'stock']) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const errors = [], writes = [], reads = [];
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, [], 'ошибки исполнения интерфейса');
    assert.deepEqual(writes, [], 'переходы по карточкам должны быть только чтением');
  });
  const user = { id: id(900), role: 'manager', canMoney: false, sections };
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/db/app/')) {
      const file = path.slice('/db/app/'.length) || 'index.html';
      try {
        return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
          body: await readFile(new URL(file, assets)) });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (!path.startsWith(api + '/')) return route.fulfill({ status: 404 });
    if (path === api + '/client-errors') return route.fulfill({ status: 204 });
    if (req.method() !== 'GET') {
      writes.push({ path, method: req.method() });
      return route.fulfill({ status: 405 });
    }
    reads.push(path);
    return route.fulfill({ json: path === api + '/auth/me' ? user : routes.get(path) || items() });
  });
  await page.goto(app + '#' + from);
  return { page, reads };
}

async function followRequest(page, itemLink, reads) {
  assert.equal(await itemLink.getAttribute('href'), '#requests?open=' + line.id);
  await itemLink.click();
  const panel = page.getByRole('dialog').last();
  await panel.getByText(requestName, { exact: true }).waitFor();
  const [section, search] = new URL(page.url()).hash.split('?');
  const params = new URLSearchParams(search);
  assert.ok(section === '#requests' || params.get('of') === 'requests', page.url());
  assert.equal(params.get('open'), line.id);
  assert.ok(reads.includes(requestPath), 'карточка считывает подробности исходной заявки');
  return panel;
}

test('C309: заказ показывает исходное количество и открывает заявку с возвратом в заказ', async t => {
  const from = 'salesorders?open=' + orderNo;
  const { page, reads } = await fixture(t, from);
  await page.locator('summary').filter({ hasText: 'Выполнение заказа' }).click();
  await page.locator('summary').filter({ hasText: 'Заказано под заказ' }).click();
  const linked = page.getByRole('link', { name: `№${line.num} ${line.title}`, exact: true });
  const row = page.locator('.k-row').filter({ has: linked });
  assert.match(await row.innerText(), /10\s*шт\s*·\s*В работе/);
  const panel = await followRequest(page, linked, reads);
  const orderLink = panel.getByRole('link', { name: orderNo, exact: true });
  assert.equal(await orderLink.getAttribute('href'), '#salesorders?open=' + orderId);
  await orderLink.click();
  await page.getByRole('dialog').last().getByText('Заказ № ' + orderNo, { exact: true }).first().waitFor();
});

test('C309: контрагент открывает заявку из сгруппированного списка и браузер возвращает к поставщику', async t => {
  const from = 'partners?type=supplier&open=' + supplierId;
  const { page, reads } = await fixture(t, from);
  const supplierPanel = page.getByRole('dialog').last();
  await supplierPanel.getByText(supplierName, { exact: true }).first().waitFor();
  const linked = supplierPanel.getByRole('link', { name: `№${line.num} ${line.title}`, exact: true });
  await linked.waitFor();
  assert.doesNotMatch(await supplierPanel.innerText(), /12\s*345/, 'сумма скрыта у роли без доступа к деньгам');
  await followRequest(page, linked, reads);
  await page.goBack();
  await page.waitForURL(url => url.hash === '#' + from);
  await supplierPanel.getByRole('link', { name: `№${line.num} ${line.title}`, exact: true }).waitFor();
});

test('C309: складская бронь показывает остатки отдельно и открывает недостающую заявку', async t => {
  const from = 'stock?of=stockop&new=1&op=reserve';
  const { page, reads } = await fixture(t, from);
  const group = page.locator('summary').filter({ hasText: reserveName });
  await group.click();
  const detail = page.locator('.ops-res').filter({ has: group });
  await detail.getByText(reserveLine.name, { exact: true }).waitFor();
  await detail.getByText('3 шт', { exact: true }).waitFor();
  await detail.getByText(/6 шт · в работе/).waitFor();
  assert.ok(reads.includes(reservationPath), 'открытие брони считывает её подробности');
  await followRequest(page, detail.getByRole('link', { name: `№${line.num} ${line.title}`, exact: true }), reads);
  await page.goBack();
  await page.waitForURL(url => url.hash === '#' + from);
  await group.waitFor();
});

for (const canSeeRequests of [true, false]) test('C309: материалы в заказе и права на «Заявки» · ' + canSeeRequests, async t => {
  routes.set(api + '/production-orders', items([{ ...order, stage: 'production', lineCount: 1, counts: { requests: 1 } }]));
  const { page } = await fixture(t, 'salesorders?view=board', canSeeRequests ? ['salesorders', 'requests'] : ['salesorders']);
  const card = page.locator('article').filter({ hasText: orderNo }).first();
  const action = card.getByRole('button', { name: 'Заявки', exact: true });
  await card.waitFor();
  if (!canSeeRequests) {
    assert.equal(await action.count(), 0, 'кнопка не должна вести в недоступный раздел');
    return;
  }
  await action.click();
  await page.waitForURL(url => url.hash === '#requests?q=' + orderNo);
  await page.goBack();
  await action.waitFor();
});
