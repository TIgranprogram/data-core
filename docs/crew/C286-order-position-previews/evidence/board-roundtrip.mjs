// Доска с реальным ответом Nest. База, пользователь и вложения только учебные.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';

const root = new URL('../../../../', import.meta.url);
const require = createRequire(new URL('backend/package.json', root));
await withTestApp(async (origin, db, credentials) => {
  const { ObjectId } = require('mongoose').mongo;
  const login = { username: credentials.TEST_ADMIN_USERNAME, password: credentials.TEST_ADMIN_PASSWORD };
  const auth = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(login) });
  assert.equal(auth.status, 200);
  const { access } = await auth.json();
  const headers = { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' };
  const order = await fetch(origin + '/api/salesorders', { method: 'POST', headers, body: JSON.stringify({ orderNo: 'Д-C286', productionNo: '24-26', customer: 'Учебный заказчик' }) });
  assert.equal(order.status, 201);
  const orderId = new ObjectId((await order.json()).id);
  const art = ['swing', 'slide', 'sport-goal', 'workout'];
  const photos = art.map(name => ({ _id: new ObjectId(), storageUrl: '/uploads/' + name + '.webp', variant: 'original', deletedAt: null }));
  await db.collection('photos').insertMany(photos);
  const lines = Array.from({ length: 10 }, (_, i) => ({
    _id: new ObjectId(), orderId, lineNo: i + 1, title: 'Позиция ' + (i + 1), qty: 1, unit: 'шт',
    photoIds: i === 4 ? [] : [photos[i % photos.length]._id], createdAt: new Date(), deletedAt: null,
  }));
  await db.collection('incomes').insertMany(lines);
  const expected = lines.flatMap((row, i) => row.photoIds.length ? [photos[i % photos.length].storageUrl] : []);
  const response = await fetch(origin + '/api/production-orders?linePreviews=1', { headers });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).items.find(row => row.productionNo === '24-26')?.positionThumbs, expected);
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    // Подставляем только байты учебных изображений. Списки, права, вход и данные заказа обслуживает сервер.
    await page.route(origin + '/uploads/*.webp', async route => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1);
      assert.ok(art.some(key => key + '.webp' === name));
      await route.fulfill({ contentType: 'image/webp', body: await readFile(new URL('backend/pwa/ui/catalog-art/categories/' + name, root)) });
    });
    await page.goto(origin + '/app/#salesorders?view=board');
    await page.locator('input[name=username]').fill(login.username);
    await page.locator('input[name=password]').fill(login.password);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    await page.goto(origin + '/app/#salesorders?view=board');
    const card = page.locator('.tcard').filter({ hasText: 'Заказ № 24-26' });
    await card.locator('img').nth(8).waitFor();
    assert.deepEqual(await card.locator('img').evaluateAll(imgs => imgs.map(img => img.getAttribute('src'))), expected);
    const counts = await card.locator('img').evaluateAll(imgs => Object.values(imgs.reduce((rows, img) => {
      const y = Math.round(img.getBoundingClientRect().y);
      rows[y] = (rows[y] || 0) + 1;
      return rows;
    }, {})));
    assert.deepEqual(counts, [4, 4, 1]);
    console.log('Десять позиций: API и доска показали девять миниатюр в исходном порядке, ряды 4 + 4 + 1.');
  } finally { await browser.close(); }
  if (process.argv.includes('--openapi')) {
    const output = fileURLToPath(new URL('tools/logs/c286-openapi.json', root));
    execFileSync(process.execPath, ['-r', require.resolve('ts-node/register'), fileURLToPath(new URL('backend/src/export-openapi.ts', root)), output], { windowsHide: true });
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), JSON.parse(await readFile(new URL('docs/openapi.json', root), 'utf8')));
    console.log('Публичная схема совпала с выгрузкой работающего сервера.');
  }
});
