import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://reservation99.invalid';
const root = new URL('../', import.meta.url);
const id = n => String(n).padStart(24, '0');
const zones = [{ id: id(1), name: 'Основной', isDefault: true }, { id: id(2), name: 'Метизы' }];
const bolt = { id: id(10), name: 'Болт М10', quantity: 10, reservedQty: 6, unit: 'шт' };
const orders = [
  { id: id(30), orderNo: 'А-15', lines: [{ id: id(31), lineNo: 1, title: 'Стойка' }, { id: id(32), lineNo: 2, title: 'Рама' }] },
  { id: id(40), orderNo: 'Б-28', lines: [{ id: id(41), lineNo: 1, title: 'Лестница' }] },
];
const line = (n, order, pos, material = bolt) => ({
  id: id(n), materialId: material.id, name: material.name, unit: 'шт', qty: 2, issued: 0,
  salesOrderId: id(order), salesOrderLineId: id(pos),
});
const batch = (n, lines) => ({
  name: 'Сборка', batchId: id(n), salesOrder: 'А-15', salesOrderId: id(30), lines,
});
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Роль видит оба склада. Переключатель сужает список, но не полный ответ по batchId.
// Один и тот же материал доступен в двух зонах. Привязка идёт по конкретной строке брони.
async function fixture(t, { zone = 2, theme = 'light', extra = false, foreign = false, reader = false, visible = 3 } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4500);
  const errors = [], writes = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const a = line(61, 30, 31), b = line(62, 30, foreign ? 41 : 32), c = line(63, 40, 41);
  const hidden = line(64, 40, 41, { id: id(11), name: 'Шпилька другой зоны' });
  const groups = [batch(71, [a, b]), { ...batch(72, [c]), salesOrder: 'Б-28', salesOrderId: id(40) }];
  await page.route('**/*', async route => {
    const req = route.request(), { origin: site, pathname: path, searchParams } = new URL(req.url());
    if (site !== origin) { errors.push('Внешний запрос'); return route.abort(); }
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%"><link rel="stylesheet" href="ui/tokens.css">' +
      '<link rel="stylesheet" href="ui/base.css"><link rel="stylesheet" href="ui/kit/kit.css"><body><main></main></body></html>' });
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(path)]) return route.fulfill({ contentType: mime[extname(path)], body: await readFile(file) });
    }
    const list = items => route.fulfill({ json: { items, total: items.length, page: 1, limit: 100 } });
    if (req.method() === 'POST') {
      writes.push({ path, lines: req.postDataJSON()?.lines });
      return route.fulfill({ json: { issued: 1, batchId: id(80), released: true } });
    }
    if (path === '/api/stock/zones') return list(zones);
    if (path === '/api/stock/items/' + bolt.id) return route.fulfill({ json: bolt });
    if (path === '/api/stock/reservations') {
      reads.push(searchParams.get('zoneId'));
      return list(visible === 3 ? groups : visible === 2 ? groups.slice(0, 1) : []);
    }
    if (path === '/api/stock/reservations/group/' + id(71)) {
      const lines = [...groups[0].lines, ...(extra ? [hidden] : [])].map(r => ({
        id: r.id, name: r.name, materialId: r.materialId, salesOrderLineId: r.salesOrderLineId, unit: r.unit,
        left: r.qty, status: 'active', issued: 0, canIssue: true,
      }));
      lines.push({ id: id(65), name: 'Готовая деталь', status: 'fulfilled', left: 0, issued: 2, canIssue: false, unit: 'шт' });
      return route.fulfill({ json: { key: id(71), batchId: id(71), salesOrder: { id: id(30), label: 'А-15' }, lines, issues: [], requests: [] } });
    }
    if (path === '/api/salesorders/lookup') return list(orders);
    if (path.startsWith('/api/')) return list([]);
    errors.push(path);
    return route.abort();
  });
  await page.goto(origin + '/app/#stock');
  await page.evaluate(async ({ zone, reader }) => {
    const { session } = await import('./core/api.js');
    session.user = { id: 'tester', role: reader ? 'user' : 'manager', sections: ['stock'] };
    const { loadZones, setZone } = await import('./core/zone.js');
    const all = await loadZones();
    setZone(all[zone - 1].id);
    window.switchZone = () => setZone(all[0].id);
    window.show = async operation => {
      const { reservationsPanel } = await import('./sections/reservations.js');
      const { buildFromReserve, buildUnreserve } = await import('./sections/stock-ops-res.js');
      const main = document.querySelector('main');
      if (operation === 'panel') {
        const panel = reservationsPanel({ onChange: () => {} });
        main.replaceChildren(panel.el);
        await panel.load();
      } else {
        const form = await (operation === 'issue' ? buildFromReserve : buildUnreserve)('000000000000000000000010');
        main.replaceChildren(form.el);
        window.save = () => form.read().values.save();
      }
    };
  }, { zone, reader });
  const show = op => page.evaluate(op => window.show(op), op);
  const expand = async () => {
    await show('panel');
    await page.locator('summary').first().press('Enter');
    await page.locator('.res-detail .k-row').first().waitFor();
  };
  return { page, show, expand, writes, reads };
}

for (const theme of ['light', 'soft', 'dark']) test('99 · выбор второй позиции заказа, чужая бронь не отмечена · ' + theme, async t => {
  const { page, show, reads, writes } = await fixture(t, { theme });
  await show('issue');
  const items = page.locator('main .spec-row');
  assert.equal(await items.count(), 3);
  assert.deepEqual(reads, [id(2)]);
  assert.match(await page.locator('main').innerText(), /Метизы/);
  assert.match(await items.nth(0).innerText(), /А-15.*Стойка/s);
  assert.match(await items.nth(1).innerText(), /А-15.*Рама/s);
  assert.match(await items.nth(2).innerText(), /Б-28.*Лестница/s);
  await assert.rejects(page.evaluate(() => window.save()), /Отметьте/);
  await items.nth(1).getByRole('checkbox').press('Space');
  await items.nth(1).getByLabel('Сколько выдать').fill('1');
  await page.evaluate(() => window.save());
  assert.deepEqual(writes, [{ path: '/api/stock/reservations/issue', lines: [{ reservationId: id(62), qty: 1 }] }]);
});

test('99 · одна номенклатура в двух зонах, меняется подпись выбранного склада и отбор', async t => {
  const { page, show, reads } = await fixture(t);
  await show('release');
  const before = await page.locator('main').innerText();
  await page.evaluate(() => window.switchZone());
  await show('release');
  assert.deepEqual(reads, [id(2), id(1)]);
  assert.match(before, /Метизы/);
  assert.match(await page.locator('main').innerText(), /Основной/);
  assert.match(await page.locator('main .spec-row').nth(1).innerText(), /Рама/);
});

test('99 · адресное снятие действует только на выбранную бронь', async t => {
  const { page, show, writes } = await fixture(t);
  await show('release');
  await page.locator('main .spec-row').nth(1).getByRole('button', { name: 'Снять' }).click();
  await page.getByRole('button', { name: 'Снять бронь', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('main .spec-row').length === 2);
  assert.deepEqual(writes.map(r => r.path), ['/api/stock/reservations/' + id(62) + '/release']);
  assert.equal(await page.getByLabel('Сколько снять с брони').inputValue(), '4');
});

test('99 · в полном batch есть другой склад, строка скрыта, доступно точечное снятие', async t => {
  const { page, expand, writes } = await fixture(t, { extra: true });
  await expand();
  const detail = page.locator('.res-detail').first();
  assert.doesNotMatch(await detail.innerText(), /Шпилька другой зоны/);
  assert.match(await detail.innerText(), /Рама/);
  await detail.getByRole('button', { name: 'Снять', exact: true }).nth(1).click();
  await page.waitForFunction(() => !document.querySelector('summary')?.parentElement.open);
  assert.deepEqual(writes.map(r => r.path), ['/api/stock/reservations/' + id(62) + '/release']);
});

for (const extra of [true, false]) test('99 · снять всю бронь без раскрытия · ' + (extra ? 'скрытая строка' : 'полный состав'), async t => {
  const { page, show, writes } = await fixture(t, { extra });
  await show('panel');
  await page.getByRole('button', { name: 'Снять всю' }).first().click();
  await page.waitForFunction(() => document.body.innerText.includes('снята') || document.body.innerText.includes('построчно'));
  assert.deepEqual(writes.map(r => r.path), extra ? [] : ['/api/stock/reservations/group/' + id(71) + '/release']);
});

test('99 · код позиции из другого заказа не подставляет чужое назначение', async t => {
  const { page, show, writes } = await fixture(t, { foreign: true });
  await show('issue');
  const second = await page.locator('main .spec-row').nth(1).innerText();
  assert.doesNotMatch(second, /Лестница/);
  assert.match(second, /позиция недоступна/i);
  assert.deepEqual(writes, []);
});

test('99 · в режиме чтения в раскрытой группе нет действий по записи', async t => {
  const { page, expand, writes } = await fixture(t, { reader: true });
  await expand();
  assert.equal(await page.locator('.ops-res button').count(), 0);
  assert.deepEqual(writes, []);
});

for (const op of ['issue','release']) test('99 · смена зоны после открытия формы ' + op + ' отменяет запись', async t => {
  const { page, show, writes } = await fixture(t);
  await show(op);
  if (op === 'issue') await page.getByRole('checkbox').first().check();
  await page.evaluate(() => window.switchZone());
  await assert.rejects(page.evaluate(() => window.save()), /Склад изменился/);
  assert.deepEqual(writes, []);
});

test('99 · адресное снятие сохраняет введённые количество и основание', async t => {
  const { page, show, writes } = await fixture(t);
  await show('release');
  const amount = page.getByLabel('Сколько снять с брони');
  const reason = page.getByPlaceholder('основание, необязательно');
  await amount.fill('3');
  await reason.fill('Проверка');
  await page.locator('main .spec-row').nth(1).getByRole('button', { name: 'Снять' }).click();
  await page.getByRole('button', { name: 'Снять бронь', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('main .spec-row').length === 2);
  assert.equal(await amount.inputValue(), '3');
  assert.equal(await reason.inputValue(), 'Проверка');
  assert.match(await page.locator('main').innerText(), /в брони 4/);
  assert.equal(writes.length, 1);
});

for (const visible of [2, 0]) test('99 · при общей брони 6 видно ' + visible * 2 + ', общее снятие недоступно', async t => {
  const { page, show, writes } = await fixture(t, { visible });
  await show('release');
  await assert.rejects(page.evaluate(() => window.save()), /Видны не все брони/);
  assert.equal(await page.getByLabel('Сколько снять с брони').isDisabled(), true);
  assert.deepEqual(writes, []);
  if (visible) {
    await page.locator('main .spec-row').first().getByRole('button', { name: 'Снять' }).click();
    await page.getByRole('button', { name: 'Снять бронь', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('main .spec-row').length === 1);
    assert.deepEqual(writes.map(r => r.path), ['/api/stock/reservations/' + id(61) + '/release']);
  }
});

test('99 · при полном составе сохранено общее снятие по количеству', async t => {
  const { page, show, writes } = await fixture(t);
  await show('release');
  await page.getByLabel('Сколько снять с брони').fill('2');
  await page.evaluate(() => window.save());
  assert.deepEqual(writes.map(r => r.path), ['/api/stock/items/' + bolt.id + '/move']);
});

test('99 · при смене склада после раскрытия строки снятие не отправляется', async t => {
  const { page, expand, writes } = await fixture(t);
  await expand();
  await page.evaluate(() => window.switchZone());
  await page.locator('.res-detail').first().getByRole('button', { name: 'Снять', exact: true }).first().click();
  await page.waitForFunction(() => document.body.innerText.includes('Склад изменился') || !document.querySelector('summary')?.parentElement.open);
  assert.deepEqual(writes, []);
});

for (const changed of [true, false]) test('99 · выдача из диалога · ' + (changed ? 'смена зоны до подтверждения' : 'штатная'), async t => {
  const { page, expand, writes } = await fixture(t);
  await expand();
  await page.locator('.res-detail').first().getByRole('button', { name: 'Выдать', exact: true }).nth(1).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  if (changed) await page.evaluate(() => window.switchZone());
  await dialog.getByRole('button', { name: 'Выдать', exact: true }).click();
  await page.waitForFunction(() => document.body.innerText.includes('Склад изменился') || !document.querySelector('form.modal'));
  assert.deepEqual(writes.map(r => r.lines), changed ? [] : [[{ reservationId: id(62), qty: 2 }]]);
});

test('99 · диалог без дополнительной проверки по-прежнему принимает строку брони', async t => {
  const { page, writes } = await fixture(t);
  await page.evaluate(async () => {
    const { issueDialog } = await import('./sections/issue.js');
    window.legacy = issueDialog('Выдать', [{ id: '000000000000000000000061', qty: 2, unit: 'шт' }]);
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Выдать', exact: true }).click();
  await page.evaluate(() => window.legacy);
  assert.deepEqual(writes.map(r => r.lines), [[{ reservationId: id(61), qty: 2 }]]);
});
