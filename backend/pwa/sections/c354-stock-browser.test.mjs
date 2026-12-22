import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c354.test';
const styles = ['tokens', 'base', 'list', 'form', 'screens', 'kit/kit'];
const mime = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };

for (const theme of ['light', 'dark']) test('C354 · Зона, единицы, клавиатура и обновление остатка · ' + theme, async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [], writes = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  const sheets = Array.from({ length: 50 }, (_, i) => ({
    id: 's' + i, materialId: 's' + i, name: 'Лист ' + i, metal: 'sheet', countMode: 'single',
    dims: { thickness: i + 1, width: 1000, length: 2000 }, quantity: i === 49 ? 0 : 8, reservedQty: i === 49 ? 0 : 1, unit: i ? 'лист' : 'кг',
  }));
  const pipe = { ...sheets[1], id: 'p', materialId: 'p', name: 'Труба', metal: 'pipe', quantity: 12, unit: 'м',
    dims: { length: 6000 }, sectionProfile: { shape: 'rect', state: 'complete', label: '40×20×2', widthMm: 40, heightMm: 20, wallMm: 2 } };
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/api/stock/zones') return route.fulfill({ json: { items: [{ id: 's', name: 'Листовой материал' }, { id: 'p', name: 'Трубы' }] } });
    if (path === '/api/stock/items' && req.method() === 'GET') {
      reads.push(Object.fromEntries(url.searchParams));
      const items = reads.at(-1).zoneId === 'p' ? [pipe] : sheets.filter(item => reads.at(-1).availability !== 'in' || item.quantity > 0);
      return route.fulfill({ json: { items, total: items.length, page: 1, limit: 100 } });
    }
    if (req.method() !== 'GET') {
      writes.push([path, req.method(), req.postDataJSON()]);
      return route.fulfill({ json: { ok: true } });
    }
    if (path === '/app/grid') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><html data-theme="' + theme + '"><head>' + styles.map(s => '<link rel="stylesheet" href="/app/ui/' + s + '.css">').join('') + '</head><body></body></html>' });
    const type = mime[path.split('.').at(-1)];
    if (!path.startsWith('/app/') || !type) return route.abort();
    return route.fulfill({ contentType: type, body: await readFile(new URL('../' + path.slice(5), import.meta.url)) });
  });
  await page.goto(origin + '/app/grid');
  const mount = kind => page.evaluate(async kind => {
    const { mountStockWorktable } = await import('/app/sections/stock-worktable.js');
    window.grid?.destroy();
    window.grid = mountStockWorktable(kind);
    document.body.replaceChildren(window.grid.el);
  }, kind);
  await mount('pipe');
  assert.equal(await page.locator('[data-worker-key="p:count"]').inputValue(), '2');
  await mount('sheet');
  const count = page.locator('[data-worker-key="s30:count"]');
  await count.waitFor();
  assert.deepEqual(reads.map(q => q.zoneId), ['p', 's']);
  assert.equal(await page.locator('[data-worker-key="s49:count"]').count(), 1);
  await page.getByText('В наличии', { exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector('[data-worker-key="s30:count"]') && !document.querySelector('[data-worker-key="s49:count"]'));
  assert.equal(reads.at(-1).availability, 'in');
  assert.match(await count.getAttribute('aria-label'), /лист$/);
  assert.match(await page.locator('[data-worker-key="s0:count"]').getAttribute('aria-label'), /кг$/);
  const note = page.locator('[data-worker-key="s29:note"]');
  await note.fill('Контроль');
  await note.press('Enter');
  await page.locator('[data-worker-key="s29:note"][data-saved]').waitFor();
  assert.deepEqual(writes, [['/api/stock/items/s29', 'PATCH', { notes: 'Контроль' }]]);
  sheets[29].notes = 'Контроль';
  const focused = () => page.evaluate(() => document.activeElement.dataset.workerKey);
  assert.equal(await focused(), 's30:note');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), 's29:note');
  await count.focus();
  const scroll = () => count.evaluate(node => node.closest('.table-wrap').scrollTop);
  const top = await scroll();
  assert.ok(top > 0);
  sheets[30].quantity = 11;
  await page.evaluate(() => window.grid.reload());
  assert.equal(await focused(), 's30:count');
  assert.equal(await scroll(), top);
  assert.equal(reads.at(-1).availability, 'in');
  assert.equal(await count.inputValue(), '11');
  await count.press('Enter');
  assert.equal(await focused(), 's31:count');
  assert.equal(await page.locator('[data-worker-count-confirm]').count(), 0);
  await count.fill('14');
  await page.evaluate(() => window.grid.reload());
  assert.equal(await count.inputValue(), '14');
  sheets[30].quantity = 13;
  await page.evaluate(() => window.grid.reload());
  await count.press('Enter');
  assert.match(await page.locator('[data-worker-count-confirm="s30"]').innerText(), /11 → 14 лист/);
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
});
