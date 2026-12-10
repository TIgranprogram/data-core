import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4310';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const fixtures = [
  { id: 'task-1', title: 'Первая задача', code: 'D-1', seq: 1, status: 'work', assigneeId: 'person-1' },
  { id: 'task-2', title: 'Вторая задача', code: 'D-2', seq: 2, status: 'work', assigneeId: 'person-2' },
];
const user = { id: 'c310-user', role: 'admin', displayName: 'Проверка проектирования', sections: ['design'] };
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { rejectTask, theme = 'light' } = {}) {
  const tasks = new Map(fixtures.map((row) => [row.id, row]));
  const writes = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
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
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/design-board') return route.fulfill({ json: { orders: [], tasks: [...tasks.values()] } });
    if (path === '/api/design-tasks') {
      const statuses = url.searchParams.get('status')?.split(',');
      const items = [...tasks.values()].filter(row => !statuses || statuses.includes(row.status));
      return route.fulfill({ json: { items, total: items.length } });
    }
    if (path.startsWith('/api/design-tasks/') && req.method() === 'PATCH') {
      const id = path.split('/').at(-1);
      const body = req.postDataJSON();
      writes.push({ id, body });
      if (id === rejectTask && body.status === 'done') return route.fulfill({ status: 409, json: { message: 'Задачу уже изменили' } });
      const row = { ...tasks.get(id), ...body };
      tasks.set(id, row);
      return route.fulfill({ json: row });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(`${origin}/app/#design?view=board`);
  const work = page.locator('.design-board .col[data-key="work"]');
  const task = (number) => work.getByRole('group', { name: `Открыть: ${fixtures[number - 1].title}` });
  const selected = page.getByRole('toolbar', { name: 'Выбранные заявки' });
  const dialog = page.locator('form[role="dialog"]');
  const notices = page.locator('.toasts');
  async function chooseBoth() {
    for (const number of [1, 2]) await task(number).getByRole('checkbox').check();
    await selected.getByText('Выбрано 2', { exact: true }).waitFor();
  }
  async function openTransfer() {
    await selected.getByRole('button', { name: 'Перевести…' }).click();
    await dialog.waitFor();
  }
  const complete = () => dialog.getByRole('button', { name: 'Завершить' }).click();
  return { page, task, selected, dialog, notices, writes, chooseBoth, openTransfer, complete };
}

const move = (number) => ({ id: `task-${number}`, body: { status: 'done' } });
const undo = (number) => ({ id: `task-${number}`, body: { status: 'work', assigneeId: `person-${number}` } });

async function screenshot(page, name) {
  const dir = process.env.DC_C310_EVIDENCE;
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) });
}

test('Частичный перенос обновляет доску, оставляет галку у отказа и отменяет только успешную запись', async (t) => {
  const { page, task, selected, notices, writes, chooseBoth, openTransfer, complete } = await fixture(t, { rejectTask: 'task-2' });
  await chooseBoth();
  await openTransfer();
  await complete();
  const result = notices.locator('.toast').filter({ hasText: 'Завершено: 1 задача' });
  await result.waitFor();
  await result.getByText(/D-2.*Задачу уже изменили/).waitFor();
  await task(1).waitFor({ state: 'hidden' });
  await selected.getByText('Выбрано 1', { exact: true }).waitFor();
  assert.equal(await task(2).getByRole('checkbox').isChecked(), true);
  await screenshot(page, 'D10-light-partial');

  await openTransfer();
  await complete();
  await notices.getByText('Завершено: 0 задач', { exact: true }).waitFor();
  assert.deepEqual(writes, [move(1), move(2), move(2)]);
  await result.getByRole('button', { name: 'Отменить' }).click();
  await task(1).waitFor();
  assert.deepEqual(writes, [move(1), move(2), move(2), undo(1)]);
});

test('Полный перенос снимает выбор и позволяет отменить обе записи', async (t) => {
  const { page, task, selected, notices, writes, chooseBoth, openTransfer, complete } = await fixture(t, { theme: 'dark' });
  await chooseBoth();
  await openTransfer();
  await complete();
  const result = notices.locator('.toast').filter({ hasText: 'Завершено: 2 задачи' });
  await result.waitFor();
  await selected.waitFor({ state: 'hidden' });
  await task(1).waitFor({ state: 'hidden' });
  await task(2).waitFor({ state: 'hidden' });
  await screenshot(page, 'D10-dark-done');
  assert.deepEqual(writes, [move(1), move(2)]);
  await result.getByRole('button', { name: 'Отменить' }).click();
  await task(1).waitFor();
  await task(2).waitFor();
  assert.deepEqual(writes, [move(1), move(2), undo(1), undo(2)]);
});

test('Первый отказ оставляет обе задачи выбранными и останавливает отправку', async (t) => {
  const { selected, notices, writes, chooseBoth, openTransfer, complete } = await fixture(t, { rejectTask: 'task-1' });
  await chooseBoth();
  await openTransfer();
  await complete();
  const result = notices.locator('.toast').filter({ hasText: 'Завершено: 0 задач' });
  await result.getByText(/D-1.*Не отправлено: 1/).waitFor();
  await selected.getByText('Выбрано 2', { exact: true }).waitFor();
  assert.equal(await result.getByRole('button', { name: 'Отменить' }).count(), 0);
  assert.deepEqual(writes, [move(1)]);
});

test('Отмена до подтверждения оставляет выбор без отправки', async (t) => {
  const { selected, dialog, writes, chooseBoth, openTransfer } = await fixture(t);
  await chooseBoth();
  await openTransfer();
  await dialog.getByRole('button', { name: 'Не переводить' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await selected.getByText('Выбрано 2', { exact: true }).waitFor();
  assert.deepEqual(writes, []);
});
