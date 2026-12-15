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

async function fixture(t, theme) {
  const width = 1450, height = 900, role = 'manager', id = 905;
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
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    const data = Array.from({ length: 26 }, (_,i) => ({
      id: oid(i + 1), invoiceId: oid(i + 1), version: 'b'.repeat(64), number: i ? 'УЧ-' + i : '30/11-02',
      date: '2026-11-30', supplierName: 'Учебный поставщик', companyName: 'Учебная компания', source: 'MAX',
      group: 'Учебная группа', amount: 169000, currency: 'RUB', paidAmount: 0, balance: 169000,
      receivedQty: 0, remainingQty: 260, result: 'Подтверждён', lines: [92,84,84].map((quantity,n) => ({
        id: oid(100+n), title: 'Строка ' + (n+1), materialName: 'Товар ' + (n+1), unit: 'шт', quantity,
        price: 650, amount: 650 * quantity, vat: '22%',
      })),
    }));
    if (path === '/api/stock/warehouses') return route.fulfill({ json:{defaultId:oid(31),items:[{id:oid(31),name:'Основной'},{id:oid(32),name:'Соседний'}]} });
    if (path === '/api/supply/imports') {
      const q = url.searchParams, view = q.get('view') || 'all';
      const list = view === 'all' ? data : [{ ...data[0], reason: 'Проверить НДС', existing: data[0], existingInvoiceId: oid(801) }];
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
  return { page, errors, writes };
}
for (const theme of ['soft','dark','light']) test('C284 — реестр, выбор и подтверждение, ' + theme, async t => {
  const { page, errors, writes } = await fixture(t,theme);
  const tab = page.locator('#requests-status-tab-imports');
  const panel = page.locator('.import-view');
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
  await click('Подтвердить');
  await panel.getByText('Выполнено').waitFor();
  await page.locator('.drawer .k-close').click();
  await panel.getByRole('checkbox').first().check();
  await click('Оформить поступление на склад');
  const warehouse = panel.getByLabel('Склад', {exact:true});
  await warehouse.selectOption(oid(31));
  assert.equal(await warehouse.locator('option').count(),2);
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
