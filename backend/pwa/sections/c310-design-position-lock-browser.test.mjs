import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4310';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const prior = { id: 'task-a', code: 'D-17', title: 'Задача прежнего договора', orderId: 'order-a', orderNo: 'А-10', status: 'work', assignee: { name: 'Прежний исполнитель' } };
const locked = { incomeId: 'moved-line', title: 'Перенесённый стенд', qty: 1, lineNo: 1, task: null,
  blockedByTask: { id: prior.id, code: prior.code, orderId: prior.orderId } };
const available = { incomeId: 'second-line', title: 'Стеллаж для проектирования', qty: 1, lineNo: 2, task: null, blockedByTask: null };
const reason = 'Занята задачей D-17 прежнего договора';
const user = { id: 'c310-user', role: 'admin', sections: ['design', 'salesorders'] };
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { lines, free, open = '', theme = 'light', task = prior, otherTasks = [] }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const writes = [], reads = [];
  const tasks = [task, ...otherTasks];
  const counts = { free };
  for (const line of lines) if (line.task) counts[line.task.status] = (counts[line.task.status] || 0) + 1;
  t.after(() => page.close());
  page.setDefaultTimeout(3500);
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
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
    if (/^\/api\/design-(tasks|board)(\/|$)/.test(path) && req.method() !== 'GET') {
      writes.push({ path, body: req.postDataJSON() });
      return route.fulfill({ json: { id: 'new-task', code: 'D-18', ...req.postDataJSON() } });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/design-board') return route.fulfill({ json: { orders: [{
      orderId: 'order-b', productionNo: 'Б-20', linesCount: lines.length, counts,
    }], tasks: [] } });
    if (path === '/api/design-board/order-b/lines') return route.fulfill({ json: { lines } });
    const directTask = tasks.find((item) => path === `/api/design-tasks/${item.id}`);
    if (directTask) {
      reads.push(path);
      return route.fulfill({ json: directTask });
    }
    if (path === '/api/audit-logs/record' && url.searchParams.get('entityId') === task.id) {
      reads.push(`${path}?${url.searchParams}`);
      return route.fulfill({ json: { items: [{ action: 'designtask.created', label: 'История прежнего договора', createdAt: '2026-11-10T12:00:00Z' }] } });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(`${origin}/app/#design?view=board${open}`);
  const order = page.locator('.design-side-order');
  const drawer = page.locator('aside[data-k="drawer"]');
  return { page, order, drawer, reads, writes };
}

function namedRow(container, title) {
  return container.locator('[data-k="row"]').filter({ hasText: title });
}

async function dragStart(page, source, target) {
  const start = await source.locator('.k-row-name').boundingBox();
  const end = await target.boundingBox();
  assert.ok(start && end);
  await page.mouse.move(start.x + 5, start.y + 5);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + 90, { steps: 8 });
}

async function screenshot(page, name) {
  const dir = process.env.DC_C310_EVIDENCE;
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

test('Перенесённую позицию блокирует задача A, свободная позиция B доступна для переноса', async (t) => {
  const { page, order, drawer, writes } = await fixture(t, { lines: [locked, available], free: 1 });
  await order.getByText('не взято 1', { exact: true }).waitFor();
  await order.getByRole('button', { name: /Изделия/ }).click();
  const busyRow = namedRow(order, locked.title);
  const freeRow = namedRow(order, available.title);
  await busyRow.getByRole('link', { name: reason }).waitFor();
  assert.equal(await busyRow.getByRole('button', { name: /Действия с позицией/ }).count(), 0);
  assert.equal(await busyRow.locator('.design-side-grip').count(), 0);
  assert.equal(await freeRow.getByRole('button', { name: /Действия с позицией/ }).count(), 1);
  await screenshot(page, 'D12-light-board');

  const queue = page.locator('.design-board .col[data-key="queue"]');
  await dragStart(page, busyRow, queue);
  assert.equal(await page.locator('.drag-ghost').count(), 0);
  await page.mouse.up();
  assert.deepEqual(writes, []);
  await dragStart(page, freeRow, queue);
  await page.locator('.drag-ghost').waitFor();
  const write = page.waitForRequest((req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/design-tasks');
  await page.mouse.up();
  assert.deepEqual((await write).postDataJSON(), { incomeId: available.incomeId, status: 'queue' });

  await order.getByRole('button', { name: 'Открыть заказ № Б-20 в проектировании' }).click();
  const busyInDrawer = namedRow(drawer, locked.title);
  await busyInDrawer.getByRole('link', { name: reason }).waitFor();
  assert.equal(await busyInDrawer.getByRole('button').count(), 0);
  await namedRow(drawer, available.title).getByRole('button', { name: 'Взять в работу' }).waitFor();
  const counter = drawer.getByText('Ещё не взято', { exact: true });
  assert.deepEqual(await counter.locator('xpath=following-sibling::dd[1]').allTextContents(), ['1']);
});

test('В карточке B нет действий для единственной занятой позиции, по ссылке доступна история A', async (t) => {
  const ownTask = { id: 'task-b', code: 'D-18', title: 'Собственная история позиции', orderId: 'order-b', status: 'done' };
  const open = '&of=designorder&open=order-b';
  const { page, drawer, reads, writes } = await fixture(t, { lines: [{ ...locked, task: { id: ownTask.id, code: ownTask.code, status: ownTask.status } }], free: 0,
    open, theme: 'dark', otherTasks: [ownTask] });
  const line = namedRow(drawer, locked.title);
  const blocker = line.getByRole('link', { name: reason });
  await blocker.waitFor();
  await line.getByText('Завершены', { exact: true }).waitFor();
  assert.equal(await drawer.getByRole('button', { name: 'На распределение все позиции' }).count(), 0);
  assert.equal(await drawer.getByRole('button', { name: 'Взять в работу' }).count(), 0);
  const counter = drawer.getByText('Ещё не взято', { exact: true });
  assert.deepEqual(await counter.locator('xpath=following-sibling::dd[1]').allTextContents(), ['0']);
  assert.equal(await blocker.getAttribute('href'), '#design?open=task-a');
  await screenshot(page, 'D12-dark-order');
  await line.getByText(/поз\. 1 · Перенесённый стенд/).click();
  await drawer.getByRole('heading', { name: 'D-18 · Собственная история позиции' }).waitFor();
  await page.goto(`${origin}/app/#design?view=board${open}`);
  await blocker.click();
  await drawer.getByRole('heading', { name: 'D-17 · Задача прежнего договора' }).waitFor();
  await drawer.getByRole('link', { name: 'Договор А-10' }).waitFor();
  await drawer.getByText('Прежний исполнитель', { exact: true }).waitFor();
  await drawer.getByText('История изменений', { exact: true }).click();
  await drawer.getByText('История прежнего договора', { exact: true }).waitFor();
  assert.ok(reads.includes('/api/design-tasks/task-b'));
  assert.ok(reads.includes('/api/design-tasks/task-a'));
  assert.ok(reads.some((path) => path.includes('entityId=task-a')));
  assert.deepEqual(writes, []);
});

test('Завершённая задача A без замка не ограничивает позицию в B', async (t) => {
  const { order, drawer } = await fixture(t, { lines: [{ ...locked, blockedByTask: null }], free: 1,
    open: '&of=designorder&open=order-b', task: { ...prior, status: 'done' } });
  await order.getByText('не взято 1', { exact: true }).waitFor();
  const line = namedRow(drawer, locked.title);
  await line.getByRole('button', { name: 'Взять в работу' }).waitFor();
  await line.getByRole('button', { name: 'На распределение', exact: true }).waitFor();
  await drawer.getByRole('button', { name: 'На распределение все позиции' }).waitFor();
  assert.equal(await line.getByRole('link', { name: reason }).count(), 0);
});
