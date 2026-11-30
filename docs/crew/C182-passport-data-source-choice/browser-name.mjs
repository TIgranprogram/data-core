// Проверка C182 в настоящем Рабочем месте. Нужен одноразовый локальный Mongo rs0 на порту 27382.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser } from '../../../tools/browser-path.mjs';

const backend = fileURLToPath(new URL('../../../backend/', import.meta.url));
const evidence = fileURLToPath(new URL('./evidence/order-name/', import.meta.url));
const req = createRequire(join(backend, 'package.json'));
const { chromium } = createRequire(new URL('../../../tools/design-checks/package.json', import.meta.url))('playwright-core');
const dbName = 'datacore-test-c182-browser';
const work = await mkdtemp(join(tmpdir(), 'c182-browser-'));
const productName = 'Секция ограждения 1420x1900';
const orderTitle = 'Секция ограждения 1420×1900(h) мм, порошковая окраска';
const newName = 'Секция ограждения 1420×1900 мм, графит';
const theme = process.argv[2] || 'soft';
assert.ok(['soft', 'dark'].includes(theme));
process.chdir(work); // API читает конфигурацию только этой пустой тестовой папки.
Object.assign(process.env, {
  MONGO_DB_TEST: dbName, MONGO_DB: dbName,
  MONGO_URI: 'mongodb://127.0.0.1:27382/' + dbName + '?replicaSet=rs0&directConnection=true',
  NODE_ENV: 'test', LOG_LEVEL: 'error', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'c182-fixture-only',
  JWT_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  UPLOAD_DIR: work, DISABLE_THROTTLE: '1',
});
req('ts-node').register({ project: join(backend, 'tsconfig.json'), files: true });
req('reflect-metadata');
const { createTestApp } = req('./test/setup/test-db.ts');
const { TEST_ADMIN_USERNAME, TEST_ADMIN_PASSWORD } = req('./test/setup/admin.fixture.ts');
const express = req('express');

async function seed(db) {
  assert.equal(db.databaseName, dbName);
  await db.collection('productpassports').createIndex({ creationScopeKey: 1 }, { unique: true, sparse: true });
  const insert = async (collection, row) => (await db.collection(collection).insertOne({ ...row, deletedAt: null })).insertedId;
  const firm = await insert('organizations', { name: 'Учебная мастерская', inn: '2310000182', isOurCompany: true });
  // Учебный чертёж нужен для штатной проверки готовности и выпуска позиции.
  const overview = await insert('photos', { storageUrl: '/uploads/fence.png', mimeType: 'image/png' });
  const bars = Array.from({ length: 13 }, (_, n) => '<path d="M' + (52 + n * 15) + ' 40v205"/>').join('');
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="white"/>'
    + '<g stroke="#39464e" stroke-width="3"><path fill="none" d="M40 255V30h205v225M40 45h205M40 240h205"/>' + bars + '</g></svg>';
  await req('sharp')(Buffer.from(drawing)).png().toFile(join(work, 'fence.png'));
  await insert('dict_values', { dict: 'passportCategories', code: 'BLG', name: 'Благоустройство',
    serviceLifeYears: 5, warrantyMonths: 12, requiredImages: 'mounting' });
  const installation = await insert('dict_values', { dict: 'passportInstall', code: 'anchor', name: 'Анкерное крепление', schemesMounting: [overview] });
  for (const category of ['BLG', 'ALL_V2']) await insert('passporttemplates', { category, version: 1, isActive: true,
    sections: [{ key: 'general', title: 'Эксплуатация', paragraphs: ['Осматривать крепления секции.'] }], tables: [] });
  const product = await insert('products', { name: productName, sku: '3301', dimensions: { length: 1420, width: 40, height: 1900, unit: 'мм' },
    weightKg: 25, purpose: 'Для ограждения площадки.', mainPhotoId: overview,
    passportDefaults: { passportCategory: 'BLG', installationTypeId: installation,
      simpleDescription: { text: 'Секция ограждения с вертикальными прутьями.', partIds: [] } } });
  await insert('productphotos', { productId: product, purpose: 'passport', kind: 'overview', photoId: overview });
  const order = await insert('salesorders', { orderNo: '36-26', productionNo: '36-26', customer: 'Учебный заказчик', companyId: firm });
  for (const lineNo of [3, 4]) await insert('incomes', { orderId: order, productId: product, title: orderTitle, qty: 2, lineNo });
  return { order, product };
}

let ctx, server, browser, page;
try {
  ctx = await createTestApp({ strictValidation: true });
  const db = ctx.connection.db;
  const { order, product } = await seed(db);
  const web = express();
  web.use('/app', express.static(join(backend, 'pwa')));
  web.use('/uploads', express.static(work));
  web.use(ctx.app.getHttpAdapter().getInstance());
  server = createServer(web);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const route = origin + '/app/#docs?tab=orders&of=orderpass&open=' + order;
  await mkdir(evidence, { recursive: true });
  browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  await page.addInitScript(value => localStorage.setItem('dc-theme', value), theme);
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  const shot = async name => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(evidence, theme + '-' + name + '.png'), animations: 'disabled' });
  };
  const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
  const drawer = page.locator('.drawer:visible').last();
  const group = page.locator('.do-group').filter({ hasText: 'Заказ № 36-26' });
  const groupReady = async () => {
    await group.getByText('Готово 2 из 2', { exact: true }).waitFor();
    const toggle = group.locator('.do-group-head');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const names = group.locator('.do-name');
    assert.equal(await names.count(), 2);
    assert.deepEqual((await names.allTextContents()).map(n => n.trim()).sort(),
      [newName + ' № 1', productName + ' № 2'].sort());
  };
  const cover = page.locator('.bk-cover .bk-pname');
  const title = (n, value) => drawer.locator('summary .form-sec-t').filter({ hasText: n + ' · ' + value });
  const namesInPlan = async first => {
    for (const [n, value] of [[3, first], [4, productName]]) {
      const row = title(n, value);
      await row.waitFor();
      assert.equal((await row.innerText()).split('\n')[0].trim(), n + ' · ' + value);
    }
  };
  await page.goto(route);
  await page.getByLabel('Логин').fill(TEST_ADMIN_USERNAME);
  await page.getByLabel('Пароль', { exact: true }).fill(TEST_ADMIN_PASSWORD);
  await btn(page, 'Войти').click();
  await namesInPlan(productName);
  assert.equal(await drawer.getByText('Готов к выпуску', { exact: true }).count(), 2);
  await shot('01-order');
  await btn(drawer, 'Править шаблон').first().click();
  assert.equal(await cover.textContent(), productName);
  await cover.click();
  const field = page.getByRole('textbox', { name: /Название в этом паспорте/ });
  await btn(page, 'Взять из позиции заказа').click();
  assert.equal(await field.inputValue(), orderTitle);
  await field.fill(newName);
  await shot('02-edit');
  await btn(page, 'Сохранить в этом паспорте').click();
  await cover.filter({ hasText: newName }).waitFor();
  await btn(page, 'Закрыть книжку').click();
  await namesInPlan(newName);
  await group.getByText('Готово 0 из 1', { exact: true }).waitFor();
  await page.reload();
  await namesInPlan(newName);
  await btn(drawer, 'Открыть черновик').click();
  assert.equal(await cover.textContent(), newName);
  await btn(page, 'Закрыть книжку').click();
  await btn(drawer, 'Выпустить готовые (2)').click();
  await drawer.getByText('Выпущен', { exact: true }).nth(1).waitFor();
  await namesInPlan(newName);
  // Общая оболочка перечитывает список после 300 мс тишины. Условие проверяет видимый результат.
  await groupReady();
  await btn(drawer, 'Изменить паспорт').first().click();
  assert.equal(await cover.textContent(), newName);
  await shot('03-cover');
  await btn(page, 'Закрыть книжку').click();
  await namesInPlan(newName);
  await btn(drawer, 'Изменить паспорт').nth(1).click();
  assert.equal(await cover.textContent(), productName);
  await btn(page, 'Закрыть книжку').click();
  await namesInPlan(newName);
  await shot('04-list');
  await btn(drawer, 'Печать паспортов…').click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /Печать паспортов заказа/ }) });
  const first = dialog.getByRole('checkbox', { name: new RegExp('^3 · ' + newName + ' · № ') });
  const second = dialog.getByRole('checkbox', { name: new RegExp('^4 · ' + productName + ' · № ') });
  assert.equal(await first.isChecked(), true);
  assert.equal(await second.isChecked(), true);
  await shot('05-print');
  const pdfBytes = [];
  for (const [line, exclude] of [[3, second], [4, first]]) {
    if (line === 4) await btn(drawer, 'Печать паспортов…').click();
    await exclude.uncheck();
    await dialog.getByText('Файл A5', { exact: true }).click();
    const download = page.waitForEvent('download');
    await btn(dialog, 'Скачать PDF').click();
    const file = await download;
    assert.equal(await file.failure(), null);
    const pdf = await readFile(await file.path());
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    pdfBytes.push(pdf.length);
    if (theme === 'dark') await file.saveAs(join(evidence, 'line-' + line + '-a5.pdf'));
  }
  await btn(drawer, 'Закрыть').click();
  await drawer.waitFor({ state: 'hidden' });
  await groupReady();
  await shot('06-orders-closed');
  await page.reload();
  await groupReady();
  const rows = await db.collection('productpassports').find({ salesOrderId: order }).toArray();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.name).sort(), [newName, productName].sort());
  assert.ok(rows.every(r => r.status === 'issued'));
  assert.equal((await db.collection('products').findOne({ _id: product })).name, productName);
  assert.deepEqual(await db.collection('incomes').distinct('title', { orderId: order }), [orderTitle]);
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ result: 'PASS', theme, browser: browser.version(), viewport: await page.viewportSize(),
    names: rows.map(r => r.name), pdfBytes, orderNo: '36-26' }));
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-7000));
  throw error;
} finally {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await ctx?.cleanup();
  process.chdir(backend);
  await rm(work, { recursive: true, force: true });
}
