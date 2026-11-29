import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

await withTestApp(async (origin, db, credentials) => {
  const insert = async (name, row) => (await db.collection(name).insertOne({ deletedAt: null, ...row })).insertedId;
  const title = 'Учебная скамья по договору';
  const orderId = await insert('salesorders', { orderNo: 'C036', customer: 'Учебная организация', stage: 'new' });
  const productId = await insert('products', { name: 'Учебная скамья', sku: 'СК-36' });
  const secondId = await insert('products', { name: 'Другая скамья', sku: 'СК-37' });
  const lineId = await insert('incomes', { title, orderId, productId, matchStatus: 'confirmed', matchedAt: new Date(),
    matchedBy: productId, lineNo: 1, qty: 2, amount: 120, lineType: 'product', matchingMode: 'manual', sourceLine: { lineNo: 1 },
    passportSelection: { mode: 'attachment', revision: 3 } });
  const legacy = await insert('incomes', { title: 'Старая строка', orderId, productId });
  const noProduct = await insert('incomes', { title: 'Доставка', orderId, matchStatus: 'none' });
  const issued = await insert('productpassports', { name: 'Выпущенный паспорт', incomeId: lineId, salesOrderId: orderId, productId, passportNumber: 'У-36' });
  const snapshot = await db.collection('productpassports').findOne({ _id: issued });
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(10000);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    const card = origin + '/app/#salesorders?of=orders&open=' + lineId;
    await page.goto(card);
    const more = page.getByRole('button', { name: 'Ещё действия' });
    await more.click();
    await page.getByText('Сменить изделие', { exact: true }).waitFor();
    const unlink = page.getByText('Отменить сопоставление', { exact: true });
    const command = (route, body) => page.evaluate(async ({ route, body }) => {
      const { api } = await import('/app/core/api.js');
      try { return { status: 200, value: await api(route, body ? { method: 'POST', body } : {}) }; }
      catch (error) { return { status: error.status, message: error.message }; }
    }, { route, body });
    const path = '/matching/unlink';
    const body = { lineId: String(lineId) };
    if (process.argv.includes('--before')) {
      assert.equal(await unlink.count(), 0);
      assert.equal((await command(path, body)).status, 404);
      console.log('До: в карточке есть смена изделия, нет отмены сопоставления; штатный API вернул 404.');
      return;
    }
    await unlink.click();
    const dialog = page.getByRole('dialog').last();
    await dialog.getByRole('button', { name: 'Отмена', exact: true }).click();
    assert.equal(String((await db.collection('incomes').findOne({ _id: lineId })).productId), String(productId));
    await more.click();
    await unlink.click();
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api' + path && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Снять связь' }).click();
    assert.equal((await response).status(), 200);
    await page.getByRole('button', { name: 'Выбрать изделие', exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Выбрать изделие', exact: true }).waitFor();
    const saved = await db.collection('incomes').findOne({ _id: lineId });
    for (const key of ['productId', 'matchStatus', 'matchedAt', 'matchedBy']) assert.equal(saved[key], undefined);
    assert.deepEqual([saved.title, saved.qty, saved.amount, saved.matchingMode, saved.sourceLine], [title, 2, 120, 'manual', { lineNo: 1 }]);
    assert.equal(saved.passportSelection.invalidReason, 'PRODUCT_CHANGED');
    assert.equal(saved.passportSelection.revision, 4);
    assert.equal(saved.version, 1);
    assert.deepEqual(await db.collection('productpassports').findOne({ _id: issued }), snapshot);
    const queue = async () => (await command('/matching/unmatched?orderId=' + orderId)).value.items.map(i => i.lineId);
    assert.deepEqual(await queue(), [String(lineId)]);
    await page.goto(origin + '/app/#salesorders');
    await page.locator('.ua-top summary').filter({ hasText: 'Несопоставленные' }).click();
    await page.locator('.ua-top .mq-body').getByText(title, { exact: true }).waitFor();
    assert.equal((await command(path, { lineId: String(legacy), expectedProductId: String(secondId) })).status, 409);
    assert.equal(String((await db.collection('incomes').findOne({ _id: legacy })).productId), String(productId));
    assert.equal((await command(path, { lineId: String(legacy) })).status, 200);
    assert.equal((await command(path, { lineId: String(noProduct) })).status, 409);
    assert.equal((await db.collection('incomes').findOne({ _id: noProduct })).matchStatus, 'none');
    await command('/matching/confirm', { ...body, productId: String(secondId) });
    assert.equal((await command(path, { ...body, expectedProductId: String(productId) })).status, 409);
    assert.equal(String((await db.collection('incomes').findOne({ _id: lineId })).productId), String(secondId));
    await db.collection('salesorders').updateOne({ _id: orderId }, { $set: { activeArchiveVersion: 1 } });
    assert.equal((await command(path, body)).status, 409);
    assert.equal((await command(path, { lineId: String(new orderId.constructor()) })).status, 404);
    console.log('После: отмена и повторное открытие, очередь, историческая позиция, чужая замена и архив, источник, паспорт и «Не изделие» проверены.');
    if (process.argv.includes('--openapi')) {
      const root = new URL('../../../../', import.meta.url);
      const require = createRequire(new URL('backend/package.json', root));
      const read = path => fileURLToPath(new URL(path, root));
      const out = spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'), read('backend/src/export-openapi.ts'), read('tools/logs/c036-openapi.json')], { stdio: 'inherit', windowsHide: true });
      assert.equal(out.status, 0);
    }
  } finally { await browser.close(); }
});
