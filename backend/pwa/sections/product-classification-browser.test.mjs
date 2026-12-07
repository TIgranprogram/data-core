import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Обе формы изделия используют дерево каталога и сохраняют старую классификацию при правке', async (t) => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const roots = ['Оборудование для благоустройства территории', 'Оборудование для детских игровых площадок', 'Спортивное оборудование'];
  const tree = roots.map((name, i) => ({ id: 'r' + i, name, count: i + 1 }));
  tree.push({ id: 'g0', parentId: 'r0', name: 'Скамьи' }, { id: 'g1', parentId: 'r1', name: 'Песочницы' },
    { id: 'sub', parentId: 'g1', name: 'Подгруппа' });
  const posts = [];
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/app/test.html') return route.fulfill({ contentType: 'text/html', body: '<html lang="ru"><body></body></html>' });
    if (path.startsWith('/app/')) return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../' + path.slice(5), import.meta.url)) });
    if (path.endsWith('/showcase/groups')) return route.fulfill({ json: tree.filter(x => x.id !== 'g1') });
    if (path.endsWith('/dicts/productSections')) return route.fulfill({ json: { items: [...tree.filter(x => !x.parentId), { id: 'legacy', name: 'Служебный раздел' }] } });
    if (path.endsWith('/dicts/productGroups')) return route.fulfill({ json: { items: [
      { ...tree[3], groupNo: '34' }, { ...tree[4], groupNo: '56' },
      { id: 'old', name: 'Неведомая группа', parentId: 'r1', groupNo: '42' },
    ] } });
    if (path.endsWith('/showcase/form-values')) return route.fulfill({ json: { sections: [{ value: 'Тип паспорта', n: 1 }], groups: [], colors: [], sizes: [], series: [] } });
    if (route.request().method() === 'POST') posts.push({ path, data: route.request().postDataJSON() });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto('http://product.test/app/test.html');
  await page.evaluate(async () => {
    const { designRequest } = await import('/app/sections/design-requests.js');
    const { buildForm } = await import('/app/ui/kit/form.js');
    const form = designRequest.form;
    const ui = buildForm(await form.fields(), form.toInitial({ title: 'Проба' }));
    document.body.append(ui.el);
    window.saveRequest = () => form.update('req', form.toBody(ui.read().values));
  });
  const titles = page.locator('[data-step=type] button');
  assert.equal(await titles.count(), 3);
  await titles.filter({ hasText: 'Оборудование для благоустройства территории' }).click();
  await page.locator('[data-step=group] button').filter({ hasText: 'Скамьи' }).click();
  await page.getByText('Раздел: Оборудование для благоустройства территории', { exact: false }).click();
  await titles.filter({ hasText: 'Оборудование для детских игровых площадок' }).click();
  assert.equal(await page.locator('[data-step=group] button').count(), 2);
  await page.locator('[data-step=group] button').filter({ hasText: 'Песочницы' }).click();
  await page.evaluate(() => window.saveRequest());
  assert.deepEqual(posts, [{ path: '/api/product-requests/req/confirm', data: { name: 'Проба', type: 'Оборудование для детских игровых площадок', group: 'Песочницы' } }]);
  const result = await page.evaluate(async () => {
    const { productForm } = await import('/app/sections/products/form-fields.js');
    const { buildForm } = await import('/app/ui/kit/form.js');
    const form = productForm();
    const old = { type: 'Архивный раздел', group: 'Старая группа' };
    const fields = (await form.fields(old)).filter(f => ['type', 'group'].includes(f.key));
    const ui = buildForm(fields, form.toInitial(old));
    document.body.replaceChildren(ui.el);
    const before = ui.read().values;
    const input = ui.el.querySelector('input');
    input.value = 'Оборудование для детских игровых площадок'; input.dispatchEvent(new Event('input'));
    const after = ui.read().values;
    return { before, after, sections: fields[0].options.map(x => x.value), groups: fields[1].options(() => 'Оборудование для детских игровых площадок').map(x => x.value) };
  });
  assert.deepEqual(result, { before: { type: 'Архивный раздел', group: 'Старая группа' }, after: { type: 'Оборудование для детских игровых площадок', group: null }, sections: roots, groups: ['Песочницы'] });
});
