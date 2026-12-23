import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://basket85.test';
const assets = new URL('../', import.meta.url);
const baskets = '/api/supply/baskets';
const id = '000000000000000000000001';
const stock = { id, materialId: id, name: 'Балка 10', article: '00010', quantity: 7, unit: 'м', categoryName: 'Металл', materialGrade: 'Ст3' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const btn = (root, name) => root.getByRole('button', { name, exact: true });
const attempt = page => page.evaluate(() => Object.values(localStorage).flatMap(value => {
  try {
    const draft = JSON.parse(value);
    return draft?.shareAttempt ? [{ uid: draft.shareAttempt.clientUid, qty: Number(draft.rows[0].qty) }] : [];
  } catch { return []; }
}));
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser() }); });
after(async () => { await browser?.close(); });

async function fixture(t, mode) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [], sent = [], saved = new Map(), reads = [];
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.on('pageerror', e => errors.push(e.message));
  const user = { id: 'manager85', role: 'manager', sections: ['requests'], requestCartCreate: true };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_refresh', 'fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === baskets && req.method() === 'POST') {
      const body = req.postDataJSON();
      sent.push(body);
      if (mode === 'lostThenDenied' && sent.length === 2) return route.fulfill({ status: 403, json: { message: 'Отказ при повторе' } });
      if (mode === 'reject' && sent.length === 1) return route.fulfill({ status: 400, json: { message: 'Отказ в сохранении' } });
      if (!saved.has(body.clientUid)) saved.set(body.clientUid, {
        id: String(saved.size + 10).padStart(24, '0'), state: 'draft', revision: 1, linkedRequests: [],
        rows: body.rows, name: body.name, createdBy: user.id,
      });
      // Запись уже состоялась. Повреждённый ответ не подтверждает её для клиента.
      if (mode === 'lostThenDenied' && sent.length === 1) return route.abort('connectionreset');
      if (mode === 'lost' && sent.length === 1) return route.fulfill({ status: 201, contentType: 'application/json', body: '{' });
      return route.fulfill({ status: 201, json: saved.get(body.clientUid) });
    }
    if (!['GET', 'HEAD'].includes(req.method())) {
      errors.push(req.method() + ' ' + path);
      return route.abort();
    }
    if (path.startsWith('/app/')) {
      const asset = path.slice(5) || 'index.html';
      const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
      try { return await route.fulfill({ contentType: mime[extname(asset)] || 'application/octet-stream', body: await readFile(new URL(asset, assets)) }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; return route.fulfill({ status: 404 }); }
    }
    if (path === baskets) {
      reads.push(url.search);
      return route.fulfill({ json: items([...saved.values()]) });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/stock/lookup') return route.fulfill({ json: items([stock]) });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], companies: [], requestedBy: [] } });
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  const panel = page.getByRole('dialog');
  const open = async () => {
    await btn(page, 'Из каталога').click();
    if (!sent.length) {
      await panel.getByRole('button', { name: /^Балки/ }).click();
      await btn(panel, 'В корзину: Балка 10').click();
      await btn(panel, 'Корзина (1)').click();
    }
  };
  await open();
  const input = panel.getByRole('table', { name: 'Корзина', exact: true }).locator('input[aria-label^="Количество"]');
  const save = async qty => {
    await input.fill(String(qty));
    await btn(panel, 'Сохранить на доске').click();
    const modal = page.locator('.modal');
    await modal.getByLabel('Название корзины', { exact: true }).fill('Балка на заказ');
    await btn(modal, 'Сохранить').click();
  };
  await save(5);
  if (mode !== 'ok') await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.innerText === 'Сохранить на доске' && !b.disabled));
  const cards = page.locator('[data-supply-basket]').filter({ hasText: 'Балка на заказ' });
  return { page, open, panel, input, cards, save, sent, saved, reads };
}

test('C366 · 85 · обычное создание корзины', async t => {
  const { cards, sent } = await fixture(t, 'ok');
  await cards.first().waitFor();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].rows[0].qty, 5);
});

test('C366 · 85 · изменённый состав требует подтверждения, сверка не пишет, точный повтор сохраняет clientUid', async t => {
  const { page, open, panel, input, cards, save, sent, saved, reads } = await fixture(t, 'lost');
  const previous = sent[0].clientUid;
  assert.ok(previous);
  assert.deepEqual(await attempt(page), [{ uid: previous, qty: 5 }]);
  await save(9);
  const warning = page.getByRole('dialog', { name: 'Первая корзина могла сохраниться' });
  await warning.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.innerText), 'Отмена');
  await page.keyboard.press('Enter');
  await warning.waitFor({ state: 'hidden' });
  assert.equal(sent.length, 1);
  assert.equal(await input.inputValue(), '9');
  assert.deepEqual(await attempt(page), [{ uid: previous, qty: 9 }]);
  await page.reload();
  await panel.waitFor();
  await input.waitFor();
  assert.equal(await input.inputValue(), '9');
  await save(9);
  await warning.waitFor();
  const beforeReview = reads.length;
  const refresh = page.waitForResponse(r => new URL(r.url()).pathname === baskets && r.request().method() === 'GET');
  await btn(warning, 'Проверить на доске').click();
  await cards.first().waitFor();
  await refresh;
  assert.ok(reads.length > beforeReview);
  assert.equal(sent.length, 1);
  assert.deepEqual(await attempt(page), [{ uid: previous, qty: 9 }]);
  await open();
  assert.equal(await input.inputValue(), '9');
  await save(5);
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(sent, [sent[0], sent[0]]);
  assert.equal(saved.size, 1);
  assert.deepEqual(await attempt(page), []);
});

test('C366 · 85 · новую корзину создаём только по отдельной команде', async t => {
  const { page, cards, save, sent, saved } = await fixture(t, 'lost');
  await save(9);
  const confirm = btn(page, 'Создать ещё одну корзину');
  await confirm.waitFor();
  assert.equal(sent.length, 1);
  await confirm.click();
  await cards.nth(1).waitFor();
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0].clientUid, sent[1].clientUid);
  assert.deepEqual([...saved.values()].map(x => x.rows[0].qty), [5, 9]);
});

test('C366 · 85 · явный отказ при первом создании позволяет исправить количество', async t => {
  const { page, cards, save, sent, saved } = await fixture(t, 'reject');
  assert.deepEqual(await attempt(page), []);
  await save(9);
  await cards.first().waitFor();
  assert.equal(sent.length, 2);
  assert.equal(saved.size, 1);
  assert.equal(sent[1].rows[0].qty, 9);
});

test('C366 · 85 · отказ автоматическому повтору не отменяет первую попытку', async t => {
  const { page, save, sent, saved } = await fixture(t, 'lostThenDenied');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(await attempt(page), [{ uid: sent[0].clientUid, qty: 5 }]);
  await save(9);
  const warning = page.getByRole('dialog', { name: 'Первая корзина могла сохраниться' });
  await warning.waitFor();
  await btn(warning, 'Отмена').click();
  assert.equal(sent.length, 2);
  assert.equal(saved.size, 1);
  assert.deepEqual(await attempt(page), [{ uid: sent[0].clientUid, qty: 9 }]);
});
