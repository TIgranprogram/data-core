import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

const legacy = process.argv.includes('--before');
await withTestApp(async (origin, db, credentials) => {
  const insert = async (collection, doc) => (await db.collection(collection).insertOne({ deletedAt: null, ...doc })).insertedId;
  const warehouseId = await insert('warehouses', { name: 'Учебный склад', type: 'main', isDefault: true, isActive: true });
  const categoryId = await insert('categories', { name: 'Крепёж C283', type: 'material' });
  const lots = [];
  for (const [index, name] of ['Болт учебный', 'Болт короткий'].entries()) {
    const materialId = await insert('materials', { name, article: 'УЧ-' + index, unit: 'шт', materialKind: 'purchased', categoryId });
    await insert('storageitems', { warehouseId, materialId, quantity: 10, reservedQty: 0 });
    lots.push({ materialId, name, qty: index + 1 });
  }
  const makeOrder = async (orderNo, customer) => {
    const orderId = await insert('salesorders', { orderNo, customer, title: customer, stage: 'production' });
    const lineId = await insert('incomes', { orderId, lineNo: 1, title: 'Сборка ' + customer, qty: 1 });
    return { orderId, lineId, customer };
  };
  const first = await makeOrder('283А', 'Альфа');
  const second = await makeOrder('283Б', 'Бета');
  const movements = db.collection('stockmovements');
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    await page.goto(origin + '/app/#stock');
    await page.getByRole('button', { name: 'Выдать материалы' }).click();
    const panel = page.locator('.drawer');
    const submit = panel.getByRole('button', { name: 'Выдать всё', exact: true });
    await panel.getByText('Под заказ', { exact: true }).click();
    const pickOrder = async order => {
      await panel.getByLabel('Заказ', { exact: true }).fill(order.customer);
      await page.getByRole('option', { name: new RegExp(order.customer) }).first().click();
    };
    const failure = route => route.fulfill({ status: 503, json: { message: 'Учебный сбой списка позиций' } });
    const firstLookup = '**/salesorders/' + first.orderId + '/lines-lookup';
    await page.route(firstLookup, failure);
    await pickOrder(first);
    await panel.getByText(/Позиции не загрузились/).waitFor();
    await panel.getByPlaceholder('Название или размер').fill('Болт');
    for (const item of lots) await panel.getByLabel('Сколько: ' + item.name, { exact: true }).fill(String(item.qty));
    const posts = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/stock/batch')) posts.push(request.postDataJSON()); });
    const batchResponse = () => page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/stock/batch'));
    if (legacy) {
      const response = batchResponse();
      await submit.click();
      assert.equal((await response).status(), 201);
      assert.equal(posts.length, 1);
      assert.equal(posts[0].salesOrderId, String(first.orderId));
      assert.equal(posts[0].salesOrderLineId, undefined);
      assert.equal(await movements.countDocuments({ type: 'out', salesOrderId: first.orderId, salesOrderLineId: null }), 2);
      console.log('ВЫД.1 ДО · список позиций вернул 503, отправлена выдача на весь заказ и записаны два движения.');
      return;
    }
    await submit.click();
    await page.locator('.toasts').getByText(/позиции заказа/i).first().waitFor();
    assert.equal(posts.length, 0);
    assert.equal(await movements.countDocuments({ type: 'out' }), 0);
    await page.locator('.toasts > *').first().waitFor({ state: 'hidden' });
    await panel.getByText(/Позиции не загрузились/).evaluate(node => node.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: fileURLToPath(new URL('stock-issue-retry.png', import.meta.url)), animations: 'disabled' });
    await page.unroute(firstLookup, failure);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(firstLookup, async route => { started.resolve(); await release.promise; await failure(route); });
    await panel.getByRole('button', { name: 'Повторить', exact: true }).click();
    await started.promise;
    await panel.getByRole('button', { name: 'Сменить заказ', exact: true }).click();
    await pickOrder(second);
    release.resolve();
    await panel.getByRole('option', { name: /Сборка Бета/ }).click();
    const response = batchResponse();
    await submit.click();
    assert.equal((await response).status(), 201);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].salesOrderId, String(second.orderId));
    assert.equal(posts[0].salesOrderLineId, String(second.lineId));
    const saved = await movements.find({ type: 'out' }).toArray();
    assert.equal(saved.length, 2);
    assert.equal(String(saved[0].batchId), String(saved[1].batchId));
    await page.evaluate(() => localStorage.setItem('dc-theme', 'dark'));
    const journal = await context.newPage();
    await journal.setViewportSize({ width: 1024, height: 900 });
    journal.setDefaultTimeout(12000);
    await journal.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    for (const item of lots) {
      const m = saved.find(row => String(row.materialId) === String(item.materialId));
      assert.equal(m.qty, item.qty);
      assert.equal(String(m.salesOrderId), String(second.orderId));
      assert.equal(String(m.salesOrderLineId), String(second.lineId));
      assert.equal((await db.collection('storageitems').findOne({ warehouseId, materialId: item.materialId })).quantity, 10 - item.qty);
      await journal.goto(origin + '/app/#movements');
      await journal.getByText(item.name, { exact: true }).first().click();
      await journal.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('open') === String(m._id));
      await journal.reload();
      const material = journal.locator('.drawer').getByRole('link', { name: item.name + ' →', exact: true });
      await material.waitFor();
      assert.equal(await material.getAttribute('href'), '#stock?open=' + item.materialId);
      await journal.locator('.drawer').getByText(/Сборка Бета/).first().waitFor();
      if (item === lots[0]) {
        await journal.locator('.drawer').evaluate(async node => {
          await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
        });
        await journal.screenshot({ path: fileURLToPath(new URL('stock-issue-journal.png', import.meta.url)), animations: 'disabled' });
      }
    }
    console.log('ВЫД.1 PASS · ошибка блокирует выдачу, устаревший ответ пропущен, одна операция для двух позиций, в журнале обе привязаны к выбранной позиции второго заказа.');
  } finally {
    await browser.close();
  }
});
