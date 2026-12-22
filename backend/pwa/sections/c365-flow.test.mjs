import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Доска и договоры с общим номером производства', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4000);
  const user = { id: 'test', role: 'admin', sections: ['design','work','salesorders'] };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  const orders = ['a','b'].map(id => ({ orderId: id, orderNo: id, productionNo: '10', counts: { free: +(id === 'a') } }));
  const reads = [];
  let fail = false;
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
  await page.route('**/*', async route => {
    const { pathname: path, origin } = new URL(route.request().url());
    if (origin !== 'http://localhost:4310') return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      const body = await readFile(new URL('../' + file, import.meta.url)).catch(() => null);
      return body ? route.fulfill({ contentType: mime[extname(file)], body }) : route.fulfill({ status: 404 });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/work-tasks') return route.fulfill({ json: { items: [
      { id:'old-a', code:'W-1', incomeId:'a', orderId:'a', productId:'old', status:'done' },
      { id:'old-b', code:'W-2', incomeId:'b', orderId:'a', productId:'p', status:'work' },
      { id:'old-c', code:'W-3', incomeId:'c', orderId:'b', productId:'p', status:'done' },
      { id:'new-c', code:'W-4', incomeId:'c', orderId:'c', productId:'p', status:'waiting' },
      { id:'old-d', code:'W-5', incomeId:'d', orderId:'d', productId:'old', status:'cancelled' },
    ] } });
    if (path === '/api/design-board') return route.fulfill({ json: { orders } });
    if (path.endsWith('/lines')) {
      const id = path.split('/').at(-2);
      reads.push(id);
      if (fail) { fail = false; return route.fulfill({ status: 403, json: { message: 'Нет доступа' } }); }
      await new Promise(resolve => setTimeout(resolve, 50));
      return route.fulfill({ json: { lines: [{ id, title: 'Стол ' + id, productId: 'p', matched: id === 'a' }] } });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  const url = 'http://localhost:4310/app/#design?view=board';
  await page.goto(url);
  const toggle = page.locator('.design-order-toggle');
  const line = page.locator('.design-side-line');
  await toggle.click();
  await line.waitFor();
  await toggle.click();
  await line.waitFor({ state: 'hidden' });
  const start = performance.now();
  await toggle.click();
  await line.waitFor();
  t.diagnostic('Повторное открытие, мс ' + Math.round(performance.now()-start) + ', запросы строк ' + reads.length);
  assert.deepEqual(reads, ['a']);
  assert.match(await line.innerText(), /Сопоставлено/);
  await page.goto(url + '&orderId=b');
  await page.getByText('Стол b', { exact: true }).waitFor();
  assert.match(await line.innerText(), /Не сопоставлено/);
  assert.deepEqual(reads, ['a','b']);
  if (process.env.DC_C365_SCREEN) await page.screenshot({path:process.env.DC_C365_SCREEN});
  fail = true;
  await page.goto(url + '&orderId=a');
  await page.locator('.design-side-order').getByText('Повторить').click();
  await page.getByText('Стол a', { exact: true }).waitFor();
  assert.deepEqual(reads, ['a','b','a','a']);
  await page.goto(url + '&orderId=unknown');
  await page.getByText('Заказы по этому фильтру не найдены.').waitFor();
  assert.equal(await line.count(), 0);
  const result = await page.evaluate(async () => {
    const {orderWork} = await import('/app/sections/order-work.js');
    const {work} = await import('/app/sections/work.js');
    const box = orderWork(['a','b','c','d'].map(id => ({id, orderNo:id, stage:'production', lines:[{id, title:'Стол', productId:'p', qty:5, shipped:id==='a'?2:null}]})));
    document.body.append(box);
    await new Promise(resolve => new MutationObserver(resolve).observe(box,{childList:true}));
    return [box.innerText,work.list.board.group({orderId:'b',productionNo:'10'}).open.href];
  });
  assert.match(result[0], /заказано 5, отгружено 2, осталось 3/);
  assert.equal(result[0].match(/отгружено/g).length,1);
  const rows = page.locator('.wk-order .spec-row');
  assert.match(await rows.nth(0).innerText(), /W-1 для другого изделия/);
  assert.match(await rows.nth(1).innerText(), /W-2 для другого договора/);
  assert.match(await rows.nth(2).innerText(), /W-4 · ждёт запуска/);
  assert.doesNotMatch(result[0], /W-3|W-5/);
  assert.equal(await rows.locator('input').count(), 1);
  assert.equal(await rows.nth(3).locator('input').count(), 1);
  assert.equal(await rows.nth(0).locator('a[href="#work?open=old-a"]').count(), 1);
  assert.equal(result[1], '#salesorders?of=salesorder&open=b');
});
