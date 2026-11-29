import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

async function run({ page, origin, rows, section, groupA, type, finish, out }) {
  const byKey = Object.fromEntries(rows.map(r => [r.key, r]));
  const list = async () => page.evaluate(async () => {
    const { api } = await import('/app/core/api.js');
    return api('/showcase', { query: { limit: 100 } });
  });
  const visibleRows = async keys => {
    const ids = keys.map(key => byKey[key].id).sort();
    await page.waitForFunction(expected => {
      const actual = [...document.querySelectorAll('.gal-box .gcard[data-id]')].map(e => e.dataset.id).sort();
      return JSON.stringify(actual) === JSON.stringify(expected);
    }, ids);
  };
  const observations = [];
  page.on('response', resp => {
    const u = new URL(resp.url());
    if (resp.request().method() === 'GET' && u.pathname === '/api/showcase' && resp.ok()) {
      observations.push(Object.fromEntries(u.searchParams));
    }
  });
  await page.goto(origin+'/app/#products');
  const baseline = await list();
  const originalIds = baseline.items.map(p => p.id).sort();
  assert.deepEqual(originalIds, ['a','b','c','d','e'].map(k=>byKey[k].id).sort());
  assert.equal(baseline.total, 5);
  const pick = async (value, label) => {
    const toggle = page.getByRole('button', { name:/^Фильтры/ });
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    const select = page.locator('select[aria-label="Признак изделия"]');
    await select.locator('option').filter({ hasText: 'Вид изделия · Кардио' }).waitFor({ state:'attached' });
    if (await select.isVisible()) await select.selectOption(value);
    else {
      const input = page.getByRole('textbox', { name: 'Признак изделия' });
      await input.click();
      await input.fill(label);
      await page.getByRole('option', { name: label, exact: true }).click();
    }
    await page.waitForURL(url => (new URLSearchParams(url.hash.split('?')[1]).get('facetValueId') || '') === value);
  };
  await pick(type, 'Вид изделия · Кардио');
  await visibleRows(['a','b']);
  await page.locator('.product-path').getByText('Разделы продукции', { exact:true }).click();
  await page.locator('.product-path').getByText('Учебные тренажёры', { exact:true }).click();
  await page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('sec') === section);
  await visibleRows(['a']);
  await page.locator('.product-path').getByText('Первая группа', { exact:true }).click();
  await visibleRows(['a']);
  await page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('grp') === groupA);
  await pick(finish, 'Опора · Настенная');
  await visibleRows(['c','e']);
  await page.getByRole('button', { name: 'Без цены', exact:true }).click();
  await visibleRows(['c']);
  await page.waitForURL(url=>new URLSearchParams(url.hash.split('?')[1]).get('status')==='draft');
  await page.getByRole('button', { name:'Без цены', exact:true }).click();
  await visibleRows(['c','e']);
  await page.locator('.ff-check').filter({ hasText:'Учебная' }).click();
  await visibleRows(['c']);
  await page.getByRole('button', { name:'Без цены', exact:true }).click();
  await page.waitForURL(url=>{
    const q = new URLSearchParams(url.hash.split('?')[1]);
    return q.get('status') === 'draft' && q.get('series') === 'Учебная';
  });
  const filteredUrl = page.url();
  await page.screenshot({ path: path.join(out,'product-facet-filter.png'), animations:'disabled' });
  for (const width of [1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
      await visibleRows(['c']);
      const card = page.locator('.gal-box .gcard[data-id]').first();
      assert.ok(await card.isVisible());
      assert.ok(await page.getByRole('button', { name: /^Фильтры/ }).isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(out, 'product-facet-' + width + '-' + colorScheme + '.jpg'),
        type: 'jpeg', quality: 72, animations: 'disabled' });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('.gal-box').getByText(byKey.c.name,{ exact:true }).click();
  await page.waitForURL(url=>new URLSearchParams(url.hash.split('?')[1]).get('open')===byKey.c.id);
  const detailUrl = page.url();
  await page.reload();
  await page.locator('.drawer').getByText('C028-c '+byKey.c.name,{ exact:true }).first().waitFor();
  for (const [key,expected] of Object.entries({ facetValueId:finish, sec:section, grp:groupA, status:'draft', series:'Учебная', open:byKey.c.id })) {
    assert.equal(new URLSearchParams(new URL(detailUrl).hash.split('?')[1]).get(key),expected);
  }
  await page.goto(filteredUrl);
  await pick('', 'Все признаки');
  await visibleRows(['c']);
  assert.equal(await page.locator('select[aria-label="Признак изделия"] option:checked').innerText(),'Все признаки');
  const old = origin+'/app/#products?open='+byKey.a.id;
  await page.goto(old);
  await page.locator('.drawer').getByText('C028-a '+byKey.a.name,{exact:true}).first().waitFor();
  await page.reload();
  await page.locator('.drawer').getByText('C028-a '+byKey.a.name,{exact:true}).first().waitFor();
  assert.equal(page.url(),old);
  const restored = await list();
  assert.equal(restored.total,baseline.total);
  assert.deepEqual(restored.items.map(p=>p.id).sort(),originalIds);
  assert.ok(observations.some(q => q.facetValueId === finish && q.groupId === groupA && q.status === 'draft' && q.facets !== '1'));
  assert.ok(observations.some(q => q.facetValueId === finish && q.groupId === groupA && q.status === 'draft' && q.facets === '1'));
  await writeFile(path.join(out,'product-facet-result.json'), JSON.stringify({
    initialTotal:baseline.total, value1:2, value1SectionAndGroup:1, value2Group:2, value2GroupDraft:1,
    role:'учебный администратор', sectionAndGroupAndSeriesAndStatus:true, clearedLabel:'Все признаки',
    oldCardReopened:true, idsWithoutFilterPreserved:true, checkedServerQueries:observations.length,
  },null,2));
  console.log('C028-F2 PASS · два признака, две группы; учебные строки 5 → 2 → 1 → 2 → 1; сохранённая карточка и прежний адрес открываются повторно.');
}

await withTestApp(async (origin, db, credentials) => {
  let categoryNumber = 0;
  async function insert(coll, data) {
    if (coll === 'categories') {
      const key = 'F2-' + (++categoryNumber);
      data = { skuPrefix:key, slug:key.toLowerCase(), ...data };
    }
    return (await db.collection(coll).insertOne({ deletedAt: null, ...data })).insertedId;
  }
  const section = await insert('categories', { type: 'product', name: 'Учебные тренажёры' });
  const secondSection = await insert('categories', { type: 'product', name: 'Учебная площадка' });
  const groupA = await insert('categories', { type: 'product', parentId: section, name: 'Первая группа' });
  const groupB = await insert('categories', { type: 'product', parentId: secondSection, name: 'Вторая группа' });
  const makeValue = async (code, parent, name) => {
    const parentId = await insert('dict_values', { dict: 'productFacets', code, name: parent, category: 'TRN' });
    return insert('dict_values', { dict: 'productFacetValues', code: code + '.value', parentId, name });
  };
  const type = await makeValue('c028.kind', 'Вид изделия', 'Кардио');
  const finish = await makeValue('c028.finish', 'Опора', 'Настенная');
  const rows = [];
  for (const [key, name, categoryId, value, status] of [
    ['a','Тренажёр Альфа',groupA,type,'active'], ['b','Тренажёр Бета',groupB,String(type),'active'],
    ['c','Опора Гамма',groupA,finish,'draft'], ['d','Опора Дельта',groupB,finish,'draft'],
    ['e','Опора Эпсилон',groupA,finish,'active'], ['f','Тренажёр Архивный',groupA,type,'archived'],
  ]) {
    const id = await insert('products', { name, sku: 'C028-' + key, categoryId, series: key === 'e' ? 'Тестовая' : 'Учебная', status, facetValueIds: [value] });
    rows.push({ key, name, id: String(id) });
  }
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    await run({ page, origin, rows, section: String(section), groupA: String(groupA), type: String(type),
      finish: String(finish), out: fileURLToPath(new URL('./', import.meta.url)) });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
