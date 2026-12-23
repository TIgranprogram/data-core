import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://c366-board.test';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const id = n => String(n).padStart(24, '0');
const user = { id: id(1), username: 'test', role: 'manager', sections: ['home', 'requests', 'stock'] };

// При закрытии после двух поставок qty по-прежнему хранит последнюю партию.
const rows = [
  { title: 'Гайка', status: 'ordered', qty: 6, receivedQty: 4, receiptOrderedQty: 10 },
  { title: 'Болт', qty: 6, receivedQty: 10, receiptOrderedQty: 10 },
  { title: 'Шайба', qty: 8, receivedQty: 8 },
  { title: 'Шпилька', qty: 3 },
  { title: 'Кабель', unit: 'м', qty: 0.75, receivedQty: 2.25 },
].map((row, i) => ({ id: id(i + 10), num: i + 10, unit: 'шт', status: 'received', paid: true,
  supplierName: 'Метизы', supplierId: id(2), ...row }));

async function serve(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin || request.method() !== 'GET') return route.abort();
  const reply = json => route.fulfill({ json });
  if (url.pathname === '/api/auth/me') return reply(user);
  if (url.pathname === '/api/supply/requests') {
    const status = url.searchParams.get('status');
    const items = rows.filter(r => !status || status === (r.status === 'ordered' && r.paid ? 'paid' : r.status));
    return reply({ items, total: items.length, page: 1, limit: 30, counts: { paid: 1, received: 4 } });
  }
  if (url.pathname.startsWith('/api/')) return reply({ items: [], total: 0, counts: {}, metrics: {}, feed: [], week: [] });
  if (url.pathname === '/app/version.json') return reply({ v: 'c366' });
  const asset = url.pathname.slice('/app/'.length) || 'index.html';
  const contentType = mime[extname(asset)];
  if (!url.pathname.startsWith('/app/') || !contentType) return route.fulfill({ status: 404 });
  return route.fulfill({ contentType, body: await readFile(new URL(asset, assets)) });
}

async function shot(page, name) {
  if (!process.env.C366_BOARD_EVIDENCE) return;
  await mkdir(process.env.C366_BOARD_EVIDENCE, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(process.env.C366_BOARD_EVIDENCE, name + '.png'), animations: 'disabled' });
}

test('C366 · 84 · доска показывает остаток до завершения и весь приход после него', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  for (const theme of ['light', 'soft', 'dark']) {
    await t.test(theme, async sub => {
      const page = await browser.newPage({ viewport: { width: 1660, height: 1040 }, serviceWorkers: 'block' });
      sub.after(() => page.close());
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(({ user, theme }) => {
        localStorage.setItem('dc-theme', theme);
        localStorage.setItem('dca_user', JSON.stringify(user));
        localStorage.setItem('dca_access', 'fixture');
        localStorage.setItem('dca_refresh', 'fixture');
      }, { user, theme });
      await page.route('**/*', serve);
      await page.goto(origin + '/app/#requests');
      const quantity = async title => {
        const card = page.locator('article.tcard').filter({ hasText: title });
        return (await card.locator('.t-sub').innerText()).split(' · ')[0];
      };
      assert.equal(await quantity('Гайка'), '6 шт');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      await shot(page, theme + '-paid');
      await page.getByText('Получено', { exact: true }).first().click();
      const actual = {};
      for (const { title } of rows.slice(1)) actual[title] = await quantity(title);
      await shot(page, theme + '-received');
      assert.deepEqual(errors, []);
      assert.deepEqual(actual, { Болт: '10 шт', Шайба: '8 шт', Шпилька: '3 шт', Кабель: '2,25 м' });
    });
  }
});
