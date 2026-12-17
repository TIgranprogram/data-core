import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c348.test';
const files = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const product = { id: 'item', sku: 'ТИ-19', name: 'Учебное изделие' };
const line = (n, extra = {}) => ({ id: 'row-' + n, title: 'Позиция ' + n, qty: 2, unit: 'шт', unitPrice: 520, version: 3, seqNo: n,
  designState: 'pending', unassigned: true, ...extra });
const contract = (id, lines, extra = {}) => ({ id, stage: 'new', customer: 'Учебный заказчик', companyName: 'Наша фирма',
  productionNo: id, orderNo: 'Д-' + id, lines, ...extra });
const list = items => ({ items, page: 1, total: items.length });
const proof = process.env.C348_EVIDENCE;
async function shot(page, name) {
  if (!proof) return;
  await mkdir(proof, { recursive: true });
  await page.screenshot({ path: join(proof, name + '.png'), animations: 'disabled' });
}

async function setup(t, { theme = 'light', role = 'manager', solo = false } = {}) {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  const page = await browser.newPage({ viewport: { width: solo ? 1024 : 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const errors = [], writes = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  const user = { id: 'actor', displayName: 'Учебный пользователь', role, sections: ['salesorders', 'design', 'products'] };
  const full = Array.from({ length: 11 }, (_, i) => line(i + 1, i < 7 ? { productId: product.id, unassigned: false, product } : {}));
  const records = [
    contract('38-26', []), contract('36-26', full),
    contract('manual', [line(21, { matchingMode: 'manual' }), line(22, { lineType: 'service', designState: undefined, unassigned: false })], { productionNo: '40-26' }),
    contract('old', [line(23)], { stage: 'closed', productionNo: '40-26' }),
    contract('done', [line(24, { unassigned: false, productId: product.id, designState: 'work' })]),
  ];
  const byLine = id => records.flatMap(o => o.lines).find(l => l.id === id);
  const summary = o => ({ key: o.productionNo, productionNo: o.productionNo, orderIds: [o.id], orderNos: [o.orderNo], stage: o.stage,
    customers: [o.customer], lineCount: o.lines.length, unassignedCount: o.lines.filter(l => l.unassigned).length,
    waitingDesignCount: o.lines.filter(l => l.lineType === 'new_product').length,
    counts: { design: o.lines.filter(l => l.designState === 'work').length } });
  const state = { fail: '', reads, writes, byLine };
  t.after(async () => {
    if (!t.passed && !page.isClosed()) {
      t.diagnostic(page.url() + '\n' + (await page.locator('body').innerText()).slice(-900));
      t.diagnostic(JSON.stringify({ errors, writes }));
      await shot(page, 'error-' + theme);
    }
    await browser.close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(({ user, theme, solo }) => {
    if (solo) window.name = 'dc-solo-salesorders';
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'test');
    localStorage.setItem('dca_refresh', 'test');
  }, { user, theme, solo });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)], body: await readFile(new URL(file, files)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    const ok = json => route.fulfill({ json });
    const target = path.split('/').at(-1);
    if (req.method() !== 'GET' && /^\/api\/(salesorders|production-orders|incomes|matching|product-requests|design-tasks)\b/.test(path)) {
      const body = req.postDataJSON();
      writes.push({ path, body });
      if (state.fail === path) {
        state.fail = '';
        return route.fulfill({ status: state.failureStatus || 400, json: { message: 'Учебный отказ сервера' } });
      }
      if (path === '/api/matching/confirm') return ok(Object.assign(byLine(body.lineId), { product, productId: body.productId, unassigned: false, matched: true }));
      if (path === '/api/product-requests') {
        Object.assign(byLine(body.incomeId), { productRequestId: 'ticket', lineType: 'new_product' });
        return ok({ id: 'ticket' });
      }
      if (path === '/api/design-tasks/from-order') {
        body.lineIds.forEach(id => { byLine(id).designState = 'queue'; });
        return ok({ created: body.lineIds.length });
      }
      if (path === '/api/salesorders') {
        const created = contract('new', [], body);
        records.push(created);
        return ok(created);
      }
      if (path === '/api/incomes') {
        const created = line(30, body);
        records.find(o => o.id === body.orderId).lines.push(created);
        return ok(created);
      }
      if (path.startsWith('/api/incomes/')) return ok(Object.assign(byLine(target), body, { unassigned: false, designState: undefined }));
      return route.fulfill({ status: 400, json: { message: 'Неожиданная запись' } });
    }
    reads.push(path);
    if (path === '/api/auth/me') return ok(user);
    if (path === '/api/production-orders') {
      const stage = url.searchParams.get('stage');
      return ok(list(records.filter(o => o.id !== 'old' && (!stage || o.stage === stage)).map(summary)));
    }
    if (path.startsWith('/api/production-orders/')) {
      const orders = records.filter(o => o.productionNo === target);
      if (orders.length) return ok({ ...summary(orders[0]), orders });
    }
    if (path === '/api/salesorders/next-production-no') return ok({ value: '41-26' });
    if (path === '/api/salesorders/lookup') return ok(list(records));
    if (path === '/api/incomes/lookups') return ok({ customers: [], companies: [{ id: 'firm', name: 'Наша фирма' }], paymentForms: ['б/р'] });
    if (path === '/api/dicts/services') return ok(list([{ id: 'service', name: 'Доставка' }]));
    if (path === '/api/showcase/groups' || path === '/api/showcase/similar') return ok([]);
    if (path === '/api/showcase') return ok(list([product]));
    if (path.startsWith('/api/incomes/') && byLine(target)) return ok(byLine(target));
    return ok(list([]));
  });
  const drawer = page.locator('aside.drawer:visible');
  return { ...state, page, drawer, state, goto: hash => page.goto(origin + '/app/#salesorders?' + hash) };
}

for (const theme of ['light', 'dark']) test('C348: распределение строки и повторное открытие · ' + theme, async t => {
  const { page, state, goto, drawer, writes, byLine } = await setup(t, { theme, solo: theme === 'dark' });
  await goto('view=table&filter=active');
  const row = page.getByRole('row').filter({ hasText: '36-26' }).first();
  await button(row, 'Распределить').click();
  await page.waitForFunction(() => document.activeElement?.textContent === 'Подобрать изделие');
  assert.equal(await drawer.locator('[data-order-distribution]').count(), 4);
  assert.equal(await drawer.locator('.ol-box').count(), 0);
  assert.equal(await button(drawer, 'В производство').count(), 0);
  const position = n => drawer.locator('[data-order-distribution="row-' + n + '"]');
  assert.ok(await position(8).evaluate(el => el.contains(document.activeElement)));
  assert.equal(await drawer.evaluate(el => el.classList.contains('solo')), theme === 'dark');
  const bounds = await position(8).evaluate(el => {
    const cell = el.closest('td').getBoundingClientRect();
    return [...el.querySelectorAll('button')].map(btn => {
      const b = btn.getBoundingClientRect();
      return b.left >= cell.left && b.right <= cell.right && b.top > 0 && b.bottom < innerHeight;
    });
  });
  assert.deepEqual(bounds, [true, true, true]);
  await shot(page, 'actions-' + theme);
  if (theme === 'light') {
    await button(row, 'Распределить').click();
    assert.ok(await position(8).evaluate(el => el.contains(document.activeElement)));
  }
  await button(position(8), 'Подобрать изделие').click();
  await drawer.getByText('Выбрать изделие', { exact: true }).waitFor();
  await button(drawer, 'Отмена').click();
  await button(position(8), 'Подобрать изделие').click();
  await drawer.getByRole('row').filter({ hasText: product.name }).click();
  state.fail = '/api/matching/confirm';
  await button(drawer, 'Привязать изделие').click();
  await drawer.getByText(/Учебный отказ сервера/).first().waitFor();
  await button(drawer, 'Привязать изделие').click();
  await page.locator('[data-order-distribution="row-8"]').waitFor({ state: 'detached' });
  await position(9).waitFor();
  assert.equal(await position(8).count(), 0);
  assert.deepEqual(writes.at(-1).body, { lineId: 'row-8', productId: product.id, expectedVersion: 3 });
  await button(position(9), 'Это услуга').click();
  const dialog = page.locator('.modal-back');
  await button(dialog, 'Отмена').click();
  assert.equal(writes.length, 2);
  await button(position(9), 'Это услуга').click();
  await dialog.locator('select').selectOption('service');
  await dialog.locator('input').fill('640');
  state.fail = '/api/incomes/row-9';
  await button(dialog, 'Сохранить').click();
  await dialog.getByText('Учебный отказ сервера').waitFor();
  assert.equal(await dialog.locator('input').inputValue(), '640');
  await button(dialog, 'Сохранить').click();
  await position(9).waitFor({ state: 'detached' });
  assert.deepEqual(writes.at(-1).body, { version: 3, unitPrice: 640, serviceId: 'service', lineType: 'service' });
  await button(position(10), 'Новое изделие').dblclick();
  await drawer.getByRole('link', { name: 'Ждёт проектировщика' }).waitFor();
  assert.equal(writes.filter(w => w.path === '/api/product-requests').length, 1);
  assert.deepEqual(writes.at(-1).body, { incomeId: 'row-10', expectedVersion: 3 });
  await page.reload();
  await position(11).waitFor();
  assert.equal(await drawer.locator('[data-order-distribution]').count(), 1);
  assert.equal(await drawer.getByRole('link', { name: 'Ждёт проектировщика' }).getAttribute('href'), '#design?of=prodreq&open=ticket');
  assert.equal(byLine('row-11').unassigned, true);
  assert.equal(byLine('row-8').productId, product.id);
  assert.equal(byLine('row-9').lineType, 'service');
  await shot(page, 'reopened-' + theme);
  assert.equal(writes.length, 5);
});

test('C348: с доски в добавление, отмена и повторная попытка создания позиции', async t => {
  const { page, state, goto, drawer, writes } = await setup(t);
  await goto('view=board');
  const card = page.locator('.tcard').filter({ hasText: 'Заказ № 38-26' });
  await button(card, '+ Позиция').click();
  await drawer.getByText('Новая строка заказа', { exact: true }).waitFor();
  const field = name => drawer.locator('[name="' + name + '"]');
  assert.equal(await field('orderId').inputValue(), '38-26');
  await button(drawer, 'Отмена').click();
  await button(drawer, '+ Позиция').waitFor();
  assert.equal(await button(drawer, 'В производство').count(), 0);
  assert.equal(writes.length, 0);
  await shot(page, 'empty');
  await button(drawer, '+ Позиция').click();
  await field('title').fill('Добавленная позиция');
  await field('qty').fill('2');
  state.fail = '/api/incomes';
  await button(drawer, 'Создать').click();
  await drawer.getByText(/Учебный отказ сервера/).first().waitFor();
  assert.equal(await field('title').inputValue(), 'Добавленная позиция');
  await button(drawer, 'Создать').click();
  await page.waitForFunction(() => location.hash.includes('open=row-30'));
  assert.equal(writes.length, 2);
  assert.equal(writes[1].body.orderId, '38-26');
  await goto('view=table&open=38-26');
  await drawer.getByRole('row').filter({ hasText: 'Добавленная позиция' }).waitFor();
  assert.equal(await drawer.locator('[data-order-distribution]').count(), 1);
});

test('C348: создание заказа, номер договора и добавление по сохранённому ID', async t => {
  const { page, goto, drawer, writes, reads } = await setup(t);
  await goto('view=table');
  await button(page, '+ Заказ').click();
  const field = name => drawer.locator('[name="' + name + '"]');
  await field('customer').fill('Новый заказчик');
  await field('orderNo').fill('Д-41');
  await field('companyName').selectOption({ label: 'Наша фирма' });
  assert.equal(await field('productionNo').inputValue(), '41-26');
  assert.equal(reads.filter(r => r === '/api/salesorders/next-production-no').length, 1);
  await button(drawer, 'Создать').click();
  await button(drawer, '+ Позиция').click();
  assert.equal(await field('orderId').inputValue(), 'new');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.productionAssignment, 'new');
  assert.equal(writes[0].body.orderNo, 'Д-41');
  assert.equal(writes[0].body.customer, 'Новый заказчик');
  assert.equal(writes[0].body.companyId, 'firm');
});

test('C348: новый договор в этом же заказе сохраняет выбранный номер производства', async t => {
  const { page, goto, drawer, writes } = await setup(t);
  await goto('view=table&open=36-26');
  await button(drawer, 'Ещё действия').click();
  await page.getByText('+ Новый договор', { exact: true }).click();
  const field = name => drawer.locator('[name="' + name + '"]');
  await field('orderNo').fill('Д-42');
  await field('companyName').selectOption({ label: 'Наша фирма' });
  assert.equal(await field('productionNo').inputValue(), '36-26');
  await button(drawer, 'Создать').click();
  await page.waitForFunction(() => location.hash.includes('open=new'));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.productionAssignment, 'existing');
  assert.equal(writes[0].body.productionNo, '36-26');
});

test('C348: несколько договоров, ручная передача и исключение услуги', async t => {
  const { page, goto, drawer, writes } = await setup(t);
  await goto('view=table&open=40-26');
  await button(drawer, 'Подобрать изделие').waitFor();
  assert.equal(await button(drawer, 'Новое изделие').count(), 0);
  assert.equal(await drawer.locator('[data-order-distribution]').count(), 1);
  assert.equal(await drawer.getByRole('button', { name: /\+ Позиция/ }).count(), 1);
  await button(drawer, 'Подобрать изделие').click();
  await drawer.getByRole('row').filter({ hasText: product.name }).click();
  await button(drawer, 'Привязать изделие').click();
  await button(drawer, 'Передать в проектирование (1)').waitFor();
  assert.equal(writes.length, 1);
  const select = drawer.getByRole('checkbox', { name: 'Отметить позицию' });
  await select.nth(1).check();
  assert.equal(await button(drawer, 'Передать отмеченные (1)').count(), 0);
  await select.nth(0).check();
  await button(drawer, 'Передать отмеченные (1)').click();
  await drawer.getByRole('link', { name: 'Открыть в проектировании' }).waitFor();
  assert.deepEqual(writes[1].body, { orderId: 'manual', lineIds: ['row-21'], onlyMissing: true });
  assert.equal(await button(drawer, 'В производство').count(), 1);
  await page.reload();
  const open = drawer.getByRole('link', { name: 'Открыть в проектировании' });
  assert.match(await open.getAttribute('href'), /orderId=manual/);
  await open.click();
  await page.waitForFunction(() => location.hash.startsWith('#design?') && location.hash.includes('orderId=manual'));
  assert.equal(writes.length, 2);
});

test('C348: без прав изменения в заказе нет кнопок записи', async t => {
  const { goto, drawer, writes } = await setup(t, { role: 'director' });
  await goto('view=table&open=36-26');
  await drawer.getByText('Не распределена', { exact: true }).first().waitFor();
  assert.equal(await drawer.getByRole('button', { name: /Подобрать изделие|Новое изделие|Это услуга|В производство|\+ Позиция|Передать в проектирование/ }).count(), 0);
  assert.deepEqual(writes, []);
});

test('C348: конфликт версии новой заявки перечитывает строку без повторной отправки', async t => {
  const { goto, drawer, state, byLine, writes } = await setup(t);
  await goto('view=table&open=36-26');
  const target = drawer.locator('[data-order-distribution="row-8"]');
  await target.waitFor();
  state.fail = '/api/product-requests';
  state.failureStatus = 409;
  Object.assign(byLine('row-8'), { lineType: 'new_product', productRequestId: 'earlier', version: 4 });
  await button(target, 'Новое изделие').click();
  await drawer.locator('a[href$="open=earlier"]').waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.expectedVersion, 3);
  assert.equal(await target.count(), 0);
});

test('C348: при отсутствии цены заявка не отправляется, доступен переход к позиции', async t => {
  const { page, goto, drawer, byLine, writes } = await setup(t);
  byLine('row-10').unitPrice = 0;
  await goto('view=table&open=36-26');
  await button(drawer.locator('[data-order-distribution="row-10"]'), 'Новое изделие').click();
  await button(page.locator('.modal-back'), 'Открыть позицию').click();
  await page.waitForFunction(() => location.hash.includes('of=orders') && location.hash.includes('open=row-10'));
  await button(drawer, 'Изменить').waitFor();
  assert.deepEqual(writes, []);
});
