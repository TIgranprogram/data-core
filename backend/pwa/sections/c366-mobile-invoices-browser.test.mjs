import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://arrivals92.invalid';
const root = new URL('../', import.meta.url);
const id = n => String(n).padStart(24, '0');
const first = 'Учебный цех', second = 'Учебный завод';
const line = (n, fields = {}) => ({
  id: id(n), num: 900 + n, materialId: id(90), title: 'Болт М10', unit: 'шт', status: 'ordered',
  receiptOrderedQty: 10, receivedQty: 4, qty: 6, invoiceNo: '92', organizationId: id(60),
  supplierId: id(40), supplierName: first, companyId: id(50), companyName: 'Наша фирма', ...fields,
});
const pair = withId => [
  line(1, { invoiceId: withId ? id(81) : null }),
  line(2, { invoiceId: withId ? id(82) : null, supplierId: id(41), supplierName: second }),
];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Настоящие экраны и маршрутизатор. Только синтетическая выдача API, порядок строк в форме может измениться.
async function fixture(t, rows, { dashboard = false, theme = 'light' } = {}) {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 420, height: 880 } });
  page.setDefaultTimeout(5000);
  const errors = [], writes = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), { origin: site, pathname } = new URL(req.url());
    if (site === origin && req.method() === 'GET') {
      if (pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
        '<html lang="ru" data-theme="' + theme + '" style="zoom:125%"><link rel="stylesheet" href="ui/tokens.css">' +
        '<link rel="stylesheet" href="ui/base.css"><link rel="stylesheet" href="ui/kit/kit.css"><body><main></main></body></html>' });
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
      if (pathname.startsWith('/app/') && mime[extname(pathname)]) {
        const file = new URL(pathname.slice(5), root);
        if (file.href.startsWith(root.href)) return route.fulfill({ contentType: mime[extname(pathname)], body: await readFile(file) });
      }
      if (pathname.startsWith('/api/')) {
        const items = pathname === '/api/supply/requests' ? rows.filter(r => r.status === 'ordered') : [];
        return route.fulfill({ json: { items, total: items.length, page: 1, limit: 50 } });
      }
    }
    const row = rows.find(r => pathname === '/api/supply/requests/' + r.id + '/receive');
    if (site === origin && row && req.method() === 'POST') {
      const { qty, partial } = req.postDataJSON();
      writes.push({ id: row.id, qty, partial });
      row.receivedQty += qty;
      row.qty -= qty;
      if (!partial) row.status = 'received';
      return route.fulfill({ status: 201, json: row });
    }
    errors.push(req.method() + ' ' + pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/' + (dashboard ? '#stock' : '#stock-mobile'));
  await page.evaluate(async dashboard => {
    const main = document.querySelector('main');
    if (dashboard) main.append((await import('./sections/warehouse-mobile.js')).mobileStockDashboard());
    else (await import('./sections/stock-mobile.js')).stockMobile.mount(main);
  }, dashboard);
  const click = title => page.getByText(title, { exact: true }).click();
  if (!dashboard) await click('Принять');
  const groups = page.locator(dashboard ? '.mob-arr-group' : '.m-fg');
  const heads = groups.locator(dashboard ? '.mob-arr-head' : '.m-fg-h');
  await heads.first().waitFor();
  return { page, groups, heads, click, writes };
}

for (const [theme, withId] of [['light', true], ['soft', false], ['dark', false]]) {
  test('92 · Что приняли · одинаковый номер, выбор поставщика, остаток после 4 из 10 · ' + theme, async t => {
    const rows = pair(withId);
    const { page, groups, heads, click, writes } = await fixture(t, rows, { theme });
    assert.equal(await groups.count(), 2);
    for (const supplier of [first, second]) assert.equal(await heads.filter({ hasText: supplier }).count(), 1);
    const selected = groups.filter({ hasText: second });
    assert.match(await selected.innerText(), /ждём 6 шт/);
    await heads.filter({ hasText: first }).press('Enter');
    assert.equal(await groups.locator('.m-fg-body').count(), 1);
    await selected.getByText('Болт М10').click();
    assert.match(await page.locator('main').innerText(), /Учебный завод/);
    assert.equal(await page.locator('.m-num').innerText(), '6');
    await click('2');
    await click('Принять');
    await page.getByText('Выдать', { exact: true }).waitFor();
    assert.deepEqual(writes, [{ id: id(2), qty: 2, partial: true }]);
    await click('Принять');
    await page.getByText('ждём 4 шт', { exact: true }).waitFor();
    assert.match(await selected.innerText(), /ждём 4 шт/);
    assert.match(await groups.filter({ hasText: first }).innerText(), /ждём 6 шт/);
  });
}

for (const [name, rows] of [
  ['два счёта одного поставщика', [line(1, { invoiceId: id(81) }), line(2, { invoiceId: id(82) })]],
  ['тёзки поставщиков без invoiceId', [line(1), line(2, { supplierId: id(41) })]],
  ['два юрлица-покупателя без invoiceId', [line(1), line(2, { companyId: id(51) })]],
  ['две организации без invoiceId', [line(1), line(2, { organizationId: id(61) })]],
  ['поставщик не указан', [1, 2].map(n => line(n, { supplierId: null, supplierName: null }))],
  ['неизвестно, к какому из двух счетов относится строка', [line(1, { invoiceId: id(81) }), line(2, { invoiceId: id(82) }), line(3)]],
]) {
  test('92 · Что приняли · раздельные группы и подписи · ' + name, async t => {
    const { heads, groups, writes } = await fixture(t, rows);
    assert.equal(await groups.count(), rows.length);
    assert.equal(new Set(await heads.allInnerTexts()).size, rows.length);
    assert.deepEqual(writes, []);
  });
}

test('92 · Что приняли · строки одного счёта не дробятся', async t => {
  const { groups } = await fixture(t, [line(1, { invoiceId: id(81) }), line(2, { invoiceId: id(81) })]);
  assert.equal(await groups.count(), 1);
  assert.equal(await groups.locator('.m-fg-body').getByText('Болт М10').count(), 2);
});

async function openForm(page, group, selector = '.mob-arr-accept') {
  await group.locator(selector).click();
  const url = new URL(page.url());
  const params = new URLSearchParams(url.hash.split('?')[1]);
  assert.equal(params.get('op'), 'in');
  assert.ok(params.get('arrival'), 'Переход потерял выбранный счёт');
  assert.equal(params.has('materialId'), false);
  await page.evaluate(async () => {
    const { stockOp } = await import('./sections/stock-ops.js');
    document.querySelector('main').replaceChildren((await stockOp.form.build()).el);
  });
  const panel = page.locator('.ops-arrivals');
  await panel.waitFor();
  return panel;
}

for (const withId of [true, false]) {
  test('92 · Ждём поставку · при смене порядка в форме остаётся выбранная группа ' + (withId ? 'с ID' : 'без ID'), async t => {
    const rows = pair(withId);
    const { page, groups, click, writes } = await fixture(t, rows, { dashboard: true });
    rows.reverse();
    const panel = await openForm(page, groups.filter({ hasText: second }));
    assert.match(await panel.innerText(), /Учебный завод/);
    assert.doesNotMatch(await panel.innerText(), /Учебный цех/);
    await click('Принять…');
    const dialog = page.locator('.ops-arr-dlg');
    assert.equal(await dialog.locator('input:checked').count(), 1);
    assert.equal(await dialog.locator('input[inputmode=decimal]').inputValue(), '6');
    await page.evaluate(() => window.addEventListener('data-changed', () => { window.saved = true; }, { once: true }));
    await click('Принять отмеченное');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => window.saved);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].id, id(2));
    assert.equal(writes[0].qty, 6);
  });
}

test('92 · Ждём поставку · разные поставщики с одинаковым названием и номером', async t => {
  const { heads, groups } = await fixture(t, [line(1), line(2, { supplierId: id(41) })], { dashboard: true });
  assert.equal(await groups.count(), 2);
  assert.equal(new Set(await heads.allInnerTexts()).size, 2);
});

test('92 · Ждём поставку · состав изменился, чужая заявка не подставляется', async t => {
  const rows = pair(true);
  const { page, groups, writes } = await fixture(t, rows, { dashboard: true });
  rows[1] = { ...rows[1], id: id(3), num: 903 };
  const panel = await openForm(page, groups.filter({ hasText: second }));
  assert.match(await panel.innerText(), /изменился|недоступен/);
  assert.equal(await panel.getByText('Принять…', { exact: true }).count(), 0);
  assert.deepEqual(writes, []);
});

test('92 · Ждём поставку · при той же заявке поменялась фирма, выбор нужно повторить', async t => {
  const rows = pair(false);
  const { page, groups, writes } = await fixture(t, rows, { dashboard: true });
  rows[1] = { ...rows[1], companyId: id(51) };
  const panel = await openForm(page, groups.filter({ hasText: second }));
  assert.match(await panel.innerText(), /изменился|недоступен/);
  assert.equal(await panel.getByText('Принять…', { exact: true }).count(), 0);
  assert.deepEqual(writes, []);
});

test('92 · Ждём поставку · выбор одной строки из двух позиций группы', async t => {
  const rows = [line(1), line(2, { title: 'Гайка М10', materialId: id(91) })];
  const { page, groups, writes, click } = await fixture(t, rows, { dashboard: true });
  assert.equal(await groups.count(), 1);
  rows.reverse();
  const panel = await openForm(page, groups, '.mob-arr-item:has-text("Гайка М10")');
  assert.match(await panel.innerText(), /Гайка М10/);
  assert.doesNotMatch(await panel.innerText(), /Болт М10/);
  await click('Принять…');
  assert.equal(await page.locator('.ops-arr-dlg input:checked').count(), 1);
  assert.deepEqual(writes, []);
});
