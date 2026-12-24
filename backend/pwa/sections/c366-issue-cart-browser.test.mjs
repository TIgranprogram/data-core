import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://issue100.invalid';
const root = new URL('../', import.meta.url);
const id = n => String(n).padStart(24, '0');
const first = { id: id(1), name: 'Болт М10', quantity: 10, reservedQty: 7, unit: 'шт' };
const second = { id: id(2), name: 'Болт М12', quantity: 8, reservedQty: 0, unit: 'шт', free: 8 };
const order = { id: id(40), productionNo: '771', customer: 'Учебный цех' };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Потеря ответа после записи. Повтор выдачи возвращает batchResult без lines,
// повтор брони — ранее созданную группу по clientUid, без short.
async function fixture(t, { op, theme = 'light', loss, none = false, two = false, delayed = false, foreign = false, failOrder = false } = {}) {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(3500);
  const errors = [], sent = [], saved = new Map(), gate = Promise.withResolvers();
  let attempts = 0;
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { gate.resolve(); await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), { origin: host, pathname } = new URL(req.url());
    if (host !== origin) return route.abort();
    if (pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%"><link rel="stylesheet" href="ui/tokens.css">' +
      '<link rel="stylesheet" href="ui/base.css"><link rel="stylesheet" href="ui/list.css"><link rel="stylesheet" href="ui/form.css">' +
      '<link rel="stylesheet" href="ui/screens.css"><link rel="stylesheet" href="ui/panels.css"><link rel="stylesheet" href="ui/kit/kit.css"><body><main></main></body></html>' });
    if (pathname.startsWith('/app/')) {
      const file = new URL(pathname.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
    }
    const list = items => route.fulfill({ json: { items, total: items.length, page: 1, limit: 50 } });
    if (req.method() === 'GET') {
      if (pathname === '/api/stock/zones') return list([{ id: id(11), name: 'Основной' }, ...(two ? [{ id: id(12), name: 'Запасной' }] : [])]);
      if (pathname === '/api/stock/items/' + first.id) return route.fulfill({ json: { ...first, free: 3 } });
      if (pathname === '/api/stock/reservations') return list([{ name: 'Чужой цех', salesOrderId: id(77), lines: [{ materialId: first.id, qty: 7, issued: 2 }] }]);
      if (pathname === '/api/stock/items') return list([first, second]);
      if (pathname === '/api/salesorders/lookup') return list([order]);
      if (pathname === '/api/salesorders/' + order.id + '/lines-lookup') {
        if (failOrder && !attempts++) return route.fulfill({ status: 500, json: { message: 'Не загружено' } });
        return route.fulfill({ json: [{ id: id(41), lineNo: 1, title: 'Стойка', qty: 6 }] });
      }
      if (pathname.startsWith('/api/')) return list([]);
    }
    if (req.method() === 'POST' && ['/api/stock/batch', '/api/stock/reserve-list'].includes(pathname)) {
      const body = req.postDataJSON();
      const seq = sent.push({ body, path: pathname, key: req.headers()['idempotency-key'] });
      if (none) return route.fulfill({ status: 201, json: { batchId: id(90), lines: [], short: [{ materialId: first.id, need: 2, reserved: 0 }] } });
      if (foreign) return route.fulfill({ status: 400, json: { message: 'Не хватает', details: [
        { materialId: first.id, name: first.name, have: 10, free: 3, need: 4, lack: 1, reservedOther: 7 },
      ] } });
      const previous = saved.get(body.clientUid);
      const batchId = previous?.batchId || id(100 + seq);
      const result = body.type === 'out' ? { batchId, type: 'out', items: [] }
        : { batchId, lines: body.lines.map(l => ({ ...l, qty: Math.min(l.qty, 3) })), name: body.groupName };
      if (!previous) saved.set(body.clientUid, result);
      if (delayed && seq === 1) await gate.promise;
      if (seq === 1 && loss === 504) return route.fulfill({ status: 504, json: { message: 'Ответ задержан' } });
      if (seq === 1 && loss === 201) return route.fulfill({ status: 201, json: {} });
      return route.fulfill({ status: 201, json: previous || (body.type === 'out' ? { ...result, lines: body.lines.length } : { ...result, short: [] }) });
    }
    errors.push(pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/#stock?new=1&of=' + (op ? 'stockop&op=' + op + '&materialId=' + first.id : 'stockissue'));
  await page.evaluate(async op => {
    const { session } = await import('./core/api.js');
    session.user = { id: 'tester', role: 'manager', sections: ['stock'] };
    const section = op ? (await import('./sections/stock-ops.js')).stockOp : (await import('./sections/stock-issue.js')).stockIssue;
    const form = await section.form.build();
    document.querySelector('main').append(form.el);
    window.save = () => form.read().values.save();
  }, op);
  const click = label => page.getByText(label, { exact: true }).first().click();
  const target = page.getByLabel('Куда / кому выдано', { exact: true });
  if (op) {
    const input = page.getByLabel('Количество', { exact: true });
    await input.waitFor();
    const purpose = op === 'reserve' ? page.getByPlaceholder('например: Ставрополь трибуна') : target;
    await purpose.fill('Сборка');
    return { page, sent, saved, input, purpose };
  }
  const input = page.getByLabel('Сколько: Болт М10', { exact: true });
  const issue = page.getByRole('button', { name: 'Выдать всё', exact: true });
  const reserve = page.getByRole('button', { name: 'Забронировать всё', exact: true });
  if (two) { await click('Основной'); await click('Запасной'); }
  await input.first().waitFor();
  if (two) await input.nth(1).waitFor();
  await target.fill('Сборка');
  const settled = () => page.locator('.toasts > *').first().waitFor();
  return { page, sent, saved, gate, click, target, input, issue, reserve, settled };
}

for (const theme of ['light', 'soft', 'dark']) test('100 · количество и чужая бронь · ' + theme, async t => {
  const { page, input, issue, sent, saved } = await fixture(t, { theme, foreign: true });
  await input.fill('4');
  const cart = page.locator('.k-cart').first();
  assert.match(await cart.innerText(), /свободно 3 шт/);
  assert.match(await cart.innerText(), /4 шт/);
  await issue.press('Enter');
  await page.getByText('Не хватает на складе', { exact: true }).waitFor();
  assert.match(await page.locator('.modal').innerText(), /в брони других заказов/);
  assert.equal(saved.size, 0);
  assert.equal(sent[0].body.issuedTo, 'Сборка');
  assert.equal(await input.inputValue(), '4');
});

test('100 · одна позиция в двух открытых складах имеет одно количество', async t => {
  const { input, issue, sent, page } = await fixture(t, { two: true });
  await input.first().fill('1');
  assert.equal(await input.last().inputValue(), '1');
  await input.last().fill('2');
  assert.equal(await input.first().inputValue(), '2');
  await issue.click();
  await page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.deepEqual(sent[0].body.lines, [{ materialId: first.id, qty: 2 }]);
});

for (const kind of ['issue', 'reserve']) for (const loss of [504, 201]) test('100 · потеря ответа ' + loss + ', редактирование и повтор ' + kind, async t => {
  const f = await fixture(t, { loss });
  await f.input.fill('2');
  await f[kind].click();
  await f.settled();
  assert.equal(await f.input.inputValue(), '2');
  await f.input.fill('1');
  await f.input.fill('2');
  await f[kind].click();
  await f.page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.equal(f.saved.size, 1);
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.sent[0], f.sent[1]);
  assert.ok(f.sent[0].key);
  await f.input.fill('2');
  await f[kind].click();
  await f.page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.equal(f.saved.size, 2);
});

test('100 · новая бронь при другом назначении после потери ответа', async t => {
  const { target, input, reserve, settled, saved, page } = await fixture(t, { loss: 504 });
  await input.fill('1');
  await reserve.click();
  await settled();
  await target.fill('Монтаж');
  await reserve.click();
  await page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.deepEqual([...saved.values()].map(g => g.name), ['Сборка', 'Монтаж']);
});

test('100 · запоздалый ответ убирает только отправленные строки', async t => {
  const { input, issue, page, sent, gate } = await fixture(t, { delayed: true });
  await input.fill('1');
  await issue.click();
  const nut = page.getByLabel('Сколько: Болт М12');
  await nut.fill('3');
  gate.resolve();
  await page.waitForFunction(() => document.querySelector('[aria-label="Сколько: Болт М10"]').value === '');
  assert.equal(await nut.inputValue(), '3');
  assert.deepEqual(sent[0].body.lines, [{ materialId: first.id, qty: 1 }]);
});

test('100 · до ответа обе кнопки заблокированы и после успеха пустая корзина недоступна', async t => {
  const { input, issue, reserve, gate, page } = await fixture(t, { delayed: true });
  await input.fill('2');
  await reserve.click();
  assert.equal(await issue.isDisabled(), true);
  gate.resolve();
  await page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.equal(await reserve.isDisabled(), true);
});

test('100 · после ошибки позиций заказа нужен повтор загрузки и выбор строки', async t => {
  const { input, click, issue, sent, page } = await fixture(t, { failOrder: true });
  await input.fill('2');
  await click('Под заказ');
  await page.getByLabel('Заказ', { exact: true }).first().click();
  await page.getByText(/771.*Учебный цех/).first().click();
  await page.getByText('Повторить', { exact: true }).first().waitFor();
  await issue.click();
  assert.equal(sent.length, 0);
  await click('Повторить');
  await page.getByRole('option', { name: /Стойка/ }).click();
  await issue.click();
  await page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.equal(sent[0].body.salesOrderId, order.id);
  assert.equal(sent[0].body.salesOrderLineId, id(41));
});

test('100 · без свободного остатка не создана бронь, состав остаётся', async t => {
  const { page, input, reserve } = await fixture(t, { none: true });
  await input.fill('2');
  await reserve.click();
  await page.locator('.modal').waitFor();
  assert.equal(await input.inputValue(), '2');
  assert.equal(await page.getByRole('button', { name: 'Отменить' }).count(), 0);
});

for (const op of ['reserve', 'out']) for (const change of [true, false]) test('100 · stockop · ' + op + (change ? ' · другое назначение' : ' · повтор запроса'), async t => {
  const { page, sent, saved, input, purpose } = await fixture(t, { op, loss: 504 });
  await input.fill('1');
  assert.equal(await page.evaluate(() => window.save().then(() => null, e => e.status)), 504);
  if (change) await purpose.fill('Монтаж');
  await page.evaluate(() => window.save());
  assert.equal(sent.length, 2);
  assert.equal(saved.size, change ? 2 : 1);
  if (change) {
    assert.notEqual(sent[0].key, sent[1].key);
    assert.equal(sent[1].body[op === 'reserve' ? 'groupName' : 'issuedTo'], 'Монтаж');
  } else assert.deepEqual(sent[0], sent[1]);
});

test('100 · stockop · чужая бронь не предлагается для списания и показан актуальный остаток', async t => {
  const { page, sent, input } = await fixture(t, { op: 'out', foreign: true });
  await input.fill('4');
  await page.evaluate(() => { window.operation = window.save().then(() => null, e => e.status); });
  await page.locator('.modal').waitFor();
  const text = await page.locator('.modal').innerText();
  assert.match(text, /Чужой цех.*7 шт/);
  assert.doesNotMatch(text, /Выдать всё равно|забирается из брони/);
  assert.equal(sent.length, 0);
  await page.locator('.modal').getByRole('button', { name: 'Проверить и выдать' }).click();
  assert.equal(await page.evaluate(() => window.operation), 400);
  assert.equal(await input.inputValue(), '4');
});

test('100 · поочерёдный ввод 0,5 не теряет ноль и разделитель при синхронизации', async t => {
  const { input, issue, sent, page } = await fixture(t, { two: true });
  await input.first().pressSequentially('0,5');
  assert.equal(await input.first().inputValue(), '0,5');
  assert.equal(await input.last().inputValue(), '0,5');
  await issue.click();
  await page.getByText('Пока ничего не выбрано', { exact: true }).waitFor();
  assert.deepEqual(sent[0].body.lines, [{ materialId: first.id, qty: 0.5 }]);
  assert.equal(await input.first().inputValue(), '');
  assert.equal(await input.last().inputValue(), '');
});
