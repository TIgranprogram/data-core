import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C364 — состояния позиций и фактические отгрузки', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://orders.test') return route.abort();
    if (url.pathname === '/photo.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>' });
    if (url.pathname === '/app/') {
      const index = await readFile(new URL('index.html', root), 'utf8');
      return route.fulfill({ contentType: 'text/html', body: index.match(/<link rel="stylesheet"[^>]+>/g).join('') + '<body></body>' });
    }
    const contentType = url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css';
    try { return await route.fulfill({ contentType, body: await readFile(new URL(url.pathname.replace(/^\/app\//, '/').slice(1), root)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('https://orders.test/app/');
  const states = await page.evaluate(async () => {
    const { orderRegistry } = await import('./sections/registry-sales.js');
    const lines = [
      { designState: 'work', photo: { thumb: '/missing.png', url: '/photo.svg' } }, { designState: 'done' }, { designState: 'queue', shipped: 1 },
      { shipped: 3 }, { shipped: 1, qty: null }, { shipped: 1, cancelledAt: '2026-01-01' },
      { lineType: 'service' }, { matched: true },
      ...['waiting', 'work', 'done', 'cancelled'].map((workState, i) => ({
        id: String(i), title: 'Скамья', qty: 5, shipped: i === 1 ? 2 : 0, unit: 'шт.', workState,
      })),
    ].map((line, i) => ({ title: 'Позиция ' + i, qty: 3, ...line }));
    const rows = [
      { stage: 'ready', lines },
      { stage: 'cancelled', lines: [{ title: 'Позиция', qty: 2, shipped: 1 }] },
    ];
    const table = orderRegistry(() => '').tabs({ orders: rows })[0].render();
    document.body.append(table);
    return [...table.querySelectorAll('tbody tr')].map(tr => tr.lastElementChild.textContent.trim());
  });
  assert.equal(await page.getByText('Договор', { exact: true }).count(), 1);
  await page.waitForFunction(() => document.querySelector('td img')?.naturalWidth === 32);
  await page.getByRole('button', { name: 'Открыть фото крупно' }).first().click();
  await page.getByRole('button', { name: 'Закрыть фото' }).click();
  assert.ok(await page.locator('td .mt-nopic').count() > 0);
  assert.deepEqual(await page.locator('tbody tr td:nth-last-child(2)').allTextContents(),
    ['—', '—', '2', '0', '—', '—', '—', '—', '5 шт.', '3 шт.', '5 шт.', '5 шт.', '—']);
  assert.deepEqual(states, [
    'Проектирование', 'Спроектировано', 'Отгружено 1 из 3 · В очереди на проектирование',
    'Отгружено', 'Отгружено 1', 'Отгружено 1 из 3 · Отменена', 'Услуга', '—',
    'Ожидает запуска', 'Отгружено 2 из 5 · В изготовлении', 'Задачи изделия выполнены', 'Задачи изделия отменены',
    'Отгружено 1 из 2 · Договор отменён',
  ]);
  await page.evaluate(async () => {
    const { registryView } = await import('./ui/kit/registry.js');
    const { orderRegistry } = await import('./sections/registry-sales.js');
    const row = { id: '42', orders: [{ lines: [{ title: 'Скамья уличная '.repeat(30), qty: 5, shipped: 2 }] }] };
    const view = registryView({ list: { registry: orderRegistry(() => 'Заказчик') }, get: async () => row },
      r => document.body.dataset.open = r.id);
    const table = document.createElement('table');
    table.className = 'list';
    const tbody = table.createTBody();
    const tr = tbody.insertRow();
    tr.dataset.i = '0';
    tr.insertCell().textContent = 'Заказ';
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    table.style.minWidth = '1600px';
    wrap.append(table);
    document.body.replaceChildren(wrap);
    document.documentElement.style.zoom = '125%';
    view.paint(tbody, [row], 1);
  });
  const toggle = page.locator('.registry-toggle');
  const tabs = page.locator('.registry-tabs button');
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(t => document.documentElement.dataset.theme = t, theme);
    await toggle.press('Enter');
    await tabs.first().waitFor();
    const visible = await page.locator('.registry-actions').evaluate(actions => {
      const wrap = actions.closest('.table-wrap');
      const bounds = wrap.getBoundingClientRect();
      return wrap.scrollWidth > wrap.clientWidth && [0, wrap.scrollWidth].every(offset => {
        wrap.scrollLeft = offset;
        const first = actions.firstElementChild.getBoundingClientRect();
        const last = actions.lastElementChild.getBoundingClientRect();
        return first.left >= bounds.left && last.right <= bounds.right;
      });
    });
    assert.ok(visible, theme);
    const before = await tabs.first().boundingBox();
    await tabs.last().press('Space');
    assert.equal(await tabs.last().getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await tabs.first().boundingBox(), before);
    assert.equal(await tabs.last().evaluate(b => getComputedStyle(b).textDecorationLine), 'none');
    await tabs.last().press('Escape');
    assert.ok(await toggle.evaluate(b => b === document.activeElement));
  }
  await toggle.press('Space');
  await page.getByText('Открыть заказ', { exact: true }).press('Enter');
  assert.equal(await page.locator('body').getAttribute('data-open'), '42');
});
