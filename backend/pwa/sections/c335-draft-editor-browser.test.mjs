import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4366';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const oid = value => String(value).padStart(24, '0');
const id = oid(335), supplierId = oid(339);
const path = '/api/supply/invoices/' + id;
const photo = '/uploads/c335-editor.svg';
const lines = Array.from({ length: 6 }, (_, index) => ({
  id: oid(1100 + index), num: 1166 + index, qty: 10 + index, invoiceId: id, status: 'ordered',
  title: index ? 'Учебный крепёж ' + index : 'Стяжка межсекционная', article: 'C335-' + index,
  notes: index ? '' : 'Учебное примечание', supplierId, supplierName: 'ПРОММЕТИЗ', unit: 'шт',
  photo: { url: photo, thumb: photo }, priceHint: (10 + index) * 125,
  ...(index ? { basketOrder: { id: oid(440), operationId: '5f77e234-8551-4aeb-ae42-6628278ffe9b' } } : {}),
}));
const empty = { items: [], total: 0, page: 1, limit: 100, counts: {}, facets: {} };

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function open(t, { theme, count, canMoney = true, responseLost = false, partial = false, filteredBoard = false }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const user = { id: oid(700), role: 'manager', sections: ['requests'], canMoney, requestCartCreate: true };
  const invoice = { id, status: 'draft', version: 3, supplierId, supplierName: 'ПРОММЕТИЗ',
    no: '', partial, basketContext: { kind: 'invoice' }, requests: structuredClone(lines.slice(0, count)) };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  const writes = [], errors = [], basketReads = [], invoiceReads = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), pathname = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (pathname === photo) return route.fulfill({ contentType: mime['.svg'],
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" rx="4" fill="#eee"/><path d="M8 45h44V15H8z M18 15v30 M42 15v30" fill="none" stroke="#246" stroke-width="2"/></svg>' });
    if (pathname === '/app/version.json') return route.fulfill({ json: { v: 'c335-draft-editor-test' } });
    if (pathname.startsWith('/app/')) {
      const file = pathname.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (pathname === path) {
      invoiceReads.push(pathname);
      return route.fulfill({ json: invoice });
    }
    if (pathname === path + '/draft-composition' && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      writes.push(body);
      if (body.version !== invoice.version) return route.fulfill({ status: 409, json: { message: 'Счёт изменился — обновите карточку' } });
      for (const edit of body.edits) {
        const row = invoice.requests.find(row => row.id === edit.requestId);
        assert.equal(row.qty, edit.expectedQty);
        row.priceHint = row.priceHint * edit.qty / row.qty;
        row.qty = edit.qty;
      }
      invoice.version++;
      if (responseLost && writes.length === 1) return route.abort('failed');
      return route.fulfill({ json: invoice });
    }
    if (pathname.startsWith('/api/supply/baskets/')) basketReads.push(pathname);
    if (pathname === '/api/auth/me') return route.fulfill({ json: user });
    if (filteredBoard && pathname === '/api/supply/requests') {
      const visible = { ...invoice.requests[1], invoiceStatus: 'draft', invoiceCanAttach: true };
      const status = url.searchParams.get('status');
      return route.fulfill({ json: !status || status.split(',').includes(visible.status) ? { ...empty, items: [visible], total: 1 } : empty });
    }
    return route.fulfill({ json: empty });
  });
  const href = origin + '/app/#requests?view=board' +
    (filteredBoard ? '' : '&of=requestcart&open=invoice-draft%3A' + id + '&fill=edit');
  await page.goto(href);
  const panel = page.getByRole('dialog');
  const table = panel.getByRole('table', { name: 'Корзина', exact: true });
  const save = panel.getByRole('button', { name: 'Сохранить корзину', exact: true });
  const amount = index => panel.getByLabel(new RegExp('^Количество: №' + (1166 + index) + ' ·'));
  return { page, panel, table, save, amount, invoice, writes, errors, basketReads, invoiceReads };
}

for (const [theme, count] of [['light', 1], ['soft', 6], ['dark', 6]]) {
  test('C335 · полный состав корзины · ' + theme, async t => {
    const f = await open(t, { theme, count, responseLost: theme === 'dark' });
    await f.panel.getByRole('heading', { name: 'Состав черновика' }).waitFor();
    await f.save.waitFor();
    assert.equal(await f.page.locator('html').getAttribute('data-theme'), theme);
    assert.equal(await f.table.locator('tbody tr').count(), count);
    assert.equal(await f.amount(0).inputValue(), '10');
    assert.equal(await f.table.locator('img').count(), count);
    await f.table.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
    assert.deepEqual(f.basketReads, []);
    assert.deepEqual(f.writes, []);
    const evidence = process.env.C335_EDITOR_EVIDENCE;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await f.page.screenshot({ path: join(evidence, 'basket-' + theme + '.png'), animations: 'disabled' });
    }
    if (theme === 'soft') {
      await f.page.setViewportSize({ width: 1024, height: 768 });
      const details = f.panel.locator('.k-cart-position-menu').filter({ hasText: 'Стяжка межсекционная' });
      await details.click();
      await f.panel.getByText('Учебное примечание').waitFor();
      if (evidence) await f.page.screenshot({ path: join(evidence, 'basket-narrow-details.png'), animations: 'disabled' });
      await details.press('Escape');
    }
    if (theme === 'dark') await f.page.setViewportSize({ width: 1920, height: 1080 });
    await f.amount(0).fill('12');
    await f.save.click();
    if (theme === 'dark') {
      const review = f.panel.getByRole('button', { name: 'Проверить на сервере' });
      await review.waitFor();
      if (evidence) await f.page.screenshot({ path: join(evidence, 'basket-wide-network-error.png'), animations: 'disabled' });
      await review.click();
      await f.panel.getByText('12', { exact: true }).first().waitFor();
      assert.equal(await f.panel.getByRole('button', { name: 'Повторить сохранение' }).count(), 0);
    } else await f.save.waitFor({ state: 'hidden' });
    assert.deepEqual(f.writes, [{ version: 3, edits: [{ requestId: lines[0].id, expectedQty: 10, qty: 12 }], removeIds: [], items: [] }]);
    await f.page.reload();
    await f.amount(0).waitFor();
    assert.equal(await f.amount(0).inputValue(), '12');
    if (count > 1) assert.equal(await f.amount(1).inputValue(), '11');
    if (evidence && theme === 'soft') await f.page.screenshot({ path: join(evidence, 'basket-narrow-reopened.png'), animations: 'disabled' });
    assert.deepEqual(f.errors, []);
  });
}

test('C335 · прямой вход без права или с неполным составом не открывает запись', async t => {
  const reader = await open(t, { theme: 'light', count: 6, canMoney: false });
  await reader.panel.getByRole('heading', { name: 'Состав черновика' }).waitFor();
  assert.equal(await reader.save.count(), 0);
  assert.deepEqual(reader.writes, []);
  const partial = await open(t, { theme: 'light', count: 1, partial: true });
  await partial.page.getByText(/Полный состав черновика недоступен/).first().waitFor();
  assert.equal(await partial.save.count(), 0);
  assert.deepEqual(partial.writes, []);
});

test('C335 · закрытие с несохранённым количеством сохраняет исходный черновик', async t => {
  const f = await open(t, { theme: 'light', count: 6 });
  await f.amount(0).fill('77');
  await f.panel.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await f.page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await f.panel.waitFor({ state: 'hidden' });
  assert.equal(f.invoice.requests[0].qty, 10);
  assert.deepEqual(f.writes, []);
});

test('C335 · карандаш открывает полный состав, когда на доске видна одна строка корзины', async t => {
  const f = await open(t, { theme: 'soft', count: 6, filteredBoard: true });
  const head = f.page.getByRole('region', { name: 'Заказать', exact: true })
    .locator('[data-ordered-invoice="' + id + '"] > .k-headbar');
  await head.getByRole('button', { name: 'Открыть в редакторе корзины', exact: true }).click();
  await f.amount(0).waitFor();
  const query = new URL(f.page.url()).hash.split('?')[1];
  assert.equal(new URLSearchParams(query).get('open'), 'invoice-draft:' + id);
  assert.equal(await f.table.locator('tbody tr').count(), 6);
  assert.deepEqual(f.basketReads, []);
  assert.ok(f.invoiceReads.length >= 1);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.errors, []);
});

test('C335 · карандаш не открывает запись, если права на часть счёта изменились после загрузки доски', async t => {
  const f = await open(t, { theme: 'light', count: 6, filteredBoard: true, partial: true });
  await f.page.getByRole('region', { name: 'Заказать', exact: true })
    .getByRole('button', { name: 'Открыть в редакторе корзины', exact: true }).click();
  await f.page.getByText('Состав черновика больше недоступен для правки').waitFor();
  assert.equal(await f.panel.count(), 0);
  assert.deepEqual(f.basketReads, []);
  assert.deepEqual(f.writes, []);
});
