import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c275.test';
const app = new URL('../', import.meta.url);
const invoicePath = '/api/supply/invoices/c275-invoice';
const requestPath = '/api/supply/requests';
const requestCardPath = requestPath + '/c275-request';
const restoreNotePath = requestCardPath + '/restore-note';
const restoreDeliveryPath = requestCardPath + '/restore-delivery-note';
const manager = { id: 'c275-manager', role: 'manager', displayName: 'Менеджер снабжения', sections: ['requests'], canMoney: false };
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, { initialRequest, history = [], canMoney = false, role = 'manager', width = 1440, otherDeliveries = [], initialInvoice = {}, otherRequests = [], savedView } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  const writes = [], errors = [], declined = [];
  const user = { ...manager, canMoney, role };
  const audit = [...history];
  let request = initialRequest && { id: 'c275-request', num: 275, status: 'requested', ...initialRequest };
  let invoice = {
    id: 'c275-invoice', status: 'issued', no: 'C275', date: '2026-11-20T00:00:00.000Z', supplierName: 'Учебный поставщик',
    deliveryDate: '2026-11-28T00:00:00.000Z', note: 'Привезти до обеда', requests: [], fileIds: [], ...initialInvoice,
  };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ manager, theme, savedView }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(manager));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    if (savedView) localStorage.setItem('dc-view-requests', savedView);
  }, { manager: user, theme, savedView });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      if (file.includes('..')) return route.abort();
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, app)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (method === 'POST' && path === requestPath) {
      const body = req.postDataJSON();
      writes.push({ method, path, body });
      request = { ...body, id: 'c275-request', num: 275, status: 'requested' };
      return route.fulfill({ status: 201, json: request });
    }
    if (method === 'PATCH' && path === requestCardPath) {
      const body = req.postDataJSON();
      writes.push({ method, path, body });
      request = { ...request, ...body };
      return route.fulfill({ json: request });
    }
    if (method === 'PATCH' && [restoreNotePath, restoreDeliveryPath].includes(path)) {
      const body = req.postDataJSON();
      const field = path === restoreNotePath ? 'notes' : 'deliveryNote';
      writes.push({ method, path, body });
      if (body.expected !== (request[field] || null)) return route.fulfill({ status: 409, json: { message: 'Примечание изменилось. Откройте заявку заново' } });
      audit.unshift({ action: 'supply.request.updated', createdAt: '2026-11-26T13:00:00.000Z', userName: user.displayName,
        changes: [{ field, from: request[field], to: body.value }] });
      request = { ...request, [field]: body.value };
      return route.fulfill({ json: request });
    }
    if (method === 'DELETE' && path === requestCardPath && role === 'admin') {
      writes.push({ method, path });
      request = { ...request, deletedAt: '2026-11-26T13:00:00.000Z' };
      return route.fulfill({ json: { id: request.id, deleted: true } });
    }
    if (method === 'POST' && path === '/api/auth/confirm') return route.fulfill({ json: { token: 'fixture-confirmation' } });
    if (method === 'POST' && path === requestCardPath + '/restore') {
      writes.push({ method, path, confirmation: req.headers()['x-confirm-token'] });
      request = { ...request, deletedAt: null };
      return route.fulfill({ json: request });
    }
    if (method === 'PATCH' && path === invoicePath) {
      const body = req.postDataJSON();
      writes.push({ method, path, body });
      invoice = { ...invoice, ...body };
      return route.fulfill({ json: invoice });
    }
    if (method === 'PATCH' && path.startsWith(invoicePath + '/lines/')) {
      const body = req.postDataJSON(), id = path.slice((invoicePath + '/lines/').length);
      writes.push({ method, path, body });
      if (body.version !== (invoice.version ?? 0)) return route.fulfill({ status: 409, json: { message: 'Счёт изменился — обновите карточку' } });
      invoice = { ...invoice, version: (invoice.version ?? 0) + 1,
        requests: invoice.requests.map(line => line.id === id ? { ...line, priceHint: body.lineAmount, lineAmount: body.lineAmount } : line) };
      invoice.amount = invoice.requests.reduce((sum, line) => sum + Number(line.priceHint || 0), 0);
      return route.fulfill({ json: { invoice } });
    }
    if (method === 'POST' && path === '/api/client-errors') return route.fulfill({ status: 204 });
    if (method !== 'GET') { declined.push({ method, path }); return route.fulfill({ status: 403, json: {} }); }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/audit-logs/record') return route.fulfill({ json: { items: audit } });
    if (path === '/api/today') {
      const today = '2026-11-26';
      const feed = [request, ...otherDeliveries].filter((item) => item?.neededBy).map((item) => {
        const days = (Date.parse(item.neededBy) - Date.parse(today)) / 86_400_000;
        return { kind: 'delivery', id: item.id, title: item.title, sub: `Заявка №${item.num}`, due: item.neededBy,
          daysLeft: Math.max(0, days), overdueDays: Math.max(0, -days), actions: [{ id: 'receive', label: 'Принять' }, { id: 'move', label: 'Перенести дату' }] };
      });
      return route.fulfill({ json: { today, feed, feedTotal: feed.length, week: [], metrics: {} } });
    }
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [{ id: 'cat', name: 'Сырьё' }], requestedBy: [], companies: [] } });
    if (path === '/api/financial-articles') return route.fulfill({ json: { items: [
      { id: 'expenses', name: 'Расходы', children: [{ id: 'article', name: 'Закупка сырья', categoryIds: ['cat'] }] },
    ] } });
    if (path === requestCardPath) return route.fulfill({ json: request });
    if (path === invoicePath) return route.fulfill({ json: invoice });
    if (path === requestPath) {
      const deleted = url.searchParams.get('deleted') === '1';
      const status = url.searchParams.get('status');
      const supplierId = url.searchParams.get('supplierId');
      const rows = [request, ...otherRequests].filter(row => row && deleted === !!row.deletedAt && (!status || status === row.status));
      const items = rows.filter(row => !supplierId || row.supplierId === supplierId);
      const suppliers = new Map();
      if (url.searchParams.get('facets') === '1') {
        for (const row of rows) {
          if (!row.supplierId) continue;
          const value = row.supplierId;
          const n = (suppliers.get(value)?.n || 0) + 1;
          suppliers.set(value, { value, label: row.supplierName, n });
        }
      }
      return route.fulfill({ json: { items, total: items.length, page: 1, limit: 30, counts: {}, facets: { supplierId: [...suppliers.values()] } } });
    }
    const items = path === '/api/supply/invoices' ? [invoice] : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, limit: 30, counts: {}, facets: {} } });
  });
  await page.goto(origin + '/app/#requests');
  await page.locator('.shell').waitFor().catch(async () => {
    assert.fail([`Приложение не открылось: ${await page.locator('body').innerText()}`, ...errors].join('\n'));
  });
  return { page, writes, errors, declined, currentInvoice: () => invoice, currentRequest: () => request,
    updateRequest: change => { request = { ...request, ...change }; } };
}

async function screenshot(page, name) {
  const folder = process.env.C275_EVIDENCE;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ animations: 'disabled', path: join(folder, name + '.png') });
}

function firstSection(drawer) { return drawer.locator('.drawer-body .form-block').first(); }

const requestFilters = {
  initialRequest: { title: 'Учебная деталь к заказу', qty: 2, unit: 'шт', supplierId: 'alpha', supplierName: 'Учебный поставщик Альфа' },
  otherRequests: [
    { id: 'next', num: 276, title: 'Учебная деталь в работе', status: 'ordered', qty: 1, unit: 'шт', supplierId: 'beta', supplierName: 'Учебный поставщик Бета' },
    { id: 'second', num: 277, title: 'Учебная позиция в заказ', status: 'requested', qty: 5, unit: 'шт', supplierId: 'gamma', supplierName: 'Учебный поставщик Гамма' },
  ],
};

test('в сохранённой таблице прямой вход считает и сбрасывает статус «Формировать»', async t => {
  const { page } = await fixture(t, 'light', { ...requestFilters, savedView: 'table' });
  await page.waitForURL(/#requests\?status=requested$/);
  await page.getByRole('button', { name: 'Фильтры · 1', exact: true }).waitFor();
  const table = page.locator('table.list');
  await table.getByText('Учебная деталь к заказу', { exact: true }).waitFor();
  assert.equal(await table.getByText('Учебная деталь в работе', { exact: true }).count(), 0);
  const reset = page.getByRole('button', { name: 'Сбросить всё', exact: true });
  await page.getByRole('button', { name: 'Фильтры · 1', exact: true }).click();
  const sidebar = page.locator('.list-side');
  await sidebar.getByText('Учебный поставщик Альфа', { exact: true }).waitFor();
  assert.equal(await sidebar.getByText('Учебный поставщик Бета', { exact: true }).count(), 0);
  await screenshot(page, 'requests-table-default-status');
  await reset.click();
  await table.getByText('Учебная деталь в работе', { exact: true }).waitFor();
  await reset.waitFor({ state: 'hidden' });
});

test('сохранённая доска игнорирует статус прямого входа в счётчике и уточнениях', async t => {
  const { page } = await fixture(t, 'dark', { ...requestFilters, savedView: 'board' });
  await page.waitForURL(/#requests\?status=requested$/);
  const board = page.locator('.board');
  const requested = board.getByText('№275 · Учебная деталь к заказу', { exact: true });
  const ordered = board.getByText('№276 · Учебная деталь в работе', { exact: true });
  await requested.waitFor();
  await ordered.waitFor();
  const reset = page.getByRole('button', { name: 'Сбросить всё', exact: true });
  await reset.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
  const sidebar = page.locator('.list-side');
  const supplierBeta = sidebar.getByText('Учебный поставщик Бета', { exact: true });
  await supplierBeta.waitFor();
  await screenshot(page, 'requests-board-default-status');
  await supplierBeta.click();
  await page.getByRole('button', { name: 'Фильтры · 1', exact: true }).waitFor();
  await requested.waitFor({ state: 'hidden' });
  await ordered.waitFor();
  await reset.click();
  await requested.waitFor();
  await ordered.waitFor();
  await reset.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Таблица', exact: true }).click();
  await page.getByRole('button', { name: 'Фильтры · 1', exact: true }).waitFor();
  await page.locator('table.list').getByText('Учебная деталь к заказу', { exact: true }).waitFor();
});

test('менеджер создаёт и редактирует заявку, сохранение примечания не перезаписывает свежие количество и статус', async t => {
  const { page, writes, errors, declined, currentRequest, updateRequest } = await fixture(t, 'light');
  await page.getByRole('button', { name: '+ Заявка', exact: true }).click();
  const drawer = page.getByRole('dialog');
  const first = firstSection(drawer);
  await first.locator('[name="title"]').fill('Учебная поставка');
  await first.getByLabel('Дата заявки', { exact: true }).fill('2026-11-25');
  await first.getByLabel('Примечание', { exact: true }).fill('Привезти к воротам');
  await screenshot(page, 'request-create-light');
  await drawer.getByRole('button', { name: 'Создать', exact: true }).click();
  await drawer.getByText('Привезти к воротам', { exact: true }).waitFor();
  await drawer.getByText(/25\.11\.2026/).waitFor();
  await screenshot(page, 'request-card-light');
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).click();
  await drawer.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
  const date = first.getByLabel('Дата заявки', { exact: true }), note = first.getByLabel('Примечание', { exact: true });
  assert.equal(await date.inputValue(), '2026-11-25');
  assert.equal(await note.inputValue(), 'Привезти к воротам');
  await date.fill('2026-11-26'); await note.fill('Привезти на склад');
  await screenshot(page, 'request-edit-light');
  await drawer.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).waitFor();
  assert.deepEqual(writes.map(({ method, path, body }) => [method, path, body.requestDate, body.notes]), [
    ['POST', requestPath, '2026-11-25', 'Привезти к воротам'],
    ['PATCH', requestPath + '/c275-request', '2026-11-26', 'Привезти на склад'],
  ]);

  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).click();
  await drawer.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
  assert.equal(await note.inputValue(), 'Привезти на склад');
  updateRequest({ qty: 8, status: 'ordered' });
  await note.fill('Позвонить перед доставкой');
  await drawer.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).waitFor();
  assert.deepEqual(writes[2], { method: 'PATCH', path: requestPath + '/c275-request', body: { notes: 'Позвонить перед доставкой' } });
  assert.equal(currentRequest().qty, 8);
  assert.equal(currentRequest().status, 'ordered');
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

test('примечание позиции счёта не записывает автоматически показанную статью и реквизиты счёта', async t => {
  const { page, writes, errors, declined } = await fixture(t, 'dark', { canMoney: true, initialRequest: {
    title: 'Учебное сырьё', categoryName: 'Сырьё', materialId: 'material', qty: 2, unit: 'шт', note: '', notes: 'Первоначальное',
    invoiceId: 'c275-invoice', invoiceNo: 'C275', invoiceDate: '2026-11-20', supplierName: 'Учебный поставщик',
  } });
  await page.evaluate(() => { location.hash = '#requests?open=c275-request'; });
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).click();
  await drawer.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
  assert.equal(await drawer.locator('select[name="articleId"]').inputValue(), 'article');
  const note = firstSection(drawer).getByLabel('Примечание', { exact: true });
  await note.fill('');
  await drawer.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).waitFor();
  assert.deepEqual(writes, [{ method: 'PATCH', path: requestPath + '/c275-request', body: { notes: '' } }]);
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

test('сравнение PATCH сохраняет ноль, очистку суммы и фотографий, порядок фото и пустую дату', async t => {
  const { page } = await fixture(t, 'light');
  const result = await page.evaluate(async () => {
    const { requests } = await import('/app/sections/requests.js');
    const row = { qty: '0', status: 'requested', notes: ' Первая\r\nВторая ', priceHint: 0, photos: [{ id: 'a' }, { id: 'b' }] };
    const values = { ...requests.form.toInitial(row), qty: 0, notes: 'Первая\nВторая', photos: ['a', 'b'] };
    return {
      same: requests.form.toBody(values, row),
      zero: requests.form.toBody({ ...values, priceHint: 0 }, { ...row, priceHint: null }),
      cleared: requests.form.toBody({ ...values, priceHint: null, photos: [] }, row),
      reordered: requests.form.toBody({ ...values, photos: ['b', 'a'] }, row),
    };
  });
  assert.deepEqual(result, { same: {}, zero: { priceHint: 0 }, cleared: { priceHint: null, photoIds: [] }, reordered: { photoIds: ['b', 'a'] } });
});

test('из истории можно вернуть примечание и доставку с подтверждением и защитой от чужой правки', async t => {
  const currentNote = 'Привезти после обеда', previousNote = 'Привезти утром', concurrentNote = 'Позвонить перед выездом';
  const { page, writes, errors, declined, updateRequest, currentRequest } = await fixture(t, 'light', {
    initialRequest: { title: 'Учебная поставка с историей', notes: currentNote, deliveryNote: 'Ко вторым воротам', qty: 4, unit: 'шт' },
    history: [{ action: 'supply.request.updated', createdAt: '2026-11-26T12:00:00.000Z', userName: 'Другой менеджер',
      changes: [{ field: 'notes', from: previousNote, to: currentNote }, { field: 'deliveryNote', from: null, to: 'Ко вторым воротам' }, { field: 'qty', from: 1, to: 4 }] }],
  });
  const drawer = page.locator('.drawer'), dialog = page.locator('.modal');
  const history = drawer.locator('details').filter({ hasText: 'История изменений' });
  const restore = history.getByRole('button', { name: 'Вернуть поле «Примечание»', exact: true });
  const open = async () => {
    await page.evaluate(() => { location.hash = '#requests?open=c275-request'; });
    await history.getByText('История изменений', { exact: true }).click();
    await restore.waitFor();
  };
  await open();
  assert.equal(await history.getByRole('button', { name: /Вернуть/ }).count(), 2);
  assert.match(await history.innerText(), /Количество/);
  await restore.click();
  assert.match(await dialog.innerText(), /Сейчас: Привезти после обеда/);
  assert.match(await dialog.innerText(), /Будет: Привезти утром/);
  await dialog.getByRole('button', { name: 'Отмена', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(writes, []);
  assert.deepEqual(declined, []);

  updateRequest({ notes: concurrentNote });
  await restore.click();
  await dialog.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Примечание изменилось. Откройте заявку заново' }).waitFor();
  assert.deepEqual(writes, [{ method: 'PATCH', path: restoreNotePath, body: { expected: currentNote, value: previousNote } }]);
  assert.equal(currentRequest().notes, concurrentNote);
  assert.equal(currentRequest().qty, 4);

  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  await open();
  await restore.click();
  assert.match(await dialog.innerText(), /Сейчас: Позвонить перед выездом/);
  await dialog.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Значение восстановлено' }).waitFor();
  assert.deepEqual(writes[1], { method: 'PATCH', path: restoreNotePath, body: { expected: concurrentNote, value: previousNote } });
  assert.equal(writes.length, 2);
  assert.equal(currentRequest().notes, previousNote);
  assert.equal(currentRequest().qty, 4);
  await history.getByText(concurrentNote, { exact: true }).waitFor();
  await history.getByRole('button', { name: 'Вернуть поле «Доставка»', exact: true }).click();
  assert.match(await dialog.innerText(), /Сейчас: Ко вторым воротам/);
  assert.match(await dialog.innerText(), /Будет: пусто/);
  await screenshot(page, 'request-delivery-restore-light');
  await dialog.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(writes[2], { method: 'PATCH', path: restoreDeliveryPath, body: { expected: 'Ко вторым воротам', value: null } });
  assert.equal(currentRequest().deliveryNote, null);
  assert.equal(currentRequest().notes, previousNote);
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

test('менеджер видит подсказку об удалении и восстанавливает заявку из корзины', async t => {
  const { page, writes, errors, declined, updateRequest } = await fixture(t, 'dark', { width: 1200, initialRequest: {
    title: 'Учебная заявка для корзины', requestDate: '2026-11-26', notes: 'Пропустить машину через дальние ворота', qty: 4, unit: 'шт',
  } });
  await page.evaluate(() => { location.hash = '#requests?open=c275-request'; });
  const drawer = page.locator('.drawer');
  await drawer.getByText('Пропустить машину через дальние ворота', { exact: true }).waitFor();
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).click();
  assert.equal(await drawer.getByRole('menuitem', { name: 'Удалить', exact: true }).count(), 0);
  await screenshot(page, 'request-card-manager-dark');
  await drawer.getByRole('menuitem', { name: 'Удаление через администратора', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Чтобы удалить заявку, обратитесь к администратору' }).waitFor();
  assert.deepEqual(writes, []);

  updateRequest({ deletedAt: '2026-11-26T13:00:00.000Z' });
  await page.evaluate(() => { location.hash = '#trash'; });
  await page.getByRole('button', { name: /Восстановить .*Учебная заявка для корзины/ }).click();
  const modal = page.locator('.modal');
  await modal.getByLabel('Пароль для входа в программу', { exact: true }).fill('fixture-password');
  await modal.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Восстановлено' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Вернуть в корзину', exact: true }).count(), 0);
  assert.deepEqual(writes, [{ method: 'POST', path: requestCardPath + '/restore', confirmation: 'fixture-confirmation' }]);
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

test('на «Сегодня» менеджер видит поставки по срокам, переносит только срок и может вернуть его', async t => {
  const { page, writes, errors, declined, currentRequest } = await fixture(t, 'dark', {
    initialRequest: { title: 'Учебная поставка на сегодня', status: 'ordered', requestDate: '2026-11-18', invoiceDate: '2026-11-20',
      neededBy: '2026-11-26', qty: 4, unit: 'шт' },
    otherDeliveries: [
      { id: 'overdue', num: 276, title: 'Просроченная учебная поставка', neededBy: '2026-11-24' },
      { id: 'tomorrow', num: 277, title: 'Учебная поставка на завтра', neededBy: '2026-11-27' },
    ],
  });
  await page.getByRole('link', { name: 'Сегодня', exact: true }).click();
  const row = page.locator('.k-feed').filter({ hasText: 'Учебная поставка на сегодня' });
  const urgent = page.locator('[data-b="urgent"]');
  const upcoming = page.locator('[data-b="delivery"]');
  const move = row.getByRole('button', { name: 'Перенести дату', exact: true });
  const modal = page.locator('.modal');
  const dateInput = modal.getByLabel('Новая дата', { exact: true });
  await row.getByText(/26\.11\.2026/).waitFor();
  await upcoming.getByText('Учебная поставка на сегодня', { exact: true }).waitFor();
  await upcoming.getByText('Учебная поставка на завтра', { exact: true }).waitFor();
  assert.equal(await urgent.locator('.k-feed').count(), 1);
  assert.equal(await urgent.getByText('Просроченная учебная поставка', { exact: true }).count(), 1);
  assert.equal(await upcoming.locator('.k-feed').count(), 2);
  await row.focus();
  await row.getByRole('button', { name: 'Принять', exact: true }).waitFor();
  await screenshot(page, 'request-today-row-dark');
  await move.focus();
  await page.keyboard.press('Enter');
  assert.equal(await dateInput.evaluate(input => input === document.activeElement), true);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'detached' });
  assert.equal(await move.evaluate(button => button === document.activeElement), true);
  assert.deepEqual(writes, []);

  await move.click();
  await dateInput.fill('2026-11-28');
  await screenshot(page, 'request-move-date-dark');
  await modal.getByRole('button', { name: 'Перенести', exact: true }).click();
  await row.getByText(/28\.11\.2026/).waitFor();
  assert.deepEqual(writes, [{ method: 'PATCH', path: requestCardPath, body: { neededBy: '2026-11-28' } }]);
  assert.equal(currentRequest().requestDate, '2026-11-18');
  assert.equal(currentRequest().invoiceDate, '2026-11-20');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await row.getByText(/26\.11\.2026/).waitFor();
  assert.deepEqual(writes[1], { method: 'PATCH', path: requestCardPath, body: { neededBy: '2026-11-26' } });
  await row.getByText('Учебная поставка на сегодня', { exact: true }).click();
  await page.waitForURL(/#home\?.*of=requests.*open=c275-request/);
  const drawer = page.locator('.drawer').last();
  await drawer.locator('.drawer-head').getByText(/№275.*Учебная поставка на сегодня/).waitFor();
  await drawer.locator('.drawer-head').getByRole('button', { name: 'Закрыть', exact: true }).click();
  await drawer.waitFor({ state: 'hidden' });
  await row.getByText('Учебная поставка на сегодня', { exact: true }).waitFor();
  assert.equal(writes.length, 2);
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

test('администратор удаляет заявку в корзину после подтверждения', async t => {
  const { page, writes, errors, declined, currentRequest } = await fixture(t, 'light', { role: 'admin', initialRequest: {
    title: 'Учебная заявка на удаление', qty: 4, unit: 'шт',
  } });
  await page.evaluate(() => { location.hash = '#requests?open=c275-request'; });
  const drawer = page.locator('.drawer');
  await drawer.getByRole('button', { name: 'Ещё действия', exact: true }).click();
  await drawer.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
  const modal = page.locator('.modal');
  await modal.getByText(/Можно восстановить из корзины/).waitFor();
  await screenshot(page, 'request-delete-admin-light');
  await modal.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Удалено' }).waitFor();
  await drawer.waitFor({ state: 'detached' });
  assert.deepEqual(writes, [{ method: 'DELETE', path: requestCardPath }]);
  assert.ok(currentRequest().deletedAt);
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

for (const scenario of [
  { status: 'draft' }, { status: 'issued' }, { status: 'paid' },
  { status: 'paid', receiptBoundaryAt: '2026-11-26' },
  { status: 'issued', requiresPaymentDate: true },
  { status: 'cancelled', readonly: true }, { status: 'paid', partial: true, readonly: true },
]) {
  test('Доставка в карточке счёта: ' + JSON.stringify(scenario), async t => {
    const theme = scenario.status === 'paid' ? 'dark' : 'light';
    const { page, writes, errors, declined } = await fixture(t, theme, { initialInvoice: { requests: [{ id: 'demo-line', title: 'Труба 20×20', qty: 30, unit: 'м', status: 'ordered' }], ...scenario } });
    await page.goto(origin + '/app/#requests?of=invoicecard&open=c275-invoice');
    const drawer = page.getByRole('dialog');
    const date = drawer.getByLabel('Дата доставки', { exact: true });
    const note = drawer.getByLabel('Примечание', { exact: true });
    const save = drawer.getByRole('button', { name: 'Сохранить доставку', exact: true });
    await drawer.getByText('Доставка', { exact: true }).first().waitFor({ state: 'visible' });
    if (scenario.readonly) {
      assert.equal(await save.count(), 0);
      assert.equal(await note.count(), 0);
      assert.deepEqual(writes, []);
      return;
    }
    assert.equal(await date.inputValue(), '2026-11-28');
    assert.equal(await note.inputValue(), 'Привезти до обеда');
    assert.equal(await save.isDisabled(), true);
    if (scenario.status === 'paid' && !scenario.receiptBoundaryAt) await screenshot(page, 'invoice-delivery-paid-dark');
    if (scenario.status === 'issued' && !scenario.requiresPaymentDate) await screenshot(page, 'invoice-delivery-issued-light');
    await note.fill('Звонить перед доставкой');
    await save.click();
    await drawer.getByLabel('Примечание').evaluate(node => {
      if (node.value !== 'Звонить перед доставкой') throw new Error('Потерян текст примечания');
    });
    await page.waitForFunction(() => document.querySelector('.drawer-body textarea')?.disabled === false);
    assert.deepEqual(writes[0]?.body, { note: 'Звонить перед доставкой' });
    await date.fill(''); await note.fill('');
    await save.click();
    await page.waitForFunction(() => document.querySelector('.drawer-body textarea')?.disabled === false);
    assert.deepEqual(writes[1]?.body, { deliveryDate: '', note: '' });
    assert.equal(await date.inputValue(), '');
    assert.equal(await note.inputValue(), '');
    assert.deepEqual(errors, []); assert.deepEqual(declined, []);
  });
}

for (const theme of ['light', 'dark']) test(`C335: удаление закрытого договора не предлагает создать копию (${theme})`, async t => {
  const { page, errors, declined } = await fixture(t, theme, { role: 'admin' });
  const calls = [];
  await page.route('**/api/supply/contracts**', route => {
    calls.push(route.request().method());
    return route.fulfill({ json: { id: 'contract', no: '21', date: '2026-01-11', status: 'closed', supplierName: 'Учебный поставщик' } });
  });
  await page.evaluate(async () => {
    const { contract } = await import('/app/sections/contracts.js');
    const { openCard } = await import('/app/ui/kit/card.js');
    openCard(contract, { id: 'contract' }, { close() {}, changed() {} });
  });
  const drawer = page.locator('aside[data-k="drawer"]');
  await drawer.getByRole('button', { name: 'Ещё действия' }).click();
  await drawer.getByRole('menuitem', { name: 'Удалить' }).click();
  await page.getByText(/Отменить удаление нельзя/).waitFor();
  assert.equal(await page.getByText(/Можно восстановить из корзины/).count(), 0);
  await screenshot(page, 'c335-contract-delete-' + theme);
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page.getByText('Удалено', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Отменить', exact: true }).count(), 0);
  assert.deepEqual(calls, ['GET', 'DELETE']);
  assert.deepEqual([...errors, ...declined], []);
});

test('C335: поставщик остаётся у точного варианта товара', async t => {
  const { page, errors, writes } = await fixture(t, 'light');
  const row = { name: 'Колпачок', unit: 'шт', article: 'A' };
  const stock = [{ ...row, id: 'a' }, { ...row, id: 'b' }, { ...row, id: 'a', article: 'B' }, { ...row, id: 'a', unit: 'кг' }];
  const request = { title: row.name, unit: row.unit, article: row.article, materialId: 'a', supplierName: 'Первый' };
  await page.route('**/api/stock/lookup*', route => route.fulfill({ json: { items: stock } }));
  await page.route('**/api/supply/requests/lookup*', route => route.fulfill({ json: { items: [
    request, { ...request, materialId: null, supplierName: 'Без связи' },
  ] } }));
  const items = await page.evaluate(async () => (await (await import('/app/sections/requests.js')).pastItems()).map(x =>
    [x.values.materialId ?? null, x.values.article, x.values.unit, x.values.supplierName ?? null]));
  assert.deepEqual(items, [['a', 'A', 'шт', 'Первый'], ['b', 'A', 'шт', null], ['a', 'B', 'шт', null], ['a', 'A', 'кг', null], [null, 'A', 'шт', 'Без связи']]);
  assert.deepEqual([...errors, ...writes], []);
});

for (const theme of ['light', 'dark']) test(`C335: чужая правка второй позиции блокирует продолжение и повтор (${theme})`, async t => {
  const requests = ['Болт', 'Гайка'].map((title, i) => ({ id: 'row-' + i, title, qty: 3, unit: 'шт', status: 'ordered', priceHint: 0 }));
  const { page, writes, currentInvoice, errors } = await fixture(t, theme, { role: 'admin', canMoney: true, initialInvoice: { version: 3, requests, amount: 0 } });
  await page.route('**' + invoicePath, route => {
    const invoice = currentInvoice();
    if (writes.length && invoice.version === 4) {
      invoice.version++;
      invoice.requests[1].priceHint = 777;
      invoice.requests[1].qty = 8;
      invoice.amount = 877;
    }
    return route.fulfill({ json: invoice });
  });
  await page.goto(origin + '/app/#requests?of=invoicecard&open=c275-invoice');
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Ещё действия' }).click();
  await drawer.getByRole('menuitem', { name: 'Внести суммы позиций' }).click();
  const fields = drawer.getByRole('table', { name: 'Ввод сумм позиций счёта' }).locator('input');
  await fields.first().fill('100');
  await fields.last().fill('200');
  const save = drawer.getByRole('button', { name: 'Сохранить суммы' });
  await save.click();
  await drawer.getByText(/после 1 из 2 строк/).waitFor();
  assert.equal(await save.isDisabled(), true);
  await screenshot(page, 'c335-amount-conflict-' + theme);
  await drawer.getByRole('button', { name: 'Обновить счёт' }).click();
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await drawer.getByText(/777.*₽/).first().waitFor();
  assert.equal(writes.length, 1);
  assert.equal(currentInvoice().requests[1].qty, 8);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test(`рублёвый счёт: суммы 13 строк вводятся в одной форме и повторно открываются (${theme})`, async t => {
  const rows = Array.from({ length: 13 }, (_, i) => ({ id: 'line-' + i, title: 'Позиция ' + (i + 1), qty: i + 1, unit: 'шт', status: 'ordered', priceHint: 0 }));
  const { page, writes, currentInvoice, errors, declined } = await fixture(t, theme, { role: 'admin', canMoney: true,
    initialInvoice: { version: 3, requests: rows, amount: 0 } });
  await page.goto(origin + '/app/#requests?of=invoicecard&open=c275-invoice');
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Ещё действия' }).click();
  await drawer.getByRole('menuitem', { name: 'Внести суммы позиций' }).click();
  const fields = drawer.getByRole('table', { name: 'Ввод сумм позиций счёта' }).locator('input[type="number"]');
  await fields.first().waitFor();
  assert.equal(await fields.count(), 13);
  await fields.nth(0).fill('123.45');
  await fields.nth(0).press('Tab');
  assert.equal(await fields.nth(1).evaluate(node => node === document.activeElement), true);
  await fields.nth(1).fill('50');
  await screenshot(page, `invoice-amounts-13-${theme}`);
  await drawer.getByRole('button', { name: 'Сохранить суммы' }).click();
  await drawer.getByText('123,45 ₽').first().waitFor();
  assert.deepEqual(writes.filter(w => w.path.includes('/lines/')).map(w => ({ id: w.path.split('/').at(-1), ...w.body })), [
    { id: 'line-0', lineAmount: 123.45, version: 3 },
    { id: 'line-1', lineAmount: 50, version: 4 },
  ]);
  assert.equal(currentInvoice().amount, 173.45);
  assert.deepEqual(currentInvoice().requests.map(row => row.qty), rows.map(row => row.qty));
  await drawer.getByRole('button', { name: 'Ещё действия' }).click();
  await drawer.getByRole('menuitem', { name: 'Внести суммы позиций' }).click();
  const reopened = drawer.getByRole('table', { name: 'Ввод сумм позиций счёта' }).locator('input[type="number"]');
  await reopened.first().waitFor();
  assert.equal(await reopened.nth(0).inputValue(), '123.45');
  assert.equal(await reopened.nth(1).inputValue(), '50');
  assert.deepEqual(errors, []); assert.deepEqual(declined, []);
});

test('узкая панель: длинное название не выталкивает сумму и кнопку сохранения', async t => {
  const { page, errors } = await fixture(t, 'light', { role: 'admin', canMoney: true, width: 1440,
    initialInvoice: { version: 1, requests: [{ id: 'long', title: 'Перчатки трикотажные хлопчатобумажные с полимерным покрытием, усиленной манжетой и длинным описанием поставщика', qty: 200, unit: 'уп', status: 'ordered', priceHint: 0 }] } });
  await page.goto(origin + '/app/#requests?of=invoicecard&open=c275-invoice');
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Ещё действия' }).click();
  await drawer.getByRole('menuitem', { name: 'Внести суммы позиций' }).click();
  await drawer.getByRole('table', { name: 'Ввод сумм позиций счёта' }).locator('input[type="number"]').fill('12345.67');
  await screenshot(page, 'invoice-amounts-long-narrow');
  const title = drawer.locator('table[aria-label="Ввод сумм позиций счёта"] .k-clamp').first();
  assert.match(await title.getAttribute('title'), /усиленной манжетой и длинным описанием/);
  const box = await drawer.getByRole('button', { name: 'Сохранить суммы' }).boundingBox();
  const panel = await drawer.boundingBox();
  assert.ok(panel && panel.width < 700, 'проверяется именно узкая пристыкованная панель');
  assert.ok(box && box.x >= 0 && box.x + box.width <= 1440);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.deepEqual(errors, []);
});
