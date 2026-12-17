import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

// Настоящие экраны заказа и проектирования, учебный HTTP с состоянием на время одного теста.
const origin = 'http://c348-handoff.test';
const files = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const list = items => ({ items, page: 1, total: items.length });
const transfer = '/api/design-tasks/from-order';
const launch = '/api/work-tasks/launch';
const stage = '/api/production-orders/47-26/stage';
const oid = n => String(n).padStart(24, '0');
const orderId = oid(47);
const product = (n, designState) => ({
  id: oid(n), title: 'Скамья ' + n, seqNo: n, qty: 1, unit: 'шт', lineType: 'product',
  matched: true, matchingMode: 'manual', productId: oid(100 + n), product: { id: oid(100 + n), name: 'Скамья ' + n }, designState,
});
const delivery = { id: oid(3), title: 'Доставка', seqNo: 3, qty: 1, unit: 'усл.', lineType: 'service', serviceId: oid(103) };

let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
test.after(async () => { await browser?.close(); });

async function setup(t, { role = 'manager', lines = [product(1, 'pending'), product(2, 'done'), delivery], initial = 'new' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const user = { id: 'manager-1', displayName: 'Проверка', role, sections: ['salesorders', 'design', 'products', 'work'] };
  const order = { id: orderId, orderNo: 'Д-4', productionNo: '47-26', stage: initial, customer: 'Учебный заказчик', lines };
  const neighbor = { id: oid(48), orderNo: 'Д-5', productionNo: '48-26', customer: 'Другой заказчик', stage: 'new' };
  const summary = () => ({ key: order.productionNo, productionNo: order.productionNo, customers: [order.customer], orderIds: [order.id],
    orderNos: [order.orderNo], stage: order.stage, lineCount: lines.length, unassignedCount: 0 });
  const detail = () => ({ ...summary(), orders: [order] });
  const writes = [], errors = [], work = [], queries = [];
  const state = { fail: '' };
  page.on('pageerror', e => errors.push(e.stack || e.message));
  t.after(async () => {
    try {
      if (!t.passed) t.diagnostic(JSON.stringify({ url: page.url(), writes, queries, errors, body: (await page.locator('body').innerText()).slice(-900) }));
      assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
  });
  await page.addInitScript(actor => {
    localStorage.setItem('dca_user', JSON.stringify(actor));
    localStorage.setItem('dca_access', 'test');
    localStorage.setItem('dca_refresh', 'test');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)], body: await readFile(new URL(file, files)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    const ok = json => route.fulfill({ json });
    if (req.method() !== 'GET' && /^\/api\/(salesorders|production-orders|incomes|design-tasks|design-board|work-tasks)\b/.test(path)) {
      const body = req.postDataJSON();
      writes.push({ path, method: req.method(), body });
      if (state.fail === path) {
        state.fail = '';
        return route.fulfill({ status: 400, json: { message: 'Учебный отказ передачи' } });
      }
      if (path === transfer) {
        for (const id of body.lineIds) lines.find(l => l.id === id).designState = 'queue';
        return ok({ created: body.lineIds.length, skipped: 0 });
      }
      if (path === stage) {
        order.stage = body.stage;
        return ok(detail());
      }
      if (path === launch) {
        for (const id of body.lineIds) work.push({ id: 'job-' + id, incomeId: id, orderId: order.id, status: 'waiting', code: 'W-12' });
        return ok({ created: body.lineIds.length, refused: [], warnings: [] });
      }
      return route.fulfill({ status: 400, json: { message: 'Непредусмотренная запись' } });
    }
    if (path === '/api/auth/me') return ok(user);
    if (path === '/api/production-orders') return ok(list([summary()]));
    if (path === '/api/production-orders/47-26') return ok(detail());
    if (path === '/api/salesorders/lookup') return ok(list([order, neighbor]));
    if (path === '/api/work-tasks') return ok(list(work));
    if (path.startsWith('/api/orderline-plans/by-income/')) return ok({ parts: [], steps: [{ name: 'Сборка', checked: true }] });
    if (path === '/api/design-board') return ok({ orders: [order, neighbor], tasks: [] });
    if (path === '/api/design-tasks') {
      const query = Object.fromEntries(url.searchParams);
      queries.push(query);
      const tasks = lines.filter(l => l.designState === query.status).map(l => ({
        id: 'task-' + l.id, orderId: order.id, incomeId: l.id, title: l.title, code: 'D-' + l.seqNo, status: l.designState, productionNo: order.productionNo,
      }));
      if (query.status === 'queue') tasks.push({ id: 'alien', title: 'Чужое изделие', orderId: neighbor.id, status: 'queue', code: 'D-99' });
      return ok(list(tasks.filter(x => !query.orderId || x.orderId === query.orderId)));
    }
    return ok(list([]));
  });
  const drawer = page.locator('aside.drawer:visible');
  const selection = drawer.getByRole('checkbox', { name: 'Отметить позицию' });
  await page.goto(origin + '/app/#salesorders?view=table&open=47-26');
  await drawer.locator('[data-sub="run"]').waitFor();
  return { page, state, drawer, selection, writes, lines, queries, order };
}

test('C348: отказ, повтор по выделению, открытие доски именно своего договора', async t => {
  const { page, drawer, state, selection, writes, lines, queries } = await setup(t);
  const other = structuredClone(lines.slice(1));
  const send = button(drawer, 'Передать отмеченные (1)');
  await selection.nth(2).check();
  assert.equal(await send.count(), 0);
  await selection.nth(0).check();
  state.fail = transfer;
  await send.click();
  await page.getByText(/Учебный отказ передачи/).first().waitFor();
  assert.equal(await selection.nth(0).isChecked(), true);
  assert.equal(lines[0].designState, 'pending');
  await send.dblclick();
  await drawer.getByText(/передано 2 из 2/).waitFor();
  await page.reload();
  const open = drawer.getByRole('link', { name: 'Открыть в проектировании' });
  await open.waitFor();
  assert.equal(await drawer.getByRole('button', { name: /Передать|Повторить проектирование/ }).count(), 0);
  assert.deepEqual(lines.slice(1), other);
  const request = { path: transfer, method: 'POST', body: { orderId, lineIds: [oid(1)], onlyMissing: true } };
  assert.deepEqual(writes, [request, request]);
  const href = await open.getAttribute('href');
  assert.equal(href, '#design?view=board&orderId=' + orderId + '&status=queue,work,done,paused');
  await open.click();
  await page.locator('.design-board-task').filter({ hasText: 'Скамья 1' }).waitFor();
  assert.equal(await page.locator('.design-board-task').filter({ hasText: 'Чужое изделие' }).count(), 0);
  await page.locator('.design-side-order').filter({ hasText: '47-26' }).waitFor();
  assert.equal(await page.locator('.design-side-order').count(), 1);
  await page.locator('#design-status-tab-done').click();
  await page.locator('.design-board-task').filter({ hasText: 'Скамья 2' }).waitFor();
  for (const status of ['queue', 'work', 'done']) assert.ok(queries.some(q => q.status === status && q.orderId === orderId));
  assert.equal(writes.length, 2);
});

test('C348: без выделения переходят только новые изделия, существующие задачи не повторяются', async t => {
  const { drawer, writes, lines } = await setup(t, { lines: [product(1, 'pending'), product(2, 'queue'), delivery,
    product(4, 'work'), product(5, 'paused'), product(6, 'done'), product(7, 'cancelled'), { ...product(9, 'pending'), matched: false, matchStatus: 'auto' }, product(8, 'pending')] });
  const others = structuredClone(lines.slice(1, -1));
  await button(drawer, 'Передать в проектирование (2)').click();
  await drawer.getByText(/передано 6 из 7/).waitFor();
  assert.deepEqual(writes, [{ path: transfer, method: 'POST', body: { orderId, lineIds: [oid(1), oid(8)], onlyMissing: true } }]);
  assert.deepEqual(lines.slice(1, -1), others);
  assert.equal(await drawer.getByRole('button', { name: /Передать в проектирование|Повторить проектирование/ }).count(), 0);
});

for (const state of ['done', 'cancelled']) test('C348: повтор только после выбора и подтверждения · ' + state, async t => {
  const { page, drawer, selection, writes, lines } = await setup(t, { lines: [product(1, 'pending'), product(2, state), delivery] });
  const repeat = button(drawer, 'Повторить проектирование (1)');
  if (state === 'cancelled') await drawer.getByText(/Отменено задач: 1/).waitFor();
  await button(drawer, 'Передать в проектирование (1)').waitFor();
  assert.equal(await repeat.count(), 0);
  await selection.nth(1).check();
  await repeat.click();
  await button(page.locator('.modal-back'), 'Отмена').click();
  assert.equal(lines[1].designState, state);
  assert.deepEqual(writes, []);
  await repeat.click();
  await button(page.locator('.modal-back'), 'Создать задачи').click();
  await selection.nth(1).waitFor();
  await page.waitForFunction(() => !document.querySelector('[aria-label="Отметить позицию"]:checked'));
  await page.reload();
  await button(drawer, 'Передать в проектирование (1)').waitFor();
  await selection.nth(1).check();
  assert.equal(await repeat.count(), 0);
  assert.deepEqual(writes, [{ path: transfer, method: 'POST', body: { orderId, lineIds: [oid(2)], onlyMissing: false } }]);
  assert.deepEqual(lines.map(l => l.designState), ['pending', 'queue', undefined]);
});

async function openWork(drawer) {
  const main = drawer.locator('[data-sub="run"]');
  if (!await main.evaluate(el => el.open)) await main.locator('> summary').click();
  const work = main.locator('[data-sub="work"]');
  if (!await work.evaluate(el => el.open)) await work.locator('> summary').click();
  await work.locator('.wk-order .spec-row').first().waitFor();
  return work;
}

test('C348: переход в производство и запуск изделия по подтверждению, услуга исключена', async t => {
  const { page, drawer, writes, order } = await setup(t, { lines: [product(1, 'done'), delivery] });
  const before = await openWork(drawer);
  await before.getByText('Для запуска переведите договор в производство.', { exact: true }).waitFor();
  assert.equal(await before.getByRole('checkbox').count(), 0);
  assert.equal(await before.getByRole('button', { name: /Запустить/ }).count(), 0);
  assert.deepEqual(writes, []);
  await button(drawer, 'В производство').click();
  await button(drawer, 'Проверить готовность').waitFor();
  assert.equal(order.stage, 'production');
  const work = await openWork(drawer);
  assert.equal(await work.locator('.spec-row').count(), 1);
  await work.getByRole('checkbox', { name: 'Запустить позицию в работу' }).check();
  await button(work, 'Запустить выбранные (1)').click();
  await drawer.getByText('Запуск в работу', { exact: true }).waitFor();
  assert.doesNotMatch(await drawer.innerText(), /Доставка/);
  assert.deepEqual(writes, [{ path: stage, method: 'POST', body: { stage: 'production', requireDistribution: true, expectedOrderIds: [orderId], selectedOrderIds: [orderId] } }]);
  await button(drawer, 'Запустить в работу').click();
  await drawer.locator('[data-sub="run"]').waitFor();
  await page.reload();
  const reopened = await openWork(drawer);
  await reopened.locator('a[href="#work?open=job-' + oid(1) + '"]').waitFor();
  assert.deepEqual(writes[1], { path: launch, method: 'POST', body: { lineIds: [oid(1)] } });
  assert.equal(writes.length, 2);
  assert.equal(await reopened.getByRole('button', { name: /Запустить/ }).count(), 0);
});

test('C348: договор с услугами из каталога не открывает пустой запуск', async t => {
  const service = { ...product(1), product: { id: oid(101), name: 'Монтаж', kind: 'work' }, title: 'Монтаж' };
  const service2 = { ...product(2), product: { id: oid(102), name: 'Выезд', kind: 'service' }, title: 'Выезд' };
  const { drawer, writes } = await setup(t, { lines: [service, service2, delivery], initial: 'production' });
  for (const line of [service, service2, delivery]) {
    const row = drawer.getByRole('row').filter({ hasText: line.title });
    assert.equal(await row.getByText('Услуга', { exact: true }).count(), 1);
  }
  const run = drawer.locator('[data-sub="run"]');
  await run.locator('> summary').click();
  await run.locator('[data-sub="ship"]').waitFor();
  assert.equal(await run.locator('[data-sub="work"]').count(), 0);
  assert.equal(await drawer.getByRole('button', { name: /Передать|Повторить проектирование|Запустить/ }).count(), 0);
  assert.deepEqual(writes, []);
});

test('C348: директор не может передать, повторить или запустить производство', async t => {
  const { drawer, writes } = await setup(t, { role: 'director', initial: 'production' });
  await drawer.getByRole('link', { name: 'Открыть в проектировании' }).waitFor();
  await drawer.getByRole('checkbox', { name: 'Отметить позицию' }).nth(1).check();
  assert.equal(await drawer.getByRole('button', { name: /Передать|Повторить проектирование|В производство/ }).count(), 0);
  const work = await openWork(drawer);
  assert.equal(await work.getByRole('button', { name: /Запустить/ }).count(), 0);
  assert.equal(await work.getByRole('checkbox').count(), 0);
  assert.deepEqual(writes, []);
});
