import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import request from 'supertest';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';

const { chromium } = require('../../../tools/design-checks/node_modules/playwright-core');
const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

describe('C296: браузер → API → отдельная MongoDB', () => {
  let ctx: TestContext | undefined;
  afterAll(async () => { await ctx?.cleanup(); });

  it('вводит две суммы в счёте из 13 строк и перечитывает их после обновления страницы', async () => {
    ctx = await createTestApp({ strictValidation: true });
    const token = await loginAsAdmin(ctx.app);
    const server = ctx.app.getHttpServer();
    const auth = authHeader(token.access);
    const ids: string[] = [];
    for (let i = 0; i < 13; i++) {
      const created = await request(server).post('/api/supply/requests').set(auth).send({
        title: `Учебная позиция ${i + 1}`, qty: i + 1, unit: 'шт', supplierName: 'Учебный поставщик C296',
      }).expect(201);
      ids.push(created.body.id);
    }
    const created = await request(server).post('/api/supply/invoices').set(auth).send({ requestIds: ids }).expect(201);
    const invoice = created.body.items[0];
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    const browser = await chromium.launch({ executablePath: [
      process.env.DESIGN_BROWSER, process.env.EDGE,
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      '/usr/bin/google-chrome', '/usr/bin/chromium',
    ].find((candidate: string | undefined) => candidate && require('node:fs').existsSync(candidate)), headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
      const errors: string[] = [];
      page.on('pageerror', (error: Error) => errors.push(error.message));
      await page.addInitScript(({ access }: { access: string }) => {
        localStorage.setItem('dca_access', access);
        localStorage.setItem('dca_refresh', 'fixture');
        localStorage.setItem('dca_user', JSON.stringify({ role: 'admin', canMoney: true, sections: ['requests'] }));
      }, { access: token.access });
      await page.route('**/app/**', async (route: any) => {
        const path = new URL(route.request().url()).pathname.slice('/app/'.length) || 'index.html';
        if (path.includes('..')) return route.abort();
        try { return await route.fulfill({ contentType: mime[extname(path)] || 'application/octet-stream', body: await readFile(resolve(process.cwd(), 'pwa', path)) }); }
        catch { return route.fulfill({ status: 404 }); }
      });
      await page.goto(`${origin}/app/#requests?of=invoicecard&open=${invoice.id}`);
      const drawer = page.getByRole('dialog');
      await drawer.getByRole('button', { name: 'Ещё действия' }).click();
      await drawer.getByRole('menuitem', { name: 'Внести суммы позиций' }).click();
      const amounts = drawer.getByRole('table', { name: 'Ввод сумм позиций счёта' }).locator('input[type="number"]');
      await amounts.first().waitFor();
      expect(await amounts.count()).toBe(13);
      await amounts.nth(0).fill('123.45');
      await amounts.nth(0).press('Tab');
      expect(await amounts.nth(1).evaluate((node: HTMLElement) => node === document.activeElement)).toBe(true);
      await amounts.nth(1).fill('50');
      await drawer.getByRole('button', { name: 'Сохранить суммы' }).click();
      await drawer.getByText('173,45 ₽').first().waitFor();
      await page.reload();
      await drawer.getByText('173,45 ₽').first().waitFor();
      const reread = await request(server).get(`/api/supply/invoices/${invoice.id}`).set(auth).expect(200);
      expect(reread.body.amount).toBe(173.45);
      expect(reread.body.requests.find((row: { id: string }) => row.id === ids[0]).lineAmount).toBe(123.45);
      expect(reread.body.requests.find((row: { id: string }) => row.id === ids[1]).lineAmount).toBe(50);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  });
});
