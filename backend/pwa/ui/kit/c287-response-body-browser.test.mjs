import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const assets = process.env.C287_RESPONSE_BASE_PWA
  ? pathToFileURL(process.env.C287_RESPONSE_BASE_PWA.replace(/[\\/]?$/, '/'))
  : new URL('../../', import.meta.url);
const subject = 'aaaaaaaaaaaaaaaaaaaa7287';
const neighbor = 'aaaaaaaaaaaaaaaaaaaa7288';
const basePath = '/api/supply/requests';
const subjectPath = basePath + '/' + subject;
const neighborPath = basePath + '/' + neighbor;
const staff = (id, name) => ({ id, displayName: name, role: 'manager', sections: ['requests', 'stock'] });
const first = staff('qa-c287-a', 'Учебный сотрудник А');
const second = staff('qa-c287-b', 'Учебный сотрудник Б');
const originalNote = 'Исходная заметка';
const draft = { qty: 12, notes: 'Учебное изменение количества' };
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const list = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { apply, width, theme, input = draft }) {
  const record = { id: subject, num: 7287, title: 'Профиль C287', article: 'C287-A', qty: 7, unit: 'м', status: 'requested', notes: originalNote };
  const sibling = { ...record, id: neighbor, num: 7288, article: 'C287-B', qty: 91, notes: 'Соседняя строка' };
  const state = { record, sibling, writes: [], reads: [], applied: 0, closed: false, late: null, lateAttempts: 0 };
  function applyWrite(data) {
    for (const key of ['qty', 'notes']) if (Object.hasOwn(data, key)) record[key] = data[key];
    state.applied++;
  }
  const json = (res, value, status = 200) =>
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname.startsWith('/app/') && req.method === 'GET') {
        const file = new URL(pathname.slice(5) || 'index.html', assets);
        if (!file.href.startsWith(assets.href)) return json(res, {}, 404);
        const body = await readFile(file);
        return res.writeHead(200, {
          'Content-Type': mime[extname(file.pathname)] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        }).end(body);
      }
      const auth = req.headers.authorization;
      if (pathname === subjectPath && req.method === 'PATCH') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const data = JSON.parse(body);
        state.writes.push({ auth, key: req.headers['idempotency-key'], id: subject, data });
        if (state.writes.length === 1) {
          if (apply) applyWrite(data);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.flushHeaders();
          res.once('close', () => { state.closed = true; });
          state.late = () => {
            state.lateAttempts++;
            if (!res.destroyed) res.end(JSON.stringify(record));
          };
          return;
        }
        if (data.expectedQty !== record.qty) return json(res, { code: 'STALE', message: 'Количество уже изменилось.' }, 409);
        applyWrite(data);
        return json(res, record);
      }
      if (pathname === '/api/auth/login' && req.method === 'POST') {
        return json(res, { access: 'synthetic-b', refresh: 'synthetic-refresh-b', user: second }, 201);
      }
      if (req.method !== 'GET') return res.writeHead(204).end();
      if (pathname === subjectPath || pathname === neighborPath) {
        state.reads.push({ id: pathname.split('/').at(-1), auth });
        return json(res, pathname === subjectPath ? record : sibling);
      }
      if (pathname === basePath) return json(res, list([record, sibling]));
      if (pathname === '/api/auth/me') return json(res, auth === 'Bearer synthetic-b' ? second : first);
      if (pathname === '/api/supply/lookups') return json(res, { suppliers: [], categories: [], companies: [], requestedBy: [] });
      return json(res, list([]));
    } catch (error) {
      if (!res.headersSent) return json(res, {}, error.code === 'ENOENT' ? 404 : 500);
      res.destroy();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort('blockedbyclient'));
  await page.addInitScript(({ first, theme }) => {
    localStorage.setItem('dc-theme', theme);
    if (!localStorage.getItem('dca_user')) {
      localStorage.setItem('dca_user', JSON.stringify(first));
      localStorage.setItem('dca_access', 'synthetic-a');
      localStorage.setItem('dca_refresh', 'synthetic-refresh-a');
    }
  }, { first, theme });
  await page.goto(origin + '/app/#requests?open=' + subject);
  const panel = page.locator('.drawer').last();
  await edit(panel);
  await panel.locator('[name=qty]').fill(String(input.qty));
  await panel.locator('[name=notes]').fill(input.notes);
  await panel.locator('.drawer-body').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.clock.install();
  return { origin, page, panel, state };
}

async function edit(panel) {
  await button(panel, 'Ещё действия').click();
  await panel.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
}

async function submitAndGetHeaders(page, panel) {
  const headers = page.waitForResponse(response => response.url().endsWith(subjectPath) && response.request().method() === 'PATCH');
  await button(panel, 'Сохранить').click();
  assert.equal((await headers).status(), 200);
}

async function screenshot(page, name) {
  const dir = process.env.C287_RESPONSE_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}

const evidence = /Сервер не подтвердил сохранение/i;
async function unknownAfterHeaders(t, { page, panel, state }, captureBaseline = false) {
  await submitAndGetHeaders(page, panel);
  assert.equal(state.closed, false);
  await page.clock.fastForward(21000);
  const message = panel.locator('[role=status], [role=alert]').filter({ hasText: evidence });
  try {
    await message.waitFor({ timeout: 1700 });
  } catch (error) {
    const body = await panel.innerText();
    t.diagnostic('После срока: HTTP 200 получен, записей ' + state.applied + ', соединение закрыто: ' + state.closed +
      ', форма ждёт: ' + /Сохраня|Сохранение/i.test(body));
    if (captureBaseline && process.env.C287_RESPONSE_BASE_PWA) await screenshot(page, 'baseline-200-body-pending-light-1440');
    throw error;
  }
  return message;
}

async function checkDraft(panel, expected = draft) {
  assert.equal(await panel.locator('[name=qty]').inputValue(), String(expected.qty));
  assert.equal(await panel.locator('[name=notes]').inputValue(), expected.notes);
}

async function checkUnknownVisible(panel, alert) {
  assert.equal(await button(panel, 'Сохранить').isDisabled(), true);
  const verify = button(panel, 'Проверить на сервере');
  await verify.waitFor();
  const geometry = await alert.evaluate(node => {
    const body = node.closest('.drawer-body')?.getBoundingClientRect() ?? node.closest('.drawer').getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, bodyTop: body.top, bodyBottom: body.bottom, viewportBottom: innerHeight };
  });
  assert.ok(geometry.top >= geometry.bodyTop - 1 && geometry.bottom <= Math.min(geometry.bodyBottom, geometry.viewportBottom) + 1,
    JSON.stringify(geometry));
  return verify;
}

function assertFirstWrite(state, expected = draft) {
  assert.equal(state.writes.length, 1);
  const [write] = state.writes;
  assert.equal(write.auth, 'Bearer synthetic-a');
  assert.equal(write.id, subject);
  assert.ok(write.key);
  assert.equal(Object.hasOwn(write.data, 'notes'), Object.hasOwn(expected, 'notes'));
  assert.deepEqual({ qty: write.data.qty, notes: write.data.notes, expectedQty: write.data.expectedQty },
    { qty: expected.qty, notes: expected.notes, expectedQty: 7 });
  assert.equal(state.sibling.qty, 91);
  assert.equal(state.sibling.notes, 'Соседняя строка');
}

async function verifyOnServer(page, verify, state, expected = draft) {
  const next = page.waitForResponse(response => response.url().endsWith(subjectPath) && response.request().method() === 'GET');
  const before = state.reads.length;
  await verify.click();
  assert.equal((await next).status(), 200);
  assert.deepEqual(state.reads.slice(before), [{ id: subject, auth: 'Bearer synthetic-a' }]);
  assertFirstWrite(state, expected);
}

async function checkSavedFields(panel, expected) {
  const section = panel.getByRole('heading', { name: 'На сервере сейчас', exact: true }).locator('..');
  await section.waitFor();
  const rows = await section.locator('dd').allTextContents();
  const values = [String(expected.qty)];
  if (Object.hasOwn(expected, 'notes')) values.push(expected.notes);
  assert.deepEqual(rows.sort(), values.sort());
}

async function reopenBoth(origin, page, panel) {
  await page.goto(origin + '/app/#requests?open=' + neighbor);
  await edit(panel);
  assert.equal(await panel.locator('[name=qty]').inputValue(), '91');
  assert.equal(await panel.locator('[name=notes]').inputValue(), 'Соседняя строка');
  await page.goto(origin + '/app/#requests?open=' + subject);
  await edit(panel);
  await checkDraft(panel);
}

test('C287 · PATCH после HTTP 200 ограничен сроком чтения тела', async t => {
  const fixtureState = await fixture(t, { apply: true, width: 1440, theme: 'light' });
  const { origin, page, panel, state } = fixtureState;
  const alert = await unknownAfterHeaders(t, fixtureState, true);
  assert.equal(state.applied, 1);
  assertFirstWrite(state);
  await checkDraft(panel);
  const verify = await checkUnknownVisible(panel, alert);
  await screenshot(page, 'write-applied-unknown-light-1440');

  await verifyOnServer(page, verify, state);
  const open = button(panel, 'Открыть сохранённую карточку');
  await open.waitFor();
  await checkDraft(panel);
  await checkSavedFields(panel, draft);
  assert.equal(await button(panel, 'Повторить сохранение').isVisible(), false);
  assert.equal(await button(panel, 'Сохранить').isDisabled(), true);
  await screenshot(page, 'write-applied-verified-light-1440');
  await open.click();
  const confirm = page.locator('.modal');
  await button(confirm, 'Отмена').click();
  await checkDraft(panel);
  await open.click();
  await button(confirm, 'Закрыть форму').click();
  await panel.locator('[name=qty]').waitFor({ state: 'hidden' });
  await reopenBoth(origin, page, panel);
  assertFirstWrite(state);
  assert.equal(state.applied, 1);
});

test('C287 · после проверки непринятую правку можно явно отправить один раз', async t => {
  const fixtureState = await fixture(t, { apply: false, width: 1024, theme: 'dark' });
  const { origin, page, panel, state } = fixtureState;
  const alert = await unknownAfterHeaders(t, fixtureState);
  assert.equal(state.applied, 0);
  assert.equal(state.record.qty, 7);
  assertFirstWrite(state);
  await checkDraft(panel);
  const verify = await checkUnknownVisible(panel, alert);
  await screenshot(page, 'write-unapplied-unknown-dark-1024');

  await verifyOnServer(page, verify, state);
  const retry = button(panel, 'Повторить сохранение');
  await retry.waitFor();
  await checkSavedFields(panel, { qty: 7, notes: 'Исходная заметка' });
  await checkDraft(panel);
  assert.equal(state.writes.length, 1);
  assert.equal(state.applied, 0);
  await screenshot(page, 'write-unapplied-verified-dark-1024');
  await retry.click();
  await panel.locator('[name=qty]').waitFor({ state: 'hidden' });
  assert.equal(state.writes.length, 2);
  assert.notEqual(state.writes[0].key, state.writes[1].key);
  assert.equal(state.writes[1].auth, 'Bearer synthetic-a');
  assert.equal(state.writes[1].data.expectedQty, 7);
  assert.equal(state.applied, 1);
  assert.deepEqual({ qty: state.record.qty, notes: state.record.notes }, draft);
  await reopenBoth(origin, page, panel);
});

test('C287 · чужая заметка той же заявки блокирует повтор при прежнем количестве', async t => {
  const input = { qty: 5, notes: 'Заметка в открытой форме' };
  const foreign = { qty: 7, notes: 'Заметка другого сотрудника' };
  const fixtureState = await fixture(t, { apply: false, width: 1024, theme: 'dark', input });
  const { page, panel, state } = fixtureState;
  const alert = await unknownAfterHeaders(t, fixtureState);
  const verify = await checkUnknownVisible(panel, alert);
  Object.assign(state.record, foreign);
  await verifyOnServer(page, verify, state, input);
  await button(panel, 'Открыть сохранённую карточку').waitFor();
  await checkSavedFields(panel, foreign);
  await checkDraft(panel, input);
  assert.equal(await button(panel, 'Сохранить').isDisabled(), true);
  assert.equal(await button(panel, 'Повторить сохранение').count(), 0);
  assert.equal(state.applied, 0);
  assertFirstWrite(state, input);
  await screenshot(page, 'foreign-edit-verified-dark-1024');
});

async function offerQtyReplay(t) {
  const input = { qty: 5, notes: originalNote };
  const current = await fixture(t, { apply: false, width: 1024, theme: 'dark', input });
  const { page, panel, state } = current;
  const alert = await unknownAfterHeaders(t, current);
  const verify = await checkUnknownVisible(panel, alert);
  state.record.notes = 'Заметка другого сотрудника';
  await verifyOnServer(page, verify, state, { qty: 5 });
  const retry = button(panel, 'Повторить сохранение');
  await retry.waitFor();
  await checkSavedFields(panel, { qty: 7 });
  return { ...current, retry };
}

test('C287 · после проверочного GET нельзя дописать новые поля в повтор PATCH', async t => {
  const { page, panel, state, retry } = await offerQtyReplay(t);
  const newNote = 'Моя заметка после проверки';
  await panel.locator('[name=notes]').fill(newNote);
  await retry.click();
  await panel.getByText(/^Черновик изменился после проверки\./u).waitFor();
  const verified = panel.getByRole('heading', { name: 'Проверенные значения', exact: true }).locator('..');
  await verified.waitFor();
  assert.deepEqual(await verified.locator('dd').allTextContents(), ['5']);
  await page.clock.runFor(250);
  assertFirstWrite(state, { qty: 5 });
  assert.equal(state.applied, 0);
  assert.equal(state.record.notes, 'Заметка другого сотрудника');
  await checkDraft(panel, { qty: 5, notes: newNote });
  assert.equal(await button(panel, 'Сохранить').isDisabled(), true);
  await screenshot(page, 'changed-after-verification-dark-1024');
});

test('C287 · невалидный черновик не разблокирует обычное сохранение', async t => {
  const { page, panel, state, retry } = await offerQtyReplay(t);
  const qty = panel.locator('[name=qty]');
  await qty.fill('');
  await retry.click();
  await page.clock.runFor(250);
  assertFirstWrite(state, { qty: 5 });
  assert.equal(await qty.inputValue(), '');
  assert.equal(await button(panel, 'Сохранить').isDisabled(), true);
  await qty.fill('5');
  assert.equal(await button(panel, 'Сохранить').isDisabled(), true);
  assert.equal(state.applied, 0);
});

test('C287 · поздний ответ первой формы остаётся в первом сеансе', async t => {
  const { origin, page, panel, state } = await fixture(t, { apply: false, width: 1440, theme: 'light' });
  await submitAndGetHeaders(page, panel);
  assertFirstWrite(state);
  await page.evaluate(async () => {
    const { events } = await import('/app/core/api.js');
    events.onAuthLost();
  });
  await page.getByLabel('Логин', { exact: true }).fill('учебный-б');
  await page.getByLabel('Пароль', { exact: true }).fill('учебный-вход');
  await button(page, 'Войти').click();
  await button(page, 'Профиль: ' + second.displayName).waitFor();
  await page.goto(origin + '/app/#requests?open=' + subject);
  await edit(panel);
  const readBySecond = state.reads.some(read => read.id === subject && read.auth === 'Bearer synthetic-b');
  assert.equal(readBySecond, true);
  state.late();
  await page.clock.fastForward(21000);
  assert.equal(state.lateAttempts, 1);
  assert.equal(await panel.locator('[name=qty]').inputValue(), '7');
  assert.equal(await panel.locator('[name=notes]').inputValue(), 'Исходная заметка');
  assert.equal(await panel.locator('[role=status], [role=alert]').filter({ hasText: evidence }).count(), 0);
  assert.equal(await button(panel, 'Проверить на сервере').count(), 0);
  assert.equal(state.applied, 0);
  assertFirstWrite(state);
});
