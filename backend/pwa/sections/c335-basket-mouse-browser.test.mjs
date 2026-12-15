import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://127.0.0.1:4286';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const supplier = { supplierId: '5f0000000000000000000001', supplierName: 'Учебный поставщик' };
const photo = { url: '/uploads/fixture.svg' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100 });

async function fixture(t, theme, stockAccess = true) {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const errors = [], moves = [], reads = [];
  page.on('pageerror', error => errors.push(error.message));
  const user = { id: 'mouse-fixture', role: 'manager', sections: stockAccess ? ['requests', 'stock'] : ['requests'], canMoney: true, requestCartCreate: true };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  const linked = { ...supplier, photo, id: 'linked-111', num: 111, title: 'Учебная заявка', materialId: '000000000000000000000003', status: 'requested', qty: 3, unit: 'шт' };
  const ordered = { ...supplier, photo, id: 'ordered-112', num: 112, title: 'Учебная заказанная', status: 'ordered', qty: 4, unit: 'шт',
    basketOrder: { id: 'ordered-123456', operationId: 'aaaaaaaa-bbbb-4444-8888-cccccccccccc', requestCount: 1 } };
  const source = { id: 'basket-123456', name: 'Корзина', revision: 1,
    rows: [{ ...supplier, photo, materialId: '000000000000000000000001', name: 'Учебный каталог', article: '00073', qty: 2, unit: 'шт' }],
    linkedRequests: [linked] };
  const target = { id: 'basket-654321', name: 'Метизы', revision: 1,
    rows: [{ ...supplier, supplierId: '5f0000000000000000000002', supplierName: 'ООО СТИЛМАН', photo, materialId: '000000000000000000000002', name: 'Соседняя позиция', article: '00094', qty: 5, unit: 'шт' }],
    linkedRequests: [] };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path.startsWith('/api/') || path.startsWith('/uploads/')) reads.push(path);
    if (path === photo.url) return route.fulfill({ contentType: mime['.svg'], body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="13" fill="#6d38ae"/></svg>' });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/baskets') return route.fulfill({ json: items([source, target]) });
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      const rows = url.searchParams.get('excludeBaskets') === '1' ? [ordered] : [linked, ordered];
      return route.fulfill({ json: items(rows.filter(row => !status || status.split(',').includes(row.status))) });
    }
    if (path === '/api/supply/baskets/request-move') {
      const body = route.request().postDataJSON();
      moves.push(body);
      const from = body.source.id === source.id ? source : target;
      const to = from === source ? target : source;
      const indexes = body.rowIndexes || [], ids = body.requestIds || [];
      to.rows.push(...from.rows.filter((_, n) => indexes.includes(n)));
      to.linkedRequests.push(...from.linkedRequests.filter(row => ids.includes(row.id)));
      from.rows = from.rows.filter((_, n) => !indexes.includes(n));
      from.linkedRequests = from.linkedRequests.filter(row => !ids.includes(row.id));
      from.revision++;
      to.revision++;
      return route.fulfill({ json: { rowIndexes: indexes, requestIds: ids } });
    }
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  const box = basket => page.locator('[data-supply-basket="' + basket.id + '"]');
  return { page, from: box(source), to: box(target), ordered, moves, errors, reads };
}

const css = locator => locator.evaluate(el => {
  const style = getComputedStyle(el);
  return [style.borderColor, style.boxShadow, style.filter, style.transform];
});
const header = card => card.locator(':scope > .k-headbar');
const row = (basket, title) => basket.locator('.request-basket-group .tcard').filter({ hasText: title });
async function point(locator, left = 0.75) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  return { x: box.x + box.width * left, y: box.y + box.height * 0.5 };
}
const colScroll = basket => basket.evaluate(el => el.closest('.col-body').scrollTop);
async function drag(page, from, to, { group = false, basket = false, receiver } = {}) {
  const target = await point(to);
  const start = await point(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 10 });
  const ghost = page.locator('.drag-ghost');
  await ghost.waitFor();
  assert.equal(await ghost.evaluate(el => el.matches('.request-basket-shell')), basket);
  assert.equal(await ghost.evaluate(el => el.matches('summary')), group);
  if (receiver) {
    await receiver.locator('xpath=self::*[contains(concat(" ", normalize-space(@class), " "), " drop ")]').waitFor();
    assert.match((await css(receiver))[1], /inset/);
  }
  await page.mouse.up();
  await ghost.waitFor({ state: 'detached' });
}

for (const theme of ['light', 'dark']) test('C335: отдельные жесты строки, группы и корзины · ' + theme, async t => {
  const { page, from, to, moves, errors, reads } = await fixture(t, theme);
  const catalog = row(from, 'Учебный каталог'), linked = row(from, 'Учебная заявка');
  const line = card => card.locator('.request-basket-position-head').first();
  await catalog.waitFor();
  assert.equal(await header(from).locator('.t-title').innerText(), supplier.supplierName);
  assert.equal(await header(to).locator('.t-title').innerText(), 'Метизы · ООО СТИЛМАН');
  await page.mouse.move(2, 2);
  const outerIdle = await css(from), rowIdle = await css(catalog);
  const at = await point(line(catalog));
  await page.mouse.move(at.x, at.y);
  assert.deepEqual(await css(from), outerIdle);
  assert.notDeepEqual(await css(catalog), rowIdle);
  await page.mouse.down();
  assert.deepEqual(await css(from), outerIdle);
  assert.notEqual((await css(catalog))[2], rowIdle[2]);
  const scroll = await colScroll(from);
  const img = line(catalog).locator('img');
  await img.evaluate(image => image.decode());
  const requestCount = reads.length;
  await page.mouse.up();
  assert.equal(await catalog.locator('img').count(), 1);
  assert.equal(await catalog.locator('[aria-controls], [role="region"]').count(), 0);
  assert.equal(await linked.locator('[aria-controls], [role="region"]').count(), 0);
  assert.equal(await from.locator('.request-basket-fold').getAttribute('aria-expanded'), 'true');
  assert.equal(await colScroll(from), scroll);
  assert.deepEqual(reads.slice(requestCount).filter(path => !path.endsWith('.svg') || path.includes('history')), []);
  const catalogLink = line(catalog).getByRole('link', { name: 'Учебный каталог' });
  assert.match(await catalogLink.getAttribute('href'), /^#stock\?open=/);

  const linkedLink = line(linked).getByRole('link', { name: /№111/ });
  await linkedLink.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/open=linked-111/);
  await page.goBack();
  await linked.waitFor();

  await drag(page, catalogLink, line(row(to, 'Соседняя позиция')), { receiver: to });
  await row(to, 'Учебный каталог').waitFor();
  assert.deepEqual(moves[0].rowIndexes, [0]);
  assert.match(await header(to).locator('.t-title').innerText(), /^Метизы · ООО СТИЛМАН, Учебный поставщик$/);
  assert.deepEqual(moves[0].requestIds, []);
  assert.equal(await row(to, 'Соседняя позиция').locator('[aria-controls]').count(), 0);
  assert.match(page.url(), /#requests/);
  await line(row(to, 'Учебный каталог')).locator('img').evaluate(image => image.decode());
  const linkedName = line(linked).getByRole('link', { name: 'Учебная заявка' });
  await drag(page, linkedName, header(to), { receiver: to });
  const movedLinked = row(to, 'Учебная заявка');
  await movedLinked.waitFor();
  assert.deepEqual(moves[1].requestIds, ['linked-111']);
  await drag(page, line(movedLinked).getByRole('link', { name: 'Учебная заявка' }), header(from), { receiver: from });
  await linked.waitFor();
  assert.deepEqual(moves[2].requestIds, ['linked-111']);
  const group = from.locator('.request-basket-group > summary');
  await group.click();
  assert.equal(await group.evaluate(el => el.parentElement.open), false);
  await drag(page, group, header(to), { group: true, receiver: to });
  assert.deepEqual(moves[3].requestIds, ['linked-111']);
  assert.equal(moves[3].rowIndexes, undefined);
  assert.equal(moves.length, 4);
  await header(from).getByText('Корзина', { exact: true }).waitFor();
  assert.equal(await header(to).locator('.t-title').innerText(), 'Метизы · ООО СТИЛМАН, Учебный поставщик');
  await row(to, 'Учебная заявка').waitFor();
  const orderedCard = page.locator('[data-basket-order]').filter({ hasText: 'Учебная заказанная' });
  const orderedLine = line(row(orderedCard, 'Учебная заказанная'));
  await orderedLine.waitFor();
  const orderedPoint = await point(orderedLine);
  await page.mouse.click(orderedPoint.x, orderedPoint.y);
  assert.equal(await orderedLine.locator('img').count(), 1);
  assert.equal(await row(orderedCard, 'Учебная заказанная').locator('[aria-controls], [role="region"]').count(), 0);
  assert.equal(await orderedCard.locator('.request-basket-fold').getAttribute('aria-expanded'), 'true');
  if (process.env.C335_MOUSE_EVIDENCE) {
    await page.mouse.move(2, 2);
    await page.screenshot({ path: process.env.C335_MOUSE_EVIDENCE + '/compact-' + theme + '.png' });
  }
  const outer = await point(header(to), 0.3);
  const otherColumn = await point(page.locator('.col[data-key="ordered"] > .col-head'));
  await page.mouse.move(outer.x, outer.y);
  await page.mouse.down();
  await page.mouse.move(otherColumn.x, otherColumn.y, { steps: 10 });
  await page.locator('.drag-ghost.request-basket-shell').waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.drag-ghost').waitFor({ state: 'detached' });
  assert.equal(moves.length, 4);
  await header(to).click({ position: { x: 10, y: 10 } });
  assert.equal(await to.locator('.request-basket-fold').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(errors, []);
});

test('C335: название остаётся текстом без доступа к складу, номер заявки открывается с клавиатуры', async t => {
  const { page, from, moves } = await fixture(t, 'light', false);
  const catalog = row(from, 'Учебный каталог'), linked = row(from, 'Учебная заявка');
  assert.equal(await catalog.getByText('Учебный каталог', { exact: true }).evaluate(el => el.tagName), 'STRONG');
  assert.equal(await linked.getByText('Учебная заявка', { exact: true }).evaluate(el => el.tagName), 'STRONG');
  await linked.getByRole('link', { name: '№111', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/open=linked-111/);
  assert.deepEqual(moves, []);
});
