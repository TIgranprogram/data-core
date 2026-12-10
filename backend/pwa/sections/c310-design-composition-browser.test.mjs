import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4310';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const user = { id: 'c310-user', role: 'admin', sections: ['design', 'salesorders', 'products'] };
const task = { id: 'task-1', code: 'D-17', title: 'Стенд выставочный', status: 'work', productId: 'saved-product' };
const linked = { orderId: 'order-a', orderNo: 'А-10', incomeId: 'moved-line' };
const module = { id: 'module-1', name: 'Каркас стенда', composition: [], workTypes: [] };
const productPath = (id) => `/api/products/${id}/composition`;
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, record, workflowState = { items: [], editable: false }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const compositionRequests = [], writes = [];
  t.after(() => page.close());
  page.setDefaultTimeout(3500);
  await page.addInitScript((user) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  const workflow = `/api/work-tasks/design/${task.id}`;
  const modulePath = `/api/modules/${module.id}`;
  const products = [productPath(task.productId), productPath('live-product')];
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice('/app/'.length) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/modules' || path === '/api/materials' || path === '/api/work-types' || products.includes(path) || path.startsWith(workflow) || path.startsWith(modulePath)) {
      const method = req.method();
      compositionRequests.push({ method, path });
      if (method !== 'GET') {
        writes.push({ method, path, body: req.postDataJSON() });
        return route.fulfill({ json: { id: 'saved-composition' } });
      }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === `/api/design-tasks/${task.id}`) return route.fulfill({ json: record });
    if (path === '/api/audit-logs/record' && url.searchParams.get('entityId') === task.id) {
      return route.fulfill({ json: { items: [{ action: 'designtask.created', label: 'Задача создана по исходной позиции', createdAt: '2026-11-10T12:00:00Z' }] } });
    }
    if (path === '/api/modules') return route.fulfill({ json: { items: [module] } });
    if (path === modulePath) return route.fulfill({ json: module });
    if (path === '/api/work-types') return route.fulfill({ json: { items: [{ id: 'type-1', name: 'Сварка каркаса' }] } });
    if (products.includes(path)) return route.fulfill({ json: { items: [{ id: 'entry-1', lineType: 'module', refId: module.id, quantity: 1 }] } });
    if (path === workflow + '/modules') return route.fulfill({ json: workflowState });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(`${origin}/app/#design?view=board&open=${task.id}`);
  const drawer = page.locator('aside[data-k="drawer"]');
  await drawer.getByRole('heading', { name: `${task.code} · ${task.title}` }).waitFor();
  return { page, drawer, compositionRequests, writes };
}

async function screenshot(drawer, name) {
  const dir = process.env.DC_C310_EVIDENCE;
  if (dir) await drawer.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

test('Потерянная позиция с сохранённым изделием оставляет историю без редактора и его запросов', async (t) => {
  const { drawer, compositionRequests, writes } = await fixture(t, { ...task, ...linked, production: { state: 'no-position' } });
  await drawer.getByText('История изменений', { exact: true }).click();
  await drawer.getByText('Задача создана по исходной позиции', { exact: true }).waitFor();
  assert.equal(await drawer.getByText('Состав изделия', { exact: true }).count(), 0, 'Редактор состава не должен монтироваться');
  assert.equal(await drawer.getByRole('button', { name: /Добавить в состав|Добавить вид работ|Перенести|Передать модуль в работу/ }).count(), 0);
  assert.deepEqual(compositionRequests, []);
  assert.deepEqual(writes, []);
  await drawer.getByText('Исходная позиция недоступна в этом договоре. Состав и маршрут открываются из задачи с действующей позицией.', { exact: true }).waitFor();
  await screenshot(drawer, 'D08-no-position');
});

test('Самостоятельная задача добавляет модуль в состав своего изделия', async (t) => {
  const { page, drawer, writes } = await fixture(t, { ...task, production: { state: 'standalone' } });
  await drawer.getByText('Добавить модуль или деталь', { exact: true }).click();
  await drawer.getByRole('combobox', { name: 'Название или обозначение' }).fill(module.name);
  await drawer.getByRole('option').filter({ hasText: module.name }).click();
  const post = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === productPath(task.productId));
  await drawer.getByRole('button', { name: 'Добавить в состав' }).click();
  await post;
  assert.deepEqual(writes, [{ method: 'POST', path: productPath(task.productId), body: { lineType: 'module', refId: module.id, quantity: 1, sortOrder: 1 } }]);
});

test('Действующая позиция открывает состав своего изделия и сохраняет маршрут модуля', async (t) => {
  const { page, drawer, compositionRequests, writes } = await fixture(t, { ...task, ...linked, production: { state: 'ready-for-review', productId: 'live-product' } });
  await drawer.getByText(module.name, { exact: true }).click();
  await drawer.getByLabel('Вид работ', { exact: true }).selectOption('type-1');
  const path = `/api/modules/${module.id}`;
  const patch = page.waitForResponse((response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname === path);
  await drawer.getByRole('button', { name: 'Добавить вид работ' }).click();
  await patch;
  assert.ok(compositionRequests.some((request) => request.path === productPath('live-product')));
  assert.equal(compositionRequests.some((request) => request.path === productPath(task.productId)), false);
  assert.deepEqual(writes, [{ method: 'PATCH', path, body: { workTypes: [{ workTypeId: 'type-1', sortOrder: 0 }] } }]);
});

test('Чужой выпуск блокирует готовность и передачу модуля, сохраняя редактор живого изделия', async (t) => {
  const { drawer, writes } = await fixture(t, { ...task, ...linked, production: { state: 'ready-for-review', productId: 'live-product' } }, {
    editable: true, items: [{ lineId: 'entry-1', task: null, ready: false, hasRoute: true, blockedByWork: { code: 'W-49', orderId: 'order-old' } }],
  });
  await drawer.getByText(module.name, { exact: true }).click();
  await drawer.getByText('Модуль уже выпущен по прежнему договору · W-49', { exact: true }).waitFor();
  assert.equal(await drawer.getByRole('checkbox', { name: 'Готово к работе' }).count(), 0);
  assert.equal(await drawer.getByRole('button', { name: 'Передать модуль в работу' }).count(), 0);
  assert.equal(await drawer.getByRole('link', { name: /W-49/ }).count(), 0);
  await drawer.getByLabel('Вид работ', { exact: true }).selectOption('type-1');
  assert.equal(await drawer.getByRole('button', { name: 'Добавить вид работ' }).isEnabled(), true);
  assert.deepEqual(writes, []);
  await screenshot(drawer, 'D08-previous-work');
});
