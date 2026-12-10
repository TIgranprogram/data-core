import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4280';
const assets = new URL('../', import.meta.url);
const list = '/api/supply/requests';
const material = (id, name, unit, article, categoryName) => ({
  id: '00000000000000000000000' + id, materialId: '00000000000000000000000' + id,
  name, unit, article, categoryName, category: categoryName,
});
const stock = [
  { ...material(1, 'Балка 10', 'м', '00010', 'Металл'), materialGrade: 'Ст3', quantity: 7 },
  { ...material(2, 'Балка двутавровая 12', 'м', '00012', 'Металл'), typeName: 'Балка двутавровая', materialGrade: '09Г2С', quantity: 0 },
  material(3, 'Винт М6', 'шт', '00006', 'Крепёж'),
];
const profile = 'Ø21,3×3 (ВГП 15)';
function stockPipe(id, washed, quantity, lengthM) {
  const name = 'Труба круглая ' + profile + (washed ? ', мытая' : ', не мытая') + ', ' + lengthM + ' м';
  return {
    ...material(id, name, 'м', 'СКЛ-' + id, 'Круглая труба'),
    metal: 'pipe', typeName: 'Круглая труба', assortment: 'Труба ' + profile, materialGrade: 'Ст3',
    sectionProfile: { shape: 'round', label: 'Ø21,3×3', state: 'complete' },
    washed, quantity, free: quantity, dims: { diameter: 21.3, thickness: 3, length: lengthM * 1000 },
  };
}
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const items = (rows) => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { role = 'manager', requestCartCreate = true, theme = 'light', loseFirstResponse = false, catalog = stock, shared = new Map(), userId = 'c280-user', loseSharedSubmit = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7000);
  const requests = new Map(), posts = [], patches = [], errors = [];
  const receipts = new Map(), submits = [];
  const user = { id: userId, role, requestCartCreate, displayName: 'Проверка корзины', sections: ['requests'], canMoney: false };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path.startsWith('/api/stock/items/') && req.method() === 'PATCH') {
      const id = path.slice('/api/stock/items/'.length), body = req.postDataJSON();
      patches.push({ id, body });
      const material = catalog.find(row => row.materialId === id);
      if (!material) return route.fulfill({ status: 404 });
      material.dims = { ...material.dims, ...body.dims };
      return route.fulfill({ json: material });
    }
    if (path === '/api/stock/lookup') {
      const q = (url.searchParams.get('search') || url.searchParams.get('q') || '').toLowerCase();
      return route.fulfill({ json: items(catalog.filter(row => (row.name + ' ' + row.article).toLowerCase().includes(q))) });
    }
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (path === '/api/supply/baskets') {
      if (req.method() === 'GET') return route.fulfill({ json: items([...shared.values()]) });
      const { rows, clientUid } = req.postDataJSON();
      assert.match(clientUid, /^[\da-f-]{36}$/i);
      const basket = { id: `c301-${shared.size + 1}`, state: 'draft', revision: 1, rows };
      shared.set(basket.id, basket);
      return route.fulfill({ status: 201, json: basket });
    }
    if (path.startsWith('/api/supply/baskets/')) {
      const [id, action] = path.slice('/api/supply/baskets/'.length).split('/');
      if (action === 'submit') {
        submits.push(req.postDataJSON());
        if (receipts.has(id)) return route.fulfill({ json: receipts.get(id) });
      }
      const basket = shared.get(id);
      if (!basket) return route.fulfill({ status: 404, json: { message: 'Корзина не найдена' } });
      if (req.method() === 'GET') return route.fulfill({ json: basket });
      const body = req.postDataJSON();
      if (body.revision !== basket.revision) return route.fulfill({ status: 409, json: { message: 'Корзина была изменена' } });
      if (req.method() === 'PATCH') {
        const next = { ...basket, rows: body.rows, revision: basket.revision + 1 };
        shared.set(id, next);
        return route.fulfill({ json: next });
      }
      if (action === 'submit') {
        const rows = body.items.map(line => {
          const row = basket.rows.find(item => item.materialId === line.materialId);
          assert.equal(line.supplierId || null, row.supplierId || null);
          const result = { ...row, id: `request-${line.materialId}`, title: row.name, qty: line.qty, status: 'requested' };
          requests.set(result.id, result);
          return result;
        });
        shared.delete(id);
        receipts.set(id, items(rows));
        if (loseSharedSubmit) return route.fulfill({ status: 503, json: { message: 'Ответ потерян после подтверждения' } });
        return route.fulfill({ json: items(rows) });
      }
    }
    if (path === list + '/bulk' && req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push(body);
      const first = loseFirstResponse && posts.length === 1;
      const rows = (first ? body.items.slice(0, 1) : body.items).map(line => {
        const key = body.clientUid + ':' + line.materialId;
        if (!requests.has(key)) {
          const product = catalog.find(item => item.materialId === line.materialId);
          requests.set(key, { id: 'request-' + (requests.size + 1), status: 'requested', title: product.name, qty: line.qty, unit: product.unit,
            supplierId: product.supplierId, supplierName: product.supplierName });
        }
        return requests.get(key);
      });
      if (first) return route.fulfill({ status: 500, json: { message: 'Ответ потерян после записи первой строки' } });
      return route.fulfill({ status: 201, json: items(rows) });
    }
    if (path === list) {
      const status = url.searchParams.get('status');
      const rows = [...requests.values()].filter(row => !status || status.split(',').includes(row.status));
      return route.fulfill({ json: items(rows) });
    }
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  return { page, requests, posts, patches, errors, submits };
}

async function enter(page) {
  await page.getByRole('button', { name: 'Из каталога', exact: true }).click();
  return page.getByRole('dialog');
}

const add = (panel, item) => panel.getByRole('button', { name: 'В корзину: ' + item.name, exact: true }).click();
const quantity = (panel, item) => panel.getByLabel('Количество: ' + item.name, { exact: true });
const btn = (panel, name) => panel.getByRole('button', { name, exact: true });
async function shot(page, file) {
  const dir = process.env.C280_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, file + '.png'), animations: 'disabled' });
}

async function sheetFrom(download) {
  assert.match(download.suggestedFilename(), /\.xlsx$/);
  const bytes = await readFile(await download.path());
  for (let i = 0; bytes.readUInt32LE(i) === 0x04034b50;) {
    const size = bytes.readUInt32LE(i + 18), nameLength = bytes.readUInt16LE(i + 26);
    const start = i + 30 + nameLength + bytes.readUInt16LE(i + 28);
    if (bytes.toString('utf8', i + 30, i + 30 + nameLength) === 'xl/worksheets/sheet1.xml') {
      return bytes.toString('utf8', start, start + size);
    }
    i = start + size;
  }
  assert.fail('Лист XLSX отсутствует');
}

test('C280: иллюстрации семейств металлопроката и расположение отрезного круга', async t => {
  const products = [
    ['Арматура', 'Арматура А240', 'rebar'], ['Балки', 'Балка двутавровая', 'beam'],
    ['Квадрат', 'Квадрат стальной', 'square'], ['Круг', 'Круг стальной', 'round'],
    ['Полоса', 'Полоса стальная', 'strip'], ['Проволока', 'Проволока вязальная', 'wire'],
    ['Профили', 'Профиль строительный', 'profile'], ['Сетка', 'Сетка сварная', 'mesh'],
    ['Уголок', 'Уголок равнополочный', 'angle'], ['Швеллер', 'Швеллер гнутый', 'channel'],
    ['Шестигранник', 'Шестигранник горячекатаный', 'hex'],
  ];
  const catalog = products.map(([, type], i) => ({ ...material(i + 1, type + ' 10', 'м', 'М-' + i, 'Металл'), typeName: type }));
  const consumable = material(20, 'Круг отрезной 125 мм', 'шт', 'Д-125', 'Расходники');
  catalog.push(consumable, stockPipe(21, false, 1, 6), { ...material(22, 'Лист ГК 2', 'шт', 'Л-2', 'Листовой металл'), metal: 'sheet' });
  const { page, errors } = await fixture(t, {catalog});
  const panel = await enter(page);
  const shelf = panel.locator('.k-catalog-shelves > section').filter({ has: page.getByRole('heading', { name: 'Металлопрокат', exact: true }) });
  await shelf.waitFor();
  assert.equal(await shelf.getByRole('button').count(), products.length + 2);
  for (const [family, , image] of products) {
    const tile = shelf.getByRole('button', { name: new RegExp('^' + family + '\\s') });
    const photo = tile.locator('img');
    assert.ok((await photo.getAttribute('src')).endsWith('/metal/' + image + '.webp'), family);
    await photo.evaluate(img => img.decode());
    assert.ok(await photo.evaluate(img => img.naturalWidth >= 128 && img.naturalHeight >= 80), family);
  }
  await shelf.getByRole('button', { name: /^Круг\s/ }).click();
  assert.equal(await panel.getByRole('table').locator('tbody tr').count(), 1);
  await panel.getByText('Круг стальной 10', { exact: true }).waitFor();
  await btn(panel, 'Все категории').click();
  await panel.getByRole('button', { name: /^Расходники/ }).click();
  await btn(panel, 'Все позиции категории').click();
  await panel.getByText(consumable.name, {exact: true}).waitFor();
  assert.deepEqual(errors, []);
});

for (const role of ['manager', 'director', 'user']) test('C280: каталог, корзина, Excel и создание заявок — ' + role, async t => {
  const { page, requests, posts, errors } = await fixture(t, { role });
  const panel = await enter(page);
  assert.equal(await panel.getByRole('table').count(), 0);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  const search = panel.getByLabel('Поиск по каталогу', { exact: true });
  await search.fill('00010');
  await btn(panel, 'В корзину: ' + stock[0].name).waitFor();
  await search.fill('не найдено');
  await btn(panel, 'В корзину: ' + stock[0].name).waitFor({ state: 'hidden' });
  await search.fill('');
  assert.equal(await panel.getByRole('table').locator('tbody tr').count(), 2);
  await panel.getByLabel('Вид', { exact: true }).selectOption('Балка двутавровая');
  assert.equal(await panel.getByRole('table').locator('tbody tr').count(), 1);
  await panel.getByText(stock[1].name, { exact: true }).waitFor();
  await btn(panel, 'Сбросить фильтры').click();
  await panel.getByLabel('Сортировка').selectOption('-name');
  assert.match(await panel.getByRole('table').locator('tbody tr').first().innerText(), /Балка двутавровая/);
  await panel.getByLabel('Марка').selectOption('Ст3');
  assert.equal(await panel.getByRole('table').locator('tbody tr').count(), 1);
  await panel.getByLabel('Наличие').selectOption('out');
  await panel.getByText('Ничего не найдено', { exact: true }).waitFor();
  await btn(panel, 'Сбросить фильтры').click();
  await quantity(panel, stock[0]).fill('2');
  await add(panel, stock[0]);
  await quantity(panel, stock[0]).fill('3');
  await add(panel, stock[0]);
  await add(panel, stock[1]);
  await btn(panel, 'Все категории').click();
  await panel.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(panel, 'Все позиции категории').click();
  await add(panel, stock[2]);
  await shot(page, 'catalog-light');
  await btn(panel, 'Корзина (3)').click();
  assert.equal(await quantity(panel, stock[0]).inputValue(), '5');
  await quantity(panel, stock[0]).fill('4.5');
  await quantity(panel, stock[0]).blur();
  await btn(panel, 'Убрать: ' + stock[1].name).click();
  await btn(panel, 'К каталогу').click();
  await btn(panel, 'Корзина (2)').click();
  assert.equal(await quantity(panel, stock[0]).inputValue(), '4.5');
  assert.equal(await quantity(panel, stock[1]).count(), 0);
  await shot(page, 'basket-light');
  const download = page.waitForEvent('download');
  await btn(panel, 'Скачать Excel').click();
  const xml = await sheetFrom(await download);
  assert.ok(xml.indexOf(stock[0].name) < xml.indexOf(stock[2].name));
  assert.match(xml, /<c r="\w+2" t="inlineStr"><is><t[^>]*>00010<\/t>/);
  assert.match(xml, /<c r="\w+2"><v>4\.5<\/v><\/c>/);
  assert.doesNotMatch(xml, /Балка двутавровая 12|Цена|Сумма/);
  assert.equal(posts.length, 0);
  await btn(panel, 'Создать заявки').click();
  await panel.waitFor({ state: 'hidden' });
  assert.ok(posts[0].clientUid);
  assert.deepEqual(posts[0].items, [{ materialId: stock[0].materialId, qty: 4.5 }, { materialId: stock[2].materialId, qty: 1 }]);
  assert.deepEqual([...requests.values()].map(row => row.status), ['requested', 'requested']);
  await btn(page, 'Скрыть позиции: Поставщик не выбран').waitFor();
  await page.getByText(stock[0].name, { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
});

test('C301: поставщики видны при добавлении, в корзине и на доске', async t => {
  const catalog = stock.map((row, i) => ({ ...row, supplierId: `org-${i}`, supplierName: `Поставщик ${i + 1}` }));
  const { page, errors } = await fixture(t, { catalog });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await add(panel, catalog[0]);
  await panel.getByRole('status').filter({ hasText: 'Поставщик 1' }).waitFor();
  await add(panel, catalog[1]);
  await btn(panel, 'Корзина (2)').click();
  for (const [i, row] of catalog.slice(0, 2).entries()) {
    const table = panel.getByRole('table', { name: `Корзина: Поставщик ${i + 1}`, exact: true });
    await table.getByText(row.name, { exact: true }).waitFor();
    assert.equal(await table.getByRole('row').count(), 2);
  }
  await btn(panel, 'Создать заявки').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('status'), 'requested');
  await btn(page, 'Скрыть позиции: Поставщик 1').waitFor();
  await page.getByText(catalog[0].name, { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('C301: другой сотрудник открывает точную корзину с доски, меняет её и отправляет', async t => {
  const shared = new Map();
  const catalog = stock.map(row => ({ ...row, supplierId: '5f0000000000000000000001', supplierName: 'Альфа' }));
  const author = await fixture(t, { shared, catalog });
  const partner = await fixture(t, { role: 'user', requestCartCreate: true, shared, catalog, userId: 'c301-colleague', theme: 'dark', loseSharedSubmit: true });
  const panel = await enter(author.page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await add(panel, stock[0]);
  await add(panel, stock[1]);
  await btn(panel, 'Корзина (2)').click();
  await btn(panel, 'Сохранить на доске').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(new URLSearchParams(new URL(author.page.url()).hash.split('?')[1]).has('new'), false);
  const card = page => page.getByRole('region', { name: 'Формировать' }).locator('article').filter({ hasText: 'Корзина из каталога' });
  await card(author.page).getByText(stock[0].name, { exact: false }).waitFor();
  assert.equal(author.posts.length, 0);
  await partner.page.reload();
  await btn(card(partner.page), 'Редактировать').click();
  const editor = partner.page.locator('.drawer').last();
  await quantity(editor, stock[0]).fill('7');
  await btn(editor, 'Убрать: ' + stock[1].name).click();
  await btn(editor, 'Сохранить корзину').click();
  await editor.getByText('— 7', { exact: false }).waitFor();
  assert.deepEqual([...shared.values()][0].rows.map(row => [row.materialId, row.qty]), [[stock[0].materialId, 7]]);
  await btn(editor, 'Создать заявки').click();
  await btn(partner.page.locator('.modal'), 'Создать заявки').click();
  await editor.waitFor({ state: 'hidden' });
  await card(partner.page).waitFor({ state: 'hidden' });
  assert.equal(shared.size, 0);
  assert.equal(partner.submits.length, 2);
  assert.deepEqual(partner.submits[0], partner.submits[1]);
  assert.deepEqual([...partner.requests.values()].map(row => [row.title, row.qty, row.status]), [[stock[0].name, 7, 'requested']]);
  assert.deepEqual([...author.errors, ...partner.errors], []);
});

for (const role of ['user', 'director']) test('C280: выключенное право скрывает корзину — ' + role, async t => {
  const { page, posts } = await fixture(t, { role, requestCartCreate: false });
  await page.getByRole('heading', { name: 'Заявки', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Из каталога', exact: true }).count(), 0);
  await page.evaluate(() => { location.hash = 'requests?of=requestcart&new=1'; });
  await page.waitForFunction(() => !new URLSearchParams(location.hash.split('?')[1]).has('new'));
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(posts, []);
});

for (const theme of ['light', 'dark']) test('C280: одна подкатегория для рулеток · ' + theme, async t => {
  const tapeMeasures = ['Doppelhaken', 'Komfortabel'].map((model, index) => {
    const name = 'Рулетка ' + model;
    return { ...material(index + 1, name, 'шт', 'Р-' + (index + 1), 'Оборудование'), typeName: name };
  });
  const hammer = { ...material(3, 'Молоток NEO Tools', 'шт', 'М-1', 'Оборудование'), typeName: 'Молоток NEO Tools' };
  const { page, errors } = await fixture(t, { theme, catalog: [...tapeMeasures, hammer] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Оборудование/ }).click();
  const tile = panel.getByRole('button', { name: /^Рулетки(?:\s|$)/ });
  assert.equal(await tile.count(), 1);
  assert.match(await tile.innerText(), /Позиций: 2/);
  assert.equal(await panel.getByRole('button', { name: /^Рулетка / }).count(), 0);
  assert.equal(await panel.getByRole('button', { name: /^Молотки/ }).count(), 1);
  await shot(page, 'tape-measure-category-' + theme);
  await tile.click();
  const rows = panel.getByRole('table').locator('tbody tr');
  assert.equal(await rows.count(), 2);
  for (const tape of tapeMeasures) {
    assert.equal(await rows.getByText(tape.name, { exact: true }).count(), 1);
    assert.equal(await rows.getByText('Арт. ' + tape.article, { exact: true }).count(), 1);
  }
  await shot(page, 'tape-measure-positions-' + theme);
  for (const tape of tapeMeasures) await add(panel, tape);
  await btn(panel, 'Корзина (2)').click();
  for (const tape of tapeMeasures) assert.equal(await quantity(panel, tape).inputValue(), '1');
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C280: общие типы покупных изделий и расходников · ' + theme, async t => {
  const cases = [
    ['Покупные изделия', 'Втулки', 'Обжимная втулка для каната', 'Полиамидная втулка для соединителя'],
    ['Покупные изделия', 'Качели-гнёзда', 'Качели-гнездо диаметром 1000мм с подвесами', 'Качели-гнездо круглое без подвесов, 1200 мм'],
    ['Покупные изделия', 'Сиденья', 'Сидение "АРЕНА" (цвет синий)', 'Сиденье Forto'],
    ['Расходники', 'Батарейки', 'Батарейка GP алкалиновая LR03 AAA', 'Марганцево-цинковые пуговичные батарейки GP A76'],
    ['Метизы', 'Саморезы по металлу', 'Оцинкованный саморез по металлу SORREX DIN 7504P', 'Саморез по металлу DIN 7981'],
  ];
  const catalog = cases.flatMap(([category, , ...names], group) =>
    names.map((name, index) => material(group * 2 + index + 1, name, 'шт', 'тип-' + group + '-' + index, category)),
  );
  catalog.push(material(11, 'Винт-кольцо', 'шт', 'кольцо', 'Покупные изделия'));
  catalog.push(material(12, 'Кровельный саморез по металлу, с буром', 'шт', 'кровельный', 'Метизы'));
  const unassigned = ['0000.0000.1001', '0000.0000.1002'];
  catalog.push(...unassigned.map((name, index) => material(13 + index, name, 'шт', 'без-типа-' + index, '')));
  const { page, errors } = await fixture(t, { theme, catalog });
  await page.setViewportSize({ width: theme === 'light' ? 1920 : 1024, height: 1000 });
  const panel = await enter(page);
  for (const [category, type, ...names] of cases) {
    await panel.getByRole('button', { name: new RegExp('^' + category) }).click();
    const tile = panel.getByRole('button', { name: new RegExp('^' + type + '(?:\\s|$)') });
    assert.match(await tile.innerText(), /Позиций: 2/);
    if (type === 'Втулки') {
      const covers = panel.locator('.k-cover > .k-tile-art');
      const heights = await covers.evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
      assert.ok(heights.length > 1 && Math.max(...heights) - Math.min(...heights) < 1, 'Обложки равной высоты');
      await shot(page, 'purchase-types-' + theme);
    }
    await tile.click();
    const table = panel.getByRole('table');
    assert.equal(await table.locator('tbody tr').count(), names.length);
    for (const name of names) assert.equal(await table.getByText(name, { exact: true }).count(), 1);
    const fits = await table.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1);
    assert.ok(fits, 'Кнопки добавления видны без горизонтальной прокрутки');
    if (type === 'Втулки') await shot(page, 'bushing-positions-' + theme);
    await btn(panel, 'Все категории').click();
  }
  await panel.getByRole('button', { name: /^Без категории/ }).click();
  const table = panel.getByRole('table');
  assert.equal(await table.locator('tbody tr').count(), 2);
  for (const name of unassigned) assert.equal(await table.getByText(name, { exact: true }).count(), 1);
  assert.equal(await btn(panel, 'Подкатегории: Без категории').count(), 0);
  await panel.getByLabel('Поиск по каталогу', { exact: true }).fill(unassigned[1]);
  await table.getByText(unassigned[0], { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await table.getByText(unassigned[1], { exact: true }).count(), 1);
  assert.deepEqual(errors, []);
});

test('C280: один сортамент, остатки по мойке и закупка целыми трубами через корзину', async t => {
  const raw = stockPipe(5, false, 24, 4);
  const catalog = [stockPipe(4, true, 12, 4), raw, stockPipe(6, true, 8, 2), stockPipe(7, false, 10, 2)];
  for (const item of catalog) item.reservedQty = 0;
  catalog[0].reservedQty = 4;
  raw.reservedQty = 8;
  catalog[0].openPurchases = [{ status: 'ordered', qty: 8, unit: 'м' }, { status: 'requested', qty: 1, unit: 'м' }];
  raw.openPurchases = [{ status: 'ordered', qty: 4, unit: 'м' }, { status: 'requested', qty: 2, unit: 'м' }];
  raw.openPurchases.push({ status: 'ordered', qty: 9, unit: 'м', paid: true });
  catalog[0].lastPurchase = { date: '2026-11-23', num: 432 };
  raw.lastPurchase = { date: '2026-11-25', num: 456 };
  catalog[2].openPurchases = [{ status: 'requested', qty: 3, unit: 'м' }, { status: 'received', qty: 100, unit: 'м' },
    { status: 'ordered', qty: 0, unit: 'шт' }];
  const { page, posts, errors } = await fixture(t, { catalog });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await panel.getByRole('button', { name: /^Круглые трубы/ }).click();
  const table = panel.getByRole('table');
  const rows = table.locator('tbody tr');
  const toggle = btn(panel, profile);
  await toggle.waitFor();
  assert.equal(await rows.count(), 1);
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(),
    ['Сортамент', 'Материал', 'Штуки', 'Метры', 'Действие']);
  await rows.getByText('Сталь', { exact: true }).waitFor();
  assert.doesNotMatch(await rows.innerText(), /СКЛ-|Труба круглая|Немытые/);
  const length = panel.getByLabel('Длина хлыста: ' + profile, { exact: true });
  assert.equal(await length.isVisible(), false);
  assert.doesNotMatch(await rows.innerText(), /Уже в заявках|Ожидаем поставку|Оплачено/);
  await toggle.click();
  await rows.getByText('Уже в заявках: 6 м', { exact: true }).waitFor();
  await rows.getByText('Ожидаем поставку: 12 м', { exact: true }).waitFor();
  await rows.getByText('Оплачено, ждём поставку: 9 м', { exact: true }).waitFor();
  await toggle.click();
  const detail = table.locator('tr[data-pipe-stock]');
  const stockTotals = async (pieces, metres) => {
    const totalPieces = detail.locator('[data-stock-total=pieces]');
    const totalMetres = detail.locator('[data-stock-total=metres]');
    assert.equal(await totalPieces.evaluate(el => el.cellIndex + el.parentElement.cells[0].colSpan - 1), 2);
    assert.equal(await totalMetres.evaluate(el => el.cellIndex + el.parentElement.cells[0].colSpan - 1), 3);
    assert.equal(await totalPieces.locator('strong').innerText(), pieces + ' шт');
    assert.equal(await totalMetres.locator('strong').innerText(), metres + ' м');
  };
  const stockBalance = async (label, expected) => {
    const term = panel.getByText(label, { exact: true }).and(panel.locator('dt'));
    const actual = await term.evaluate(el => el.nextElementSibling?.textContent);
    assert.equal(actual, expected + ' м');
  };
  await rows.getByRole('button', { name: /В корзину/ }).click();
  await btn(panel, 'Корзина (1)').click();
  await panel.getByRole('button', { name: /^Убрать:/ }).click();
  await btn(panel, 'К каталогу').click();
  await toggle.click();
  const pieces = panel.getByLabel('Штуки: ' + profile, { exact: true });
  const metres = panel.getByLabel('Метры: ' + profile, { exact: true });
  await length.selectOption(catalog[3].materialId);
  await stockBalance('Мытые', 8);
  await stockBalance('Немытые', 10);
  await stockTotals(9, 18);
  await metres.fill('7');
  assert.equal(await pieces.inputValue(), '4');
  await length.selectOption(raw.materialId);
  await stockBalance('Мытые', 12);
  await stockBalance('Немытые', 24);
  await stockTotals(9, 36);
  for (const [key, pieces, metres] of [['reserved', '3 шт', '12 м'], ['ordered', '5,25 шт', '21 м']]) {
    const cells = table.locator('tr[data-pipe-commitment="' + key + '"] td');
    assert.equal(await cells.nth(1).innerText(), pieces);
    assert.equal(await cells.nth(2).innerText(), metres);
  }
  const lastPurchase = await detail.getByText(/^Последний заказ:/).innerText();
  assert.match(lastPurchase, /25\.11\.2026/);
  assert.match(lastPurchase, /456/);
  await shot(page, 'pipe-paid-stock');
  await metres.fill('4');
  assert.equal(await pieces.inputValue(), '1');
  await metres.fill('7');
  assert.equal(await pieces.inputValue(), '2');
  await metres.blur();
  assert.equal(await metres.inputValue(), '8');
  await pieces.fill('3');
  assert.equal(await metres.inputValue(), '12');
  await rows.getByRole('button', { name: /В корзину/ }).click();
  await btn(panel, 'Корзина (1)').click();
  assert.equal(await pieces.inputValue(), '3');
  await metres.fill('19');
  await metres.blur();
  assert.equal(await pieces.inputValue(), '5');
  assert.equal(await metres.inputValue(), '20');
  const download = page.waitForEvent('download');
  await btn(panel, 'Скачать Excel').click();
  const xml = await sheetFrom(await download);
  assert.ok(xml.includes(profile));
  assert.match(xml, /<v>5<\/v>/);
  assert.match(xml, /<v>20<\/v>/);
  await btn(panel, 'Создать заявки').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].items, [{ materialId: raw.materialId, qty: 20 }]);
  assert.deepEqual(errors, []);
});

test('C280: длина для заказа и раскрытие строки трубы с неизвестной складской длиной', async t => {
  const item = stockPipe(8, false, 0, null);
  delete item.dims.length;
  item.name = 'Труба круглая ' + profile;
  const { page, posts, patches, errors } = await fixture(t, { catalog: [item] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await panel.getByRole('button', { name: /^Круглые трубы/ }).click();
  const table = panel.getByRole('table');
  const toggle = btn(panel, profile);
  const row = table.locator('tbody tr').first();
  const expanded = () => toggle.getAttribute('aria-expanded');
  assert.equal(await expanded(), 'false');
  await row.getByRole('cell').nth(1).click();
  assert.equal(await expanded(), 'true');
  await row.getByText('Сталь', { exact: true }).click();
  assert.equal(await expanded(), 'false');

  const pieces = panel.getByLabel('Штуки: ' + profile, { exact: true });
  const metres = panel.getByLabel('Метры: ' + profile, { exact: true });
  const length = panel.getByLabel('Длина хлыста для заказа, м: ' + profile, { exact: true });
  assert.equal(await length.isVisible(), false);
  assert.equal(await btn(panel, 'Сохранить длину в позиции').isVisible(), false);
  await shot(page, 'unknown-length-closed');
  assert.equal(await pieces.isEnabled(), true);
  await pieces.fill('2');
  assert.equal(await metres.inputValue(), '');
  await row.getByRole('button', { name: /В корзину/ }).click();
  assert.equal(await expanded(), 'true');
  assert.ok(await length.evaluate(el => el === document.activeElement));
  assert.equal(await pieces.inputValue(), '2');
  assert.equal(await row.locator('input').count(), 2);
  if (process.env.C280_EVIDENCE) await page.getByText('Укажите длину для пересчёта между штуками и метрами').waitFor({ state: 'hidden' });
  await shot(page, 'unknown-length-open');
  await length.fill('3');
  assert.equal(await metres.inputValue(), '6');
  await metres.fill('7');
  await metres.blur();
  assert.equal(await pieces.inputValue(), '3');
  assert.equal(await metres.inputValue(), '9');
  await toggle.click();
  assert.equal(await length.isVisible(), false);
  assert.doesNotMatch(await row.innerText(), /Длина для заказа/);
  await row.getByRole('button', { name: /В корзину/ }).click();
  assert.equal(await expanded(), 'false');
  await btn(panel, 'Корзина (1)').click();
  assert.equal(await pieces.inputValue(), '3');
  assert.equal(await metres.inputValue(), '9');
  await btn(panel, 'К каталогу').click();
  await toggle.click();
  await length.fill('4');
  await pieces.fill('2');
  await row.getByRole('button', { name: /В корзину/ }).click();
  await btn(panel, 'Корзина (2)').click();
  assert.deepEqual(await pieces.evaluateAll(nodes => nodes.map(el => el.value).sort()), ['2', '3']);
  assert.deepEqual(await metres.evaluateAll(nodes => nodes.map(el => el.value).sort()), ['8', '9']);
  assert.deepEqual(patches, []);
  await btn(panel, 'Создать заявки').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(patches, []);
  assert.equal(posts[0].items.length, 1);
  assert.equal(posts[0].items[0].qty, 17);
  assert.match(posts[0].items[0].note, /3 шт × 3 м/);
  assert.match(posts[0].items[0].note, /2 шт × 4 м/);
  await enter(page);
  const openPipes = async () => {
    await panel.getByRole('button', { name: /^Трубы/ }).click();
    await panel.getByRole('button', { name: /^Круглые трубы/ }).click();
  };
  await openPipes();
  await toggle.click();
  await length.waitFor();
  await length.fill('3');
  await btn(panel, 'Сохранить длину в позиции').click();
  await length.waitFor({ state: 'hidden' });
  assert.deepEqual(patches, [{ id: item.id, body: { dims: { length: 3000 } } }]);
  await page.reload();
  await openPipes();
  assert.equal(await length.isVisible(), false);
  await pieces.fill('3');
  assert.equal(await metres.inputValue(), '9');
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C280: ровные строки и фильтр материала прямоугольных труб · ' + theme, async t => {
  const catalog = ['Сталь', 'Нержавейка'].map((name, index) => ({
    ...material(index + 1, 'Труба прямоугольная ' + name, 'м', 'СКЛ-' + index, 'Трубы'),
    metal: 'pipe', typeName: 'Прямоугольные трубы', assortment: index ? '80×40×2' : '60×30×1,5',
    dims: { width: index ? 80 : 60, height: index ? 40 : 30, thickness: index ? 2 : 1.5, length: index ? null : 6000 },
    openPurchases: index ? [] : [{ status: 'requested', qty: 1, unit: 'м' }],
  }));
  const { page, errors } = await fixture(t, { catalog, theme });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await panel.getByRole('button', { name: /^Прямоугольные трубы/ }).click();
  const filter = panel.getByRole('combobox', { name: 'Материал', exact: true });
  const rows = panel.getByRole('table').locator('tbody tr');
  assert.equal(await rows.count(), 2);
  const geometry = await rows.evaluateAll(nodes => nodes.map(row => [row.offsetHeight, ...Array.from(row.cells, cell => cell.offsetLeft)]));
  assert.deepEqual(geometry[0], geometry[1]);
  assert.doesNotMatch(await panel.getByRole('table').innerText(), /Уже в заявках|Указать длину/);
  await filter.selectOption('Нержавейка');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /80×40×2/);
  await filter.selectOption('Сталь');
  assert.match(await rows.innerText(), /60×30×1,5/);
  await btn(panel, 'Сбросить фильтры').click();
  await shot(page, 'pipe-table-' + theme);
  await rows.first().getByRole('cell').nth(1).click();
  await panel.getByText('Уже в заявках: 1 м', { exact: true }).waitFor();
  await shot(page, 'pipe-detail-' + theme);
  assert.deepEqual(errors, []);
});

test('C280: частичная запись после сбоя, блокировка изменений и повтор исходного пакета', async t => {
  const { page, requests, posts, errors } = await fixture(t, { theme: 'dark', loseFirstResponse: true });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await add(panel, stock[0]);
  await btn(panel, 'Все категории').click();
  await panel.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(panel, 'Все позиции категории').click();
  await add(panel, stock[2]);
  await btn(panel, 'Корзина (2)').click();
  await shot(page, 'review-before-send');
  const go = btn(panel, 'Создать заявки');
  await go.dblclick().catch(error => { if (!posts.length) throw error; });
  const retry = btn(panel, 'Повторить отправку');
  await retry.waitFor();
  assert.equal(posts.length, 1);
  assert.equal(requests.size, 1);
  assert.ok((await quantity(panel, stock[0]).count()) === 0 || await quantity(panel, stock[0]).isDisabled());
  await shot(page, 'retry-dark');
  // Сохранённый формат предыдущего выпуска: общий ключ хранит и строки, и незавершённый запрос.
  await page.evaluate(() => {
    const packetKey = Object.keys(localStorage).find(key => key.startsWith('dc-requestcart:') && key.includes(':send:'));
    localStorage.setItem(packetKey.split(':send:')[0], localStorage.getItem(packetKey));
    localStorage.removeItem(packetKey);
  });
  await page.reload();
  await retry.waitFor();
  assert.ok(await quantity(panel, stock[0]).isDisabled());
  assert.equal(await panel.getByRole('columnheader', { name: 'Действие' }).count(), 0);
  await btn(panel, 'К каталогу').click();
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await quantity(panel, stock[0]).fill('200');
  await quantity(panel, stock[0]).press('Enter');
  await btn(panel, 'Корзина (1)').click();
  assert.equal(await quantity(panel, stock[0]).inputValue(), '200');
  await btn(panel, 'Проверить отправку (2)').click();
  assert.equal(posts.length, 1);
  await retry.click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(requests.size, 2);
  await enter(page);
  assert.equal(await quantity(panel, stock[0]).inputValue(), '200');
  await btn(panel, 'Создать заявки').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(posts[2].items[0].qty, 200);
  assert.notEqual(posts[2].clientUid, posts[0].clientUid);
  assert.deepEqual(errors, []);
});


test('C280: корзина труб и крепежа до отправки и после потери ответа', async t => {
  const pipe = stockPipe(4, false, 12, 6);
  const { page, posts } = await fixture(t, { catalog: [pipe, stock[2]], loseFirstResponse: true });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await btn(panel, 'Все позиции категории').click();
  await btn(panel, 'В корзину: ' + profile).click();
  await btn(panel, 'Все категории').click();
  await panel.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(panel, 'Все позиции категории').click();
  await add(panel, stock[2]);
  await btn(panel, 'Корзина (2)').click();
  const table = panel.getByRole('table', { name: 'Корзина' });
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['Наименование', 'Штуки', 'Метры', 'Действие']);
  await shot(page, 'mixed-cart-light');
  await panel.getByRole('separator', { name: 'Ширина правой панели' }).press('End');
  await shot(page, 'mixed-cart-wide-light');
  await page.evaluate(() => { window.name = 'dc-solo-requestcart'; });
  await page.reload();
  await btn(panel, 'Создать заявки').waitFor();
  await shot(page, 'mixed-cart-window-light');
  await btn(panel, 'Создать заявки').click();
  await btn(panel, 'Повторить отправку').waitFor();
  await page.reload();
  await btn(panel, 'Повторить отправку').waitFor();
  await shot(page, 'mixed-cart-window-pending-light');
  await page.evaluate(() => { window.name = ''; });
  await page.reload();
  await btn(panel, 'Повторить отправку').waitFor();
  await shot(page, 'mixed-cart-wide-pending-light');
  await panel.getByRole('separator', { name: 'Ширина правой панели' }).press('Enter');
  await shot(page, 'mixed-cart-pending-light');
  assert.ok(await table.getByLabel('Метры: ' + profile).isDisabled());
  assert.equal(await table.getByRole('columnheader', { name: 'Действие' }).count(), 0);
  await btn(panel, 'Отмена').click();
  await panel.waitFor({ state: 'hidden' });
  await enter(page);
  await btn(panel, 'К каталогу').click();
  await panel.getByRole('heading', { name: 'Категории номенклатуры' }).waitFor();
  assert.equal(posts.length, 1);
});

test('Поздний отказ импорта корзины сохраняет открытую вкладку счетов', async t => {
  const { page } = await fixture(t);
  let requested;
  const intercepted = new Promise(resolve => { requested = resolve; });
  await page.route('**/sections/request-cart.js', route => requested(route));
  await page.getByRole('button', { name: 'Из каталога', exact: true }).click();
  const pending = await intercepted;
  await page.evaluate(() => { location.hash = 'requests?tab=invoices'; });
  const invoices = page.getByText('Счетов пока нет', { exact: true });
  await invoices.waitFor();
  const original = await invoices.elementHandle();
  await pending.fulfill({ contentType: 'text/javascript', body: "throw new Error('Тест позднего отказа');" });
  await page.evaluate(async () => {
    await import('./sections/request-cart.js').catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  assert.equal(await original.evaluate(el => el.isConnected), true);
  assert.equal(await page.getByText('Раздел не открылся', { exact: true }).count(), 0);
});

for (const legacy of [false, true]) {
  test(`C280: убрать только выбранную ожидающую отправку (${legacy ? 'старый' : 'текущий'} формат)`, async t => {
    const theme = legacy ? 'dark' : 'light';
    const { page, requests, posts, submits, errors } = await fixture(t, { theme });
    const key = 'dc-requestcart:c280-user';
    const active = { rows: [{ ...stock[2], qty: 13 }], pending: null };
    const target = { rows: stock.map(row => ({ ...row, qty: 2 })), pending: { clientUid: 'remove-me', items: [{}, {}, {}] } };
    const other = { rows: [{ ...stock[2], qty: 2 }], pending: { clientUid: 'keep-me', items: [{}] } };
    await page.evaluate(({ entries }) => {
      for (const [k, item] of entries) localStorage.setItem(k, JSON.stringify(item));
    }, { entries: [[key, legacy ? target : active], [key + ':send:keep-me', other], ...(!legacy ? [[key + ':send:remove-me', target]] : [])] });
    const panel = await enter(page);
    if (!legacy) await panel.getByRole('button', { name: /^Проверить отправку(?: №\d+)? \(3\)$/ }).click();
    await btn(panel, 'Убрать из списка').waitFor();
    await shot(page, 'discard-selected-' + theme);
    await btn(panel, 'Убрать из списка').click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Убрать отправку из списка?' });
    await shot(page, 'discard-confirm-' + theme);
    await confirm.getByRole('button', { name: 'Отмена', exact: true }).click();
    assert.equal(await btn(panel, 'Повторить отправку').count(), 1);
    await btn(panel, 'Убрать из списка').click();
    await confirm.getByRole('button', { name: 'Убрать отправку', exact: true }).click();
    await btn(panel, 'Проверить отправку (1)').waitFor();
    assert.equal(await panel.getByRole('button', { name: /^Проверить отправку(?: №\d+)? \(3\)$/ }).count(), 0);
    assert.equal(await btn(panel, 'Повторить отправку').count(), 0);
    await shot(page, 'discard-after-' + theme);
    await page.reload();
    const reopened = page.getByRole('dialog');
    if (legacy) {
      await btn(reopened, 'Повторить отправку').waitFor();
      await btn(reopened, 'К каталогу').click();
    }
    await btn(reopened, 'Проверить отправку (1)').waitFor();
    const current = await page.evaluate(key => [key, key + ':send:remove-me', key + ':send:keep-me']
      .map(k => JSON.parse(localStorage.getItem(k))), key);
    assert.deepEqual(current, [legacy ? null : active, null, other]);
    assert.deepEqual(posts, []);
    assert.deepEqual(submits, []);
    assert.equal(requests.size, 0);
    assert.deepEqual(errors, []);
  });
}
