import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4354';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const oid = value => String(value).padStart(24, '0');
const invId = oid(601), supplierId = oid(410), basketId = oid(37);
const operationId = '6a365d31-cd1b-4282-a35e-77313b80e700';
const rows = Array.from({ length: 2 }, (_, index) => ({
  id: oid(index + 1), invoiceId: invId, status: 'ordered', supplierId, supplierName: 'Учебный поставщик',
  num: 900 + index, title: 'Шайба', qty: index + 1, priceHint: (index ? 270 : 100), lineAmount: (index ? 270 : 100), unit: 'шт',
  invoiceStatus: 'draft', invoiceCanAttach: true,
  basketOrder: { id: basketId, operationId, name: 'Заглушки', requestCount: 2 },
  photo: { url: '/uploads/' + index + '.svg', thumb: index ? '/uploads/bad.svg' : '/uploads/0.svg' },
}));
const normalize = text => text.replace(/\s/g, '');

for (const [theme, width, canMoney] of [['light', 1440, true], ['soft', 1440, true], ['dark', 1024, false]]) {
  test('C354 · Фото и суммы одноимённых строк счёта · ' + theme, async t => {
    const browser = await chromium.launch({ executablePath: findBrowser() });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(6500);
    const user = { id: oid(700), role: 'manager', sections: ['requests'], canMoney, requestCartCreate: true };
    const invoice = { id: invId, status: 'draft', version: 3, no: '', supplierId, supplierName: rows[0].supplierName,
      requests: rows, amount: 370, basketContext: { kind: 'order', basketId, operationId } };
    const writes = [], errors = [], images = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.addInitScript(user => {
      localStorage.setItem('dca_user', JSON.stringify(user));
      localStorage.setItem('dca_access', 'local-fixture');
      localStorage.setItem('dca_refresh', 'local-fixture');
    }, user);
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (!['GET', 'HEAD'].includes(req.method())) {
        writes.push([req.method(), path]);
        return route.abort();
      }
      if (path.startsWith('/uploads/')) images.push(path);
      if (path === '/uploads/bad.svg') return route.fulfill({ status: 404 });
      if (/^\/uploads\/[01]\.svg$/.test(path)) return route.fulfill({ contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="' + (path.includes('0.svg') ? 'green' : 'blue') + '"/></svg>' });
      if (path === '/app/version.json') return route.fulfill({ json: { v: 'c354-test' } });
      if (path.startsWith('/app/')) {
        const file = path.slice(5) || 'index.html';
        try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
        catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
      }
      if (path === '/api/supply/invoices/' + invId) return route.fulfill({ json: invoice });
      if (path === '/api/auth/me') return route.fulfill({ json: user });
      if (path === '/api/supply/requests') {
        const status = url.searchParams.get('status');
        return route.fulfill({ json: items(rows.filter(row => !status || status.split(',').includes(row.status))) });
      }
      return route.fulfill({ json: items([]) });
    });
    await page.goto(origin + '/app/#requests?view=board&of=invoicecard&open=' + invId);
    const panel = page.getByRole('dialog');
    const table = panel.getByRole('table', { name: 'Позиции счёта' });
    await table.waitFor();
    assert.equal(await panel.locator('.drawer-kind').innerText(), 'Счёт');
    await page.evaluate(async theme => {
      await document.fonts.ready;
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.zoom = '125%';
    }, theme);
    const head = await table.locator('thead').innerText();
    const total = normalize(await panel.innerText());
    assert.equal(/Сумма/i.test(head), canMoney);
    assert.equal(total.includes('370,00₽'), canMoney);
    if (!canMoney) assert.ok(!total.includes('₽'));

    for (const [i, line] of rows.entries()) {
      const row = table.locator('tr').filter({ has: page.locator('a[href="#requests?open=' + line.id + '"]') });
      const cells = await row.locator('td').allInnerTexts();
      assert.match(cells[0], new RegExp('№' + line.num + ' · Шайба'));
      assert.equal(normalize(cells[1]), line.qty + 'шт');
      if (canMoney) assert.equal(normalize(cells[2]), i ? '270,00₽135,00₽/ед.' : '100,00₽100,00₽/ед.');
      else assert.equal(cells.length, 2);
      const button = row.getByRole('button', { name: 'Открыть фото крупно' });
      assert.equal(await button.count(), 1);
      const image = button.locator('img');
      await image.scrollIntoViewIfNeeded();
      // Дожидаемся перехода с битой миниатюры на оригинал именно у выбранной строки.
      await page.waitForFunction(({ img, url }) => img.currentSrc.endsWith(url) && img.naturalWidth > 0,
        { img: await image.elementHandle(), url: line.photo.url });
      await image.evaluate(img => img.decode());
      const count = await table.locator('tr').count(), before = await table.innerText();
      if (i) await button.press('Enter');
      else await button.click();
      const zoom = page.getByRole('dialog', { name: 'Фото', exact: true }).locator('img');
      await zoom.waitFor();
      await zoom.evaluate(img => img.decode());
      assert.ok((await zoom.getAttribute('src')).endsWith(line.photo.url));
      await page.keyboard.press('Escape');
      await zoom.waitFor({ state: 'detached' });
      assert.equal(await table.locator('tr').count(), count);
      assert.equal(await table.innerText(), before);
      assert.equal(await button.evaluate(el => document.activeElement === el), true);
    }
    assert.ok(images.includes('/uploads/bad.svg'));
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  });
}
