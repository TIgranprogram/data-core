import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
const root = process.env.C287_DEPS_ROOT || fileURLToPath(new URL('../../../', import.meta.url));
const { chromium } = await import(pathToFileURL(resolve(root, 'tools/design-checks/node_modules/playwright-core/index.mjs')));
const { findBrowser } = await import(pathToFileURL(resolve(root, 'tools/browser-path.mjs')));

const origin = 'http://127.0.0.1:4393';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const oid = value => String(value).padStart(24, '0');
const invId = oid(601), supplierId = oid(410), basketId = oid(37);
const operationId = '6a365d31-cd1b-4282-a35e-77313b80e700';
const rows = Array.from({ length: 7 }, (_, index) => ({
  id: oid(index + 1), invoiceId: invId, status: 'ordered', supplierId, supplierName: 'Учебный поставщик',
  num: 900 + index, title: index < 2 ? 'Гайка М8' : 'Позиция ' + (index + 1), article: '0000' + (index + 1), materialId: index < 2 ? oid(300) : oid(320 + index), qty: index + 1, priceHint: (index + 1) * 100, unit: 'шт',
  invoiceStatus: 'draft', invoiceCanAttach: true,
  basketOrder: { id: basketId, operationId, name: 'Заглушки', requestCount: 7 },
  photo: { url: '/uploads/fixture.svg', thumb: '/uploads/fixture.svg' },
}));
const catalog = { id: oid(500), materialId: oid(500), name: 'Новый крепёж', categoryName: 'Метизы', typeName: 'Гайки', unit: 'шт' };

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser() }); });
after(async () => browser?.close());
const orderPath = '/api/supply/baskets/' + basketId + '/orders/' + operationId;
const savePath = '/api/supply/invoices/' + invId + '/draft-basket';
const invoicePath = '/api/supply/invoices/' + invId;

async function fixture(t, scenario) {
  const dark = scenario === 'hang-after';
  const page = await browser.newPage({ viewport: { width: dark ? 1024 : 1440, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  await page.clock.install();
  const user = { id: oid(700), role: scenario === 'director' ? 'director' : 'manager',
    sections: ['requests'], canMoney: true, requestCartCreate: true };
  const draft = { id: invId, status: 'draft', version: 3, no: '', supplierId, supplierName: rows[0].supplierName, requests: structuredClone(rows), amount: 2800,
    basketContext: { kind: 'order', basketId, operationId } };
  let invoice = structuredClone(draft);
  const writes = [], reads = [], errors = [], external = [];
  let applied = 0, refreshed = 0, failedRead = false, roleRevoked = false;
  let release;
  const held = new Promise(done => { release = done; });
  t.after(release);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(({ user, dark }) => {
    if (dark) localStorage.setItem('dc-theme', 'dark');
    if (!localStorage.getItem('dca_user') && !sessionStorage.getItem('fixture-initialized')) {
      localStorage.setItem('dca_user', JSON.stringify(user));
      localStorage.setItem('dca_access', 'local-fixture');
      localStorage.setItem('dca_refresh', 'local-fixture');
      sessionStorage.setItem('fixture-initialized', '1');
    }
  }, { user, dark });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) { external.push(req.resourceType()); return route.abort(); }
    if (path === '/uploads/fixture.svg') return route.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="green"/></svg>' });
    if (path === '/api/stock/lookup') return route.fulfill({ json: items([catalog]) });
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c309-test' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/supply/baskets/' + basketId + '/orders/' + operationId) {
      reads.push(path);
      const operationRows = scenario === 'multi-invoice' ? [...invoice.requests, {
        ...rows[0], id: oid(77), invoiceId: oid(999), qty: 6, article: '00999',
      }] : invoice.requests;
      return route.fulfill({ json: { id: basketId, name: 'Заглушки', operationId,
        requests: operationRows.map(({ invoiceId: ignored, ...row }) => row) } });
    }
    if (path === '/api/supply/baskets/' + basketId) {
      reads.push(path);
      return route.fulfill({ status: 404 });
    }
    if (path === invoicePath && req.method() === 'GET') {
      reads.push(path);
      if (writes.length && scenario === 'review-error' && !failedRead) {
        failedRead = true;
        return route.fulfill({ status: 500, json: { message: 'Учебное чтение недоступно' } });
      }
      if (writes.length && scenario === 'review-switch') {
        await held;
        return route.fulfill({ json: invoice }).catch(() => undefined);
      }
      return route.fulfill({ json: invoice });
    }
    if (path === savePath && req.method() === 'PATCH') {
      const body = req.postDataJSON();
      writes.push({ path, body, key: req.headers()['idempotency-key'],
        actor: req.headers().authorization === 'Bearer fixture-second' ? 'second' : 'first' });
      if (scenario === '401-expired' || (['401-refresh', '401-switch'].includes(scenario) && writes.length === 1)) {
        return route.fulfill({ status: 401, json: { message: 'Учебный сеанс истёк' } });
      }
      if (typeof scenario === 'number') {
        return route.fulfill({ status: scenario, contentType: scenario === 413 ? 'text/html' : 'application/json',
          headers: scenario === 429 ? { 'Retry-After': '4' } : {},
          body: scenario === 413 ? '<html>Payload Too Large</html>' : JSON.stringify({ message: 'Учебный отказ ' + scenario }) });
      }
      if (scenario === 'http500-before' && writes.length === 1) return route.fulfill({ status: 500, json: { message: 'Учебный 500 до записи' } });
      if (scenario === 'neighbor-changed' && writes.length === 1) {
        invoice.requests[1].qty = 8;
        invoice.version++;
        return route.abort('failed');
      }
      if (scenario === 'rights-changed' && writes.length === 1) {
        invoice.no = 'Учебный номер';
        return route.abort('failed');
      }
      if (['network-before', 'review-error', 'review-switch', 'remove-unknown', 'multi-invoice', 'role-revoked'].includes(scenario) && writes.length === 1) {
        return route.abort('failed');
      }
      if (scenario === 'hang-before' && writes.length === 1) {
        await held;
        return route.abort('failed').catch(() => undefined);
      }
      if (scenario === 'partial-200') return route.fulfill({ json: { id: invId, basketContext: invoice.basketContext } });
      if (scenario === 'malformed-200') return route.fulfill({ contentType: 'application/json', body: '{"id":' });
      if (scenario === 'foreign-200') return route.fulfill({ json: { ...invoice, id: oid(603), version: 4 } });
      if (scenario === 'partial-line-200') return route.fulfill({ json: { ...invoice, version: 4,
        requests: invoice.requests.map(row => ({ id: row.id, qty: row.id === rows[0].id ? 11 : row.qty })) } });
      if (body.version !== invoice.version) return route.fulfill({ status: 409, json: { message: 'Счёт изменился' } });
      const qtyById = new Map(body.edits.map(edit => [edit.requestId, edit.qty]));
      invoice.requests = invoice.requests.filter(row => !body.removeIds.includes(row.id))
        .map(row => qtyById.has(row.id) ? { ...row, qty: qtyById.get(row.id) } : row);
      for (const item of body.items) invoice.requests.push({ ...rows[0], id: oid(25), num: 925, title: catalog.name, ...item });
      invoice.version++;
      applied++;
      if (scenario === 'http500-after') return route.fulfill({ status: 500, json: { message: 'Учебный 500 после записи' } });
      if (scenario === 'network-after' || (scenario === 'network-after-open' && writes.length === 1)) return route.abort('failed');
      if (scenario === 'hang-after') {
        await held;
        return route.abort('failed').catch(() => undefined);
      }
      return route.fulfill({ json: invoice });
    }
    if (path === '/api/auth/refresh' && req.method() === 'POST') {
      refreshed++;
      if (scenario === '401-switch') {
        await held;
        return route.fulfill({ json: { access: 'fixture-refreshed', refresh: 'fixture-refresh' } }).catch(() => undefined);
      }
      return scenario === '401-refresh' ? route.fulfill({ json: { access: 'fixture-refreshed', refresh: 'fixture-refresh' } })
        : route.fulfill({ status: 401, json: { message: 'Учебный вход завершён' } });
    }
    if (path === '/api/auth/login' && req.method() === 'POST') {
      return route.fulfill({ json: { access: 'fixture-second', refresh: 'fixture-refresh-second', user: { ...user, id: oid(701) } } });
    }
    if (path === '/api/client-errors/events') return route.fulfill({ status: 204 });
    if (!['GET', 'HEAD'].includes(req.method())) writes.push({ unexpected: req.method(), path });
    if (path === '/api/auth/me') return route.fulfill({ json: req.headers().authorization === 'Bearer fixture-second'
      ? { ...user, id: oid(701) } : roleRevoked ? { ...user, role: 'user', canMoney: false } : user });
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      return route.fulfill({ json: items(invoice.requests.filter(row => !status || status.split(',').includes(row.status))) });
    }
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests?view=board');
  const panel = page.getByRole('dialog');
  const opener = page.getByRole('region', { name: 'Заказать', exact: true })
    .getByRole('button', { name: 'Открыть в редакторе корзины', exact: true });
  const first = panel.getByLabel('Количество: №900 · Гайка М8', { exact: true });
  const neighbor = panel.getByLabel('Количество: №901 · Гайка М8', { exact: true });
  const save = panel.getByRole('button', { name: 'Сохранить корзину', exact: true });
  async function open() {
    await opener.click();
    await first.waitFor();
    await save.waitFor();
  }
  await open();
  return { page, panel, first, neighbor, save, open, writes, reads, errors, external, release,
    refreshed: () => refreshed, applied: () => applied, model: () => structuredClone(invoice),
    changeNeighbor: () => { invoice.requests[1].qty = 8; invoice.version++; },
    revokeRole: () => { roleRevoked = true; } };
}

async function begin(f) {
  assert.equal(await f.first.inputValue(), '1');
  assert.equal(await f.neighbor.inputValue(), '2');
  await f.first.fill('11');
  await f.first.blur();
  await f.save.click();
  const limit = Date.now() + 4000;
  while (!f.writes.length && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(f.writes[0]?.body, { basketId, operationId, version: 3,
    edits: [{ requestId: rows[0].id, expectedQty: 1, qty: 11 }], removeIds: [], items: [] });
}

async function shot(f, label) {
  const dir = process.env.C287_ORDERED_OUTCOME_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await f.page.screenshot({ path: join(dir, label + '.png'), animations: 'disabled' });
}

async function closeReopen(f, expected, unknown = false) {
  const modal = f.page.locator('.modal').last();
  await f.panel.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await modal.getByRole('button', { name: 'Отмена', exact: true }).click();
  assert.equal(await f.first.inputValue(), '11');
  await f.panel.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await modal.getByRole('button', { name: unknown ? 'Закрыть форму' : 'Выйти', exact: true }).click();
  await f.first.waitFor({ state: 'hidden' });
  await f.open();
  assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], [expected, '2']);
}

for (const status of [400, 403, 404, 409, 413, 429]) {
  test('Явный отказ ' + status, async t => {
    const f = await fixture(t, status);
    await begin(f);
    const error = f.panel.locator('.form-error').filter({ visible: true });
    await error.waitFor();
    const text = (await error.innerText()).replace(/\s+/g,' ').trim();
    assert.ok(text);
    assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['11','2']);
    assert.equal(f.writes.length, 1);
    assert.equal(f.applied(), 0);
    await shot(f, 'status-' + status);
    t.diagnostic(JSON.stringify({ status, error: text, canSave: await f.save.isEnabled(), value: '11', neighbor: '2', writes: f.writes.length }));
    await closeReopen(f, '1');
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.external, []);
    assert.deepEqual(f.errors, []);
  });
}

for (const mode of ['hang-before', 'hang-after', 'network-before', 'network-after', 'http500-before', 'http500-after']) {
  test('Исход недоступного ответа: ' + mode, async t => {
    const f = await fixture(t, mode);
    await begin(f);
    if (mode.startsWith('hang')) await f.page.clock.fastForward(21000);
    await f.save.waitFor();
    const check = f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true });
    await check.waitFor();
    assert.equal(await f.save.isEnabled(), false);
    assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['11','2']);
    assert.equal(f.applied(), mode.endsWith('after') ? 1 : 0);
    assert.equal(f.model().requests[1].qty, 2);
    assert.equal(f.writes.length, 1);
    const readsBefore = f.reads.length;
    await check.click();
    const savedCard = f.panel.getByRole('button', { name: 'Открыть сохранённую карточку', exact: true });
    await savedCard.waitFor();
    assert.deepEqual(f.reads.slice(readsBefore).sort(), [invoicePath, orderPath].sort());
    assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['11','2']);
    const retry = f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true });
    assert.equal(await retry.count(), mode.endsWith('after') ? 0 : 1);
    await shot(f, mode);
    if (mode.endsWith('before')) {
      const done = f.page.waitForResponse(response => response.url().endsWith(savePath) && response.status() === 200);
      await retry.click();
      await done;
      await f.first.waitFor({ state: 'hidden' });
      assert.equal(f.writes.length, 2);
      assert.equal(f.applied(), 1);
      assert.deepEqual(f.writes[0].body, f.writes[1].body);
    } else {
      await closeReopen(f, '11', true);
    }
    assert.equal(f.model().requests[1].qty, 2);
    t.diagnostic(JSON.stringify({ mode, applied: f.applied(), writes: f.writes.length, exactRead: true }));
    assert.deepEqual(f.external, []);
    assert.deepEqual(f.errors, []);
  });
}

for (const mode of ['401-refresh','401-expired']) {
  test(mode, async t => {
    const f = await fixture(t, mode);
    const success = mode === '401-refresh' && f.page.waitForResponse(r => r.url().endsWith(savePath) && r.status() === 200);
    await begin(f);
    if (mode === '401-refresh') {
      await success;
      assert.equal(f.writes.length, 2);
      assert.ok(f.writes[0].key && f.writes[0].key === f.writes[1].key);
      assert.equal(f.applied(), 1);
    } else {
      await f.page.getByRole('button', { name: 'Войти', exact: true }).waitFor();
      assert.equal(f.writes.length, 1);
      assert.equal(f.applied(), 0);
      await f.page.evaluate(async () => {
        const { login } = await import('/app/core/api.js');
        await login('second-fixture-user', 'synthetic');
      });
      await f.page.reload();
      await f.open();
      assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['1','2']);
      assert.equal(f.writes.length, 1);
    }
    assert.equal(f.refreshed(), 1);
    assert.equal(f.model().requests[1].qty, 2);
    t.diagnostic(JSON.stringify({ mode, refreshed: f.refreshed(), writes: f.writes.length, applied: f.applied() }));
  });
}

for (const mode of ['partial-200', 'malformed-200', 'foreign-200', 'partial-line-200', 'neighbor-changed', 'rights-changed', 'review-error']) {
  test('Сверка при ' + mode, async t => {
    const f = await fixture(t, mode);
    await begin(f);
    const check = f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true });
    await check.click();
    if (mode === 'review-error') {
      await f.panel.getByText(/Проверка не удалась/).waitFor();
      assert.equal(await f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true }).count(), 0);
      assert.equal(await f.first.inputValue(), '11');
      await check.click();
    }
    await f.panel.getByRole('button', { name: 'Открыть сохранённую карточку', exact: true }).waitFor();
    await shot(f, mode);
    assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['11','2']);
    const retry = f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true });
    assert.equal(await retry.count(), ['neighbor-changed', 'rights-changed'].includes(mode) ? 0 : 1);
    assert.equal(f.writes.length, 1);
    assert.equal(f.applied(), 0);
  });
}

test('Ожидающий 401-refresh не повторяет PATCH после входа другого сотрудника', async t => {
  const f = await fixture(t, '401-switch');
  await begin(f);
  const limit = Date.now() + 4000;
  while (!f.refreshed() && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.refreshed(), 1);
  await f.page.evaluate(async () => {
    const { login } = await import('/app/core/api.js');
    await login('second-fixture-user', 'synthetic');
  });
  f.release();
  await f.page.clock.fastForward(25000);
  await f.page.goto(origin + '/app/#requests?view=board');
  await f.page.locator('.modal').getByRole('button', { name: 'Выйти', exact: true }).click();
  await f.open();
  assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['1','2']);
  assert.equal(f.applied(), 0);
  assert.deepEqual(f.writes.map(write => write.actor), ['first']);
});

test('Сосед изменился после первой сверки и до нажатия ручного повтора', async t => {
  const f = await fixture(t, 'network-before');
  await begin(f);
  await f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true }).click();
  const retry = f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true });
  await retry.waitFor();
  f.changeNeighbor();
  const readsBefore = f.reads.length;
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  assert.deepEqual(f.reads.slice(readsBefore).sort(), [invoicePath, orderPath].sort());
  assert.equal(f.writes.length, 1);
  assert.equal(f.applied(), 0);
  assert.equal(await f.first.inputValue(), '11');
  assert.equal(f.model().requests[1].qty, 8);
});

test('Право отозвано после сверки, второй PATCH не уходит', async t => {
  const f = await fixture(t, 'role-revoked');
  await begin(f);
  await f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true }).click();
  const retry = f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true });
  await retry.waitFor();
  f.revokeRole();
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  assert.equal(f.writes.length, 1);
  assert.equal(f.applied(), 0);
  assert.equal(await f.first.inputValue(), '11');
});

test('Другой счёт той же операции не подменяет состав выбранного счёта', async t => {
  const f = await fixture(t, 'multi-invoice');
  await begin(f);
  await f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true }).click();
  await f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true }).waitFor();
  assert.equal(await f.panel.getByText('00999', { exact: false }).count(), 0);
  assert.equal(f.writes.length, 1);
});

test('Прежняя роль директора сохраняет заказанную корзину', async t => {
  const f = await fixture(t, 'director');
  const done = f.page.waitForResponse(response => response.url().endsWith(savePath) && response.status() === 200);
  await begin(f);
  await done;
  await f.first.waitFor({ state: 'hidden' });
  assert.equal(f.applied(), 1);
  assert.equal(f.writes.length, 1);
});

test('Неопределённый исход снятия и добавления строк не предлагает повтор', async t => {
  const f = await fixture(t, 'remove-unknown');
  await f.panel.getByRole('button', { name: 'Убрать: №901 · Гайка М8', exact: true }).click();
  await f.panel.getByRole('button', { name: 'Добавить позицию', exact: true }).click();
  await f.panel.getByRole('button', { name: /^Метизы/ }).click();
  await f.panel.getByRole('button', { name: /^Гайки/ }).click();
  await f.panel.getByRole('button', { name: 'В корзину: ' + catalog.name, exact: true }).click();
  await f.panel.getByRole('button', { name: 'Готово', exact: true }).click();
  await f.save.click();
  const check = f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true });
  await check.click();
  await f.panel.getByRole('button', { name: 'Открыть сохранённую карточку', exact: true }).waitFor();
  assert.equal(await f.panel.getByRole('button', { name: 'Повторить сохранение', exact: true }).count(), 0);
  assert.equal(await f.neighbor.count(), 0);
  await f.panel.getByText(catalog.name, { exact: true }).waitFor();
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].body.removeIds, [rows[1].id]);
  assert.deepEqual(f.writes[0].body.items, [{ materialId: catalog.id, qty: 1 }]);
  assert.equal(f.applied(), 0);
  assert.equal(f.model().requests[1].qty, 2);
});

test('Смена входа во время чтения сверки не показывает данные прежнего сотрудника', async t => {
  const f = await fixture(t, 'review-switch');
  await begin(f);
  const nextRead = f.page.waitForRequest(r => r.method() === 'GET' && r.url().endsWith(invoicePath));
  await f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true }).click();
  await nextRead;
  await f.page.evaluate(async () => {
    const { login } = await import('/app/core/api.js');
    await login('second-fixture-user', 'synthetic');
  });
  f.release();
  await f.page.clock.fastForward(25000);
  assert.equal(await f.panel.getByRole('button', { name: 'Открыть сохранённую карточку', exact: true }).count(), 0);
  await f.page.goto(origin + '/app/#requests?view=board');
  await f.page.locator('.modal').getByRole('button', { name: 'Закрыть форму', exact: true }).click();
  await f.open();
  assert.deepEqual([await f.first.inputValue(), await f.neighbor.inputValue()], ['1','2']);
  assert.deepEqual(f.writes.map(write => write.actor), ['first']);
  assert.equal(f.applied(), 0);
});

test('Штатный ответ подтверждает изменение количества, снятие и добавление', async t => {
  const f = await fixture(t, 'normal');
  await f.first.fill('11');
  await f.panel.getByRole('button', { name: 'Убрать: №902 · Позиция 3', exact: true }).click();
  await f.panel.getByRole('button', { name: 'Добавить позицию', exact: true }).click();
  await f.panel.getByRole('button', { name: /^Метизы/ }).click();
  await f.panel.getByRole('button', { name: /^Гайки/ }).click();
  await f.panel.getByRole('button', { name: 'В корзину: ' + catalog.name, exact: true }).click();
  await f.panel.getByRole('button', { name: 'Готово', exact: true }).click();
  const done = f.page.waitForResponse(response => response.url().endsWith(savePath) && response.status() === 200);
  await f.save.click();
  await done;
  await f.first.waitFor({ state: 'hidden' });
  assert.deepEqual(f.writes.map(write => write.body), [{ basketId, operationId, version: 3,
    edits: [{ requestId: rows[0].id, expectedQty: 1, qty: 11 }], removeIds: [rows[2].id],
    items: [{ materialId: catalog.id, qty: 1 }] }]);
  assert.equal(f.applied(), 1);
  assert.equal(f.model().requests.find(row => row.id === rows[1].id).qty, 2);
  assert.equal(f.model().requests.some(row => row.id === rows[2].id), false);
  assert.equal(f.model().requests.some(row => row.materialId === catalog.id), true);
});

test('Открытие проверенной карточки сохраняет основание следующего редактирования', async t => {
  const f = await fixture(t, 'network-after-open');
  await begin(f);
  await f.panel.getByRole('button', { name: 'Проверить на сервере', exact: true }).click();
  await f.panel.getByRole('button', { name: 'Открыть сохранённую карточку', exact: true }).click();
  await f.page.locator('.modal').getByRole('button', { name: 'Закрыть форму', exact: true }).click();
  await f.panel.getByRole('button', { name: 'Редактировать', exact: true }).click();
  assert.equal(await f.first.inputValue(), '11');
  await f.first.fill('12');
  const done = f.page.waitForResponse(response => response.url().endsWith(savePath) && response.status() === 200);
  await f.save.click();
  await done;
  await f.first.waitFor({ state: 'hidden' });
  assert.deepEqual(f.writes[1].body.edits, [{ requestId: rows[0].id, expectedQty: 11, qty: 12 }]);
  assert.equal(f.model().requests[1].qty, 2);
  assert.equal(f.applied(), 2);
  assert.equal(f.writes.length, 2);
});
