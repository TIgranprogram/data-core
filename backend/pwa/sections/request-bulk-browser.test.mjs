import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4284';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const pageData = (items) => ({ items, total: items.length, page: 1, limit: 100, counts: {}, facets: {} });
const shot = async (page, name) => {
  if (process.env.C285_EVIDENCE) {
    await mkdir(process.env.C285_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.C285_EVIDENCE, 'requests-' + name + '.png'), animations: 'disabled' });
  }
};

test('доска и таблица заявок: частичная ошибка, отмена и подтверждение переноса в корзину', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  const user = { id: 'demo', role: 'admin', displayName: 'Анна Смирнова', canMoney: true };
  await page.addInitScript((u) => {
    localStorage.setItem('dc-theme', 'light');
    localStorage.setItem('dca_user', JSON.stringify(u));
    localStorage.setItem('dca_access', 'demo');
    localStorage.setItem('dca_refresh', 'demo');
  }, user);
  const rows = ['Профиль 40 × 20', 'Грунт по металлу', 'Болт М10'].map((title, i) => ({
    id: String(i + 1), title, num: 412 + i, qty: 5 + i, unit: 'шт', supplierName: 'Металлснаб',
    requestDate: '2026-11-30', priority: 'normal', status: i === 2 ? 'ordered' : 'requested', paid: i === 2,
  }));
  const patches = [], deletes = [];
  let boardReads = 0;
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      if (status === 'requested' && patches.length > 0) boardReads++;
      return route.fulfill({ json: pageData(rows.filter(r => !r.deleted && (!status || status === (r.paid ? 'paid' : r.status)))) });
    }
    const match = path.match(/^\/api\/supply\/requests\/(\d+)$/);
    if (match) {
      const row = rows.find(r => r.id === match[1]);
      if (request.method() === 'PATCH') {
        patches.push(row.id);
        if (row.id === '2') return route.fulfill({ status: 409, json: { message: 'Заявка изменилась' } });
        assert.equal(request.postDataJSON().priorityLabel, 'Срочно');
        row.priority = 'urgent';
      }
      if (request.method() === 'DELETE') { deletes.push(row.id); row.deleted = true; }
      return route.fulfill({ json: row });
    }
    return route.fulfill({ json: pageData([]) });
  });
  const btn = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/app/#requests');
  const select = (id) => page.locator('input[type=checkbox][data-id="' + id + '"]:visible');
  await select('1').check(); await select('2').check();
  await shot(page, 'board-selection');
  await btn('Сменить приоритет').click();
  await page.getByRole('dialog').getByRole('combobox').selectOption('urgent');
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить' }).click();
  await page.waitForFunction(() => !document.querySelector('.t-pick input[data-id="1"]')?.checked && document.querySelector('.t-pick input[data-id="2"]')?.checked);
  // Автоматическое обновление экрана через dc:changed следует за обновлением самой панели.
  await page.waitForTimeout(650);
  assert.ok(boardReads >= 1);
  assert.equal(await select('2').isChecked(), true);
  assert.deepEqual(patches, ['1', '2']);
  await btn('Снять выбор').click();
  await btn('Таблица').click();
  await select('1').check(); await select('2').check();
  await page.locator('.toasts .toast').first().waitFor({ state: 'hidden' });
  await shot(page, 'table-selection');
  await btn('Удалить в корзину').click();
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /2/);
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  assert.deepEqual(deletes, []);
  assert.equal(await select('2').isChecked(), true);
  await btn('Удалить в корзину').click();
  await shot(page, 'trash-confirm');
  await dialog.getByRole('button', { name: 'В корзину', exact: true }).click();
  await select('1').waitFor({ state: 'hidden' });
  assert.deepEqual(deletes, ['1', '2']);
  await page.getByText('Оплачено', { exact: true }).filter({ visible: true }).first().click();
  await select('3').check();
  await page.getByRole('region', { name: 'Выбранные записи' }).getByRole('button', { name: 'Принять на склад' }).waitFor();
  assert.equal(await btn('Удалить в корзину').count(), 0);
  assert.equal(await btn('Сменить приоритет').count(), 0);
});

test('C303: готовые заявки разных поставщиков переходят в «Заказать» одним запросом', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  const user = { id: 'demo', role: 'manager', displayName: 'Проверка заказа' };
  const make = (id, title, supplierId, extra = {}) => ({
    id, title, supplierId, supplierName: 'Одноимённый поставщик', qty: 6, unit: 'шт', status: 'requested', requestDate: '2026-11-30', ...extra,
  });
  const a = '000000000000000000000011', b = '000000000000000000000012';
  const rows = [
    make('1', 'Готовая заявка Альфа', a),
    make('2', 'Готовая заявка Бета', b),
    make('3', 'Без организации', null, { supplierName: '' }),
    make('4', 'Без количества', b, { qty: 0 }),
    make('5', 'Без единицы', b, { unit: '' }),
    make('6', 'Соседняя ручная заявка', a),
  ];
  const writes = [];
  let refuse = true;
  await page.addInitScript(u => {
    localStorage.setItem('dca_user', JSON.stringify(u));
    localStorage.setItem('dca_access', 'demo');
    localStorage.setItem('dca_refresh', 'demo');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/requests' && req.method() === 'GET') {
      const status = url.searchParams.get('status');
      return route.fulfill({ json: pageData(rows.filter(row => !status || row.status === status)) });
    }
    if (path.startsWith('/api/supply/') && req.method() !== 'GET') {
      const body = req.postDataJSON();
      writes.push({ path, method: req.method(), body });
      if (path !== '/api/supply/invoices' || req.method() !== 'POST') return route.fulfill({ status: 400 });
      if (refuse) return route.fulfill({ status: 409, json: { message: 'Состав заявок изменился' } });
      const selected = rows.filter(row => body.requestIds.includes(row.id));
      for (const row of selected) row.status = 'ordered';
      return route.fulfill({ status: 201, json: { items: selected.map(row => ({ id: 'invoice-' + row.id, supplierId: row.supplierId, status: 'draft' })) } });
    }
    return route.fulfill({ json: pageData([]) });
  });
  await page.goto(origin + '/app/#requests?view=board');
  const select = id => page.locator('input[type=checkbox][data-id="' + id + '"]:visible');
  const action = page.getByRole('toolbar', { name: 'Выбранные заявки' }).getByRole('button', { name: 'Заказал у поставщика', exact: true });
  const dialog = page.getByRole('dialog').filter({ hasText: 'Перевести в «Заказать»?' });
  const confirm = dialog.getByRole('button', { name: 'В «Заказать»', exact: true });
  await select('1').check();
  for (const [notice, incomplete] of ['3', '4', '5'].entries()) {
    await select(incomplete).check();
    await action.click();
    await page.locator('.toasts').getByText('Заполните поставщика, количество и единицу у всех выбранных заявок', { exact: true }).nth(notice).waitFor();
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(writes, []);
    assert.ok(await select(incomplete).isChecked());
    await select(incomplete).uncheck();
  }
  await select('2').check();
  await action.click();
  await dialog.getByText('По каждому из 2 поставщиков', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: 'Отмена', exact: true }).click();
  assert.deepEqual(writes, []);
  assert.ok(await select('1').isChecked());
  assert.ok(await select('2').isChecked());

  const expected = { path: '/api/supply/invoices', method: 'POST', body: { requestIds: ['1', '2'] } };
  await action.click();
  await confirm.click();
  await page.getByText('Состав заявок изменился', { exact: true }).waitFor();
  assert.deepEqual(writes, [expected]);
  assert.ok(await select('1').isChecked());
  assert.ok(await select('2').isChecked());
  assert.ok(rows.every(row => row.status === 'requested'));

  refuse = false;
  await action.click();
  await confirm.click();
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  for (const row of rows.slice(0, 2)) await ordered.getByText(row.title, { exact: true }).waitFor();
  const forming = page.getByRole('region', { name: 'Формировать', exact: true });
  for (const row of rows.slice(2)) await forming.getByText(row.title, { exact: true }).waitFor();
  assert.deepEqual(writes, [expected, expected]);
  assert.deepEqual(rows.slice(0, 2).map(row => row.supplierId), [a, b]);
});
