import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 — ноль в задании и факт отгрузки при неизвестном количестве', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(7000);
  const user = { id: 'test', role: 'admin', sections: ['salesorders', 'work'] };
  await page.addInitScript(u => {
    localStorage.setItem('dca_user', JSON.stringify(u));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  const id = n => String(n).padStart(24, '0');
  const lines = [[null, 0.1], [undefined, 0.1], [0, 0.1], [0.3, 0.1], [0.3, 0.4], [null, 0.1]].map(([qty, shipped], i) => ({
    id: id(i + 1), seqNo: i + 1, lineNo: i + 1, title: 'Канат ' + (i + 1), qty, shipped, unit: 'м',
    ...(i === 5 ? { cancelledAt: '2026-01-01' } : {}),
  }));
  const order = { id: id(20), orderNo: 'D1', customer: 'Проверка', productionNo: '70-26', stage: 'production', lines };
  const card = { key: '70-26', productionNo: '70-26', stage: 'production', orders: [order], customers: ['Проверка'], toProduce: [] };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== 'http://localhost:4310' || req.method() !== 'GET') return route.abort();
    if (path.startsWith('/app/')) {
      const asset = path.slice(5) || 'index.html';
      const body = await readFile(new URL(asset, root)).catch(() => null);
      return body ? route.fulfill({ contentType: mime[extname(asset)], body }) : route.fulfill({ status: 404 });
    }
    const replies = { '/api/auth/me': user, '/api/production-orders': { items: [card], total: 1 }, '/api/production-orders/70-26': card };
    return route.fulfill({ json: replies[path] || { items: [], total: 0 } });
  });
  await page.goto('http://localhost:4310/app/#salesorders?open=70-26');
  const positions = page.locator('[data-order-positions]');
  await positions.getByText('Канат 6', { exact: true }).waitFor();
  const actual = [];
  for (const line of lines.slice(0, 5)) {
    const row = positions.locator('tr').filter({ hasText: line.title }).first();
    const cell = (await row.locator('td').last().innerText()).trim();
    await row.locator('td').last().click();
    const text = await positions.locator('.k-pos-more dt').filter({ hasText: /^Отгружено$/ }).locator('xpath=following-sibling::dd[1]').innerText();
    actual.push([cell, text]);
  }
  assert.equal(await positions.locator('tr[title^="Позиция отменена"] s').innerText(), 'Канат 6');
  const tasks = await page.evaluate(async () => {
    const { work } = await import('./sections/work.js');
    const title = work.list.columns.find(c => c.key === 'title');
    return [0, null, undefined, 0.3].map(qty => title.render({ title: 'Заказ', qty, unit: 'м' }).textContent.trim());
  });
  assert.deepEqual(errors, []);
  assert.deepEqual({ tasks, actual }, {
    tasks: ['Заказ 0 м', 'Заказ', 'Заказ', 'Заказ 0,3 м'],
    actual: ['0,1', '0,1', '0,1', '0,1 из 0,3', '0,4 из 0,3'].map(text => [text, text + ' м']),
  });
});
