import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('КП — заказчик, объект, предпросмотр и ограничения сумм', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://offers.test') return route.abort();
    if (url.pathname === '/app/') {
      const index = await readFile(new URL('index.html', root), 'utf8');
      return route.fulfill({ contentType: 'text/html', body: index.match(/<link rel="stylesheet"[^>]+>/g).join('') + '<body></body>' });
    }
    const contentType = url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css';
    try { return await route.fulfill({ contentType, body: await readFile(new URL(url.pathname.replace(/^\/app\//, '/').slice(1), root)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('https://offers.test/app/');
  await page.evaluate(async () => {
    localStorage.setItem('dca_user', JSON.stringify({ id: 'test', role: 'manager', canMoney: true }));
    const { registryView } = await import('./ui/kit/registry.js');
    const { offerRegistry } = await import('./sections/registry-sales.js');
    const rows = ['Парк', '', 'Парк', 'Парк'].map((objectName, id) => ({
      objectName, id, customer: id === 3 ? 'Б' : 'А', total: 250,
      items: [{ productName: 'Скамья', unitPrice: 125, quantity: 2 }],
    }));
    const registry = offerRegistry({}, (_, ctx) => {
      const btn = document.createElement('button');
      btn.textContent = 'Редактировать';
      btn.onclick = ctx.reload;
      return [btn];
    });
    const view = registryView({ list: { registry }, get: async id => rows[id] },
      () => {}, () => {}, () => document.body.dataset.loaded = '1');
    const table = document.createElement('table');
    const tbody = table.createTBody();
    rows.forEach(({ id }) => {
      const tr = tbody.insertRow();
      tr.dataset.i = id;
      tr.insertCell().textContent = String(id);
    });
    document.body.append(view.mode, view.collapseAll, table);
    view.paint(tbody, rows, 4);
  });
  const visible = () => page.locator('tr[data-i]:visible').allTextContents();
  assert.deepEqual(await visible(), ['1', '0', '2', '3']);
  await page.locator('.registry-subgroup button').first().press('Enter');
  assert.deepEqual(await visible(), ['1', '3']);
  await page.getByText('Свернуть группы').click();
  assert.deepEqual(await visible(), []);
  await page.getByText('Раскрыть группы').click();
  await page.locator('[data-i="0"] .registry-toggle').click();
  assert.match(await page.locator('.registry-preview tfoot').textContent(), /Итого.*250/);
  await page.getByText('Редактировать').click();
  assert.equal(await page.locator('body').getAttribute('data-loaded'), '1');
  await page.getByText('Список', { exact: true }).click();
  assert.deepEqual(await visible(), ['0', '1', '2', '3']);
  assert.equal(await page.locator('.registry-preview').count(), 0);
  await page.evaluate(() => localStorage.setItem('dca_user', JSON.stringify({ canMoney: false })));
  await page.locator('[data-i="0"] .registry-toggle').click();
  await page.locator('.registry-preview tbody').waitFor();
  assert.doesNotMatch(await page.locator('.registry-preview').textContent(), /Итого|250|125|Цена/);
});
