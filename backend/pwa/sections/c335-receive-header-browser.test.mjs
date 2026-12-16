import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4368', app = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const oid = value => String(value).padStart(24, '0');
const invoices = { plain: oid(301), basket: oid(302), neighbor: oid(303), partial: oid(304), received: oid(305), pending: oid(306) };
const basket = { id: 'basket-BE7D1E', operationId: '5f77e234-8551-4aeb-ae42-6628278ffe9b',
  name: 'Заглушки', requestCount: 6, productSku: '6108', productName: 'Геометрия' };
const supplier = { supplierId: oid(901), supplierName: 'ООО Заглушка.ру' };
const no = { plain: '147 000-976085/2791', basket: '16011', neighbor: '16012', partial: '16013', received: '16014', pending: '16015' };
const photo = { url: '/uploads/c335-receive-header.svg' };
const list = rows => ({ items: rows, total: rows.length, page: 1, limit: 100 });
const rowsFor = (key, count, extras) => Array.from({ length: count }, (_, n) => ({
  ...supplier, id: oid(10 * Number(invoices[key].slice(-3)) + n), num: 10 * Number(invoices[key].slice(-3)) + n,
  title: 'Позиция ' + (n + 1), article: 'C335-' + (n + 1), qty: n + 2, unit: 'шт', photo, materialId: oid(902),
  status: 'paid', invoiceId: invoices[key], invoiceNo: no[key], invoiceStatus: 'issued', invoiceDate: '2026-12-10',
  invoiceCanReceive: true, invoiceAmount: 800, priceHint: 800, ...extras?.(n),
}));
const deliveryFor = id => id === invoices.plain ? 450 : 0;
const rows = [
  ...rowsFor('plain', 1, () => ({ invoiceAmount: 1250 })),
  ...rowsFor('basket', 5, () => ({ basketOrder: basket, invoiceAmount: 1250, priceHint: 250 })),
  ...rowsFor('neighbor', 1, () => ({ basketOrder: basket })),
  ...rowsFor('partial', 1, () => ({ basketOrder: basket, invoicePartial: true, invoiceAmount: 1250 })),
  ...rowsFor('received', 1, () => ({ invoiceCanReceive: false })),
  ...rowsFor('pending', 1, () => ({ invoiceCanReceive: false, invoiceRequiresPaymentDate: true })),
  { ...supplier, ...rowsFor('plain', 1)[0], id: oid(1), num: 900, invoiceId: undefined, invoiceNo: undefined,
    basketOrder: { ...basket, id: 'basket-LEGACY', operationId: '6a77e234-8551-4aeb-ae42-6628278ffe9b' } },
];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, width, { canMoney = true, role = 'manager', mixed = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1100 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const user = { id: oid(900), role, canMoney, sections: ['requests', 'stock'], requestCartCreate: true };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  const writes = [], reads = [], errors = [];
  const activeRows = mixed ? rows.map(row => row.num === 3024 ? { ...row, basketOrder: { ...basket, id: 'basket-123456', name: 'Метизы' } } : row) : rows;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c335-receive-header' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(new URL(file, app)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === photo.url) return route.fulfill({ contentType: mime['.svg'],
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="#6c8c9a"/><path d="M12 30h48v24H12z M30 12h12v18H30z" fill="#fff"/></svg>' });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (request.method() !== 'GET') { writes.push(path); return route.fulfill({ status: 400, json: { message: 'Запись не ожидалась' } }); }
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      return route.fulfill({ json: list(!status || status.includes('paid') ? activeRows : []) });
    }
    const invoiceId = path.match(/^\/api\/supply\/invoices\/(\d{24})$/u)?.[1];
    if (invoiceId) {
      reads.push(invoiceId);
      const requests = activeRows.filter(row => row.invoiceId === invoiceId);
      const { invoiceAmount: amount, invoiceNo, invoiceDate, invoicePartial } = requests[0];
      return route.fulfill({ json: { id: invoiceId, status: 'paid', version: 3, no: invoiceNo, date: invoiceDate,
        ...supplier, amount, paidAmount: amount, deliveryAmount: deliveryFor(invoiceId),
        partial: !!invoicePartial, requests } });
    }
    return route.fulfill({ json: list([]) });
  });
  await page.goto(origin + '/app/#requests?view=board');
  const paid = page.getByRole('region', { name: 'Оплачено', exact: true });
  return { page, paid, writes, reads, errors };
}

const findCard = (paid, key) => paid.locator('[data-paid-invoice="' + invoices[key] + '"]');
const accept = card => card.getByRole('button', { name: 'Принять', exact: true });
const fold = card => card.locator('.request-basket-fold');
const numberLink = (card, key) => card.getByRole('link', { name: 'Счёт № ' + no[key], exact: true });
const meta = card => card.locator(':scope > .t-meta');
const visibleMoney = (value) => value.replace(/\s/gu, '');

async function openReceipt(page, id, action) {
  await action();
  await page.waitForURL(url => url.hash.includes('of=invoicecard') && url.hash.includes('open=' + id));
  const panel = page.getByRole('dialog');
  await panel.locator('[data-invoice-workspace="' + id + '"]').waitFor();
  await panel.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
}

for (const [theme, width] of [['light', 1440], ['soft', 1024], ['dark', 1120]]) {
  test('C335: единая шапка приёмки обычного и корзинного счёта · ' + theme, async t => {
    const { page, paid, reads, writes, errors } = await fixture(t, theme, width);
    await paid.getByRole('link', { name: 'Счёт № ' + no.plain, exact: true }).waitFor();
    assert.equal(await paid.locator('[data-paid-invoice]').count(), 6);
    assert.equal(await paid.locator(':scope > .col-head .n').textContent(), String(rows.length));
    for (const [key, count] of [['plain', 1], ['basket', 5]]) {
      const invoiceRows = rows.filter(row => row.invoiceId === invoices[key]);
      assert.equal(invoiceRows.reduce((total, row) => total + row.priceHint, deliveryFor(invoices[key])), 1250);
      const card = findCard(paid, key);
      const number = numberLink(card, key);
      await number.scrollIntoViewIfNeeded();
      assert.equal(await accept(card).getAttribute('title'), 'Открыть счёт и принять позиции на склад');
      assert.equal(await card.locator(':scope > .k-headbar').getByRole('button', { name: 'Принять', exact: true }).count(), 1);
      assert.equal(await card.getByRole('button', { name: 'Открыть счёт', exact: true }).count(), 0);
      assert.match(await meta(card).textContent(), /ООО Заглушка\.ру.*10\.12\.2026/u);
      assert.match(visibleMoney(await meta(card).textContent()), /1250,00₽/u);
      assert.match(await meta(card).textContent(), new RegExp('Позиций: ' + count + '$'));
      const [label, icon, arrow] = await Promise.all([number, accept(card), fold(card)].map(node => node.boundingBox()));
      assert.ok(label.x + label.width <= icon.x && icon.x + icon.width <= arrow.x);
      assert.ok(icon.width <= 44 && Math.abs(icon.y - arrow.y) <= 1);
      assert.equal(await number.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const label = node.parentElement.getBoundingClientRect();
        return [...range.getClientRects()].every(rect => rect.bottom <= label.bottom + 1 && rect.right <= label.right + 1);
      }), true);
      const content = card.locator('.request-basket-position-head');
      assert.equal(await content.count(), count);
      assert.equal(await card.locator('[data-basket-order], .request-basket-group').count(), 0);
      assert.equal(await content.locator('img').count(), count);
      await content.locator('img').evaluateAll(async img => {
        img.forEach(i => { i.loading = 'eager'; });
        await Promise.all(img.map(i => i.decode()));
      });
      if (key === 'basket') {
        assert.equal(await card.getByText(/6108 — Геометрия/u).count(), 1);
        assert.match(await content.getByRole('link', { name: '№3020', exact: true }).getAttribute('href'), /open=0+3020/u);
        assert.match(await content.getByRole('link', { name: 'Позиция 1', exact: true }).getAttribute('href'), /#stock\?open=/u);
      }
      if (process.env.C335_RECEIVE_EVIDENCE) {
        await mkdir(process.env.C335_RECEIVE_EVIDENCE, { recursive: true });
        await page.setViewportSize({ width, height: 1650 });
        await number.scrollIntoViewIfNeeded();
        await card.screenshot({ path: join(process.env.C335_RECEIVE_EVIDENCE, `C335-receive-${key}-${theme}.png`) });
        await page.setViewportSize({ width, height: 1100 });
      }
      const neighbor = findCard(paid, 'neighbor');
      const neighborState = await fold(neighbor).getAttribute('aria-expanded');
      await openReceipt(page, invoices[key], () => accept(card).click());
      assert.equal(await fold(card).getAttribute('aria-expanded'), 'true');
      await fold(card).click();
      await content.first().waitFor({ state: 'hidden' });
      await openReceipt(page, invoices[key], () => accept(card).press('Enter'));
      assert.equal(await fold(card).getAttribute('aria-expanded'), 'false');
      await openReceipt(page, invoices[key], () => number.click());
      assert.equal(await fold(neighbor).getAttribute('aria-expanded'), neighborState);
      assert.equal(await page.locator('.drag-ghost').count(), 0);
      assert.ok(reads.includes(invoices[key]));
    }
    assert.equal(await findCard(paid, 'neighbor').locator('.request-basket-position-head').count(), 1);
    assert.equal(await paid.locator('[data-basket-order]').count(), 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
}

test('C335: один оплаченный счёт включает строки из разных источников', async t => {
  const { paid } = await fixture(t, 'soft', 1024, { mixed: true });
  const card = findCard(paid, 'basket');
  await card.getByText(/6108 — Геометрия/u).waitFor();
  assert.equal(await card.locator('.request-basket-position-head').count(), 5);
  assert.equal(await card.getByText(/Корзина №|Метизы|Заглушки/u).count(), 0);
  assert.equal(await findCard(paid, 'neighbor').locator('.request-basket-position-head').count(), 1);
  assert.equal(await paid.getByRole('link', { name: 'Счёт № ' + no.basket, exact: true }).count(), 1);
});

test('C335: недоступная приёмка, видимая сумма и уточнение оплаты', async t => {
  const { page, paid, writes } = await fixture(t, 'light', 1440);
  const partial = findCard(paid, 'partial'), received = findCard(paid, 'received'), pending = findCard(paid, 'pending');
  await partial.waitFor();
  assert.equal(await accept(partial).count(), 0);
  assert.equal(await accept(received).count(), 0);
  assert.equal(await accept(pending).count(), 0);
  assert.match(visibleMoney(await meta(partial).textContent()), /Видимыепозиции:800,00₽/u);
  assert.doesNotMatch(visibleMoney(await meta(partial).textContent()), /1250,00₽/u);
  await openReceipt(page, invoices.partial, () => numberLink(partial, 'partial').click());
  await pending.getByRole('button', { name: 'Заполнить дату', exact: true }).waitFor();
  await openReceipt(page, invoices.pending, () => pending.getByRole('button', { name: 'Заполнить дату', exact: true }).click());
  assert.deepEqual(writes, []);
  const viewer = await fixture(t, 'soft', 1024, { canMoney: false, role: 'user' });
  const card = findCard(viewer.paid, 'basket');
  await numberLink(card, 'basket').waitFor();
  assert.equal(await accept(card).count(), 0);
  assert.doesNotMatch(await meta(card).textContent(), /₽/u);
  assert.deepEqual(viewer.writes, []);
});

test('C335: жест из шапки корзинного счёта открывает приёмку без записи', async t => {
  const { page, paid, writes } = await fixture(t, 'light', 1440);
  const card = findCard(paid, 'basket');
  await fold(card).click();
  const from = numberLink(card, 'basket'), to = page.getByRole('button', { name: 'Получено', exact: true });
  await from.scrollIntoViewIfNeeded();
  const [a, b] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  assert.equal(await card.getAttribute('data-drag-frame-source'), '');
  assert.equal(await to.getAttribute('data-drag-frame-target'), '');
  await openReceipt(page, invoices.basket, () => page.mouse.up());
  assert.equal(await fold(card).getAttribute('aria-expanded'), 'false');
  assert.deepEqual(writes, []);
});
