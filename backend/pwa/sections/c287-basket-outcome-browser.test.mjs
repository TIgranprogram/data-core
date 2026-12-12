import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const baseline = process.env.C287_BASKET_BASE_PWA;
const assets = baseline ? pathToFileURL(resolve(baseline) + sep) : new URL('../', import.meta.url);
const first = { id: 'qa-basket-a', displayName: 'Учебный сотрудник А', role: 'manager', sections: ['requests', 'stock'], requestCartCreate: true };
const second = { ...first, id: 'qa-basket-b', displayName: 'Учебный сотрудник Б' };
const basketId = 'basket-287738';
const basketsPath = '/api/supply/baskets';
const basketPath = basketsPath + '/' + basketId;
const requestsPath = '/api/supply/requests';
const material = { id: 'aaaaaaaaaaaaaaaaaaaa7310', name: 'Колпачок М8', unit: 'шт', categoryName: 'Крепёж' };
const target = { id: 'aaaaaaaaaaaaaaaaaaaa7311', num: 7311, title: material.name, article: 'C287-001', qty: 7 };
const sibling = { id: 'aaaaaaaaaaaaaaaaaaaa7312', num: 7312, title: material.name, article: 'C287-002', qty: 91 };
const nextQty = 12;
const unconfirmed = /Сервер не подтвердил сохранение/i;
const button = (where, name) => where.getByRole('button', { name, exact: true });
const quantity = (panel, row) => panel.getByLabel('Количество: №' + row.num + ' · ' + row.title, { exact: true });
const list = items => ({ items, total: items.length, page: 1, limit: 100, counts: {}, facets: {} });
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { apply, width, theme }) {
  const toLinked = row => ({ ...row, materialId: material.id, unit: material.unit, status: 'requested', supplierId: null });
  const basket = { id: basketId, name: 'Учебная корзина C287', state: 'draft', revision: 3, rows: [], linkedRequests: [target, sibling].map(toLinked) };
  const state = { basket, writes: [], reads: [], applied: 0, closed: false, late: null, lateAttempts: 0, otherWrites: [] };
  const json = (res, value, status = 200) =>
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname.startsWith('/app/') && req.method === 'GET') {
        const file = new URL(pathname.slice(5) || 'index.html', assets);
        if (!file.href.startsWith(assets.href)) return json(res, {}, 404);
        const bytes = await readFile(file);
        return res.writeHead(200, {
          'Content-Type': mime[extname(file.pathname)] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        }).end(bytes);
      }
      const auth = req.headers.authorization;
      if (pathname === basketPath && req.method === 'PATCH') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const data = JSON.parse(body);
        state.writes.push({ auth, key: req.headers['idempotency-key'], id: basketId, data });
        const { linkedEdits } = data;
        const row = basket.linkedRequests.find(item => item.id === linkedEdits?.[0]?.requestId);
        if (data.revision !== basket.revision || linkedEdits?.length !== 1 || !row ||
            linkedEdits[0].expectedQty !== row.qty || linkedEdits[0].expectedSupplierId !== row.supplierId) {
          return json(res, { code: 'STALE', message: 'Корзина изменилась.' }, 409);
        }
        if (apply || state.writes.length > 1) {
          row.qty = linkedEdits[0].qty;
          basket.revision++;
          state.applied++;
        }
        if (state.writes.length > 1) return json(res, basket);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.flushHeaders();
        res.once('close', () => { state.closed = true; });
        state.late = () => {
          state.lateAttempts++;
          if (!res.destroyed) res.end(JSON.stringify(basket));
        };
        return;
      }
      if (pathname === '/api/auth/login' && req.method === 'POST') {
        return json(res, { access: 'synthetic-b', refresh: 'synthetic-refresh-b', user: second }, 201);
      }
      if (req.method !== 'GET') {
        if (pathname.startsWith('/api/supply/')) state.otherWrites.push([req.method, pathname]);
        return res.writeHead(204).end();
      }
      if (pathname === basketPath) {
        state.reads.push({ id: basketId, auth, revision: basket.revision });
        return json(res, basket);
      }
      if (pathname === basketsPath) return json(res, list([basket]));
      if (pathname === requestsPath) return json(res, list(basket.linkedRequests));
      if (pathname === '/api/stock/lookup') return json(res, list([material]));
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
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(state.otherWrites, []);
  });
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort('blockedbyclient'));
  await page.addInitScript(({ first, theme }) => {
    localStorage.setItem('dc-theme', theme);
    if (!localStorage.getItem('dca_user')) {
      localStorage.setItem('dca_user', JSON.stringify(first));
      localStorage.setItem('dca_access', 'synthetic-a');
      localStorage.setItem('dca_refresh', 'synthetic-refresh-a');
    }
  }, { first, theme });
  await page.goto(origin + '/app/#requests');
  const panel = page.getByRole('dialog');
  await openEditor(page, panel);
  await quantity(panel, target).fill(String(nextQty));
  await page.clock.install();
  return { origin, page, panel, state };
}

async function openEditor(page, panel) {
  const card = page.getByRole('article').filter({ hasText: basketId.slice(-6) });
  await card.getByRole('button', { name: /^Открыть (?:и редактировать )?корзину$/ }).click();
  const edit = button(panel, 'Редактировать');
  const save = button(panel, 'Сохранить корзину');
  await edit.or(save).waitFor();
  if (await edit.isVisible()) await edit.click();
  await save.waitFor();
}

async function screenshot(page, name) {
  const dir = process.env.C287_BASKET_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}

function assertPatch(state, num = 1) {
  assert.equal(state.writes.length, num);
  for (const patch of state.writes) {
    assert.equal(patch.id, basketId);
    assert.equal(patch.auth, 'Bearer synthetic-a');
    assert.ok(patch.key);
    assert.deepEqual(patch.data, {
      revision: 3,
      linkedEdits: [{ requestId: target.id, expectedQty: target.qty, expectedSupplierId: null, qty: nextQty }],
    });
  }
}

async function checkForm(panel, expectedTarget, expectedSibling = sibling.qty) {
  const review = panel.getByRole('table', { name: 'Корзина', exact: true });
  for (const [row, qty] of [[target, expectedTarget], [sibling, expectedSibling]]) {
    const position = review.getByRole('row').filter({ hasText: 'Арт. ' + row.article });
    await position.waitFor();
    assert.equal(await quantity(position, row).inputValue(), String(qty));
  }
}

async function sendAndWait({ page, panel, state }) {
  const next = page.waitForResponse(response => response.url().endsWith(basketPath) && response.request().method() === 'PATCH');
  await button(panel, 'Сохранить корзину').click();
  assert.equal((await next).status(), 200);
  assert.equal(state.closed, false);
  assertPatch(state);
}

async function waitUnconfirmed({ page, panel, state }) {
  await page.clock.fastForward(21000);
  const notice = panel.locator('[role=status], [role=alert]').filter({ hasText: unconfirmed });
  await notice.waitFor();
  assert.equal(state.closed, true);
  if (!baseline) {
    assert.equal(await notice.evaluate(node => document.activeElement === node.parentElement), true,
      'после таймаута фокус на предупреждении с доступным действием');
  }
  assert.equal(await button(panel, 'Сохранить корзину').isDisabled(), true);
  await checkForm(panel, nextQty);
  assertPatch(state);
  return notice;
}

function assertBasket(state, revision, targetQty, siblingQty = sibling.qty) {
  assert.equal(state.basket.id, basketId);
  assert.equal(state.basket.revision, revision);
  assert.deepEqual(state.basket.linkedRequests.map(({ id, article, qty }) => ({ id, article, qty })), [
    { id: target.id, article: target.article, qty: targetQty },
    { id: sibling.id, article: sibling.article, qty: siblingQty },
  ]);
}

async function verifyOnServer({ page, panel, state }, revision) {
  const notice = panel.locator('[role=status], [role=alert]').filter({ hasText: unconfirmed });
  const verify = button(panel, 'Проверить на сервере');
  await verify.waitFor();
  const visible = await notice.evaluate(node => {
    const box = node.getBoundingClientRect();
    const drawerBody = node.closest('.drawer-body')?.getBoundingClientRect();
    return box.top >= (drawerBody?.top ?? 0) - 1 && box.bottom <= Math.min(drawerBody?.bottom ?? innerHeight, innerHeight) + 1;
  });
  assert.equal(visible, true, 'предупреждение и кнопка проверки в видимой области');
  const before = state.reads.length;
  const response = page.waitForResponse(value => value.url().endsWith(basketPath) && value.request().method() === 'GET');
  await verify.click();
  assert.equal((await response).status(), 200);
  await button(panel, 'Открыть сохранённую карточку').waitFor();
  assert.deepEqual(state.reads.slice(before), [{ id: basketId, auth: 'Bearer synthetic-a', revision }]);
  assertPatch(state);
}

async function checkServerQty(panel, expectedQty) {
  const values = panel.getByRole('heading', { name: 'На сервере сейчас', exact: true }).locator('..');
  const label = values.getByText('Артикул ' + target.article + ' · Количество', { exact: true });
  await label.waitFor();
  assert.equal(await label.evaluate(node => node.nextElementSibling?.textContent), String(expectedQty));
  assert.equal(await values.getByText('Артикул ' + sibling.article + ' · Количество', { exact: true }).count(), 0);
}

async function openSaved(page, panel) {
  await button(panel, 'Открыть сохранённую карточку').click();
  const confirm = page.locator('.modal');
  await button(confirm, 'Закрыть форму').click();
  await button(panel, 'Редактировать').waitFor();
}

async function reopen({ origin, page, panel }, targetQty, siblingQty = sibling.qty) {
  await page.goto(origin + '/app/#requests');
  await openEditor(page, panel);
  await checkForm(panel, targetQty, siblingQty);
}

async function screenVerification(ctx, { apply, theme }) {
  const { page, panel, state } = ctx;
  const retry = button(panel, 'Повторить сохранение');
  assert.equal(await retry.count(), 0, 'повтор недоступен до отдельного GET');
  await screenshot(page, 'unconfirmed-' + theme);
  if (!apply) {
    // Даём истечь полному окну фоновых повторов, ничего в редакторе не нажимаем.
    await page.clock.fastForward(181000);
    await checkForm(panel, nextQty);
    assertPatch(state);
    assert.equal(state.applied, 0);
  }
  await verifyOnServer(ctx, apply ? 4 : 3);
  await checkServerQty(panel, apply ? nextQty : target.qty);
  await checkForm(panel, nextQty);
  assert.equal(await button(panel, 'Сохранить корзину').isDisabled(), true);
  await screenshot(page, 'verified-' + theme);
  if (apply) {
    assert.equal(await retry.count(), 0);
    await button(panel, 'Открыть сохранённую карточку').click();
    const confirm = page.locator('.modal');
    await button(confirm, 'Отмена').click();
    await confirm.waitFor({ state: 'hidden' });
    await checkForm(panel, nextQty);
    assert.equal(await button(panel, 'Сохранить корзину').isDisabled(), true);
    assertPatch(state);
    await openSaved(page, panel);
    await reopen(ctx, nextQty);
    assertPatch(state);
  } else {
    await retry.waitFor();
    const response = page.waitForResponse(value => value.url().endsWith(basketPath) && value.request().method() === 'PATCH');
    await retry.click();
    assert.equal((await response).status(), 200);
    await button(panel, 'Редактировать').waitFor();
    assertPatch(state, 2);
    assert.notEqual(state.writes[0].key, state.writes[1].key);
    await reopen(ctx, nextQty);
  }
  assert.equal(state.applied, 1);
  assertBasket(state, 4, nextQty);
}

for (const apply of [true, false]) test('C287 корзина · 200 без тела · ' + (apply ? 'изменение прошло' : 'изменения нет'), async t => {
  const theme = apply ? 'light' : 'dark';
  const width = apply ? 1440 : 1024;
  const ctx = await fixture(t, { apply, width, theme });
  const { page, panel, state } = ctx;
  await sendAndWait(ctx);
  const notice = await waitUnconfirmed(ctx);
  assert.equal(state.applied, Number(apply));
  assertBasket(state, apply ? 4 : 3, apply ? nextQty : target.qty);
  if (baseline) {
    assert.match(await notice.innerText(), /Перед повтором найдите результат в списке/);
    assert.equal(await button(panel, 'Проверить на сервере').count(), 0);
    assert.equal(await button(panel, 'Повторить сохранение').count(), 0);
    await screenshot(page, 'baseline-' + theme);
    t.diagnostic('Ожидание завершилось, сохранённый ввод ' + nextQty + ', PATCH 1, изменений ' + state.applied +
      ', ревизия ' + state.basket.revision + ', проверочного действия нет.');
    return;
  }
  await screenVerification(ctx, { apply, theme });
});

test('C287 корзина · чужая правка второго артикула между PATCH и GET блокирует повтор', { skip: Boolean(baseline) }, async t => {
  const ctx = await fixture(t, { apply: false, width: 1024, theme: 'dark' });
  const { page, panel, state } = ctx;
  await sendAndWait(ctx);
  await waitUnconfirmed(ctx);
  const changedBySecond = 143;
  state.basket.linkedRequests[1].qty = changedBySecond;
  state.basket.revision++;
  await verifyOnServer(ctx, 4);
  await checkServerQty(panel, target.qty);
  await checkForm(panel, nextQty);
  assert.equal(await button(panel, 'Сохранить корзину').isDisabled(), true);
  assert.equal(await button(panel, 'Повторить сохранение').count(), 0);
  await screenshot(page, 'foreign-edit-dark');
  await openSaved(page, panel);
  await reopen(ctx, target.qty, changedBySecond);
  assertPatch(state);
  assert.equal(state.applied, 0);
  assertBasket(state, 4, target.qty, changedBySecond);
});

test('C287 корзина · новый ввод в соседний артикул после GET не уходит ручным повтором', { skip: Boolean(baseline) }, async t => {
  const ctx = await fixture(t, { apply: false, width: 1024, theme: 'dark' });
  const { page, panel, state } = ctx;
  await sendAndWait(ctx);
  await waitUnconfirmed(ctx);
  await verifyOnServer(ctx, 3);
  await checkServerQty(panel, target.qty);
  const changedDraft = 103;
  await quantity(panel, sibling).fill(String(changedDraft));
  await button(panel, 'Повторить сохранение').click();
  await panel.getByText(/Черновик изменился после проверки/).waitFor();
  const sent = panel.getByRole('heading', { name: 'Отправленные значения', exact: true }).locator('..');
  const sentQty = sent.getByText('Артикул ' + target.article + ' · Количество', { exact: true });
  await sentQty.waitFor();
  assert.equal(await sentQty.evaluate(node => node.nextElementSibling?.textContent), String(nextQty));
  assert.equal(await sent.getByText('Артикул ' + sibling.article + ' · Количество', { exact: true }).count(), 0);
  await button(panel, 'Проверить на сервере').waitFor();
  await button(panel, 'Открыть сохранённую карточку').waitFor();
  assert.equal(await button(panel, 'Повторить сохранение').count(), 0);
  await checkForm(panel, nextQty, changedDraft);
  assert.equal(await button(panel, 'Сохранить корзину').isDisabled(), true);
  assertPatch(state);
  assert.equal(state.applied, 0);
  assertBasket(state, 3, target.qty);
  await screenshot(page, 'changed-after-verification-dark');
});

test('C287 корзина · после смены сотрудника поздний ответ не переносит черновик', { skip: Boolean(baseline) }, async t => {
  const ctx = await fixture(t, { apply: false, width: 1440, theme: 'light' });
  const { page, panel, state } = ctx;
  await sendAndWait(ctx);
  await page.evaluate(async () => {
    const { events } = await import('/app/core/api.js');
    events.onAuthLost();
  });
  await page.getByLabel('Логин', { exact: true }).fill('учебный-б');
  await page.getByLabel('Пароль', { exact: true }).fill('учебный-вход');
  await button(page, 'Войти').click();
  await button(page, 'Профиль: ' + second.displayName).waitFor();
  await reopen(ctx, target.qty);
  state.late();
  await page.clock.fastForward(21000);
  assert.equal(state.lateAttempts, 1);
  assert.ok(state.reads.some(read => read.id === basketId && read.auth === 'Bearer synthetic-b'));
  await checkForm(panel, target.qty);
  assert.equal(await panel.locator('[role=status], [role=alert]').filter({ hasText: unconfirmed }).count(), 0);
  assert.equal(await button(panel, 'Проверить на сервере').count(), 0);
  assertPatch(state);
  assert.equal(state.applied, 0);
  assertBasket(state, 3, target.qty);
});
