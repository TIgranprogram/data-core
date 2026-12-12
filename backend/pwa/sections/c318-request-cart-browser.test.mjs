import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://qa-c318-cart.invalid';
const assets = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const position = (num, name, article) => {
  const id = String(num).padStart(24, '0');
  return { id, materialId: id, name, article, unit: 'шт', categoryId: '000000000000000000990001',
    categoryName: 'Метизы', quantity: 15, free: 15 };
};
const nutA = position(1, 'Гайка шестигранная М10 DIN 934', 'C318-A');
const nutB = position(2, 'Гайка шестигранная М10 DIN 934', 'C318-B');
const nutGost = position(3, 'Гайка высокая M 10×1,25 ГОСТ 5915-70', 'C318-C');
const catalog = [
  nutA, nutB, nutGost,
  position(4, 'Гайка М8 DIN 934', 'C318-D'),
  position(5, 'Гайка М100 DIN 934', 'C318-E'),
  position(6, 'Гайка М10,5 DIN 934', 'C318-F'),
  position(7, 'Шайба М10 ГОСТ 11371-78', 'C318-G'),
  ...[...Array.from({ length: 44 }, (_, i) => i + 19), 300].map((length, i) =>
    position(i + 8, 'Болт М10×' + length + ' ГОСТ 7798-70', 'C318-BOLT-' + length)),
];
const btn = (host, name) => host.getByRole('button', { name, exact: typeof name === 'string' });
const rows = panel => panel.getByRole('table').locator('tbody tr');
const article = (panel, value) => rows(panel).filter({ has: panel.page().getByText('Арт. ' + value, { exact: true }) });
const search = panel => panel.getByLabel('Поиск по каталогу', { exact: true });
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const state = { lookups: 0, errors: [], writes: [] };
  const user = { id: 'c318-picker-user', role: 'manager', requestCartCreate: true, displayName: 'Учебный подбор', sections: ['requests', 'stock'] };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try {
        return await route.fulfill({ contentType: mime[extname(file)] || (file === 'index.html' ? 'text/html' : 'application/octet-stream'),
          body: await readFile(new URL(file, assets)) });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/stock/lookup') {
      if (url.searchParams.get('catalog') === '1') state.lookups++;
      return route.fulfill({ json: items(catalog) });
    }
    if (path.startsWith('/api/stock/items/')) {
      const item = catalog.find(row => path === '/api/stock/items/' + row.id);
      if (item) return route.fulfill({ json: item });
    }
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (path === '/api/client-errors/events') state.errors.push(req.postDataJSON());
    else if (req.method() !== 'GET') state.writes.push({ path, method: req.method() });
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  await btn(page, 'Из каталога').click();
  const panel = page.getByRole('dialog');
  await btn(panel, /^Метизы/).click();
  return { page, panel, state };
}

async function shot(page, name) {
  const dir = process.env.C318_BASKET_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}

const articlesShown = panel => rows(panel).getByText(/^Арт\. /).allTextContents();
const nuts = /^Гайки(?:,|\s|\d|$)/;
const bolts = /^Болты и анкеры(?:,|\s|\d|$)/;

for (const [theme, width] of [['light', 1440], ['dark', 1024]]) {
  test('C318 · корзина · каскад обеими путями, точные позиции и черновик · ' + theme, async t => {
    const { page, panel, state } = await fixture(t, theme, width);
    const nutControl = btn(panel, nuts);
    await nutControl.focus();
    await nutControl.press('Enter');
    assert.equal(await btn(panel, nuts).evaluate(el => el === document.activeElement), true);
    await btn(panel.getByRole('group', { name: 'Резьба' }), /^[МM]10(?:, позиций: 3|\s*3)$/u).click();
    await article(panel, nutA.article).waitFor();
    assert.deepEqual((await articlesShown(panel)).sort(), [nutA, nutB, nutGost].map(i => 'Арт. ' + i.article).sort());
    await panel.getByRole('group', { name: 'Группа товаров' }).scrollIntoViewIfNeeded();
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'панель не шире области просмотра');
    const tableWrap = panel.locator('.k-table-wrap:has(> table[aria-label="Товары каталога"])');
    assert.equal(await tableWrap.evaluate(el => {
      el.scrollLeft = 0;
      const action = el.querySelector('.k-cart-add-action button');
      return el.scrollWidth <= el.clientWidth + 1 && action.getBoundingClientRect().right <= el.getBoundingClientRect().right;
    }), true, 'действие целиком видно без горизонтальной прокрутки');
    await shot(page, 'c318-basket-cascade-' + theme);

    await btn(panel, /^DIN\s*934(?:,|\s|\d|$)/i).click();
    await article(panel, nutGost.article).waitFor({ state: 'hidden' });
    for (const [item, amount] of [[nutA, '2'], [nutB, '3']]) {
      const row = article(panel, item.article);
      await btn(row, item.name).click();
      const link = panel.getByRole('link', { name: 'Открыть товар', exact: true });
      assert.equal(await link.getAttribute('href'), '#stock?open=' + item.id);
      if (item === nutB) {
        const response = page.waitForResponse(match => new URL(match.url()).pathname === '/api/stock/items/' + item.id);
        await link.click();
        await response;
        await btn(page.getByRole('dialog').last(), 'Закрыть').click();
      }
      await row.getByLabel('Количество: ' + item.name, { exact: true }).fill(amount);
      await btn(row, /^В корзину/).click();
    }

    await btn(panel, bolts).click();
    await article(panel, 'C318-BOLT-30').waitFor();
    assert.equal(await article(panel, nutA.article).count(), 0);
    assert.equal(await panel.getByRole('button', { name: /^Стандарт: DIN\s*934/i }).count(), 0);
    await btn(panel, 'Дальше').click();
    await article(panel, 'C318-BOLT-300').waitFor();
    await search(panel).fill('M10*30');
    await article(panel, 'C318-BOLT-300').waitFor({ state: 'hidden' });
    assert.deepEqual(await articlesShown(panel), ['Арт. C318-BOLT-30']);

    await btn(panel, 'Сбросить фильтры').click();
    await search(panel).fill('м 10');
    await btn(panel.getByRole('group', { name: 'Группа товаров' }), /^Гайки(?:, позиций: 3|\s*3)$/u).click();
    await article(panel, nutGost.article).waitFor();
    assert.deepEqual((await articlesShown(panel)).sort(), [nutA, nutB, nutGost].map(i => 'Арт. ' + i.article).sort());
    await search(panel).fill('M10 гайки');
    await btn(panel.getByRole('group', { name: 'Группа товаров' }), bolts).waitFor({ state: 'hidden' });
    await btn(panel, 'Все категории').click();
    await btn(panel, /^Метизы/).click();
    await article(panel, nutA.article).waitFor();

    await btn(panel, 'Корзина (2)').click();
    for (const [item, amount] of [[nutA, '2'], [nutB, '3']]) {
      const row = article(panel, item.article);
      assert.equal(await row.getByLabel('Количество: ' + item.name, { exact: true }).inputValue(), amount);
    }
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('dc-requestcart:c318-picker-user')));
    assert.deepEqual(saved.rows.map(({ materialId, article, qty }) => ({ materialId, article, qty })), [
      { materialId: nutA.id, article: nutA.article, qty: 2 },
      { materialId: nutB.id, article: nutB.article, qty: 3 },
    ]);
    assert.equal(state.lookups, 1, 'каскад и переключения пользуются уже загруженными данными');
    assert.deepEqual(state.writes, [], 'подбор и возврат не меняют рабочие записи');
    assert.deepEqual(state.errors, []);
  });
}
