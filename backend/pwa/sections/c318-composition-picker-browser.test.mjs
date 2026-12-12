import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const root = process.env.C318_DEPS_ROOT || fileURLToPath(new URL('../../../', import.meta.url));
const { chromium } = await import(pathToFileURL(resolve(root, 'tools/design-checks/node_modules/playwright-core/index.mjs')));
const { findBrowser } = await import(pathToFileURL(resolve(root, 'tools/browser-path.mjs')));

const origin = 'http://c318-composition.test';
const sku = '5106';
const img = '/uploads/test-swing.svg';
const fixtureImage = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 270"><rect width="400" height="270" fill="white"/><path d="M50 239L91 66 138 239M271 238l37-186 48 186" fill="none" stroke="#244a82" stroke-width="12" stroke-linecap="round"/><path d="M90 69l219-17" stroke="#b94632" stroke-width="12" stroke-linecap="round"/><path d="M157 66l18 119m73-126-21 126" stroke="#69787d" stroke-width="3"/><ellipse cx="201" cy="183" rx="41" ry="13" fill="#465659" stroke="#28383c" stroke-width="4"/></svg>`;
const longName = 'Качели-гнездо с усиленной рамой, большим круглым подвесом и антивандальным креплением';
const material = (id, name, article, categoryName = 'Метизы') => ({ id, materialId: id, name, article, categoryName, unit: 'шт' });
const stock = [
  ...Array.from({ length: 83 }, (_, n) => material('earlier-' + n, 'Гайка М10 DIN 934, вариант ' + n, 'A' + n)),
  material('wanted-A', 'Гайка М10 DIN 934, нужный вариант', '00001'),
  material('wanted-B', 'Гайка М10 DIN 934, нужный вариант', '00002'),
  material('alternate', 'Гайка М8 DIN 934', 'M8'),
  material('larger', 'Гайка М100 DIN 934', 'M100'),
  material('bolt', 'Болт М10×30 DIN 933', 'B30'),
  material('other', 'Краска синяя', 'P01', 'Краски'),
];
const productRows = Array.from({ length: 101 }, (_, n) => ({ id: 'product-' + n, name: 'Модуль детский ' + n, sku: 'DEMO-' + n, type: 'Игровое оборудование', unit: 'шт' }));
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function open(t, { theme, width, narrow, noPhoto = false, reader, tab, emptyOrders, brokenDrawings } = {}) {
  const page = await browser.newPage({ viewport: { width: width || 1920, height: 1000 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  let photos = noPhoto ? [] : [{ id: 'image', url: img }];
  const user = { id: 'fixture', role: reader ? 'user' : 'manager', sections: reader ? ['products'] : ['products', 'docs', 'salesorders'], canMoney: !reader };
  const row = () => ({ id: 'sample', sku, name: longName, status: 'active', type: 'Игровое оборудование', group: 'Качели', series: 'Городская',
    dimensions: { length: 2700, width: 1450, height: 2300 }, unit: 'шт.', weightKg: 92, price: 150000, ralCode: 'RAL 5005', photos, photo: photos[0],
    composition: [],
    cost: { total: 22000, missing: 2, lines: [{ lineType: 'module', refId: 'm1', price: 22000, sum: 22000, source: 'composition' }] },
    orderLines: emptyOrders ? [] : [{ id: 'l1', orderId: 'o1', orderNo: '21-26', customer: 'Заказчик 1', qty: 2, color: 'Синий' },
      { id: 'l2', orderId: 'o1', orderNo: '21-26', customer: 'Заказчик 1', qty: 3, size: 'Усиленный' },
      { id: 'l3', orderId: 'o2', orderNo: '25-26', customer: 'Заказчик 2', qty: 1 }],
  });
  const requests = [], writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ user, theme, narrow }) => {
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_refresh', 'fixture');
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dc-theme', theme || 'light');
    if (narrow) document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.setProperty('--detail-w', '420px');
      document.documentElement.style.setProperty('--detail-over', '420px');
    });
  }, { user, theme, narrow });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (p === img) return route.fulfill({ contentType: 'image/svg+xml', body: fixtureImage });
    if (p.startsWith('/api/')) {
      requests.push(`${req.method()} ${p}`);
      if (brokenDrawings && p === '/api/products/sample/photos') return route.fulfill({ status: 503, json: { message: 'Источник временно недоступен' } });
      if (p === '/api/auth/me') return route.fulfill({ json: user });
      if (p === '/api/photos/upload' && req.method() === 'POST') return route.fulfill({ json: { id: 'new-image', storageUrl: img } });
      if (p === '/api/showcase/sample' && req.method() === 'PATCH') {
        const body = req.postDataJSON();
        writes.push(body);
        photos = body.photoIds.map(id => ({ id, url: img }));
        return route.fulfill({ json: row() });
      }
      if (p === '/api/showcase/sample') return route.fulfill({ json: row() });
      if (p.endsWith('/passport-template')) return route.fulfill({ json: { readiness: { ready: true }, passportCategory: 'BLG' } });
      if (p === '/api/showcase') return route.fulfill({ json: { items: [row(), ...productRows], total: productRows.length + 1, counts: {} } });
      if (p === '/api/stock/lookup') return route.fulfill({ json: { items: stock } });
      if (p === '/api/showcase/sample/composition' && req.method() === 'PUT') {
        writes.push(req.postDataJSON());
        return route.fulfill({ json: { id: 'sample' } });
      }
      if (p.endsWith('/fill-queue')) return route.fulfill({ json: { done: 5, total: 6, items: [{ key: 'composition', label: 'Состав', kind: 'product', required: true, target: 'techsheet' }] } });
      if (p === '/api/dicts/attachmentTypes') return route.fulfill({ json: { items: [{ id: 'drawing', name: 'Чертежи' }, { id: 'spec', name: 'Спецификации' }, { id: '3d', name: '3D-модели' }] } });
      if (p === '/api/products/sample/attachments') return route.fulfill({ json: { items: [{ id: 'f1', typeId: 'drawing', originalName: 'Рама.pdf', size: 1024 }] } });
      if (req.method() !== 'GET') return route.fulfill({ status: 501, json: { message: 'Запись вне сценария' } });
      return route.fulfill({ json: { items: [], total: 0, counts: {} } });
    }
    if (p === '/app/version.json') return route.fulfill({ json: { v: 'fixture' } });
    const file = p.slice('/app/'.length) || 'index.html';
    const contentType = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', woff2: 'font/woff2' }[file.split('.').at(-1)];
    if (!p.startsWith('/app/') || !contentType || file.includes('..')) return route.fulfill({ status: 404 });
    try { return await route.fulfill({ contentType, body: await readFile(new URL('../' + file, import.meta.url)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(`${origin}/app/#products?all=1&open=sample${tab ? '&tab=' + tab : ''}`);
  const panel = page.locator('.drawer').last(), content = panel.getByRole('tabpanel');
  await panel.getByRole('heading', { name: new RegExp(sku) }).waitFor();
  await content.waitFor();
  return { page, panel, content, requests, writes, errors };
}

const shots = process.env.C318_COMPOSITION_EVIDENCE;
async function snapshot(panel, file) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await panel.screenshot({ path: join(shots, file), animations: 'disabled' });
}

for (const [theme, width] of [['light', 1440], ['dark', 1024]]) {
  test('C318 · состав · независимые страницы, общий отбор, точные ID · ' + theme, async t => {
    const { page, panel, requests, writes, errors } = await open(t, { theme, width, tab: 'comp' });
    assert.equal(requests.filter(path => path.endsWith('/stock/lookup')).length, 0);
    await panel.getByRole('button', { name: 'Изменить состав', exact: true }).click();
    const materials = page.getByRole('navigation', { name: 'Детали и материалы со склада' });
    const products = page.getByRole('navigation', { name: 'Изделия', exact: true });
    const search = page.getByRole('textbox', { name: 'Найти, что добавить' });
    await search.focus();
    await materials.getByRole('button').first().waitFor();
    assert.equal(await materials.getByRole('button').count(), 40);
    assert.equal(await products.getByRole('button').count(), 40);
    await page.getByRole('combobox', { name: 'Категория материалов' }).selectOption('Метизы');
    await page.getByRole('button', { name: /^Гайки,/ }).click();
    await page.locator('[data-fk="v:thread:M10"]').click();
    await materials.getByRole('button', { name: /вариант 0\b/ }).waitFor();
    assert.equal(await materials.getByText(/М100/).count(), 0);
    assert.equal(await page.getByRole('button', { name: /арт\. 00001/ }).count(), 0);
    const more = page.getByRole('button', { name: 'Дальше', exact: true }).and(page.locator('[title="Следующая страница: Детали и материалы со склада"]'));
    await more.focus();
    await more.press('Enter');
    await more.press('Enter');
    await materials.getByRole('button', { name: /арт\. 00001/ }).waitFor();
    assert.equal(await materials.getByRole('button').count(), 5);
    assert.equal(await products.isVisible(), false);
    await snapshot(page.locator('.drawer').last(), 'composition-' + theme + '.png');
    const chosen = materials.getByRole('button', { name: /арт\. 00001/ });
    await chosen.focus();
    await chosen.press('Space');
    await chosen.press('ArrowDown');
    const second = materials.getByRole('button', { name: /арт\. 00002/ });
    assert.equal(await second.evaluate(el => document.activeElement === el), true, await page.evaluate(() => document.activeElement.outerHTML.slice(0, 900)));
    assert.deepEqual(await second.evaluate(el => {
      const style = getComputedStyle(el);
      return [el.matches(':focus-visible'), style.outlineStyle, style.outlineWidth];
    }), [true, 'solid', '2px']);
    await second.press('Enter');
    const quantity = page.getByRole('textbox', { name: 'Количество: Гайка М10 DIN 934, нужный вариант', exact: true }).first();
    await quantity.fill('3,5');
    await page.getByRole('button', { name: /^Болты и анкеры,/ }).click();
    await materials.getByRole('button', { name: /Болт М10/ }).waitFor();
    assert.equal(await materials.getByRole('button', { name: /Гайка/ }).count(), 0);
    assert.equal(await quantity.inputValue(), '3,5');
    await page.getByRole('tab', { name: 'Изделия', exact: true }).click();
    assert.equal(await products.isVisible(), true);
    assert.equal(await materials.isVisible(), false);
    const productMore = page.getByRole('button', { name: 'Дальше', exact: true }).and(page.locator('[title="Следующая страница: Изделия"]'));
    await productMore.press('Enter');
    await productMore.press('Enter');
    assert.equal(await products.getByRole('button').count(), 21);
    assert.equal(await products.getByRole('button', { name: /DEMO-100/ }).count(), 1);
    await page.getByRole('tab', { name: 'Все', exact: true }).click();
    assert.equal(await products.isVisible(), false);
    assert.equal(await materials.getByRole('button', { name: /Болт М10/ }).count(), 1);
    await page.getByRole('button', { name: 'Сбросить фильтры', exact: true }).click();
    assert.equal(await products.isVisible(), true);
    await search.fill('DEMO-100');
    const lastProduct = products.getByRole('button', { name: /DEMO-100/ });
    await lastProduct.waitFor();
    assert.equal(await materials.getByRole('button').count(), 0);
    await lastProduct.press('Enter');
    await page.getByRole('button', { name: 'Очистить поиск', exact: true }).click();
    assert.equal(await quantity.inputValue(), '3,5');
    assert.equal(requests.filter(path => path.endsWith('/stock/lookup')).length, 1);
    await page.getByRole('button', { name: 'Сохранить состав', exact: true }).click();
    assert.deepEqual(writes.at(-1).lines.filter(line => ['wanted-A', 'wanted-B'].includes(line.materialId))
      .map(line => [line.materialId, line.quantity]), [['wanted-A', 3.5], ['wanted-B', 1]]);
    assert.equal(writes.at(-1).lines.find(line => line.productId === 'product-100').quantity, 1);
    assert.deepEqual(errors, []);
  });
}
