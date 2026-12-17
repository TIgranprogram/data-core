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
const photos = ['swing', 'slide', 'sport-goal', 'workout'].map(name => '/uploads/' + name + '.webp');
const titles = ['Качели', 'Горка', 'Футбольные ворота', 'Турник'];
const order = (key, stage, positionThumbs) => ({
  key, productionNo: key, stage, positionThumbs, customers: ['Учебный заказчик'], orderNos: ['Д-' + key],
  lineCount: Math.max(1, positionThumbs.length), unassignedCount: 1, priority: 'normal',
});
const rows = [order('24-26', 'new', photos), order('25-26', 'production', photos.slice(0, 1)),
  order('26-26', 'new', []), order('27-26', 'production', ['/uploads/missing.webp'])];

for (const [theme, prefix] of [['light', ''], ['dark', '/db']]) {
  test('C286: миниатюры в заказах, открытие и действие — ' + theme, async t => {
    const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(7000);
    const details = [], queries = [], errors = [];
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
        const lines = row.positionThumbs.map((url, i) => ({ id: 'line-' + i, title: titles[i], qty: 1, unassigned: i === 0, photo: { url } }));
        return route.fulfill({ json: { ...row, orders: [{ id: 'contract', orderNo: row.orderNos[0], customer: row.customers[0], stage: row.stage, lines }] } });
      }
      return route.fulfill({ json: { items: [], total: 0 } });
    });
    await page.goto(origin + prefix + '/app/#salesorders?view=board');
    const card = key => page.locator('.tcard').filter({ hasText: 'Заказ № ' + key });
    const many = card('24-26'), one = card('25-26');
    await page.waitForFunction(() => document.querySelectorAll('.tcard').length === 4
      && document.querySelectorAll('.tcard img').length === 5
      && [...document.querySelectorAll('.tcard img')].every(img => img.naturalWidth));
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
    await page.locator('.drawer').getByRole('row').filter({ hasText: titles[0] }).waitFor();
    const drawer = page.locator('.drawer');
    if (theme === 'dark') await page.waitForFunction(() => document.activeElement?.textContent === 'Подобрать изделие');
    assert.equal(await drawer.getByRole('row').filter({ hasText: titles[0] }).locator('[data-order-distribution]').getAttribute('data-order-distribution'), 'line-0');
    assert.equal(await drawer.locator('[data-order-distribution]').count(), 1);
    await drawer.getByRole('button', { name: 'Это услуга' }).click();
    await page.getByRole('button', { name: 'Сохранить', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    if (proof) await page.screenshot({ path: join(proof, 'opened-' + theme + '.png') });
    assert.equal(details[0], '24-26');
    assert.deepEqual(errors, []);
  });
}
