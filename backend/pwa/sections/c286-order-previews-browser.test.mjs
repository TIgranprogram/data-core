import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const assets = new URL('../', import.meta.url);
const origin = 'http://c286.test';
const user = { id: 'c286-user', role: 'manager', sections: ['salesorders'], displayName: 'Менеджер' };
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const photos = ['swing', 'slide', 'sport-goal', 'workout', 'sandbox', 'carousel', 'bench', 'bike-rack', 'swing'].map(name => '/uploads/' + name + '.webp');
const titles = ['Качели', 'Горка', 'Футбольные ворота', 'Турник', 'Песочница', 'Карусель', 'Скамья', 'Велопарковка', 'Качели второго договора'];
const order = (key, stage, positionThumbs) => ({
  key, productionNo: key, stage, positionThumbs, customers: ['Учебный заказчик'], orderNos: ['Д-' + key],
  lineCount: Math.max(1, positionThumbs.length), unassignedCount: 1, priority: 'normal',
});
const pendingPhoto = '/uploads/delayed-missing.webp';
const rows = [order('24-26', 'new', [photos[0], pendingPhoto, ...photos.slice(1)]), order('25-26', 'production', photos.slice(0, 1)),
  order('26-26', 'new', []), order('27-26', 'production', ['/uploads/missing.webp'])];

async function checkRows(card, expected) {
  const layout = await card.evaluate(el => {
    const box = el.getBoundingClientRect();
    const groups = new Map();
    for (const img of el.querySelectorAll('.k-photostrip img')) {
      const rect = img.getBoundingClientRect();
      const row = groups.get(rect.top) || [];
      row.push(rect); groups.set(rect.top, row);
    }
    return [...groups.values()].map(row => ({
      count: row.length,
      offset: ((row[0].left + row.at(-1).right) - (box.left + box.right)) / 2,
    }));
  });
  assert.deepEqual(layout.map(row => row.count), expected);
  assert.ok(layout.every(row => Math.abs(row.offset) <= 1), JSON.stringify(layout));
}

for (const [theme, prefix] of [['light', ''], ['dark', '/db']]) {
  test('C286: миниатюры в заказах, открытие и действие — ' + theme, async t => {
    const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: theme === 'dark' ? 1024 : 1440, height: 900 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(7000);
    const details = [], queries = [], errors = [];
    const pending = Promise.withResolvers();
    t.after(() => pending.resolve());
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ theme, user }) => {
      localStorage.setItem('dc-theme', theme);
      localStorage.setItem('dca_user', JSON.stringify(user));
      localStorage.setItem('dca_access', 'synthetic');
      localStorage.setItem('dca_refresh', 'synthetic');
    }, { user, theme });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname.slice(prefix.length);
      if (path.startsWith('/app/')) {
        const file = path.slice(5) || 'index.html';
        try { return await route.fulfill({ contentType: mime[extname(file)], body: await readFile(new URL(file, assets)) }); }
        catch (e) { if (e.code !== 'ENOENT') throw e; return route.fulfill({ status: 404 }); }
      }
      if (photos.includes(path)) return route.fulfill({ contentType: 'image/webp', body: await readFile(new URL('ui/catalog-art/categories/' + path.split('/').pop(), assets)) });
      if (path === pendingPhoto) { await pending.promise; return route.fulfill({ status: 404 }); }
      if (path.startsWith('/uploads/')) return route.fulfill({ status: 404 });
      if (path === '/api/auth/me') return route.fulfill({ json: user });
      if (path === '/api/production-orders') {
        const stage = url.searchParams.get('stage');
        const items = rows.filter(row => row.stage === stage);
        if (stage) queries.push(url.searchParams.get('linePreviews'));
        return route.fulfill({ json: { items, total: items.length, page: 1 } });
      }
      const row = rows.find(row => path === '/api/production-orders/' + row.key);
      if (row) {
        details.push(row.key);
        const lines = row.positionThumbs.filter(url => url !== pendingPhoto).map((url, i) => ({ id: 'line-' + i, title: titles[i], qty: 1, photo: { url } }));
        return route.fulfill({ json: { ...row, orders: [{ id: 'contract', orderNo: row.orderNos[0], customer: row.customers[0], stage: row.stage, lines }] } });
      }
      return route.fulfill({ json: { items: [], total: 0 } });
    });
    await page.goto(origin + prefix + '/app/#salesorders?view=board', { waitUntil: 'domcontentloaded' });
    const card = key => page.locator('.tcard').filter({ hasText: 'Заказ № ' + key });
    const many = card('24-26'), one = card('25-26');
    await many.locator('.k-photostrip img').last().waitFor();
    try { await checkRows(many, [4, 4, 2]); } finally { pending.resolve(); }
    await page.waitForFunction(() => document.querySelectorAll('.tcard').length === 4
      && document.querySelectorAll('.tcard img').length === 10
      && [...document.querySelectorAll('.tcard img')].every(img => img.naturalWidth));
    await checkRows(many, [4, 4, 1]);
    await checkRows(one, [1]);
    assert.deepEqual(await many.locator('img').evaluateAll(imgs => imgs.map(img => img.getAttribute('src'))), photos.map(path => prefix + path));
    assert.equal(await one.locator('img').count(), 1);
    assert.equal(await card('26-26').locator('.k-photostrip').count(), 0);
    assert.equal(await card('27-26').locator('.k-photostrip').isVisible(), false);
    assert.equal(await many.locator('.k-photostrip').innerText(), '');
    assert.equal(await page.getByText(titles[0], { exact: true }).count(), 0);
    assert.deepEqual(details, []);
    assert.deepEqual(queries, ['1', '1', '1', '1', '1']);
    const proof = process.env.C286_EVIDENCE;
    if (proof) {
      await mkdir(proof, { recursive: true });
      await page.screenshot({ path: join(proof, 'board-' + theme + '.png') });
    }
    if (theme === 'dark') await many.getByRole('button', { name: 'Распределить' }).click();
    else {
      const box = await many.locator('img').first().boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    await page.locator('.drawer').getByRole('row').filter({ hasText: titles.at(-1) }).waitFor();
    assert.equal(await page.locator('.drawer').getByRole('row').filter({ hasText: titles[0] }).count(), 2);
    if (proof) await page.screenshot({ path: join(proof, 'opened-' + theme + '.png'), animations: 'disabled' });
    assert.equal(details[0], '24-26');
    assert.deepEqual(errors, []);
  });
}
