import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://contract-lines-paste.test';
const app = new URL('../', import.meta.url);
const orderId = '150000000000000000000001';
const contract = { id: orderId, orderNo: 'Учебный 31', customer: 'Учебный заказчик', stage: 'new' };
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function screenshot(page, name) {
  const folder = process.env.CONTRACT_PASTE_EVIDENCE;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' });
}

async function fixture(t, role) {
  const user = { id: role, role, sections: ['salesorders', 'orders'], canMoney: true };
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  const errors = [];
  const attempts = [];
  const paths = new Set();
  const lines = [{ id: 'original', title: 'Исходная позиция', unit: 'шт', qty: 1, amount: 50, lineNo: 1 }];
  let failed = false;
  let reads = 0;
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/app/')) {
      const file = url.pathname.slice(5) || 'index.html';
      try {
        return await route.fulfill({ body: await readFile(new URL(file, app)), contentType: mime[extname(file)] || 'application/octet-stream' });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (url.pathname === '/api/client-errors') return route.fulfill({ status: 204 });
    paths.add(url.pathname);
    const json = value => route.fulfill({ json: value });
    if (url.pathname === '/api/incomes' && request.method() === 'POST') {
      const body = request.postDataJSON();
      attempts.push(body);
      if (!failed && body.title === 'Вторая позиция') {
        failed = true;
        return route.fulfill({ status: 400, json: { message: 'Учебный отказ второй строки' } });
      }
      const line = { id: 'line-' + lines.length, lineNo: lines.length + 1, ...body, amount: body.qty * (body.unitPrice || 0) };
      lines.push(line);
      return route.fulfill({ status: 201, json: line });
    }
    assert.equal(request.method(), 'GET');
    if (url.pathname === '/api/auth/me') return json(user);
    if (url.pathname === '/api/salesorders/' + orderId) {
      reads++;
      return json({ ...contract, amount: lines.reduce((sum, line) => sum + line.amount, 0) });
    }
    if (url.pathname === '/api/production-orders/' + orderId) return json({ orders: [{ ...contract, lines }] });
    return json({ items: [], total: 0, counts: {}, facets: {} });
  });
  await page.goto(origin + '/app/#salesorders?of=salesorder&open=' + orderId);
  await page.getByRole('row', { name: /Исходная позиция/ }).waitFor().catch(async error => {
    assert.fail([error.message, page.url(), ...paths, (await page.locator('body').innerText()).slice(0, 1800)].join('\n'));
  });
  return { page, attempts, reads: () => reads };
}

test('договор вставляет только отмеченные строки и повторяет остаток после частичного отказа', async t => {
  const { page, attempts, reads } = await fixture(t, 'manager');
  const drawer = page.locator('.drawer');
  const paste = drawer.getByRole('button', { name: 'Вставить списком…', exact: true });
  const editor = drawer.getByLabel('Строки из Excel', { exact: true });
  await paste.click();
  await editor.fill('№\tНаименование\tЕд.\tКоличество\n\n\t\tшт\t1');
  await drawer.getByRole('button', { name: 'Проверить строки', exact: true }).click();
  await drawer.getByRole('table', { name: 'Позиции из Excel', exact: true }).getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '3', exact: true }) })
    .getByText('Строка 3: нет наименования', { exact: true }).waitFor();
  await editor.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  assert.equal(attempts.length, 0);

  await paste.click();
  await editor.fill('№;Наименование;Ед.;Количество;Цена\n1;"Первая; позиция";м;2,5;100,75\n2\tВторая позиция\tшт\t4\t10\n3;Пропустить;шт;2;11\n4;Некорректное количество;шт;ошибка;10\n5;;шт;2;10\n');
  await drawer.getByRole('button', { name: 'Проверить строки', exact: true }).click();
  const preview = drawer.getByRole('table', { name: 'Позиции из Excel', exact: true });
  await preview.getByRole('row', { name: /Пропустить/ }).getByRole('checkbox').uncheck();
  assert.equal(await preview.evaluate(table => table.offsetWidth <= table.parentElement.clientWidth + 1), true);
  assert.equal(await preview.getByRole('row', { name: /Некорректное количество/ }).getByRole('checkbox').count(), 0);
  const missingTitle = preview.getByRole('row').filter({ has: page.getByRole('cell', { name: '5', exact: true }) });
  assert.equal(await missingTitle.getByRole('checkbox').count(), 0);
  assert.equal(await missingTitle.getByText('Строка 5: нет наименования', { exact: true }).count(), 1);
  await screenshot(page, 'paste-preview');

  const before = reads();
  await drawer.getByRole('button', { name: 'Добавить', exact: true }).click();
  await drawer.getByText('Добавлено 1 из 2. Повтор продолжит с оставшихся строк.', { exact: true }).waitFor();
  await screenshot(page, 'paste-partial');
  assert.deepEqual(attempts.map(line => line.title), ['Первая; позиция', 'Вторая позиция']);
  assert.equal(attempts[0].qty, 2.5);
  assert.equal(attempts[0].unitPrice, 100.75);
  assert.equal(attempts[0].orderId, orderId);
  assert.equal(Object.hasOwn(attempts[0], 'lineNo'), false);
  await drawer.getByRole('button', { name: 'Повторить добавление', exact: true }).click();
  await drawer.getByRole('table', { name: 'Позиции договора', exact: true }).getByRole('row', { name: /Вторая позиция/ }).waitFor();
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts[2], attempts[1]);
  assert.notEqual(attempts[0].clientUid, attempts[1].clientUid);
  assert.ok(reads() > before);
});

test('директор без права менять договор видит позиции без действия вставки', async t => {
  const { page, attempts } = await fixture(t, 'director');
  assert.equal(await page.locator('.drawer').getByRole('button', { name: 'Вставить списком…', exact: true }).count(), 0);
  assert.equal(attempts.length, 0);
});
