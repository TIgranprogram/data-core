import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4357';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const oid = value => String(value).padStart(24, '0');
const productId = oid(303);
const first = { offerId: oid(901), number: 'А-7', objectName: 'Первый объект', productionDays: 12, prices: [{ productId, unitPrice: 100 }] };
const second = { offerId: oid(902), number: 'Б-8', prices: [{ productId, unitPrice: 180 }] };

async function fixture(t, scenario = {}, products = [{ id: productId, name: 'Мост', price: 250 }]) {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(6500);
  const user = { id: oid(800), role: 'manager', sections: ['offers', 'products'], canMoney: true, canEditOrders: true };
  const errors = [], writes = [];
  let release, recovered = false;
  const delayed = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c357-test' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    if (!['GET', 'HEAD'].includes(req.method())) {
      writes.push([req.method(), path]);
      return route.fulfill({ status: 409, json: { message: 'Учебная проверка без записи' } });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/offers/companies') return route.fulfill({ json: items([{ id: oid(700), name: 'Учебная фирма', hasBlank: true }]) });
    if (path === '/api/offers/last') {
      if (url.searchParams.get('customer') === 'Первый') return route.fulfill({ json: first });
      if (url.searchParams.get('customer') === 'Второй') {
        if (!scenario.back) await delayed;
        if (scenario.retry && !recovered) return route.fulfill({ status: 503, json: { message: 'Временно недоступно' } });
        return route.fulfill({ json: scenario.last });
      }
      return route.fulfill({ json: {} });
    }
    if (path === '/api/showcase') return route.fulfill({ json: items(products) });
    return route.fulfill({ json: items([]) });
  });

  return { page, errors, writes, release, recover: () => { recovered = true; } };
}

test('C354 · итог КП суммирует округлённые строки при изменении количества и цены', async t => {
  const products = [1, 2].map(n => ({ id: oid(n), sku: 'TEST-0' + n, name: 'Профиль ' + n, price: 10.01, unit: 'м' }));
  const { page, errors, writes } = await fixture(t, {}, products);
  await page.goto(origin + '/app/#products?view=table&all=1');
  for (const i of [0, 1]) await page.locator('tbody tr[data-i]').nth(i).getByTitle('Добавить в коммерческое предложение').click();
  await page.locator('.kp-open').click();
  const form = page.locator('.kp-form');
  const qty = form.getByLabel('Количество', { exact: true });
  const price = form.getByLabel('Цена', { exact: true });
  const total = async () => (await form.locator('.kp-total').innerText()).match(/Итого: ([\d,]+)/)?.[1];
  for (const i of [0, 1]) {
    await qty.nth(i).fill('1,4');
    await price.nth(i).fill('10,01');
  }
  assert.equal(await total(), '28,02');
  await qty.nth(1).fill('2');
  assert.equal(await total(), '34,03');
  await price.nth(0).fill('10,02');
  assert.equal(await total(), '34,05');
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

for (const scenario of [
  { title: 'сохранить курсор в количестве при загрузке цены', last: second, price: 180, typing: true },
  { title: 'дождаться индивидуальной цены второго заказчика', last: second, price: 180 },
  { title: 'после ошибки истории повторить проверку до создания КП', last: second, price: 180, retry: true },
  { title: 'при отсутствии истории использовать цену каталога', last: {}, price: 250 },
  { title: 'пересчитать уже добавленное изделие при возврате к заказчику', last: {}, price: 250, back: true },
]) test('C357 · Новое КП по шагам · ' + scenario.title, async t => {
  const { page, errors, writes, release, recover } = await fixture(t, scenario);
  const panel = page.getByRole('dialog');
  const customer = panel.getByPlaceholder('Кому: название заказчика');
  const step = panel.getByRole('button', { name: 'Дальше — изделия' });
  async function addProduct() {
    await panel.getByPlaceholder('Название или артикул изделия').fill('Мост');
    await panel.getByText('Мост', { exact: true }).click();
  }
  await page.goto(origin + '/app/#offers?of=offerfunnel&new=1');
  await customer.fill('Первый');
  await panel.getByText(/как в прошлом КП № А-7/).waitFor();
  if (scenario.back) {
    await step.click();
    await addProduct();
    await panel.getByText(/Заказчик: Первый/).click();
  }
  const lookup = page.waitForRequest(req => {
    const url = new URL(req.url());
    return url.pathname === '/api/offers/last' && url.searchParams.get('customer') === 'Второй';
  });
  await customer.fill('Второй');
  await step.click();
  if (!scenario.back) await addProduct();
  if (scenario.typing) {
    await lookup;
    const qty = panel.getByLabel('Количество: Мост');
    await qty.fill('2');
    release();
    await panel.getByText('180,00 ₽', { exact: true }).waitFor();
    assert.equal(await qty.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('3');
    assert.equal(await qty.inputValue(), '23');
    return;
  }
  await panel.getByRole('button', { name: 'Дальше', exact: true }).click();
  const create = panel.getByRole('button', { name: /Создать 1 КП/ });
  await create.waitFor();
  await lookup;
  if (!scenario.back) {
    assert.equal(await create.isDisabled(), true);
    assert.deepEqual(writes, []);
    release();
  }
  if (scenario.retry) {
    await panel.getByText('Не удалось проверить условия и цены заказчика.').waitFor();
    assert.equal(await create.isDisabled(), true);
    assert.deepEqual(writes, []);
    recover();
    await panel.getByRole('button', { name: 'Повторить проверку цен' }).click();
  }
  await panel.getByText('Получится 1 КП: Учебная фирма ' + scenario.price + ',00 ₽').waitFor();
  const posted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/api/offers/pack'));
  await create.click();
  const body = (await posted).postDataJSON();
  await panel.getByText(/Не удалось создать КП/).first().waitFor();
  assert.equal(body.customer, 'Второй');
  assert.equal(body.objectName, undefined);
  assert.equal(body.productionDays, undefined);
  assert.deepEqual(body.items.map(row => [row.productId, row.unitPrice, row.quantity]), [[productId, scenario.price, 1]]);
  assert.deepEqual(writes, [['POST', '/api/offers/pack']]);
  assert.deepEqual(errors, []);
});
