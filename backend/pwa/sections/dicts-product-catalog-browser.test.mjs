import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';
import { catalogGroups } from './products/catalog-groups.js';

test('Справочники продукции: основной каталог, исторические записи и выбор раздела', async t => {
  const b = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => b.close());
  const page = await b.newPage();
  page.setDefaultTimeout(5000);
  const roots = [...new Set(catalogGroups.map(x => x.type))].map((name, i) => ({ id: 's'+i, name }));
  roots.push({ id: 'old', name: 'Исторический раздел' });
  const refs = roots.map(s => ({ label: s.name, value: s.id }));
  const items = catalogGroups.map(g => ({ id: g.groupNo, name: g.group, groupNo: g.groupNo, parentId: roots.find(s => s.name === g.type).id }));
  items.push({ id: '41', groupNo: '41', name: 'Старая группа', parentId: 'old' });
  const meta = [{ key: 'productGroups', title: 'Группы изделий', count: items.length }, { key: 'productSections', title: 'Разделы изделий', count: roots.length }];
  const fields = [{ key: 'name', label: 'Название' }, { key: 'parentId', label: 'Раздел', ref: 'productSections', type: 'select' }];
  const dataset = (k) => ({ dict: { ...meta.find(x => x.key === k), columns: [{ key: 'name', label: 'Название' }], fields, refs: { productSections: refs } }, items: k === 'productGroups' ? items : roots });
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    if(path === '/app/test.html') return route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' });
    if(path.startsWith('/app/')) return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../' + path.slice(5), import.meta.url)) });
    if(path === '/api/dicts') return route.fulfill({ json: { items: [{ group: 'Склад и позиции', items: meta }] } });
    if(path === '/api/dicts/productGroups/41') return route.fulfill({ json: { ...items.at(-1), dictInfo: dataset('productGroups').dict } });
    return route.fulfill({ json: dataset(path.split('/').pop()) });
  });
  await page.goto('http://dict.test/app/test.html#dicts?d=productGroups');
  await page.evaluate(async () => {
    localStorage.setItem('dca_user',JSON.stringify({role:'admin'}));
    const { mountDicts } = await import('/app/sections/dicts.js');
    window.view = mountDicts({d:'productGroups'}); document.body.append(view.el);
    const { onChange } = await import('/app/core/router.js');
    onChange(({params}) => view.update(params));
  });
  await page.getByText('Найдено 25 из 25').waitFor();
  await page.locator('.k-nav-item').filter({ hasText: /Группы изделий\s*25/ }).waitFor();
  await page.locator('.k-nav-item').filter({ hasText: /Разделы изделий\s*3/ }).waitFor();
  const search = page.getByLabel('Поиск в справочнике');
  await search.fill('Песочн');
  await page.getByText('Найдено 1 из 25').waitFor();
  await page.getByText('Песочницы', { exact: true }).waitFor();
  await search.fill('');
  await page.getByRole('button',{name:'Вне каталога · 1'}).click();
  await page.getByText('Старая группа',{exact:true}).click();
  assert.match(page.url(), /open=41/);
  const options = await page.evaluate(async () => {
    const { dict } = await import('/app/sections/dicts.js');
    const old = await dict.get('41');
    const read = async r => (await dict.form.fields(r, 'productGroups')).find(f => f.key === 'parentId').options.map(o => o.value);
    return [await read(null), await read(old)];
  });
  assert.deepEqual(options, [roots.slice(0,3).map(s => s.id), roots.map(s => s.id)]);
  await page.locator('.k-nav-item').filter({ hasText: /Разделы изделий\s*3/ }).click();
  await page.getByText('Найдено 3 из 3').waitFor();
  await page.getByRole('button',{name:'+ Добавить'}).click();
  assert.match(page.url(), /new=1/);
});
