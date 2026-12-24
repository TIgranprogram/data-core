import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://shelves96.invalid';
const root = new URL('../', import.meta.url);
const id = n => String(n).padStart(24, '0');
const zones = [{ id: id(1), name: 'Основной', isDefault: true }, { id: id(2), name: 'Ремонт', categoryIds: [id(12)] }];
const categories = [{ id: id(11), name: 'Втулки' }, { id: id(12), name: 'Прокладки' }];
const item = (n, category, fields) => ({
  id: id(n), materialId: id(n), categoryId: categories[category].id, categoryName: categories[category].name,
  name: 'Втулка', unit: 'шт', quantity: 10, reservedQty: 10, free: 0, status: 'reserved', ordered: 0, ...fields,
});
const rows = [
  item(21, 0, { article: '00052', supplierArticle: '00052', pdmCode: 'PDM-202', internalCode: 'СКЛ-2026-99 · POK-01',
    sku: 'POK-01', dims: { depth: 12, diameter: 26 }, ordered: 6 }),
  item(22, 0, { article: 'СКЛ-2026-44', internalCode: 'СКЛ-2026-44 · POK-02', quantity: 0, reservedQty: 0, status: 'none' }),
  item(23, 1, { name: 'Прокладка', dims: { width: 15 }, reservedQty: 3, free: 7 }),
];

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, theme = 'light', requests = true) {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(5000);
  const errors = [], queries = [];
  const user = { id: id(9), role: 'manager', sections: requests ? ['stock', 'requests'] : ['stock'] };
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(person => {
    localStorage.setItem('dca_user', JSON.stringify(person));
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_refresh', 'fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), { origin: site, pathname: path, searchParams } = new URL(req.url());
    if (site !== origin || !['HEAD', 'GET'].includes(req.method())) {
      errors.push(req.method() + ' ' + path);
      return route.abort();
    }
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, root)) }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/stock/zones') return route.fulfill({ json: { items: zones } });
    if (path === '/api/stock/categories') return route.fulfill({ json: { items: categories, total: 3 } });
    if (path === '/api/stock/items') {
      const q = Object.fromEntries(searchParams);
      queries.push(q);
      const items = rows.filter(r => (!q.zoneId || zones[categories.findIndex(c => c.id === r.categoryId)].id === q.zoneId)
        && (!q.categoryId || r.categoryId === q.categoryId));
      return route.fulfill({ json: { items, total: items.length, page: 1, limit: 50, counts: { all: items.length } } });
    }
    if (path === '/api/stock/items/' + id(21) + '/ordered') {
      return route.fulfill({ json: { open: [{ id: id(51), num: 51, qty: 6, unit: 'уп.' }] } });
    }
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 30, counts: {}, metrics: {}, feed: [], week: [] } });
  });
  await page.goto(origin + '/app/#stock?view=table&categoryId=' + id(11));
  const table = page.locator('table.list').filter({ hasText: 'Втулка' });
  await table.first().waitFor();
  await page.evaluate(value => {
    document.documentElement.setAttribute('data-theme', value);
    document.documentElement.style.zoom = '125%';
  }, theme);
  return { page, queries, table, row: table.locator('tr').filter({ hasText: '00052' }) };
}

const numbers = row => row.locator('td.num').allTextContents();

for (const theme of ['light', 'soft', 'dark']) {
  test('96 · артикул поставщика не скрывает внутренний код и PDM · ' + theme, async t => {
    const { page, row, table } = await fixture(t, theme);
    await page.setViewportSize({ width: 1280, height: 900 });
    const text = await row.locator('.stock-name').innerText();
    assert.match(text, /00052/);
    assert.match(text, /PDM-202/);
    assert.match(text, /СКЛ-2026-99 · POK-01/);
    assert.equal(text.match(/00052/g).length, 1);
    const auto = await table.locator('td.stock-name').filter({ hasText: 'POK-02' }).innerText();
    assert.equal(auto.match(/СКЛ-2026-44/g).length, 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
    const supply = row.getByRole('button', { name: 'Поставка' });
    await supply.focus();
    await supply.scrollIntoViewIfNeeded();
    assert.equal(await supply.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), true);
  });
}

test('96 · доступные параметры и переход на другую полку сбрасывают категорию', async t => {
  const { page, queries, row, table } = await fixture(t);
  const first = queries.find(q => q.priority);
  assert.equal(first.zoneId, id(1));
  assert.equal(first.categoryId, id(11));
  assert.equal(first.withParts, '0');
  const params = row.locator('.stock-category');
  assert.match(await params.innerText(), /Ø 26 мм/);
  assert.match(await params.innerText(), /Глубина 12 мм/);
  await page.getByText('Ремонт', { exact: true }).click();
  const other = page.locator('table.list').filter({ hasText: 'Прокладка' });
  await other.waitFor();
  assert.equal(queries.at(-1).zoneId, id(2));
  assert.equal(queries.at(-1).categoryId, undefined);
  assert.doesNotMatch(await other.innerText(), /Ø 26 мм|глубина|Втулка/i);
  assert.deepEqual(await numbers(other.locator('tr[data-i="0"]')), ['15', '10', '3', '7']);
});

test('96 · весь остаток под заказом, нулевая строка и переход к поставке без прихода', async t => {
  const { page, row, table } = await fixture(t);
  assert.deepEqual((await numbers(row)).slice(-3), ['10', '10', '0']);
  assert.match(await row.innerText(), /Всё в брони/);
  assert.equal(await row.getByText('Забронировать').count(), 0);
  assert.equal(await row.getByTitle('Выдать из брони').count(), 1);
  assert.match(await table.locator('tr.muted').innerText(), /Нет в наличии/);
  const link = row.getByRole('button', { name: 'Поставка' });
  await link.focus();
  await link.press('Enter');
  await page.waitForURL('**/#requests?open=' + id(51));
});

test('96 · без доступа к заявкам нет кнопки поставки', async t => {
  const { row } = await fixture(t, 'soft', false);
  assert.equal(await row.getByRole('button', { name: 'Поставка' }).count(), 0);
});

test('96 · экспорт размеров не подставляет старые значения для кругов', async t => {
  const { page } = await fixture(t);
  const output = await page.evaluate(async () => {
    const { stockTableColumns } = await import('./sections/stock-table-columns.js');
    const column = stockTableColumns('main', null, []).find(c => c.key === 'categoryName');
    const dims = { diameter: 26, depth: 12 };
    const wheel = { categoryName: 'Круги', dims, wheelSpecs: { outerDiameter: '125', bore: '22' } };
    return [column.export({ categoryName: 'Втулки', dims }), column.export(wheel), column.render(wheel).textContent];
  });
  assert.match(output[0], /Ø 26 мм\nГлубина 12 мм/);
  for (const value of output.slice(1)) {
    assert.match(value, /Ø 125 мм/);
    assert.match(value, /Посадка 22 мм/);
    assert.doesNotMatch(value, /Ø 26 мм|Глубина/);
  }
});
