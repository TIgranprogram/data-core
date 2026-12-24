import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://order-photo.invalid';
const root = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html' };
const thumb = '/uploads/c366-line-thumb.jpg', original = '/uploads/c366-line.jpg';

// Для отдельного сквозного прогона подставляем сериализованный результат ProductionOrdersService.get.
// В обычном прогоне используем минимальный пример из того же контракта.
const order = (key, contracts) => ({ key, productionNo: key, stage: 'new', orders: contracts.map(([id, photo]) => ({
  id, orderNo: id, stage: 'new', customer: 'Север',
  lines: [{ id: 'line-' + id, title: 'Качели', qty: 2, unit: 'шт', shipped: 0, matched: false, photo }],
})) });
const { withPhoto, withoutPhoto } = process.env.C366_PHOTO_RESPONSE
  ? JSON.parse(await readFile(process.env.C366_PHOTO_RESPONSE, 'utf8'))
  : { withPhoto: order('201-26', [['КП-101', null], ['КП-102', { thumb, url: original }]]), withoutPhoto: order('202-26', [['КП-103', null]]) };
const list = [withPhoto, withoutPhoto].map(({ key, productionNo, orders, stage }) => ({
  key, productionNo, stage, customers: [orders[0].customer], orderNos: orders.map(o => o.orderNo),
  orderIds: orders.map(o => o.id), lineCount: orders.length,
}));

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, { theme = 'light', missing = [], delay } = {}) {
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 }, deviceScaleFactor: 1.25, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  const errors = [], images = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const user = { id: 'reader', role: 'user', canMoney: false, sections: ['salesorders'] };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  const jpeg = await page.evaluate(() => [64, 240].map(width => {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = width * .75;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#006654'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'white'; ctx.font = width / 2 + 'px sans-serif'; ctx.fillText('2', width / 3, width / 2);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin || !['GET', 'HEAD'].includes(req.method())) {
      errors.push(req.method() + ' ' + path);
      return route.abort();
    }
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5) || 'index.html', root);
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) {
        return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
      }
      return route.fulfill({ status: 404 });
    }
    if (path.startsWith('/uploads/')) {
      images.push(path);
      if (![thumb, original].includes(path)) errors.push(path);
      return missing.includes(path) ? route.fulfill({ status: 404 }) :
        route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg[Number(path === original)], 'base64') });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/production-orders') return route.fulfill({ json: { items: list, total: list.length, counts: { active: 2, all: 2 } } });
    for (const result of [withPhoto, withoutPhoto]) {
      if (path !== '/api/production-orders/' + result.key) continue;
      reads.push(result.key);
      if (delay && result === withPhoto) await delay;
      return route.fulfill({ json: result });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#salesorders?view=table&filter=active');
  const select = result => page.getByRole('button', { name: 'Сведения · ' + result.productionNo, exact: true }).press('Enter');
  const table = page.getByRole('table', { name: 'Состав заказа' });
  const rows = table.locator('tbody tr');
  const shot = async name => {
    if (process.env.C366_PHOTO_EVIDENCE) await page.screenshot({ path: join(process.env.C366_PHOTO_EVIDENCE, name + '.png'), animations: 'disabled' });
  };
  return { page, select, table, rows, images, reads, shot };
}

async function photo(img, width) {
  await img.waitFor();
  await img.page().waitForFunction(el => el.complete && el.naturalWidth > 0, await img.elementHandle());
  assert.equal(await img.evaluate(el => el.naturalWidth), width);
}

for (const theme of ['light', 'dark', 'soft']) test('Фото второй строки без изделия, оригинал и смена заказа · ' + theme, async t => {
  const { page, select, rows, images, reads, shot } = await fixture(t, { theme });
  await select(withPhoto);
  await rows.last().waitFor();
  assert.equal(await rows.count(), 2);
  assert.deepEqual(await rows.locator('td:nth-child(2)').allTextContents(), withPhoto.orders.map(o => o.orderNo));
  assert.equal(withPhoto.orders[0].lines[0].title, withPhoto.orders[1].lines[0].title);
  assert.ok(!withPhoto.orders[1].lines[0].productId);
  assert.equal(await rows.first().locator('.mt-nopic').count(), 1);
  if (!withPhoto.orders[1].lines[0].photo) await shot(theme + '-missing');
  assert.equal(await rows.last().locator('img').count(), 1);
  await photo(rows.last().locator('img'), 64);
  assert.deepEqual(images, [thumb]);
  await shot(theme + '-preview');
  await rows.last().getByRole('button', { name: 'Открыть фото крупно' }).press('Enter');
  await photo(page.locator('.lightbox img'), 240);
  await page.keyboard.press('Escape');
  await select(withoutPhoto);
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator('img').count(), 0);
  assert.equal(await rows.locator('.mt-nopic').count(), 1);
  assert.deepEqual(images, [thumb, original]);
  await shot(theme + '-other');
  await select(withPhoto);
  await rows.last().waitFor();
  await photo(rows.last().locator('img'), 64);
  assert.deepEqual(reads, [withPhoto.key, withoutPhoto.key, withPhoto.key]);
});

for (const all of [false, true]) test('404 миниатюры в таблице и карточке · ' + (all ? 'нет обоих файлов' : 'оригинал доступен'), async t => {
  const { page, select, rows, images, shot } = await fixture(t, { missing: all ? [thumb, original] : [thumb] });
  await select(withPhoto);
  await rows.last().waitFor();
  assert.ok(withPhoto.orders[1].lines[0].photo, 'Сервис не выдал фото второй строки');
  if (all) await rows.last().locator('.mt-nopic').waitFor();
  else await photo(rows.last().locator('img'), 240);
  assert.deepEqual(images, [thumb, original]);
  await shot(all ? 'preview-empty' : 'preview-full');
  await page.getByRole('button', { name: 'Открыть заказ', exact: true }).press('Enter');
  const contracts = page.locator('aside.drawer:visible [data-order-positions] table:visible');
  const card = contracts.filter({ hasText: withPhoto.orders[1].orderNo });
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  assert.equal(await contracts.filter({ hasText: withPhoto.orders[0].orderNo }).locator('.mt-nopic').count(), 1);
  await page.waitForFunction(el => el.querySelector('.mt-nopic') || el.querySelector('img')?.naturalWidth, await card.elementHandle());
  await shot(all ? 'card-empty' : 'card-full');
  assert.equal(await card.locator('img').count(), all ? 0 : 1);
  if (!all) await photo(card.locator('img'), 240);
  assert.equal(await card.locator('.mt-nopic').count(), all ? 1 : 0);
});

test('Запоздалый ответ первого заказа не меняет фото второго', async t => {
  const delay = Promise.withResolvers();
  const { page, select, rows, images } = await fixture(t, { delay: delay.promise });
  const started = page.waitForRequest(req => req.url().endsWith('/production-orders/' + withPhoto.key));
  await select(withPhoto);
  await started;
  await select(withoutPhoto);
  await rows.first().waitFor();
  const done = page.waitForResponse(res => res.url().endsWith('/production-orders/' + withPhoto.key));
  delay.resolve();
  await (await done).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.locator('.mt-nopic').count(), 1);
  assert.deepEqual(images, []);
});
