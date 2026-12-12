import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const assets = new URL('../', import.meta.url);
const photo = name => ({ url: '/uploads/' + name + '.png' });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgoAAAAAUAAR6Fo5gAAAAASUVORK5CYII=', 'base64');
const pairs = [
  ['М8', '000000000000000000000008', [[1151, 'КЧ28ЧС'], [1148, 'КЧ28СС']]],
  ['М10', '000000000000000000000010', [[1150, 'КЧ38ЧК'], [1149, 'КЧ38СК']]],
];

test('C309: поиск и правка вариантов товаров и труб в связанных заявках по артикулу', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(4000);
  const items = pairs.map(([size, id]) => ({
    id, materialId: id, name: 'Колпачок под болт ' + size, article: size === 'М8' ? 'КЧ28СС' : 'КАНОН-М10',
    photo: photo('material'), color: 'Серый', unit: 'шт', categoryName: 'Метизы', category: 'Метизы',
    openPurchases: [{status: 'requested', qty: 1000, unit: 'шт'}, {status: 'requested', qty: 1000, unit: 'шт'}],
  }));
  const koosh = { id: '000000000000000000000016', name: 'Пластиковый коуш (16 мм)', article: 'С13-16СС', categoryName: 'Канаты', unit: 'шт' };
  const tube = { id: '000000000000000000000060', name: 'Труба 60×60×2', article: 'ТРУБА-6',
    categoryName: 'Металлопрокат', unit: 'м', metal: 'pipe', materialGrade: 'Ст3',
    dims: { width: 60, height: 60, thickness: 2, length: 6000 } };
  const tubeWithoutArticle = { ...tube, id: '000000000000000000000044', name: 'Труба 44×44×2', article: '',
    dims: { ...tube.dims, width: 44, height: 44 } };
  items.push(koosh, tube, tubeWithoutArticle, { ...tube, id: '000000000000000000000120', article: 'ТРУБА-12',
    dims: { ...tube.dims, length: 12000 } });
  const linkedRequests = pairs.flatMap(([size, materialId, rows]) => rows.map(([num, article]) => ({
    id: 'request-' + num, num, article: num === 1148 ? '' : article, materialId, title: 'Колпачок под болт ' + size,
    qty: 1000, unit: 'шт', status: 'requested', ...(num === 1151 ? { photo: photo('request'), color: 'Чёрный' } : {}),
  })));
  linkedRequests.push({ id: 'request-1154', num: 1154, materialId: koosh.id, title: 'Пластиковый открытый коуш для каната диаметром 16 мм.', qty: 100, status: 'requested', unit: 'шт' });
  linkedRequests.push(...[[1160, 'ПАРТИЯ-01', 12], [1161, 'ТРУБА-6', 24]].map(([num, article, qty]) => ({
    id: 'request-' + num, num, article, qty, title: tube.name, materialId: tube.id, unit: 'м', status: 'requested',
  })));
  linkedRequests.push(...[[1162, 'ПАРТИЯ-21', 8], [1163, 'ПАРТИЯ-22', 9]].map(([num, article, qty]) => ({
    id: 'request-' + num, num, article, qty, title: tubeWithoutArticle.name,
    materialId: tubeWithoutArticle.id, unit: 'м', status: 'requested',
  })));
  const writes = [];
  await page.route('**/*', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<html lang="ru"><body></body></html>' });
    if (path.startsWith('/app/') && path.endsWith('.js')) {
      return route.fulfill({ contentType: 'application/javascript', body: await readFile(new URL(path.slice(5), assets)) });
    }
    if (req.method() !== 'GET') writes.push([req.method(), path]);
    if (path === '/uploads/request.png' || path === '/uploads/material.png') return route.fulfill({ contentType: 'image/png', body: png });
    if (path === '/api/stock/lookup') return route.fulfill({ json: { items } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('http://localhost:4280/app/');
  await page.evaluate(async linkedRequests => {
    const { session } = await import('/app/core/api.js');
    session.user = { role: 'admin' };
    const { requestCart } = await import('/app/sections/request-cart.js');
    const form = await requestCart.form.build({ id: 'cart-test', revision: 1, rows: [], linkedRequests });
    document.body.append(form.el);
    const save = document.createElement('button');
    document.body.append(save);
    form.bindSave((enabled, label, action) => {
      save.textContent = label;
      save.disabled = !enabled;
      save.onclick = action || null;
    });
    window.readVerifiedCart = () => form.read();
  }, linkedRequests);
  const before = page.getByRole('row').filter({ hasText: 'Заявка №1151' });
  assert.equal(await before.getByRole('button', { name: '№1151 · Колпачок под болт М8', exact: true }).textContent(), 'Колпачок под болт М8');
  await before.locator('img[src$="/uploads/request.png"]').evaluate(image => image.decode());
  assert.equal(await before.locator('img[src$="/uploads/material.png"]').count(), 0);
  await page.getByRole('button', { name: /Добавить позицию/ }).click();
  await page.getByText('Метизы', { exact: true }).click();
  await page.getByRole('heading', { name: 'Подбор позиций → Метизы', exact: true }).waitFor();
  const search = page.getByPlaceholder('Название или артикул');
  const source = page.getByRole('link', { name: /№1154/ });
  assert.equal(await source.getAttribute('href'), '#stock?open=' + koosh.id);
  const title = linkedRequests.find(row => row.num === 1154).title;
  await search.fill(title);
  await page.getByRole('button', { name: 'Искать во всех категориях' }).click();
  assert.equal(await search.inputValue(), title);
  const found = page.getByRole('row').filter({ hasText: 'С13-16СС' });
  assert.equal(await found.getByRole('textbox').filter({ visible: true }).inputValue(), '100');
  await page.getByRole('button', { name: 'К категории' }).click();
  assert.equal(await search.inputValue(), title);
  await search.fill('КАНОН-М10');
  const canonical = page.getByRole('row').filter({ hasText: 'КАНОН-М10' });
  await canonical.getByRole('button', { name: /В корзину/ }).waitFor();
  assert.equal(await canonical.getByRole('combobox').count(), 0);
  for (const [, , rows] of pairs) {
    for (const [num, article] of rows) {
      await search.fill(article);
      const result = page.getByRole('row').filter({ hasText: article });
      await result.waitFor();
      assert.equal(await result.getByText(/Уже в заявках/).count(), 0);
      const counter = result.getByRole('textbox').filter({ visible: true });
      assert.equal(await counter.inputValue(), '1000', 'Количество для заявки №' + num);
      if (num === 1148) {
        assert.equal(await result.locator('img[src$="/uploads/material.png"]').count(), 1);
        assert.equal(await result.getByText(/Цвет: Серый/).count(), 1);
      }
      if (num === 1150 || num === 1149) {
        assert.equal(await result.locator('img').count(), 0);
        assert.equal(await result.getByText(/Цвет: Серый/).count(), 0);
      }
      if (num === 1151) {
        assert.equal(await result.locator('img[src$="/uploads/request.png"]').count(), 1);
        assert.equal(await result.locator('img[src$="/uploads/material.png"]').count(), 0);
        assert.equal(await result.getByText(/Цвет: Чёрный/).count(), 1);
        await counter.fill('997');
        await counter.press('Tab');
      }
    }
  }
  await page.route('**/uploads/request.png', route => route.fulfill({ status: 404 }));
  await search.fill('КЧ28ЧС');
  const missing = page.getByRole('row').filter({ hasText: 'КЧ28ЧС' });
  await missing.locator('img').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Все категории', exact: true }).click();
  await search.fill('60×60×2');
  await page.getByText('Трубы', { exact: true }).click();
  await page.getByRole('button', { name: 'Все позиции категории', exact: true }).click();
  const physical = page.getByRole('button', { name: '60×60×2', exact: true });
  await physical.click();
  const lengths = page.getByRole('group', { name: 'Длина хлыста: 60×60×2' });
  assert.deepEqual(await lengths.getByRole('button').evaluateAll(nodes => nodes.map(node => node.lastChild.textContent)), ['6 м', '12 м']);
  const exceptional = page.getByRole('row').filter({ hasText: 'Арт. ПАРТИЯ-01' });
  const booked = page.getByRole('row').filter({ hasText: 'Арт. ТРУБА-6' });
  assert.equal(await exceptional.getByRole('textbox').inputValue(), '12');
  assert.equal(await booked.getByRole('textbox').inputValue(), '24');
  await lengths.getByRole('button', { name: '12 м', exact: true }).click();
  assert.equal(await lengths.getByRole('button', { name: '12 м', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await booked.getByRole('textbox').inputValue(), '24');
  await search.fill('ПАРТИЯ-01');
  await booked.waitFor({ state: 'hidden' });
  await exceptional.getByRole('textbox').fill('18');
  await exceptional.getByRole('textbox').press('Tab');
  await search.fill('60×60×2');
  assert.equal(await booked.getByRole('textbox').inputValue(), '24');
  await search.fill('44×44×2');
  const firstWithoutArticle = page.getByRole('row').filter({ hasText: 'Арт. ПАРТИЯ-21' });
  const secondWithoutArticle = page.getByRole('row').filter({ hasText: 'Арт. ПАРТИЯ-22' });
  assert.equal(await firstWithoutArticle.getByRole('textbox').inputValue(), '8');
  assert.equal(await secondWithoutArticle.getByRole('textbox').inputValue(), '9');
  await search.fill('ПАРТИЯ-22');
  await firstWithoutArticle.waitFor({ state: 'hidden' });
  assert.equal(await secondWithoutArticle.getByRole('textbox').inputValue(), '9');
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  const { values } = await page.evaluate(() => window.readVerifiedCart());
  assert.deepEqual(values, { revision: 1, linkedEdits: [{
    requestId: 'request-1151', expectedQty: 1000, expectedSupplierId: null, qty: 997,
  }, { requestId: 'request-1160', expectedQty: 12, expectedSupplierId: null, qty: 18 }] });
  assert.deepEqual(writes, []);
});
