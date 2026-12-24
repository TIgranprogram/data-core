import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 — повторное проектирование видно после отмены изготовления', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://orders.test') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (!url.pathname.endsWith('.js')) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(url.pathname.slice(1), root)) });
  });
  await page.goto('https://orders.test/');
  const both = { workState: 'cancelled', designState: 'work' };
  const cancelled = 'Задачи изделия отменены';
  const cases = [
    [both, 'Проектирование · ' + cancelled],
    [{ ...both, designState: 'queue' }, 'В очереди на проектирование · ' + cancelled],
    [{ ...both, designState: 'paused' }, 'Проектирование приостановлено · ' + cancelled],
    [{ ...both, shipped: 1 }, 'Отгружено 1 из 3 · Проектирование · ' + cancelled],
    [{ ...both, shipped: 3 }, 'Отгружено'],
    ...['done', 'cancelled', 'pending'].map(designState => [{ ...both, designState }, cancelled]),
    // Сервер опускает состояние раздела, к которому нет доступа.
    [{ workState: 'cancelled' }, cancelled],
    [{ designState: 'work' }, 'Проектирование'],
    [{ matched: true }, '—'],
    [{ ...both, workState: 'waiting' }, 'Ожидает запуска'],
    [{ ...both, workState: 'work' }, 'В изготовлении'],
    [{ ...both, workState: 'done' }, 'Задачи изделия выполнены'],
    [{ ...both, lineType: 'service' }, 'Услуга'],
    [{ ...both, cancelledAt: '2026-01-01' }, 'Отменена'],
    [both, 'Договор отменён', 'cancelled'],
  ];
  await page.evaluate(async rows => {
    const { orderRegistry } = await import('./sections/registry-sales.js');
    const orders = rows.map(([line, stage], i) => ({
      stage, orderNo: String(i + 1), lines: [{ title: 'Секция', qty: 3, shipped: 0, unit: 'шт', ...line }],
    }));
    document.body.append(orderRegistry(() => '').tabs({ orders })[0].render());
  }, cases.map(([line, , stage = 'production']) => [line, stage]));
  const states = await page.locator('tbody tr td:last-child').allInnerTexts();
  assert.deepEqual(states, cases.map(([, expected]) => expected));
});
