import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Types } from 'mongoose';
import request from 'supertest';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';

const { chromium } = require('../../../tools/design-checks/node_modules/playwright-core');
const mime: Record<string, string> = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };

describe('C308 · привязка поставщицкого счёта в браузере с реальным API', () => {
  let ctx: TestContext;
  afterEach(async () => { await ctx?.cleanup(); });

  it.each([false, true])('услуга, реквизит и вид сохранены; два прихода и две оплаты сходятся (НДС сверху %s)', async (taxed) => {
    const total = taxed ? 1370 : 1150;
    ctx = await createTestApp({ strictValidation: true });
    const db = ctx.connection.db!;
    const server = ctx.app.getHttpServer();
    const api = request(server);
    const token = await loginAsAdmin(ctx.app);
    const auth = authHeader(token.access);
    const supplier = new Types.ObjectId(), payer = new Types.ObjectId();
    await db.collection('organizations').insertMany([
      { _id: supplier, name: 'Поставщик формы C308', inn: '9900308301' },
      { _id: payer, name: 'Плательщик формы C308', inn: '9900308302', isOurCompany: true },
    ]);
    const type = 'Счёт-договор C308';
    await db.collection('dict_values').insertOne({ dict: 'invoiceTypes', name: type, deletedAt: null });
    const material = (await api.post('/api/stock/items').set(auth).send({ name: 'Болт C308', categoryName: 'Крепёж', unit: 'шт' }).expect(201)).body;
    const line = (await api.post('/api/supply/requests').set(auth).send({ title: 'Болт C308', materialId: material.id,
      supplierId: String(supplier), qty: 10, unit: 'шт' }).expect(201)).body;
    const basketPath = '/api/supply/baskets';
    const basket = (await api.post(basketPath).set(auth).send({ rows: [], name: 'Корзина C308' }).expect(201)).body;
    await api.post(basketPath + '/request-move').set(auth).send({ target: { id: basket.id, revision: basket.revision }, requestIds: [line.id] }).expect(200);
    const linked = (await api.get(basketPath + '/' + basket.id).set(auth).expect(200)).body;
    const operation = (await api.post(basketPath + '/' + basket.id + '/order').set(auth)
      .send({ revision: linked.revision, operationId: randomUUID(), selection: 'all', items: [], requestIds: [line.id] }).expect(200)).body;
    const id = operation.invoiceIds[0], invoicePath = '/api/supply/invoices/' + id;
    const browser = await chromium.launch({ executablePath: [process.env.DESIGN_BROWSER, process.env.EDGE, '/usr/bin/google-chrome',
      '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
      .find((path): path is string => !!path && existsSync(path)), headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
      page.setDefaultTimeout(7500);
      const errors: string[] = [];
      page.on('pageerror', (err: Error) => errors.push(err.message));
      await page.addInitScript(({ access }: { access: string }) => {
        localStorage.setItem('dca_access', access);
        localStorage.setItem('dca_refresh', 'fixture');
        localStorage.setItem('dca_user', JSON.stringify({ role: 'admin', canMoney: true, requestCartCreate: true, sections: ['requests'] }));
      }, { access: token.access });
      // Интерфейс загружается из точной рабочей копии. Все /api идут в настоящий NestJS.
      await page.route('**/app/**', async (route: any) => {
        const part = new URL(route.request().url()).pathname.slice('/app/'.length) || 'index.html';
        if (part.includes('..')) return route.abort();
        try { await route.fulfill({ contentType: mime[extname(part)] || 'application/octet-stream', body: await readFile(resolve('pwa', part)) }); }
        catch { await route.fulfill({ status: 404 }); }
      });
      const origin = 'http://127.0.0.1:' + server.address().port;
      await page.goto(origin + '/app/#requests?view=board');
      await page.getByRole('button', { name: 'Привязать счёт', exact: true }).click();
      const panel = page.getByRole('dialog');
      const table = panel.getByRole('table', { name: 'Товары счёта' });
      await panel.getByLabel('№ счёта', { exact: true }).fill('C308-ИТОГ');
      await panel.getByLabel('Дата счёта', { exact: true }).fill('2026-10-01');
      await panel.getByLabel('На кого счёт', { exact: true }).selectOption(String(payer));
      await panel.getByLabel('Вид счёта', { exact: true }).selectOption(type);
      await table.getByRole('textbox', { name: 'Сумма строки: Болт C308' }).fill('1000');
      if (taxed) {
        const details = panel.locator('summary').filter({ hasText: 'Валюта и НДС' });
        await details.click();
        await panel.locator('[name="vatMode"]').selectOption('excluded');
        await panel.locator('[name="vatRate"]').selectOption('22');
        await details.click();
      }
      await table.getByRole('button', { name: 'Добавить доставку' }).click();
      if (taxed) await table.getByText('Доставка, включая НДС', { exact: true }).waitFor();
      await table.getByLabel('Стоимость доставки').fill('150');
      expect((await table.locator('tfoot').innerText()).replace(/\s/g, '')).toContain(total + ',00₽');
      await panel.getByRole('button', { name: 'Добавить поле' }).click();
      await panel.getByLabel('Название поля').fill('Контакт на объекте');
      await panel.getByLabel('Значение поля').fill('Учебный контакт');
      const response = page.waitForResponse((res: any) => res.url().endsWith(invoicePath) && res.request().method() === 'PATCH');
      await panel.getByRole('button', { name: 'Привязать счёт', exact: true }).click();
      const written = await response;
      expect({ status: written.status(), body: (await written.json()).message }).toEqual({ status: 200, body: undefined });
      const get = async () => (await api.get(invoicePath).set(auth).expect(200)).body;
      expect(await get()).toMatchObject({ id, status: 'issued', amount: total, balanceDue: total, deliveryAmount: 150, extraFields: [{ name: 'Контакт на объекте', value: 'Учебный контакт' }],
        requests: [{ id: line.id, invoiceType: type, lineAmount: total - 150, unitPrice: (total - 150) / 10 }] });
      await page.goto(origin + '/app/#requests?of=invoicecard&open=' + id);
      await panel.locator('summary').filter({ hasText: 'Реквизиты' }).click();
      await panel.getByText(type, { exact: true }).waitFor();
      await panel.getByText('Учебный контакт', { exact: true }).waitFor();
      await panel.getByText('Стоимость доставки', { exact: true }).waitFor();
      const pay = (amount: number, date: string) => api.post(invoicePath + '/payments').set(auth).send({ amount, date, clientUid: randomUUID() }).expect(200);
      await pay(400, '2026-10-02');
      expect(await get()).toMatchObject({ paidAmount: 400, balanceDue: total - 400 });
      const itemBalance = async () => (await api.get('/api/stock/items/' + material.id).set(auth).expect(200)).body.quantity;
      await api.post('/api/supply/requests/' + line.id + '/receive').set(auth).send({ qty: 4, partial: true, clientUid: randomUUID() }).expect(200);
      expect(await itemBalance()).toBe(4);
      await api.post(invoicePath + '/receive').set(auth).send({ requestIds: [line.id] }).expect(200);
      expect(await itemBalance()).toBe(10);
      await pay(total - 400, '2026-10-03');
      expect(await get()).toMatchObject({ paidAmount: total, balanceDue: 0, requests: [{ id: line.id, receivedQty: 10 }] });
      expect(await db.collection('stockmovements').countDocuments({ type: 'in', deletedAt: null })).toBe(2);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 90000);
});
