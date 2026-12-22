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
      { designState: 'work' }, { designState: 'done' }, { designState: 'queue', shipped: 1 },
      { shipped: 3 }, { shipped: 1, qty: null }, { shipped: 1, cancelledAt: '2026-01-01' },
      { lineType: 'service' }, { matched: true },
    ].map((line, i) => ({ title: 'Позиция ' + i, qty: 3, ...line }));
    const rows = [
      { stage: 'ready', lines },
      { stage: 'cancelled', lines: [{ title: 'Позиция', qty: 2, shipped: 1 }] },
    ];
    const table = orderRegistry(() => '').tabs({ orders: rows })[0].render();
    document.body.append(table);
    return [...table.querySelectorAll('tbody tr')].map(tr => tr.lastElementChild.textContent.trim());
  });
  assert.deepEqual(states, [
    'Проектирование', 'Спроектировано', 'Отгружено 1 из 3 · В очереди на проектирование',
    'Отгружено', 'Отгружено 1', 'Отгружено 1 из 3 · Отменена', 'Услуга', '—',
    'Отгружено 1 из 2 · Договор отменён',
  ]);
});
