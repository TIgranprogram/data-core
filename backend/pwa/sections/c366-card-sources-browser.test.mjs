import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://card97.invalid', root = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const oid = n => String(n).padStart(24, '0');
const item = { id: oid(1), name: 'Болт М10', article: 'A001', quantity: 6, reservedQty: 6, free: 0, unit: 'шт', categoryId: oid(2), categoryName: 'Крепёж' };
const invoice = { id: oid(3), no: '97', supplierName: 'Север', status: 'issued', requests: [] };
const line = { id: oid(4), num: 412, title: item.name, materialId: item.id, invoiceId: invoice.id, invoiceStatus: invoice.status,
  supplierName: invoice.supplierName, companyName: 'Монтаж', invoiceNo: invoice.no, unit: 'шт', status: 'ordered', qty: 6, receivedQty: 4, receiptOrderedQty: 10 };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, theme = 'light', sections = ['stock', 'requests']) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [], reads = [], writes = [];
  const user = { id: oid(7), role: 'manager', sections, canMoney: false, displayName: 'Приёмка' };
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  });
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, root)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    if (req.method() !== 'GET') { writes.push(path); return route.abort(); }
    reads.push(path);
    const ok = json => route.fulfill({ json });
    if (path === '/api/auth/me') return ok(user);
    if (path === '/api/stock/items') return ok(items([item]));
    if (path === '/api/stock/items/' + item.id) return ok(item);
    if (path === '/api/stock/items/' + item.id + '/ordered') return ok({ open: [], suppliers: [] });
    if (path === '/api/supply/requests/product-links/' + item.id)
      return ok(items([{ requestId: line.id, num: line.num, supplierName: 'Север', productUrl: 'https://source.invalid/bolt' }]));
    if (path === '/api/supply/requests/' + line.id) return ok(line);
    if (path === '/api/supply/requests') return ok(items([line,
      { ...line, id: oid(11), invoiceId: oid(12), companyName: 'Сборка', status: 'received', qty: 10, receivedQty: 6 },
      { ...line, id: oid(13), invoiceId: oid(14), materialId: oid(15), invoiceNo: 'Чужой' },
      { ...line, id: oid(16), invoiceId: oid(17), invoiceStatus: 'cancelled', invoiceNo: 'Отменён' },
    ]));
    if (path === '/api/supply/invoices/' + invoice.id) return ok({ ...invoice, requests: [line] });
    return ok(items([]));
  });
  await page.goto(origin + '/app/#stock?q=М10&categoryId=' + item.categoryId + '&open=' + item.id);
  await page.evaluate(() => { document.documentElement.style.zoom = '125%'; });
  const drawer = page.locator('.drawer:visible').last();
  await drawer.getByText('Ссылки из заявок', { exact: true }).waitFor();
  const original = new URL(page.url()).hash;
  assert.equal(new URLSearchParams(original.split('?')[1]).get('categoryId'), item.categoryId);
  return { page, drawer, reads, original };
}

for (const theme of ['light', 'dark', 'soft']) {
  test('97 · Счёт из карточки сохраняет выборку склада и возврат · ' + theme, async t => {
    const { page, drawer, reads, original } = await fixture(t, theme);
    await drawer.getByText('Счета по позиции', { exact: true }).click();
    const links = drawer.getByRole('link', { name: 'Счёт № 97' });
    await links.first().waitFor();
    assert.equal(await links.count(), 2);
    assert.equal(await links.first().getAttribute('href'), '#requests?tab=invoices&of=invoicecard&open=' + invoice.id);
    await links.first().press('Enter');
    await page.waitForFunction(id => location.hash.includes('open=' + id), invoice.id);
    const hash = new URL(page.url()).hash, params = new URLSearchParams(hash.split('?')[1]);
    assert.match(hash, /^#stock\?/);
    assert.equal(params.get('of'), 'invoicecard');
    assert.equal(params.get('q'), 'М10');
    assert.equal(params.get('categoryId'), item.categoryId);
    await drawer.getByText('Позиции', { exact: true }).first().waitFor();
    assert.ok(reads.includes('/api/supply/invoices/' + invoice.id));
    await page.keyboard.press('Escape');
    await page.waitForFunction(expected => location.hash === expected, original);
    await drawer.getByText('Счета по позиции', { exact: true }).click();
    await links.first().waitFor();
    assert.equal(await links.count(), 2);
  });
}

test('97 · Различимы фирма, остаток поставки, поступление и бронь', async t => {
  const { drawer } = await fixture(t);
  await drawer.getByText('Счета по позиции', { exact: true }).click();
  await drawer.getByRole('link', { name: 'Счёт № 97' }).first().waitFor();
  const text = await drawer.innerText();
  assert.match(text, /Монтаж/);
  assert.match(text, /Сборка/);
  assert.match(text, /Осталось 6 шт/);
  assert.match(text, /Принято 4 шт/);
  assert.match(text, /Принято 6 шт/);
  assert.doesNotMatch(text, /Чужой|Отменён|10 шт|не загрузились/);
  assert.match(text, /Свободно\s*0 шт/i);
  assert.match(text, /В брони\s*6 шт/i);
});

test('97 · Ссылка исходной заявки и закрытие с возвратом к материалу', async t => {
  const { page, drawer, original } = await fixture(t);
  await drawer.getByText('Ссылки из заявок', { exact: true }).click();
  await drawer.getByRole('link', { name: 'Заявка №412' }).press('Enter');
  await page.waitForFunction(id => location.hash.includes('open=' + id), line.id);
  await drawer.getByText('Ссылки из заявок', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.history.state.kind), 'card');
  await page.keyboard.press('Escape');
  await page.waitForFunction(expected => location.hash === expected, original);
  await drawer.getByText('Ссылки из заявок', { exact: true }).waitFor();
});

test('97 · Без доступа к заявкам нет переходов к счёту и заявке', async t => {
  const { drawer, reads } = await fixture(t, 'light', ['stock']);
  assert.equal(await drawer.getByText('Счета по позиции', { exact: true }).count(), 0);
  await drawer.getByText('Ссылки из заявок', { exact: true }).click();
  await drawer.getByText('Заявка №412', { exact: true }).waitFor();
  assert.equal(await drawer.getByRole('link', { name: 'Заявка №412' }).count(), 0);
  assert.equal(reads.includes('/api/supply/requests'), false);
});
