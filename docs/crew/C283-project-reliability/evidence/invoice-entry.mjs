import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

const supplier = 'Поставщик C283';
const payer = 'Плательщик C283';
const category = 'Учебные комплектующие';
const evidence = new URL('./invoice-entry/', import.meta.url);
await mkdir(evidence, { recursive: true });

await withTestApp(async (origin, db, credentials) => {
  const requests = db.collection('supplyrequests');
  const invoices = db.collection('supplyinvoices');
  const payments = db.collection('supplyinvoicepayments');
  const { insertedId: categoryId } = await db.collection('categories').insertOne({ name: category, type: 'material', deletedAt: null });
  await db.collection('materials').insertMany([
    { name: 'Болт учебный', article: 'OR1', unit: 'шт', categoryId, deletedAt: null },
    { name: 'Шайба учебная', article: 'OR2', unit: 'шт', categoryId, deletedAt: null },
  ]);
  await db.collection('organizations').insertMany([
    { name: supplier, inn: '0000000007', isSupplier: true, deletedAt: null },
    { name: payer, inn: '0000000018', isOurCompany: true, deletedAt: null },
  ]);
  const { insertedId } = await requests.insertOne({ title: 'Ранее введённая строка', status: 'ordered', invoiceNo: 'УЧ-СТАРЫЙ', qty: 2, deletedAt: null });
  const legacy = await requests.findOne({ _id: insertedId });
  const counts = async no => [await invoices.countDocuments({ no }), await requests.countDocuments({ invoiceNo: no })];

  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(12000);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });

    const form = page.locator('.inv');
    const save = page.getByRole('button', { name: 'Сохранить', exact: true });
    async function open(paste) {
      await page.goto(origin + '/app/#requests');
      await page.getByTitle('Остальные действия', { exact: true }).click();
      await page.getByText(paste ? 'Заявки из таблицы' : 'Счёт без заявок', { exact: true }).click();
      await form.waitFor();
    }
    async function header(no) {
      await form.getByPlaceholder('например: 01097').fill(no);
      await form.locator('.inv-head label').filter({ hasText: 'Поставщик' }).locator('input').fill(supplier);
    }
    async function pasteLine() {
      await form.locator('.paste-area').fill('Артикул\tНаименование\tКоличество\tЦена\tСумма\nOR2\tШайба учебная\t3\t25\t75');
      await form.getByRole('button', { name: 'Разобрать и найти в базе' }).click();
      await form.getByText(/Разобрано строк: 1/).waitFor();
      await form.locator('.inv-row').getByLabel('Категория', { exact: true }).fill(category);
    }
    async function card(no, qty, total) {
      await page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('of') === 'invoicecard');
      const invoice = await invoices.findOne({ no });
      assert.ok(invoice);
      assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('open'), String(invoice._id));
      assert.deepEqual(await counts(no), [1, 1]);
      const lines = await requests.find({ invoiceId: invoice._id }).toArray();
      assert.equal(lines.length, 1);
      assert.equal(lines[0].qty, qty);
      assert.equal(lines[0].priceHint, total);
      return { invoice, line: lines[0] };
    }
    async function reopen(no) {
      await page.reload();
      await page.getByText('Счёт № ' + no, { exact: true }).first().waitFor();
    }
    const manual = 'УЧ-РУЧНОЙ';
    await open(false);
    assert.deepEqual(await counts(manual), [0, 0]);
    await save.click();
    await page.locator('.form-error').filter({ hasText: /выберите поставщика/i }).waitFor();
    assert.deepEqual(await counts(manual), [0, 0]);
    await header(manual);
    const row = form.locator('.inv-row');
    await row.getByLabel('Категория', { exact: true }).fill(category);
    await row.getByLabel('Позиция', { exact: true }).fill('Болт учебный');
    await row.getByLabel('Количество', { exact: true }).fill('2');
    await row.locator('.inv-main > label').nth(2).locator('input').fill('150');
    const route = '**/api/supply/invoices';
    await page.route(route, r => r.request().method() === 'POST'
      ? r.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ message: 'Учебный отказ при создании счёта' }) })
      : r.continue());
    await save.click();
    await page.locator('.form-error').filter({ hasText: /Учебный отказ/ }).waitFor();
    assert.deepEqual(await counts(manual), [0, 1]);
    const partial = await requests.findOne({ invoiceNo: manual });
    await page.unroute(route);
    await save.click();
    const saved = await card(manual, 2, 150);
    assert.equal(String(saved.line._id), String(partial._id));
    await reopen(manual);
    await page.screenshot({ path: fileURLToPath(new URL('invoice-light.png', evidence)) });

    const table = 'УЧ-ТАБЛИЦА';
    await page.evaluate(() => localStorage.setItem('dc-theme', 'dark'));
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.reload();
    await open(true);
    assert.deepEqual(await counts(table), [0, 0]);
    await header(table);
    await pasteLine();
    await form.locator('.inv-head select').selectOption({ label: payer });
    await form.getByRole('button', { name: 'Оплачено', exact: true }).click();
    await save.click();
    const { invoice } = await card(table, 3, 75);
    const date = page.locator('input[name=date]');
    await date.waitFor();
    assert.equal(await payments.countDocuments({ invoiceId: invoice._id }), 0);
    await date.fill('2026-10-15');
    await page.locator('.toasts > *').first().waitFor({ state: 'hidden' });
    await page.screenshot({ path: fileURLToPath(new URL('payment-dark.png', evidence)) });
    const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/payments'));
    await page.getByRole('button', { name: 'Сохранить оплату', exact: true }).click();
    assert.ok((await response).ok());
    const payment = await payments.findOne({ invoiceId: invoice._id });
    assert.equal(payment.date, '2026-10-15');
    assert.equal(payment.amount, 75);
    assert.equal(await payments.countDocuments({ invoiceId: invoice._id }), 1);
    await reopen(table);

    for (const [no, quantity, amount] of [[manual, 2, 150], [table, 3, 75]]) {
      await page.goto(origin + '/app/#requests');
      await page.getByRole('tab', { name: 'Счета', exact: true }).click();
      const list = page.getByRole('table', { name: 'Счета поставщиков' });
      for (const number of [manual, table]) {
        const link = list.getByRole('link', { name: 'Счёт № ' + number, exact: true });
        await link.waitFor();
        assert.equal(await link.count(), 1);
      }
      await list.getByRole('link', { name: 'Счёт № ' + no, exact: true }).click();
      await card(no, quantity, amount);
      await page.locator('.drawer').getByText('Счёт № ' + no, { exact: true }).first().waitFor();
    }

    const previous = await requests.countDocuments();
    const headers = await invoices.countDocuments();
    await open(true);
    await header('');
    await pasteLine();
    await save.click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(await requests.countDocuments(), previous + 1);
    assert.equal(await invoices.countDocuments(), headers);
    const plain = await requests.findOne({ title: 'Шайба учебная', invoiceId: null });
    assert.equal(plain?.status, 'ordered');
    assert.deepEqual(await requests.findOne({ _id: insertedId }), legacy);
    console.log('ЗА-11 PASS · 2 отдельных входа, повтор на прежней строке, оба счёта открыты из вкладки «Счета», выбранная дата платежа, заявка без номера, историческая строка.');
  } finally {
    await browser.close();
  }
});
