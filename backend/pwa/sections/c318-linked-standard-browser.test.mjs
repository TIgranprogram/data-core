import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://127.0.0.1:4318';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const photo = color => ({ url: '/uploads/c318/' + color + '.svg', thumb: '/uploads/c318/' + color + '.svg' });
const firstTitle = 'Гайка М8 DIN 6334', secondTitle = 'Гайка М8 DIN 934';
const material = { id: 'material-1', materialId: 'material-1', name: firstTitle, fullName: firstTitle, invoiceName: firstTitle,
  standardRef: 'DIN 6334', unit: 'шт', article: '00001', categoryName: 'Метизы', categoryId: 'fasteners', photo: photo('gold') };
const linked = (num, title, article, color, qty = 1000) => ({
  id: 'request-' + num, materialId: material.id, num, title, name: 'Служебное имя заявки ' + num, article, qty, unit: 'шт',
  status: 'requested', supplierId: 'one', supplierName: 'ПРОММЕТИЗ', ...(color ? { photo: photo(color) } : {}),
});
const first = linked(1156, firstTitle, '00001', 'red');
const second = linked(1159, secondTitle, '00002', 'green');
const third = linked(1160, 'Гайка М8 с другим артикулом, фото отсутствует', '00003', null, 2);
const basket = { id: 'basket-c31900', revision: 1, rows: [], linkedRequests: [first, second, third] };
const items = items => ({ items, total: items.length, page: 1, limit: 100, counts: {}, facets: {} });
const btn = (host, name) => host.getByRole('button', { name, exact: typeof name === 'string' });
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] }); });
after(async () => { await browser?.close(); });

async function fixture(t) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const user = { id: 'c318-fixture', role: 'manager', displayName: 'Учебный подбор', sections: ['requests'], requestCartCreate: true, canMoney: false };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dc-theme', 'light');
  }, user);
  const state = { writes: [], errors: [], sourceSha: '' };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try {
        const baseline = file === 'sections/request-catalog-search.js' && process.env.C318_LINKED_BASELINE;
        const body = await readFile(baseline || new URL(file, assets));
        if (file === 'sections/request-catalog-search.js') state.sourceSha = createHash('sha256').update(body).digest('hex');
        return route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    const image = /^\/uploads\/c318\/(red|green|gold)\.svg$/u.exec(path);
    if (image) return route.fulfill({ contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="${image[1]}"/></svg>` });
    if (req.method() !== 'GET') {
      state.writes.push(path);
      return route.fulfill({ status: 405 });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/stock/lookup') return route.fulfill({ json: items([material,
      { ...material, id: 'm10', materialId: 'm10', fullName: '', invoiceName: '', name: 'Гайка М10 DIN 934', article: '00010', standardRef: 'DIN 934' },
      { ...material, id: 'b8', materialId: 'b8', fullName: '', invoiceName: '', name: 'Болт М8×30', article: '00020', standardRef: '' },
    ]) });
    if (path === '/api/partners') return route.fulfill({ json: items([{ id: 'one', name: 'ПРОММЕТИЗ' }]) });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (path === '/api/supply/baskets') return route.fulfill({ json: items([basket]) });
    if (path === '/api/supply/baskets/' + basket.id) return route.fulfill({ json: basket });
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  await btn(page, /^Открыть (?:и редактировать )?корзину$/u).click().catch(async error => {
    t.diagnostic(JSON.stringify({ errors: state.errors, text: (await page.locator('body').innerText()).slice(0, 1200) }));
    throw error;
  });
  const panel = page.getByRole('dialog');
  await btn(panel, 'Добавить позицию').click();
  await btn(panel, /^Метизы/u).click();
  await btn(panel, /^Гайки/u).click();
  await panel.locator('[data-fk="v:thread:M8"]').click();
  return { page, panel, state };
}

test('C318: DIN связанной заявки сохраняет название, фото и количество точного артикула', async t => {
  const { page, panel, state } = await fixture(t);
  t.diagnostic('Chromium request-catalog-search.js SHA-256 ' + state.sourceSha);
  const table = panel.getByRole('table', { name: 'Товары каталога' });
  const articles = () => table.getByText(/^Арт\. 000/u).allTextContents();
  const row = value => table.locator('tbody tr').filter({ has: page.getByText('Арт. ' + value, { exact: true }) });
  const standard = id => panel.locator('[data-fk="v:std:' + id + '"]');
  assert.deepEqual((await articles()).sort(), ['Арт. 00001', 'Арт. 00002', 'Арт. 00003']);
  assert.equal(await standard('DIN 934').count(), 1, 'DIN 934 должен быть доступен для выбора артикула 00002');
  await standard('DIN 934').click();
  assert.deepEqual(await articles(), ['Арт. 00002']);
  const verifyRow = async (item, color, qty) => {
    const line = row(item.article);
    await btn(line, item.title).waitFor();
    const img = line.locator('img[src$="/' + color + '.svg"]');
    await img.waitFor();
    assert.ok(await img.evaluate(async image => { await image.decode(); return image.naturalWidth > 0; }));
    assert.equal(await line.getByLabel('В корзине: ' + item.title, { exact: true }).inputValue(), qty);
    assert.equal(await line.getByText(/Служебное имя/u).count(), 0);
  };
  await verifyRow(second, 'green', '1000');
  const proof = process.env.C318_LINKED_EVIDENCE;
  if (proof) {
    await mkdir(proof, { recursive: true });
    await page.screenshot({ path: join(proof, 'din-934.png'), animations: 'disabled' });
  }
  await btn(row('00002'), 'Увеличить: ' + secondTitle).click();
  await verifyRow(second, 'green', '1001');
  await btn(panel, /^Стандарт:\s*DIN 934/u).click();
  await standard('DIN 6334').click();
  assert.deepEqual(await articles(), ['Арт. 00001']);
  await verifyRow(first, 'red', '1000');
  if (proof) await page.screenshot({ path: join(proof, 'din-6334.png'), animations: 'disabled' });
  await btn(panel, /^Стандарт:\s*DIN 6334/u).click();
  await standard('DIN 934').click();
  await verifyRow(second, 'green', '1001');
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.errors, []);
});
