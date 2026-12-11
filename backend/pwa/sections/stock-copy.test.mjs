import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';

import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = new URL('../', import.meta.url), origin = 'http://stock-copy.test';
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

for (const entry of ['stock','catalog','search','viewer']) test('Копирование через ' + entry, async t => {
  const theme='light';
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  const person = { id: 'fixture', username: 'fixture', role: entry === 'viewer' ? 'viewer' : 'admin', sections: ['stock','suppliercatalog'], canMoney: true };
  const sourceId = '000000000000000000000121';
  const row = { id: 'm:' + sourceId, materialId: sourceId, kind: 'material', name: 'Труба 50×50×2', materialName: 'Труба 50×50×2', article: 'СКЛ-2026-338', unit: 'м', stockQty: 24, priceHint: null, supplierName: null };
  const summary = { unit: 'м', suppliers: [], prices: [] };
  const source={id:sourceId,name:'Труба 50×50×2',unit:'м',categoryName:'Профильная труба',materialGrade:'AISI 304',metal:'pipe',washed:false,assortment:'50×50×2',quantity:24,reservedQty:6,internalCode:'СКЛ-2026-338',article:'supplier-1',dims:{width:50,height:50,thickness:2,length:6000}};
  const mutations = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ person, theme }) => { localStorage.setItem('dc-theme', theme); localStorage.setItem('dca_user', JSON.stringify(person)); localStorage.setItem('dca_access', 'fixture'); localStorage.setItem('dca_refresh', 'fixture'); }, { person, theme });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      if (route.request().method() !== 'GET') mutations.push({url:url.href,body:route.request().postDataJSON()});
      const data = url.pathname === '/api/auth/me' ? person
        : url.pathname === '/api/stock/items/' + sourceId ? source
        : url.pathname === '/api/stock/items/copied' ? {...source,id:'copied',name:'Труба новая',quantity:0}
        : url.pathname === '/api/stock/items' ? route.request().method()==='POST' ? {id:'copied',...route.request().postDataJSON()} : {items:[source],total:1}
        : url.pathname === '/api/supply/lookups' ? {categories:[{name:'Профильная труба'}],units:['м']}
        : url.pathname === '/api/stock/zones' ? {items:[]}
        : url.pathname === '/api/supply/catalog/counts' ? { suppliers: [], categories: [], noSupplier: 1 }
        : url.pathname === '/api/supply/catalog/items' ? { items: [row], total: 1 }
        : url.pathname.startsWith('/api/supply/catalog/items/') ? row
        : url.pathname === '/api/materials/' + sourceId + '/summary' ? summary
        : url.pathname === '/api/materials/' + sourceId ? row
        : { items: [], counts: {}, metrics: {}, feed: [], week: [] };
      return route.fulfill({ json: data });
    }
    const file = url.pathname.slice('/app/'.length) || 'index.html';
    const type = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' }[file.split('.').pop()];
    if (!url.pathname.startsWith('/app/') || !type) return route.fulfill({ status: 404 });
    try { return route.fulfill({ contentType: type, body: await readFile(new URL(file, root)) }); } catch { return route.fulfill({ status: 404 }); }
  });
  page.setDefaultTimeout(6000);
  const catalogList = 'suppliercatalog?view=table&all=1&q=50';
  const target=entry==='catalog'?catalogList + '&open=m%3A' + sourceId:entry==='search'?'search?q=50':'stock?all=1&view=table&open=' + sourceId;
  await page.goto(origin+'/app/#'+(entry === 'catalog' ? catalogList : target));
  if (entry === 'catalog') {
    await page.evaluate((hash) => { location.hash = hash; }, target);
    await page.waitForURL((url) => new URLSearchParams(url.hash.split('?')[1]).get('of') === 'stock');
  }
  if(entry==='search') await page.locator('.results li').filter({hasText:'Труба 50×50×2'}).first().click();
  const menu=page.getByRole('button',{name:'Ещё действия',exact:true});
  await menu.click();
  const copy=page.getByRole('menuitem',{name:'Копировать карточку',exact:true});
  if(entry==='viewer'){assert.equal(await copy.count(),0);return;}
  assert.equal(await copy.count(),1);
  await copy.click();
  const name=page.locator('.drawer input[name=name]');
  await name.waitFor();
  assert.equal(await name.inputValue(),'Труба 50×50×2 (копия)');
  assert.equal(await page.locator('[name=profileWidth]').inputValue(),'50');
  assert.equal(await page.locator('[name=materialGrade]').inputValue(),'AISI 304');
  assert.equal(await page.locator('[name=article]').inputValue(),'');
  assert.equal(await page.getByText('Начальный остаток',{exact:true}).count(),0);
  assert.deepEqual(mutations,[]);
  if(entry==='search'){
    await page.getByRole('button',{name:'Отмена',exact:true}).click();
    assert.deepEqual(mutations,[]);
    await page.goto(origin+'/app/#'+target);
    if(entry==='search') await page.locator('.results li').filter({hasText:source.name}).first().click();
    await menu.click();
    await copy.click();
    await name.waitFor();
    assert.equal(await name.inputValue(),source.name+' (копия)');
    assert.deepEqual(mutations,[]);
    return;
  }
  await name.fill('Труба новая');
  assert.equal(await page.locator('[name=pipeShape]').inputValue(),'Квадратная труба');
  await page.locator('[name=pipeShape]').selectOption('Прямоугольная труба');
  await page.locator('[name=profileWidth]').fill('60');
  await Promise.all([
    page.waitForRequest(r=>r.url().includes('/api/stock/items/copied')),
    page.getByRole('button',{name:'Создать',exact:true}).click(),
  ]);
  assert.equal(mutations.length,1,JSON.stringify(mutations));
  const created=mutations[0];
  assert.ok(created.url.endsWith('/stock/items?createOnly=1'),created.url);
  assert.equal(created.body.typeName,'Прямоугольная труба');
  assert.equal(created.body.assortment,'60×50×2');
  assert.equal(created.body.dims.width,60);
  assert.equal(created.body.dims.height,50);
  for (const key of ['article','quantity','reservedQty','initial','id','internalCode']) assert.ok(!(key in created.body),key);
  assert.deepEqual(errors,[]);
});