import assert from 'node:assert/strict';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../tools/browser-path.mjs';
import { areaStatusFixture, runAreaStatusTestIsolated, files, lastDate, olderDate, reportFile } from './area-status-git.fixture.mjs';

test('Пульт показывает сохранённые проверки, обновляет их локально и раскрывает детали с клавиатуры', async t => {
  if (runAreaStatusTestIsolated(t, import.meta.url)) return;
  const { pult, commit, write, root } = areaStatusFixture(t);
  const port = await pult.listen(0);
  const origin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', timezoneId: 'Europe/Moscow' });
  page.setDefaultTimeout(7000);
  const calls = [], unexpected = [], errors = [];
  let fail = false;
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', async response => {
    if (response.status() >= 400 && new URL(response.url()).pathname !== '/api/area-status') {
      errors.push(`${response.status()} ${new URL(response.url()).pathname} ${(await response.text()).slice(0, 200)}`);
    }
  });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') {
      unexpected.push(url.pathname);
      return route.abort();
    }
    calls.push(url.pathname);
    if (url.pathname === '/api/ai') return route.fulfill({ json: {} });
    if (url.pathname === '/api/area-status' && fail) return route.fulfill({ status: 500, json: {} });
    return route.continue();
  });
  await page.goto(origin + '/');
  await page.locator('#pills .pill').first().waitFor().catch(error => assert.fail([error.message, ...errors, ...calls].join('\n')));
  assert.equal(calls.includes('/api/area-status'), false);

  await page.getByRole('button', { name: /Состояние сайта/ }).click();
  await page.getByRole('heading', { name: /Состояние сайта/ }).waitFor();
  assert.equal(new URL(page.url()).hash, '#site-status');
  const area = id => page.locator('.area-card[data-area-id="' + id + '"]');
  const admin = area('admin');
  const summary = admin.locator('summary');
  await admin.getByText('Проверено', { exact: true }).waitFor();
  await area('requests').getByText('Есть находки', { exact: true }).first().waitFor();
  await area('server-common').getByText('Проверка устарела', { exact: true }).waitFor();
  await area('server-db').getByText('Проверок ещё нет', { exact: true }).waitFor();
  assert.equal(await area('server-db').locator('summary').count(), 0);
  assert.equal(await area('requests').getAttribute('data-state'), 'findings');
  assert.equal(await admin.locator('time').isVisible(), false);
  const borders = await page.locator('.area-card').evaluateAll(tiles => Object.fromEntries(tiles.map(tile => [tile.dataset.state, getComputedStyle(tile).borderTopColor])));
  assert.equal(borders.findings, borders.stale);
  assert.equal(new Set(Object.values(borders)).size, 3);

  await summary.focus();
  await page.keyboard.press('Enter');
  const meta = admin.locator('.area-metadata');
  await meta.getByText('Проверка кода (dc check)', { exact: true }).waitFor();
  assert.equal(await meta.locator('time').getAttribute('datetime'), lastDate);
  assert.match(await meta.locator('time').innerText(), /29.*13:05/);
  assert.equal(await meta.locator('code').innerText(), commit);
  const requests = area('requests');
  await requests.locator('summary').click();
  await requests.getByText('Обход сайта (dc audit)', { exact: true }).waitFor();
  assert.equal(await requests.locator('time').getAttribute('datetime'), olderDate);
  await requests.locator('summary').click();
  const evidence = process.env.PULT_AREA_STATUS_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: path.join(evidence, 'area-status-light-1440.png'), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  if (evidence) await page.screenshot({ path: path.join(evidence, 'area-status-dark-1024.png'), animations: 'disabled' });

  const firstOnScreen = () => page.locator('main').evaluate(main => {
    const top = main.getBoundingClientRect().top;
    const row = [...main.querySelectorAll('[data-area-id]')].find(tile => tile.getBoundingClientRect().bottom > top);
    return { id: row.dataset.areaId, top: row.getBoundingClientRect().top };
  });
  const count = await page.locator('.area-card').count();
  await page.locator('main').evaluate(main => { main.scrollTop = 320; });
  const anchor = await firstOnScreen();
  fail = true;
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await page.getByText('Не удалось прочитать проверки. Нажмите «Обновить». Показаны результаты последнего чтения.', { exact: true }).waitFor();
  assert.equal(await page.locator('.area-card').count(), count);
  assert.equal(await admin.getAttribute('open'), '');
  assert.equal(await admin.getAttribute('data-state'), 'snapshot');
  assert.equal(await page.locator('.area-status .pill.ok').count(), 0);
  const failedAnchor = await firstOnScreen();
  assert.equal(failedAnchor.id, anchor.id);
  assert.ok(Math.abs(failedAnchor.top - anchor.top) <= 1);
  assert.ok(await page.locator('.area-load-status').evaluate(node => {
    const banner = node.getBoundingClientRect(), main = node.closest('main').getBoundingClientRect();
    return banner.top >= main.top && banner.bottom <= main.bottom;
  }));
  if (evidence) {
    await page.screenshot({ path: path.join(evidence, 'area-status-snapshot-dark-1024.png'), animations: 'disabled' });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.screenshot({ path: path.join(evidence, 'area-status-snapshot-light-1024.png'), animations: 'disabled' });
    await page.emulateMedia({ colorScheme: 'dark' });
  }
  fail = false;
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await admin.getByText('Проверено', { exact: true }).waitFor();
  assert.equal(await admin.getAttribute('open'), '');
  assert.equal(await page.locator('.area-load-status').isVisible(), false);
  const recoveredAnchor = await firstOnScreen();
  assert.equal(recoveredAnchor.id, anchor.id);
  assert.ok(Math.abs(recoveredAnchor.top - anchor.top) <= 1);
  await page.locator('main').evaluate(main => { main.scrollTop = 0; });

  const previousStatusCalls = calls.filter(x => x === '/api/status').length;
  write(files.admin, 'Редактирование после проверки');
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await admin.getByText('Проверка устарела', { exact: true }).waitFor();
  assert.equal(await admin.locator('time').isVisible(), true);
  assert.equal(calls.filter(x => x === '/api/status').length, previousStatusCalls);

  await unlink(path.join(root, reportFile));
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await requests.getByText('Отчёт недоступен', { exact: true }).waitFor();
  assert.equal(await requests.getAttribute('data-state'), 'report-unavailable');
  write(reportFile, 'Подтверждение снова доступно\n');
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await requests.getByText('Есть находки', { exact: true }).waitFor();

  await page.getByRole('button', { name: /Что делать сейчас/ }).click();
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await page.locator('.area-card').count(), 0);
  await page.goto(origin + '/#site-status');
  await page.reload();
  await admin.getByText('Проверка устарела', { exact: true }).waitFor();
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
});
