import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 · норма и себестоимость изделия при неполном маршруте', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let facts, cost;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== 'https://facts.test' || req.method() !== 'GET') return route.abort();
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (path === '/api/work-facts/product/p') return route.fulfill({ json: facts });
    if (path === '/api/work-facts/cost' && url.searchParams.get('productId') === 'p') return route.fulfill({ json: cost });
    if (!path.endsWith('.js')) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(path.slice(1), root)) });
  });
  await page.goto('https://facts.test/app/');
  const cases = [
    ['Пустой маршрут', [], null, false],
    ['Факт без нормы', [null], null, false],
    ['Явный ноль', [0], 0, false],
    ['Ноль и пропуск', [0, null], 0, true],
    ['Норма и пропуск', [1.5, null], 1.5, true],
    ['Норма и ноль', [1.5, 0], 1.5, false],
  ];
  for (const [label, norms, normTotalHours, partial] of cases) await t.test(label, async () => {
    const steps = norms.map((normHours, i) => ({
      workTypeName: i ? 'Сварка' : 'Резка', normHours, hoursPerUnit: 2, sample: 1,
    }));
    facts = { productId: 'p', orders: steps.length ? 1 : 0, steps, normTotalHours,
      total: { hoursPerUnit: 2 * steps.length, sample: 1 } };
    const lines = normTotalHours ? [{ workTypeName: 'Резка', hours: 1.5, rate: 100, sum: 150 }] : [];
    cost = { materials: { total: 50 }, works: { lines, hours: normTotalHours || 0, total: lines.length ? 150 : 0 },
      total: lines.length ? 200 : 50 };
    await page.evaluate(async () => {
      const { factsBlock, costBlock } = await import('/sections/work-facts.js');
      const { session } = await import('/core/api.js');
      session.user = { role: 'manager', canMoney: true };
      document.body.replaceChildren(factsBlock({ id: 'p' }), costBlock({ productId: 'p' }));
      for (const el of document.querySelectorAll('details')) el.open = true;
    });
    await page.waitForFunction(() => document.body.innerText.includes('Всего') && !document.body.innerText.includes('Загружаю'));
    const text = await page.locator('body').innerText();
    if (steps.length) {
      const table = page.locator('table').first();
      const actual = await table.locator('tbody tr').evaluateAll(rows => rows.map(r => [r.cells[2].innerText, r.cells[3].innerText]));
      assert.deepEqual(actual, norms.map(n => [n == null ? '—' : String(n).replace('.', ','), '2']));
      const expected = normTotalHours == null ? '—' : String(normTotalHours).replace('.', ',');
      assert.equal(await table.locator('tfoot td').nth(1).innerText(), expected + (partial ? ' · неполная норма' : ''));
      assert.equal(await table.locator('tfoot td').nth(2).innerText(), String(2 * steps.length));
    } else assert.match(text, /Факта пока нет/);
    assert.doesNotMatch(text, /Работ нет/);
    assert.ok(text.includes(lines.length ? 'Итого по учтённым работам' : 'Стоимость работ не учтена.'), text);
  });
  assert.deepEqual(errors, []);
});
