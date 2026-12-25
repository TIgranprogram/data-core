import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4384', app = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const oid = value => String(value).padStart(24, '0');
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, role = 'manager', sampleOrders = false, width = 1450) {
  const height = 900, id = 905;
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
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c284-import-board' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(new URL(file, app)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/supply/requests') {
      reads.push(url.searchParams);
      if (sampleOrders === 'suppliers' && url.searchParams.has('facets')) return route.fulfill({ json: {
        items: [], total: 0, facets: { supplierId: [1,3].map(n => ({ value: oid(n), label: 'СТИЛМАН ' + n, n })) },
      } });
      if (sampleOrders && url.searchParams.get('status') === 'ordered') {
        const items = [1,2,3].map(n => ({
          id: oid(500+n), num: 1600+n, title: 'Позиция ' + n, qty: 1, unit: 'шт', status: 'ordered',
          supplierId: oid(750+n), supplierName: n === 3 ? 'ПРОММЕТИЗ' : 'Поставщик ' + n,
          invoiceId: oid(600+n), invoiceStatus: 'draft', orderInWork: n === 3, priceHint: n === 3 ? 7500 : 0,
        }));
        return route.fulfill({ json: { items, total: items.length, sum: 7500 } });
      }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path.endsWith('/confirm-order')) {
      writes.push({ path, method: request.method(), body: request.postDataJSON() });
      return route.fulfill({ json: { confirmed: true, invoiceId: writes.length > 1 ? oid(1) : oid(2) } });
    }
    const data = Array.from({ length: 26 }, (_,i) => ({
      id: oid(i + 1), invoiceId: oid(i + 1), version: 'b'.repeat(64), number: i ? 'УЧ-' + i : '30/11-02',
      date: '2026-11-30', supplierName: 'Учебный поставщик', companyName: 'Учебная компания', source: 'MAX',
      group: 'Учебная группа', amount: 169000, currency: 'RUB', paidAmount: 0, balance: 169000,
      receivedQty: 0, remainingQty: 260, result: 'Подтверждён', lines: [92,84,84].map((quantity,n) => ({
        id: oid(100+n), materialId: oid(300+n), title: 'Строка ' + (n+1), materialName: 'Товар ' + (n+1), unit: 'шт', quantity,
        price: 650, amount: 650 * quantity, vat: '22%',
      })),
    }));
    if (sampleOrders === 'history') {
      const confirmed = writes.some(x => x.path.endsWith('/confirm-history'));
      data[0].canConfirmHistory = !confirmed;
      data[0].maxHistory = confirmed;
    }
    if (path === '/api/stock/warehouses') return route.fulfill({ json:{defaultId:oid(31),items:[{id:oid(31),name:'Основной'},{id:oid(32),name:'Соседний'}]} });
    if (path === '/api/supply/imports') {
      const q = url.searchParams, view = q.get('view') || 'all';
      const list = view === 'all' ? data : [{ ...data[0], reason: 'Проверить НДС', existing: data[0], existingInvoiceId: oid(801) }];
      if (sampleOrders === 'max') {
        Object.assign(list[0], { pendingMaxOrder: writes.length < 2, source: 'MAX_WEB',
          lines: [{ title: 'Без номенклатуры', quantity: 1, unit: 'шт', amount: 169000 }] });
        if (view !== 'all') list[0].existingInvoiceId = oid(1);
        if (view === 'review') list[0].reason = 'Не указана номенклатура';
      }
      const page = Number(q.get('page') || 1), total = list.length;
      const items = q.get('selection') ? list.map(({id,version}) => ({id,version})) : list.slice((page-1)*25, page*25);
      return route.fulfill({ json: { items, total, page, counts: {all:26,review:1,duplicates:1,log:1}, sources:['MAX'] } });
    }
    if (path.startsWith('/api/supply/imports/')) {
      const body = request.postDataJSON();
      writes.push({ path, body });
      if (path.endsWith('/selection')) return route.fulfill({ json:{ items: body.items.map(x => data.find(y => y.id === x.id)) } });
      if (path.endsWith('/preview')) return route.fulfill({ json:{ items: [data[0]], token:'a'.repeat(64), totals:[data[0]], consequences:'Учебный просмотр' } });
      if (path.endsWith('/confirm')) return route.fulfill({ json:{ items: [{ id: oid(1), ok:true }] } });
    }
    return route.fulfill({ json: {items:[],total:0} });
  });
  await page.goto(origin + '/app/#requests?view=board');
  return { page, errors, writes, reads };
}
for (const [view, theme] of [['all','light'], ['review','dark']]) test('C368 — только подтверждённый счёт MAX в «Заказать», ' + view, async t => {
  const { page, errors, writes, reads } = await fixture(t, theme, 'manager', 'max');
  const panel = page.locator('.import-view');
  const button = name => panel.getByRole('button', { name, exact: true });
  const send = button('В «Заказать»');
  const dialog = page.getByRole('dialog');
  const evidence = async name => {
    if (!process.env.C368_EVIDENCE) return;
    await mkdir(process.env.C368_EVIDENCE, { recursive: true });
    await page.screenshot({path:join(process.env.C368_EVIDENCE, theme + '-' + name + '.png')});
  };
  await page.locator('#requests-status-tab-imports').click();
  await button('Журнал импорта · 1').click();
  await panel.getByText('Проверить НДС').first().waitFor();
  assert.equal(await send.count(), 0);
  await button(view === 'review' ? 'На сверку · 1' : 'Все · 26').click();
  await send.waitFor();
  assert.equal(await send.count(), 1);
  await evidence('before');
  await send.click();
  assert.match(await dialog.innerText(), /30\/11-02/);
  assert.match(await dialog.innerText(), /Учебный поставщик/);
  assert.match(await dialog.innerText(), /169\s000,00 ₽/);
  assert.match(await dialog.innerText(), /Оплата и приёмка не проводятся/);
  if (view === 'review') assert.match(await dialog.innerText(), /Не указана номенклатура/);
  await evidence('confirm');
  await page.keyboard.press('Escape');
  assert.deepEqual(writes, []);
  await send.click();
  await dialog.getByText('Перенести', { exact: true }).click();
  await page.getByText(/Сервер не подтвердил перенос/).first().waitFor();
  const orderedReads = () => reads.filter(q => q.get('orderedBoard') === '1').length;
  const before = orderedReads();
  await send.click();
  await dialog.getByText('Перенести', { exact: true }).click();
  await send.waitFor({ state: 'detached' });
  await button('№ 30/11-02').waitFor();
  assert.equal(await send.count(), 0);
  assert.ok(orderedReads() > before);
  await evidence('after');
  await page.reload();
  await button('№ 30/11-02').waitFor();
  assert.equal(await send.count(), 0);
  assert.deepEqual(writes, Array(2).fill({ path: '/api/supply/imports/' + oid(1) + '/confirm-order', method: 'POST',
    body: { version: 'b'.repeat(64) } }));
  assert.deepEqual(errors, []);
});
for (const theme of ['soft','dark','light']) test('C369 — одна строка MAX, действия квитанции и источников, ' + theme, async t => {
  const { page, errors, writes } = await fixture(t, theme, 'admin');
  const panel = page.locator('.import-view'), detail = panel.locator('.im-detail:visible');
  const button = name => panel.getByRole('button', { name, exact: true });
  const invoice = { id: oid(15), invoiceId: oid(15), version: 'b'.repeat(64), number: 'УЧ-15', date: '2026-12-01',
    companyName: 'Учебная компания', supplierName: 'Учебный поставщик', amount: 1300, currency: 'RUB',
    paidAmount: 0, balance: 1300, receivedQty: 0, remainingQty: 2, source: 'MAX_WEB', group: 'Учебная группа',
    lines: [{ title: 'Стойка', unit: 'шт', quantity: 2, price: 650, amount: 1300 }],
    reason: 'Не указана номенклатура', history: [{ result: 'Квитанция зарегистрирована' }] };
  const sources = [1,2].map(n => ({ ...invoice, invoiceId: undefined, id: oid(70+n), version: String(n).repeat(64),
    existingInvoiceId: invoice.id, existing: { id: invoice.id, lines: [{ ...invoice.lines[0], kind:'goods', sourceLine:1 }] },
    canClassify: true, fileName: 'Стойка-' + n + '.pdf',
    history: [{ result: 'Файл получен ' + n }] }));
  await page.route(/\/api\/supply\/imports[/?]/, async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'POST') {
      writes.push({ path: url.pathname, body: req.postDataJSON() });
      return route.fulfill({ json: { confirmed: true, invoiceId: invoice.id } });
    }
    const pendingMaxOrder = !writes.some(x => x.path.endsWith('/confirm-order'));
    const sets = { all: [], review: [{ ...invoice, existingInvoiceId: invoice.id, pendingMaxOrder, reviewSources: sources }],
      log: [invoice, ...sources], duplicates: [] };
    const items = sets[url.searchParams.get('view') || 'all'];
    return route.fulfill({ json: { items, total: items.length, counts: {all:0, review:1, log:3, duplicates:0} } });
  });
  await page.locator('#requests-status-tab-imports').click();
  await button('На сверку · 1').click();
  const toggle = button('№ УЧ-15'), send = button('В «Заказать»');
  await toggle.click();
  assert.equal(await send.count(), 1);
  assert.equal(await detail.count(), 1);
  assert.equal(await detail.locator('.im-compare').count(), 2);
  for (const text of ['Стойка-1.pdf','Стойка-2.pdf','Файл получен 1','Файл получен 2','Квитанция зарегистрирована','Товар'])
    assert.ok((await detail.innerText()).includes(text));
  if (process.env.C369_EVIDENCE) {
    await mkdir(process.env.C369_EVIDENCE, {recursive:true});
    await page.screenshot({path:join(process.env.C369_EVIDENCE,theme+'.png')});
  }
  await toggle.click();
  await toggle.click();
  await button('Указать виды строк').nth(1).click();
  await detail.getByLabel('Вид строки 1').selectOption('goods');
  await button('Подтвердить виды строк').click();
  await detail.waitFor({state:'hidden'});
  await send.click();
  await page.getByRole('dialog').getByText('Перенести', {exact:true}).click();
  await send.waitFor({state:'detached'});
  await button('Журнал импорта · 3').click();
  await panel.getByText('Страница 1 · всего 3').waitFor();
  assert.equal(await toggle.count(), 3);
  assert.deepEqual(writes, [
    { path:'/api/supply/imports/' + oid(72) + '/classify', body:{version:'2'.repeat(64), kinds:['goods']} },
    { path:'/api/supply/imports/' + oid(15) + '/confirm-order', body:{version:'b'.repeat(64)} },
  ]);
  assert.deepEqual(errors, []);
});

test('C284 — отдельный фильтр MAX только для «Заказать», переход к счёту справа и обратно', async t => {
  const { page, errors, writes, reads } = await fixture(t, 'soft', 'manager', true);
  const column = page.locator('.col[data-key="ordered"]').first();
  await column.getByText('ПРОММЕТИЗ', { exact: false }).first().waitFor();
  assert.equal(await column.locator('.col-head .n').textContent(), '3');
  assert.match((await column.locator('.col-head .col-sum').textContent()).replace(/\s/g, ''), /^7500/);
  assert.equal(await column.getByText('Счёт без номера', { exact: true }).count(), 3);
  assert.equal(await column.getByText('30/11-02', { exact: false }).count(), 0);
  const tab = page.locator('#requests-status-tab-imports');
  await tab.click();
  const panel = page.locator('.import-view');
  await panel.getByText('30/11-02', { exact: false }).first().click();
  await panel.getByText('Строка 1', { exact: true }).first().waitFor();
  await tab.click();
  await page.locator('.col[data-key="ordered"]').first().waitFor();
  const orders = reads.filter(q => q.get('status') === 'ordered' && q.has('basketOrigins'));
  assert.ok(orders.length && orders.every(q => q.get('orderedBoard') === '1'));
  assert.ok(reads.some(q => q.get('status') === 'paid' && !q.has('orderedBoard')));
  assert.ok(reads.every(q => !q.has('orderedBoard') || q.get('status') === 'ordered'));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

for (const theme of ['soft','dark','light']) test('C284 — реестр, выбор и подтверждение, ' + theme, async t => {
  const { page, errors, writes } = await fixture(t,theme);
  const tab = page.locator('#requests-status-tab-imports');
  const panel = page.locator('.import-view, .im-action-bar');
  const click = name => panel.getByRole('button',{name,exact:true}).click();
  await tab.click();
  await click('№ 30/11-02');
  assert.equal(await panel.locator('.im-detail:visible tbody tr').count(),3);
  assert.equal(await page.locator('.col[data-key="imports"]').count(),0);
  if (process.env.C284_EVIDENCE) {
    await mkdir(process.env.C284_EVIDENCE,{recursive:true});
    await page.screenshot({path:join(process.env.C284_EVIDENCE,theme+'.png')});
  }
  await click('Выбрать страницу');
  await panel.getByText('Выбрано · 25').waitFor();
  await click('Выбрать все по фильтру');
  await panel.getByText('Выбрано · 26').waitFor();
  await click('Дальше');
  await panel.getByText('Выбрано · 26').waitFor();
  await panel.locator('input[name=number]').fill('30');
  assert.equal(await panel.getByText('Выбрано · 26').count(),0);
  await click('Применить');
  await panel.getByRole('checkbox').first().check();
  await click('Отметить оплату');
  await panel.getByLabel('Дата операции').fill('2026-12-01');
  await panel.getByLabel('Основание платежа').fill('Учебное подтверждение');
  const layout = await panel.locator('table.list').first().evaluate(el => ({width: el.clientWidth, outer: el.parentElement.clientWidth, overflow: getComputedStyle(el.parentElement).overflowX}));
  assert.ok(layout.width >= 52 * 12 && layout.outer <= layout.width && ['auto','scroll'].includes(layout.overflow), JSON.stringify(layout));
  await panel.getByLabel('Сумма оплаты № 30/11-02').fill('100');
  await click('Проверить список');
  await panel.getByText('Учебный просмотр').waitFor();
  assert.equal(writes.length,2);
  assert.equal(writes[1].body.items[0].amount,100);
  await panel.getByText('К выполнению 1 из 1').waitFor();
  await click('Назад');
  assert.equal(await panel.getByLabel('Сумма оплаты № 30/11-02').inputValue(), '100');
  assert.equal(await panel.getByLabel('Основание платежа').inputValue(), 'Учебное подтверждение');
  await click('Проверить список');
  await click('Сохранить оплату');
  await panel.getByText('Выполнено').waitFor();
  await page.locator('.drawer .k-close').click();
  await panel.getByRole('checkbox').first().check();
  await click('Оформить поступление на склад');
  const warehouse = panel.getByLabel('Склад', {exact:true});
  await warehouse.selectOption(oid(31));
  assert.equal(await warehouse.locator('option').count(),2);
  assert.ok(await page.locator('.drawer-foot').getByRole('button', { name: 'Проверить список' }).isDisabled());
  await panel.getByLabel('Строка 2').fill('12');
  await click('Проверить список');
  await panel.getByText('Учебный просмотр').waitFor();
  assert.deepEqual(writes.at(-1).body.items[0].lines, [{id:oid(101),quantity:12}]);
  await page.locator('.drawer .k-close').click();
  await page.getByRole('button',{name:'Выйти',exact:true}).click();
  await click('Получено напрямую');
  await panel.getByLabel('Куда получено').selectOption('smr');
  await panel.getByLabel('Объект или назначение').fill('Учебная площадка');
  await panel.getByLabel('Строка 1').fill('92');
  await click('Проверить список');
  await panel.getByText('Учебный просмотр').waitFor();
  assert.equal(writes.at(-1).body.directCostCenter,'smr');
  assert.ok(!('warehouseId' in writes.at(-1).body));
  await page.locator('.drawer .k-close').click();
  await page.getByRole('button',{name:'Выйти',exact:true}).click();
  await click('На сверку · 1');
  await click('№ 30/11-02');
  await panel.locator('.im-detail:visible').getByText('Открыть существующий счёт').waitFor();
  await page.reload();
  await panel.getByText('Проверить НДС').first().waitFor();
  assert.equal(await tab.getAttribute('aria-expanded'),'true');
  assert.equal(writes.filter(x => x.path.endsWith('/confirm')).length,1);
  assert.deepEqual(errors,[]);
});

for (const theme of ['soft','dark','light']) test('C284 — отдельный НДС принятого счёта, ' + theme, async t => {
  const { page, errors } = await fixture(t, theme);
  const panel = page.locator('.import-view'), detail = panel.locator('.im-detail:visible');
  const click = name => panel.getByRole('button', { name, exact: true }).click();
  const vat = { mode: 'included', rate: 22, amount: 30475.41 };
  const lines = [92,84,84].map((quantity,i) => ({
    title: 'Позиция ' + (i+1), unit: 'шт', quantity, price: 650, amount: quantity * 650,
  }));
  const invoice = { id: oid(72), invoiceId: oid(72), number: '30/11-02', date: '2026-11-30',
    companyName: 'Учебная компания', supplierName: 'Учебный поставщик', currency: 'RUB', amount: 169000,
    paidAmount: 169000, balance: 0, receivedQty: 260, remainingQty: 0, vatAmount: null, calculatedVatAmount: null,
    lines: lines.map((x, i) => ({ ...x, materialName: 'Товар ' + (i+1) })).reverse() };
  const source = { source: 'MAX', group: 'Учебная группа', version: 'b'.repeat(64) };
  const candidate = { ...invoice, ...source, id: oid(73), invoiceId: undefined, lines,
    existingInvoiceId: invoice.id, existing: invoice, vatMode: vat.mode, vatRate: vat.rate, vatAmount: vat.amount };
  const writes = [];
  let linked = false;
  const linkedTax = { originalVat: vat, result: 'Привязан оригинал. НДС только в источнике' };
  await page.route(/\/api\/supply\/imports[/?]/, async route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === 'POST') {
      writes.push({ path: url.pathname, body: request.postDataJSON() });
      linked = true;
      return route.fulfill({ json: { id: candidate.id, invoiceId: invoice.id, result: linkedTax.result } });
    }
    const groups = {
      all: linked ? [{ ...invoice, ...source, ...linkedTax }] : [],
      review: [...(linked ? [] : [{ ...candidate, reason: 'В счёте не указан НДС', historicalLinkable: true }]),
        { ...candidate, id: oid(74), number: 'УЧ-74', existingInvoiceId: oid(75), reason: 'Нет номенклатуры' },
        { ...candidate, id: oid(78), number: 'УЧ-78', vatMode: 'none', vatRate: 0, vatAmount: 0, existingInvoiceId: undefined, existing: undefined, reason: 'Счёт не найден' }],
      log: linked ? [{ ...candidate, ...linkedTax, invoiceId: invoice.id }] : [],
      duplicates: [{ ...candidate, id: oid(76), number: 'УЧ-76', linkable: true, existingInvoiceId: oid(77) }],
    };
    const items = groups[url.searchParams.get('view') || 'all'];
    const counts = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length]));
    return route.fulfill({ json: { items, total: items.length, counts, sources: ['MAX'] } });
  });
  const capture = async name => {
    const box = await detail.boundingBox();
    assert.ok(box.width > 0 && box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1, JSON.stringify(box));
    if (!process.env.C284_EVIDENCE) return;
    await mkdir(process.env.C284_EVIDENCE, {recursive:true});
    await page.screenshot({path:join(process.env.C284_EVIDENCE,'historical-' + name + '-' + theme + '.png')});
  };
  const verifyTax = async () => {
    const original = detail.locator('.im-row').filter({ hasText: 'НДС оригинала' });
    assert.match(await original.innerText(), /включён\s+22%\s+30\s475,41\s₽/);
    assert.match(await detail.locator('.im-row').filter({ hasText: 'НДС в учёте' }).innerText(), /НДС в учёте\s+—/);
    assert.doesNotMatch(await detail.locator('tbody').innerText(), /22%|НДС\s+0,00/);
  };
  await page.locator('#requests-status-tab-imports').click();
  await click('На сверку · 3');
  await click('№ УЧ-78');
  await detail.getByText('НДС оригинала').waitFor();
  const noTax = await detail.locator('.im-row').filter({ hasText: 'НДС оригинала' }).innerText();
  assert.match(noTax, /без НДС/);
  assert.doesNotMatch(noTax, /0%/);
  await capture('none');
  assert.equal(await detail.getByText('НДС в учёте').count(), 0);
  await click('№ УЧ-78');
  await click('№ УЧ-74');
  assert.equal(await detail.getByRole('button', {name:/Привязать/}).count(), 0);
  await click('№ УЧ-74');
  await click('№ 30/11-02');
  await verifyTax();
  await click('Привязать оригинал');
  await detail.getByText(/НДС сохранится отдельно.*Учёт, оплата и приёмка не изменятся/).waitFor();
  await capture('confirm');
  await click('Назад');
  assert.deepEqual(writes, []);
  await click('Привязать оригинал');
  await click('Подтвердить');
  await click('Все · 1');
  await panel.getByText(linkedTax.result).first().waitFor();
  await page.reload();
  await click('№ 30/11-02');
  await verifyTax();
  await capture('all');
  await click('Журнал импорта · 1');
  await click('№ 30/11-02');
  await verifyTax();
  await capture('log');
  assert.equal(await detail.getByRole('button', {name:/Привязать/}).count(), 0);
  assert.deepEqual(writes, [{ path: '/api/supply/imports/' + candidate.id + '/link',
    body: { invoiceId: invoice.id, version: source.version, historicalVat: true } }]);
  await click('Возможные дубли · 1');
  await click('№ УЧ-76');
  await click('Привязать');
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/' + oid(76) + '/link')), click('Подтвердить')]);
  assert.deepEqual(writes[1], { path: '/api/supply/imports/' + oid(76) + '/link',
    body: { invoiceId: oid(77), version: source.version } });
  assert.deepEqual(errors, []);
});

test('C284 — обновление страницы реестра сохраняет начатый выбор, смена фильтра его отменяет', async t => {
  const { page, errors } = await fixture(t,'soft');
  const tab = page.locator('#requests-status-tab-imports');
  const panel = page.locator('.import-view');
  await tab.click();
  for (const changeFilter of [false, true]) {
    const started = page.waitForRequest(/imports\?.*selection=1/), pause = Promise.withResolvers();
    await page.route(/imports\?.*selection=1/, async route => {
      await pause.promise;
      await route.fallback();
    }, {times:1});
    await panel.getByRole('button',{name:'Выбрать все по фильтру'}).click();
    await started;
    if (changeFilter) {
      await panel.locator('[name=number]').fill('30');
      await panel.getByRole('button',{name:'Применить'}).click();
    } else {
      await tab.click();
      await tab.click();
    }
    await panel.getByText('Выбрано · 0').waitFor();
    pause.resolve();
    await panel.getByText(changeFilter ? 'Выбрано · 0' : 'Выбрано · 26').waitFor();
    if (!changeFilter) await panel.getByRole('button',{name:'Снять выделение'}).click();
  }
  assert.deepEqual(errors,[]);
});

for (const theme of ['soft','dark','light']) test('C284 — виды строк и архив без операций, ' + theme, async t => {
  const { page, errors, writes } = await fixture(t, theme, 'admin');
  const panel = page.locator('.import-view'), detail = panel.locator('.im-detail:visible');
  const click = name => panel.getByRole('button', { name, exact: true }).click();
  const id = oid(413), path = '/api/supply/imports/' + id;
  const source = { source: 'MAX', group: 'Учебная группа', id, number: 'УЧ-413', companyName: 'Учебная компания',
    supplierName: 'Учебный поставщик', amount: 3000, currency: 'RUB', date: '2026-11-15', vatMode: 'none',
    lines: ['Аренда помещения', 'Доставка'].map((title, i) => ({ title, unit: i ? 'рейс' : 'мес.',
      quantity: 1, price: i ? 500 : 2500, amount: i ? 500 : 2500 })) };
  await page.route(/\/api\/supply\/imports[/?]/, async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'POST') {
      writes.push({ path: url.pathname, body: req.postDataJSON() });
      return route.fulfill({ json: { id } });
    }
    const archived = writes.length === 2;
    const record = { ...source, canClassify: !archived, canArchiveOriginal: writes.length === 1,
      history: writes.map((w, i) => ({ date: '2026-12-16T08:00:00Z', actorName: 'Оператор', kinds: w.body.kinds,
        result: i ? 'Исторический оригинал. Получено' : 'Подтверждены виды строк: Аренда, Доставка' })),
      archivedOriginal: archived, historicalReceived: archived, result: archived ? 'Исторический оригинал' : 'На сверку',
      version: String(writes.length).repeat(64), lines: source.lines.map((l,i) => ({ ...l, kind: writes[0]?.body.kinds[i] })) };
    const sets = { all: [], review: archived ? [] : [record], duplicates: [], log: [record] };
    const items = sets[url.searchParams.get('view') || 'all'];
    const counts = Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length]));
    return route.fulfill({ json: { items, total: items.length, counts, sources: ['MAX'] } });
  });
  const capture = async name => {
    if (!process.env.C284_EVIDENCE) return;
    await mkdir(process.env.C284_EVIDENCE, {recursive:true});
    await page.screenshot({path:join(process.env.C284_EVIDENCE,'original-' + name + '-' + theme + '.png')});
  };
  await page.locator('#requests-status-tab-imports').click();
  await click('На сверку · 1');
  await click('№ УЧ-413');
  await click('Указать виды строк');
  await click('Подтвердить виды строк');
  await detail.getByText('Укажите вид каждой строки оригинала.').waitFor();
  assert.deepEqual(writes, []);
  await detail.getByLabel('Вид строки 1').selectOption('rent');
  await detail.getByLabel('Вид строки 2').selectOption('delivery');
  await capture('kinds');
  await click('Подтвердить виды строк');
  await detail.waitFor({state: 'hidden'});
  await click('№ УЧ-413');
  await click('В историю без счёта');
  await detail.getByText(/историческая пометка «Получено»/).waitFor();
  await click('Назад');
  assert.deepEqual(writes, [{ path: path + '/classify', body: {version:'0'.repeat(64), kinds:['rent','delivery']} }]);
  await click('В историю без счёта');
  await capture('confirm');
  await click('Подтвердить запись в историю');
  await panel.getByRole('button', {name:'На сверку · 0'}).waitFor();
  await click('Журнал импорта · 1');
  await click('№ УЧ-413');
  await detail.getByText(/Историческая пометка «Получено»/).waitFor();
  assert.equal(await detail.getByRole('button').count(), 0);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], {path:path+'/archive-original',body:{version:'1'.repeat(64),confirmOriginal:true}});
  assert.deepEqual(errors, []);
  await detail.getByText('Подтверждены виды строк: Аренда, Доставка').waitFor();
  assert.equal(await detail.getByText('Оператор').count(), 2);
  await capture('log');
});

test('C284 — одинаковые строки сравниваются по подтверждённому номеру оригинала', async t => {
  const { page, errors, writes } = await fixture(t, 'soft');
  const panel = page.locator('.import-view');
  const item = { title: 'Монтаж', quantity: 1, unit: 'шт', amount: 500, price: 500 };
  const doc = { number: 'УЧ-7', amount: 1000, currency: 'RUB', source: 'MAX' };
  const original = { ...doc, id: oid(73), lines: [{ ...item, kind: 'service' }, { ...item, kind: 'goods' }],
    existing: { ...doc, lines: [{ ...item, kind: 'goods', sourceLine: 2, materialName: 'Комплект' },
      { ...item, kind: 'service', sourceLine: 1 }] } };
  await page.route(/\/api\/supply\/imports\?/, route => route.fulfill({ json: {
    items: [original], total: 1, counts: {all:0, review:1, duplicates:0, log:1}, sources: ['MAX'],
  } }));
  await page.locator('#requests-status-tab-imports').click();
  await panel.getByRole('button', {name:'На сверку · 1'}).click();
  await panel.getByRole('button', {name:'№ УЧ-7'}).click();
  const rows = panel.locator('.im-compare tbody tr');
  assert.match(await rows.nth(0).locator('td').last().innerText(), /Услуга/);
  assert.match(await rows.nth(1).locator('td').last().innerText(), /Комплект/);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C284 — длинный список, нулевая проверка, правка и сохранение фактической приёмки', async t => {
  const { page, writes, errors } = await fixture(t, 'soft');
  const drawer = page.locator('.drawer'), footer = drawer.locator('.drawer-foot');
  const click = (place, name) => place.getByRole('button',{name,exact:true}).click();
  await page.locator('#requests-status-tab-imports').click();
  await click(page, 'Выбрать страницу');
  await click(page, 'Оформить поступление на склад');
  await drawer.getByLabel('Склад', { exact: true }).selectOption(oid(31));
  await footer.getByText('Укажите полученное количество').waitFor();
  const qty = drawer.getByLabel('Строка 1', {exact:true}).first();
  await qty.fill('4');
  await click(drawer, 'Заполнить все остатки');
  assert.equal(await qty.inputValue(), '4');
  assert.equal(await drawer.getByLabel('Строка 2', {exact:true}).last().inputValue(), '84');
  assert.equal(writes.length, 1);
  const review = footer.getByRole('button',{name:'Проверить список'});
  const checkVisible = async b => {
    const rect = await b.boundingBox();
    assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height);
  };
  await checkVisible(review);
  await drawer.locator('.drawer-body').evaluate(el => {el.scrollTop = el.scrollHeight;});
  await checkVisible(review);
  if (process.env.C284_EVIDENCE) await page.screenshot({path:join(process.env.C284_EVIDENCE,'action-filled.png')});
  await page.route('**/api/supply/imports/preview', async route => {
    const items = route.request().postDataJSON().items.map((x, i) => ({ ...x, number: 'УЧ-' + i, reason: 'Счёт требует сверки' }));
    await route.fulfill({ json: { token: 'c'.repeat(64), items, totals: [], consequences: 'Проверка' } });
  }, { times: 1 });
  await review.click();
  const save = footer.getByRole('button',{name:'Сохранить приёмку'});
  await footer.getByText(/Ничего не сохранено/).waitFor();
  await checkVisible(save);
  assert.ok(await save.isDisabled());
  assert.equal(await drawer.getByText('Суммы включённых счетов по компаниям').count(),0);
  if (process.env.C284_EVIDENCE) await page.screenshot({path:join(process.env.C284_EVIDENCE,'action-blocked.png')});
  await click(footer,'Назад');
  assert.equal(await qty.inputValue(), '4');
  await page.route('**/api/supply/imports/preview', async route => {
    const items = route.request().postDataJSON().items.map((x, i) => ({
      ...x, number: 'УЧ-' + i, companyName: 'Учебная компания', currency: 'RUB', amount: 169000,
      ...(i ? {reason:'Счёт требует сверки'} : {}),
    }));
    await route.fulfill({ json: { token: 'd'.repeat(64), items, totals: [items[0]], consequences: 'К приёмке только указанные количества' } });
  }, { times: 1 });
  await review.click();
  await footer.getByText('К сохранению 1 из 25').waitFor();
  await checkVisible(save);
  if (process.env.C284_EVIDENCE) await page.screenshot({path:join(process.env.C284_EVIDENCE,'action-confirm.png')});
  assert.equal(writes.filter(w => w.path.endsWith('/confirm')).length,0);
  let initial;
  await page.route('**/api/supply/imports/confirm', async route => {
    initial = route.request().postDataJSON();
    await route.fulfill({ status: 503, json: { message: 'Временная ошибка' } });
  }, { times: 1 });
  await save.click();
  await footer.getByText('Сохранение не подтверждено').waitFor();
  assert.equal(initial.token, 'd'.repeat(64));
  assert.ok(await footer.getByRole('button',{name:'Назад'}).isDisabled());
  await click(footer,'Повторить сохранение');
  await drawer.getByText('Выполнено').waitFor();
  assert.deepEqual(writes.filter(w => w.path.endsWith('/confirm')).map(w => w.body), [initial]);
  assert.equal(await save.count(), 0);
  assert.deepEqual(errors,[]);
});

for (const theme of ['soft','dark','light']) test('C284 — подтверждение истории MAX отдельно от оплаты и склада, ' + theme, async t => {
  const { page, errors, writes } = await fixture(t, theme, 'admin', 'history');
  const panel = page.locator('.import-view');
  const click = name => panel.getByRole('button', { name, exact: true }).click();
  await page.locator('#requests-status-tab-imports').click();
  await click('№ 30/11-02');
  await click('Отметить оплату и приёмку в прошлом');
  await click('Подтвердить отметку');
  await panel.getByText('Укажите, чем подтверждены оплата и приёмка.').waitFor();
  assert.equal(writes.length, 0);
  const basis = 'Сверено по учебной выписке и акту';
  await panel.getByLabel('Основание подтверждения').fill(basis);
  assert.equal(await panel.getByText('Укажите, чем подтверждены оплата и приёмка.').count(),0);
  if (process.env.C284_EVIDENCE) await page.screenshot({path:join(process.env.C284_EVIDENCE, 'max-basis-' + theme + '.png')});
  await click('Подтвердить отметку');
  await panel.getByRole('cell', {name:'Оплачено ранее',exact:true}).waitFor();
  await panel.getByRole('cell', {name:'Принято ранее',exact:true}).waitFor();
  await click('Выбрать страницу');
  await panel.getByText('Выбрано · 24').waitFor();
  await click('№ 30/11-02');
  assert.equal(await panel.getByText('Отметить оплату и приёмку в прошлом').count(),0);
  if (process.env.C284_EVIDENCE) await page.screenshot({path:join(process.env.C284_EVIDENCE, 'max-result-' + theme + '.png')});
  assert.deepEqual(writes, [{path:'/api/supply/imports/' + oid(1) + '/confirm-history', body:{version:'b'.repeat(64),confirmHistory:true,basis}}]);
  assert.deepEqual(errors, []);
});

for (const [width, theme] of [[1024, 'dark'], [1450, 'soft'], [1920, 'light']])
test('C371 — воронка и импорт синхронно выбирают поставщика по ID, поиск по ИНН и имени · ' + width, async t => {
  const { page, errors, writes } = await fixture(t, theme, 'manager', 'suppliers', width);
  const log = [];
  await page.route(/\/api\/partners\?/, async route => {
    const query = new URL(route.request().url()).searchParams;
    assert.equal(query.get('type'), 'supplier');
    const n = Number(query.get('page'));
    return route.fulfill({ json: { total: 2, items: [{ id: oid(n), name: 'ООО «СТИЛМАН»', inn: '230000000' + n }] } });
  });
  await page.route(/\/api\/supply\/imports\?/, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('badge')) return route.fallback();
    const id = params.get('supplierId');
    log.push(id);
    const items = [1,2].filter(n => !id || oid(n) === id).map(n => ({
      id: oid(n), number: 'ТЕСТ-' + n, supplierName: 'ООО «СТИЛМАН»', companyName: 'Компания', supplierId: oid(n),
      invoiceId: oid(n), date: '2026-12-25', amount: 100, currency: 'RUB', lines: [],
    }));
    return route.fulfill({ json: { items, total: items.length, counts: { all: items.length, review: 0, duplicates: 0, log: 0 } } });
  });
  const panel = page.locator('.import-view');
  const tab = page.locator('#requests-status-tab-imports');
  const left = page.locator('.ff-check').filter({ hasText: 'СТИЛМАН 1' });
  if (!await left.isVisible()) await page.getByRole('button',{name:'Фильтры'}).first().click();
  await left.click();
  await tab.click();
  const pick = panel.getByRole('combobox', { name: 'Поставщик', exact: true });
  const rows = panel.getByText(/^№ ТЕСТ-/);
  await panel.getByText('№ ТЕСТ-1', { exact: true }).waitFor();
  assert.equal(await panel.getByText('№ ТЕСТ-2').count(), 0);
  await pick.fill('ООО "СТИЛМАН"');
  const options = panel.getByRole('listbox').getByRole('option');
  await options.nth(1).waitFor();
  assert.equal(await options.count(), 2);
  await pick.press('Enter');
  assert.equal(await options.count(), 2);
  for (const option of await options.all()) {
    assert.ok(await option.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode())) {
        const digits = text.data.match(/\d{10}/);
        if (!digits) continue;
        const range = document.createRange();
        range.setStart(text, digits.index + 9);
        range.setEnd(text, digits.index + 10);
        const box = range.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }
      return false;
    }), 'Последняя цифра ИНН доступна для выбора');
  }
  if (process.env.C371_EVIDENCE) {
    await mkdir(process.env.C371_EVIDENCE,{recursive:true});
    await page.screenshot({path:join(process.env.C371_EVIDENCE,'supplier-' + width + '.png')});
  }
  await pick.fill('2300000002');
  const delay = Promise.withResolvers();
  await page.route(/imports\?.*supplierId=0+2/, async route => {
    await delay.promise;
    await route.fallback();
  }, { times: 1 });
  await panel.getByRole('option', {name:/2300000002/}).click();
  await panel.getByText('Загрузка…').waitFor();
  assert.equal(await rows.count(), 0);
  delay.resolve();
  await panel.getByText('№ ТЕСТ-2', { exact: true }).waitFor();
  assert.equal(await panel.getByText('№ ТЕСТ-1').count(), 0);
  assert.equal(log.at(-1),oid(2));
  assert.ok(page.url().includes('supplierId=' + oid(2)));
  await tab.click();
  await tab.click();
  await panel.getByText('№ ТЕСТ-2', { exact: true }).waitFor();
  assert.ok((await pick.inputValue()).includes('2300000002'));
  await page.locator('.ff-step').filter({hasText:'ООО «СТИЛМАН»'}).click();
  await panel.getByText('№ ТЕСТ-1', { exact: true }).waitFor();
  assert.equal(await rows.count(),2);
  await left.click();
  await panel.getByText(/всего 1$/).waitFor();
  await panel.locator('[name=number]').fill('123');
  await panel.getByRole('button', {name:'Сбросить',exact:true}).click();
  await panel.getByText('№ ТЕСТ-2', { exact: true }).waitFor();
  assert.ok(!page.url().includes('supplierId='));
  assert.equal(await panel.locator('[name=number]').inputValue(), '');
  assert.equal(log.at(-1),null);
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
});

test('C371 — отказ справочника и реестра, повтор сохраняет номер и поставщика', async t => {
  const { page, errors, writes } = await fixture(t, 'dark', 'manager', 'suppliers');
  const panel = page.locator('.import-view');
  await page.route(/\/api\/partners\?/, route => route.fulfill({ json: { total: 1, items: [
    { id: oid(2), name: 'ООО «СТИЛМАН»', inn: '2300000002' },
  ] } }));
  const reject = route => route.fulfill({ status: 400, json: { message: 'Учебный отказ' } });
  await page.route(/\/api\/partners\?/, reject, { times: 1 });
  await page.locator('#requests-status-tab-imports').click();
  await panel.locator('[name=number]').fill('30');
  await panel.getByRole('button', { name: 'Повторить загрузку поставщиков' }).click();
  const pick = panel.getByRole('combobox', { name: 'Поставщик', exact: true });
  await pick.click();
  await page.route(/imports\?.*number=30/, reject, { times: 1 });
  await panel.getByRole('listbox').getByRole('option', {name:/2300000002/}).click();
  await panel.getByText('Учебный отказ').waitFor();
  assert.equal(await panel.locator('[name=number]').inputValue(), '30');
  assert.ok((await pick.inputValue()).includes('2300000002'));
  const retried = page.waitForRequest(/imports\?.*number=30/);
  await panel.getByRole('button', {name:'Повторить загрузку', exact:true}).click();
  const params = new URL((await retried).url()).searchParams;
  assert.equal(params.get('number'), '30');
  assert.equal(params.get('supplierId'), oid(2));
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
});
