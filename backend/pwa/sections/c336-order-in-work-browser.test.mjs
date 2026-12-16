import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4369', app = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const oid = value => String(value).padStart(24, '0');
const invoice = { a: oid(81), b: oid(82), partial: oid(83), paid: oid(84) };
const supplier = { supplierId: oid(701), supplierName: 'Учебный поставщик' };
const workPath = '/api/supply/requests/order-in-work';
const row = (n, extra = {}) => ({ ...supplier, id: oid(n), num: 1600 + n, title: 'Позиция ' + n,
  status: 'ordered', invoiceCanAttach: false, invoiceStatus: 'issued', qty: 3, unit: 'шт', ...extra });
const rows = [
  row(1, { invoiceId: invoice.a, title: 'Только первая позиция', invoiceNo: 'СЧ-42' }),
  row(2, { invoiceId: invoice.a, invoiceNo: 'СЧ-42', basketOrder: {
    id: 'basket-A2245A', operationId: '5f77e234-8551-4aeb-ae42-6628278ffe9b', requestCount: 1,
  } }),
  row(3, { invoiceId: invoice.b, invoiceNo: 'СЧ-42' }),
  row(4, { invoiceId: invoice.partial, invoiceNo: 'Видимая часть', invoicePartial: true }),
  row(5, { status: 'paid', invoiceId: invoice.paid, invoiceNo: 'Оплачен' }),
  row(6, { supplierName: 'Свободные заявки', supplierId: oid(702) }),
  row(7, { supplierName: 'Свободные заявки', supplierId: oid(702) }),
];
const list = (items, sum = null, total = items.length) => ({ items, total, page: 1, limit: 100, sum });
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { theme = 'light', width = 1440, height = 900, flags = new Map(), data = rows, role = 'manager', reject, id = 900, profiles = new Map() } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const user = { id: oid(id), role, canMoney: role !== 'user', sections: ['requests'], requestCartCreate: role !== 'user' };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  const writes = [], otherWrites = [], errors = [], reads = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c336-order-in-work' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(new URL(file, app)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: { ...user, uiPrefs: profiles.get(user.id) || {} } });
    if (path === '/api/auth/me/prefs' && request.method() === 'PATCH') {
      profiles.set(user.id, { ...profiles.get(user.id), ...request.postDataJSON() });
      return route.fulfill({ json: { uiPrefs: profiles.get(user.id) } });
    }
    if (path === workPath && request.method() === 'PATCH') {
      const body = request.postDataJSON();
      writes.push(body);
      if (reject === 'conflict') return route.fulfill({ status: 409, json: { message: 'Карточка изменилась' } });
      for (const id of body.invoiceId ? [body.invoiceId] : body.requestIds) flags.set(id, body.orderInWork);
      if (reject === 'lost') return route.abort('failed');
      return route.fulfill({ json: { orderInWork: body.orderInWork } });
    }
    if (request.method() !== 'GET') { otherWrites.push(path); return route.fulfill({ status: 400, json: {} }); }
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status')?.split(',') || [];
      const search = url.searchParams.get('search');
      reads.push(status.join(','));
      const items = data.filter(item => (!status.length || status.includes(item.status)) && (!search || item.title.includes(search)))
        .map(item => ({ ...item, orderInWork: flags.get(item.invoiceId ?? item.id) === true }));
      const limit = Number(url.searchParams.get('limit')) || 100, page = Number(url.searchParams.get('page')) || 1;
      return route.fulfill({ json: list(items.slice((page - 1) * limit, page * limit), status.includes('ordered') ? 12345 : null, items.length) });
    }
    return route.fulfill({ json: list([]) });
  });
  const go = query => page.goto(origin + '/app/#requests?view=board' + (query ? '&q=' + encodeURIComponent(query) : ''));
  await go();
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  const card = key => ordered.locator('[data-ordered-invoice="' + key + '"]');
  const zone = key => ordered.locator('[data-board-zone="' + key + '"]');
  return { page, go, ordered, card, zone, writes, reads, otherWrites, errors };
}
const checkbox = card => card.getByRole('checkbox', { name: 'В работе', exact: true });
const fold = card => card.locator(':scope > .k-headbar .request-basket-fold');
const divider = ordered => ordered.locator('[data-board-divider]');
const markedCard = (zone, id) => zone('marked').locator('[data-ordered-invoice="' + id + '"]');

async function evidence(page, name) {
  if (!process.env.C336_EVIDENCE) return;
  await mkdir(process.env.C336_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.C336_EVIDENCE, name + '.png') });
}

for (const [theme, width] of [['light', 1440], ['soft', 1024], ['dark', 1120]]) {
  test('C336: общая отметка в обе стороны по ID счёта · ' + theme, async t => {
    const flags = new Map();
    const { page, ordered, card, zone, writes, otherWrites, errors, go } = await fixture(t, { theme, width, flags });
    const a = card(invoice.a), b = card(invoice.b);
    await checkbox(a).waitFor();
    const [title, control, arrow] = await Promise.all([a.locator(':scope > .k-headbar .t-title'), checkbox(a), fold(a)].map(node => node.boundingBox()));
    assert.ok(control.width <= 24 && title.x + title.width <= control.x && control.x + control.width <= arrow.x);
    assert.equal(await divider(ordered).count(), 0);
    assert.equal(await checkbox(card(invoice.partial)).count(), 0);
    assert.equal(await page.getByRole('region', { name: 'Оплачено', exact: true }).getByRole('checkbox', { name: 'В работе' }).count(), 0);
    const count = await ordered.locator(':scope > .col-head .n').textContent();
    const sum = await ordered.locator(':scope > .col-head .col-sum').textContent();
    await fold(a).click();
    assert.equal(await fold(a).getAttribute('aria-expanded'), 'false');
    await evidence(page, 'C336-before-' + theme);
    await checkbox(a).focus();
    await checkbox(a).press('Space');
    await markedCard(zone, invoice.a).waitFor();
    assert.deepEqual(writes, [{ invoiceId: invoice.a, orderInWork: true }]);
    assert.equal(await zone('queue').locator('[data-ordered-invoice="' + invoice.b + '"]').count(), 1);
    assert.equal(await checkbox(b).isChecked(), false);
    assert.equal(await fold(a).getAttribute('aria-expanded'), 'false');
    assert.equal(await checkbox(a).evaluate(el => el === document.activeElement), true);
    assert.equal(await divider(ordered).locator('.num').textContent(), '1');
    assert.equal(await ordered.locator(':scope > .col-head .n').textContent(), count);
    assert.equal(await ordered.locator(':scope > .col-head .col-sum').textContent(), sum);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.locator('.drag-ghost').count(), 0);
    await evidence(page, 'C336-after-' + theme);
    await page.reload();
    await markedCard(zone, invoice.a).waitFor();
    assert.equal(await checkbox(a).isChecked(), true);
    if (theme === 'light') {
      const peer = await fixture(t, { theme, flags, role: 'user', id: 901 });
      await markedCard(peer.zone, invoice.a).waitFor();
      assert.equal(await checkbox(peer.card(invoice.a)).count(), 0);
      assert.equal(await checkbox(peer.card(invoice.b)).count(), 0);
      await go('Только первая');
      await markedCard(zone, invoice.a).waitFor();
      await b.waitFor({ state: 'detached' });
      assert.equal(await divider(ordered).locator('.num').textContent(), '1');
      await go();
      await b.waitFor();
    }
    await checkbox(a).click();
    await divider(ordered).waitFor({ state: 'detached' });
    assert.deepEqual(writes, [{ invoiceId: invoice.a, orderInWork: true }, { invoiceId: invoice.a, orderInWork: false }]);
    assert.equal(await checkbox(a).isChecked(), false);
    assert.deepEqual(otherWrites, []);
    assert.deepEqual(errors, []);
  });
}

test('C336: у свободных заявок отправляются только точные ID группы', async t => {
  const { ordered, zone, writes, otherWrites } = await fixture(t);
  const group = ordered.locator('.db-order').filter({ hasText: 'Свободные заявки' });
  await group.locator('.db-chev').click();
  assert.equal(await group.locator('.db-chev').getAttribute('aria-expanded'), 'false');
  await checkbox(group).click();
  await zone('marked').getByText('Свободные заявки', { exact: true }).waitFor();
  assert.equal(await group.locator('.db-chev').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(writes, [{ requestIds: [oid(6), oid(7)], orderInWork: true }]);
  assert.deepEqual(otherWrites, []);
});

test('C336: отмеченная часть свободной группы видна отдельно и сохраняет свои ID', async t => {
  const { ordered, zone, writes } = await fixture(t, { flags: new Map([[oid(6), true]]) });
  const card = key => zone(key).locator('.db-order').filter({ hasText: 'Свободные заявки' });
  await card('marked').getByText(/№1606/u).waitFor();
  await card('queue').getByText(/№1607/u).waitFor();
  assert.equal(await card('queue').getByText(/№1606/u).count(), 0);
  assert.equal(await divider(ordered).locator('.num').textContent(), '1');
  const arrow = key => card(key).locator('.db-chev');
  await arrow('queue').click();
  assert.equal(await arrow('queue').getAttribute('aria-expanded'), 'false');
  assert.equal(await arrow('marked').getAttribute('aria-expanded'), 'true');
  await arrow('marked').click();
  assert.equal(await arrow('marked').getAttribute('aria-expanded'), 'false');
  await arrow('queue').click();
  assert.equal(await arrow('queue').getAttribute('aria-expanded'), 'true');
  assert.equal(await arrow('marked').getAttribute('aria-expanded'), 'false');
  await checkbox(card('queue')).click();
  await card('queue').waitFor({ state: 'detached' });
  if ((await arrow('marked').getAttribute('aria-expanded')) === 'false') await arrow('marked').click();
  await card('marked').getByText(/№1607/u).waitFor();
  assert.deepEqual(writes, [{ requestIds: [oid(7)], orderInWork: true }]);
  assert.equal(await card('marked').getByText(/№1606/u).count(), 1);
});

test('C336: отметка корзины без счёта использует только заявки своей части', async t => {
  const basketOrder = { id: 'basket-DE0DB4', operationId: '5f77e234-8551-4aeb-ae42-6628278ffe9b', requestCount: 2, name: 'Метизы' };
  const data = [row(91, { basketOrder }), row(92, { basketOrder })];
  const { ordered, zone, writes } = await fixture(t, { data, flags: new Map([[oid(91), true]]) });
  const card = key => zone(key).locator('[data-basket-order="' + basketOrder.operationId + '"]');
  await card('marked').getByRole('link', { name: '№1691', exact: true }).waitFor();
  await checkbox(card('queue')).click();
  await card('marked').getByRole('link', { name: '№1692', exact: true }).waitFor();
  assert.deepEqual(writes, [{ requestIds: [oid(92)], orderInWork: true }]);
  assert.equal(await divider(ordered).locator('.num').textContent(), '1');
});

test('C336: отметка на подгруженной странице сохраняет глубину выдачи', async t => {
  const data = Array.from({ length: 32 }, (_, i) => row(200 + i, { invoiceId: oid(200 + i), invoiceNo: 'СЧ-' + i }));
  const { ordered, card, zone, writes, go } = await fixture(t, { data, theme: 'soft', width: 1024 });
  const last = oid(231);
  const more = ordered.getByRole('button', { name: /ещё 2 из 2/u });
  await more.waitFor();
  assert.equal(await card(last).count(), 0);
  await more.click();
  await checkbox(card(last)).click();
  await markedCard(zone, last).waitFor();
  assert.equal(await ordered.locator('[data-ordered-invoice]').count(), 32);
  assert.deepEqual(writes, [{ invoiceId: last, orderInWork: true }]);
  await go('Позиция 200');
  await card(oid(200)).waitFor();
  await card(last).waitFor({ state: 'detached' });
  assert.equal(await divider(ordered).count(), 0);
  await go();
  await more.waitFor();
  assert.equal(await ordered.locator('[data-ordered-invoice]').count(), 30);
});

for (const reject of ['conflict', 'lost']) {
  test('C336: один запрос и сверка состояния после ' + reject, async t => {
    const { page, card, zone, reads, writes, errors } = await fixture(t, { reject });
    const a = card(invoice.a);
    await checkbox(a).waitFor();
    const readCount = reads.filter(status => status === 'ordered').length;
    await checkbox(a).click();
    await page.locator('.toasts .toast').first().waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-order-in-work]:disabled'));
    if (reject === 'lost') await markedCard(zone, invoice.a).waitFor();
    assert.ok(reads.filter(status => status === 'ordered').length > readCount);
    assert.equal(await checkbox(a).isChecked(), reject === 'lost');
    assert.deepEqual(writes, [{ invoiceId: invoice.a, orderInWork: true }]);
    assert.deepEqual(errors, []);
  });
}

test('C336: переполненные зоны доступны на обычной и малой высоте', async t => {
  const data = Array.from({ length: 16 }, (_, i) => row(100 + i, { invoiceId: oid(100 + i), invoiceNo: 'СЧ-' + i }));
  const flags = new Map(data.slice(8).map(item => [item.invoiceId, true]));
  const { page, ordered, zone } = await fixture(t, { data, flags });
  await divider(ordered).waitFor();
  for (const name of ['queue', 'marked']) {
    const scrolled = await zone(name).evaluate(el => {
      const height = el.clientHeight;
      el.scrollTop = 100;
      return { height, scrolled: el.scrollTop, total: el.scrollHeight };
    });
    assert.ok(scrolled.height > 100 && scrolled.scrolled > 0 && scrolled.total > scrolled.height, JSON.stringify(scrolled));
  }
  const [a, b] = await Promise.all(['queue', 'marked'].map(name => zone(name).boundingBox()));
  assert.ok(Math.abs(a.height - b.height) < 4);
  await page.setViewportSize({ width: 1024, height: 600 });
  await zone('marked').locator('[data-ordered-invoice]').last().scrollIntoViewIfNeeded();
  const fit = await ordered.locator(':scope > .col-body').evaluate(el => el.scrollTop > 0);
  assert.equal(fit, true);
  assert.equal(await ordered.locator('[data-ordered-invoice]').count(), 16);
  await evidence(page, 'C336-short-board');
});

test('C336: отмеченный счёт по прежнему жесту открывает оплату', async t => {
  const { page, zone, writes, otherWrites } = await fixture(t, { flags: new Map([[invoice.a, true]]) });
  const from = markedCard(zone, invoice.a).locator(':scope > .k-headbar .t-title');
  const paid = page.getByRole('region', { name: 'Оплачено', exact: true });
  const to = paid.locator(':scope > .col-head');
  await from.scrollIntoViewIfNeeded();
  const [a, b] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  assert.equal(await paid.getAttribute('data-drag-frame-target'), '');
  await page.mouse.up();
  await page.waitForURL(url => url.hash.includes('of=invoicecard') && url.hash.includes('open=' + invoice.a));
  assert.deepEqual(writes, []);
  assert.deepEqual(otherWrites, []);
});

test('C336 высота очереди запоминается у каждого сотрудника на разных ПК', async t => {
  const profiles = new Map(), flags = new Map([[invoice.a, true]]);
  const a = await fixture(t, { profiles, flags, theme: 'soft' });
  const grip = divider(a.ordered);
  await grip.waitFor();
  const box = await grip.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const before = (await a.zone('queue').boundingBox()).height;
  await a.page.mouse.move(x, y);
  await a.page.mouse.down();
  await a.page.mouse.move(x, y + 80, { steps: 10 });
  const saved = a.page.waitForResponse(r => r.url().endsWith('/auth/me/prefs') && r.request().method() === 'PATCH');
  await a.page.mouse.up();
  const after = (await a.zone('queue').boundingBox()).height;
  assert.ok(Math.abs(after-before-80) < 6, JSON.stringify({before,after}));
  await evidence(a.page, 'C336-height');
  const value = await grip.getAttribute('aria-valuenow');
  await saved;
  assert.equal(profiles.get(oid(900))['bgrp:split:requests:ordered'], value);
  await a.page.reload();
  await grip.waitFor();
  assert.equal(await grip.getAttribute('aria-valuenow'), value);
  for (const id of [901, 900]) {
    const peer = await fixture(t, { profiles, flags, id, height: 1100 });
    const sep = divider(peer.ordered);
    await sep.waitFor();
    assert.equal(await sep.getAttribute('aria-valuenow'), id === 900 ? value : '50');
    await sep.press('ArrowDown');
    assert.equal(Number(await sep.getAttribute('aria-valuenow')), (id === 900 ? Number(value) : 50) + 5);
    await sep.dblclick();
    assert.equal(await sep.getAttribute('aria-valuenow'), '50');
    assert.deepEqual(peer.writes, []);
    assert.deepEqual(peer.errors, []);
  }
  assert.deepEqual(a.writes, []);
  assert.deepEqual(a.errors, []);
});
