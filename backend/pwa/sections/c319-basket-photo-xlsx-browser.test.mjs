import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.C319_DEPS_ROOT || fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(resolve(root, 'backend/package.json'));
const ExcelJS = require('exceljs');
const sharp = require('sharp');
const JSZip = createRequire(require.resolve('exceljs'))('jszip');
const { chromium } = await import(pathToFileURL(resolve(root, 'tools/design-checks/node_modules/playwright-core/index.mjs')));
const { findBrowser } = await import(pathToFileURL(resolve(root, 'tools/browser-path.mjs')));

const origin = 'http://127.0.0.1:4319';
const assets = new URL('../', import.meta.url);
const mime = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
};
const columns = ['Наименование', 'Артикул', 'Единица', 'Количество', 'Марка', 'Длина хлыста, м', 'Штуки', 'Метры', 'Поставщик'];
const withPhoto = ['Наименование', 'Фото', ...columns.slice(1)];
const suppliers = [{ id: 'one', name: 'ПРОММЕТИЗ' }, { id: 'two', name: 'Север' }];
const stored = '/api/supply/baskets';
const photoPath = name => '/uploads/c319/' + name + '.png';
const photo = name => ({ url: photoPath(name), thumb: photoPath(name) });
const catalogItem = { id: 'material-1', materialId: 'material-1', name: 'Гайка М8', unit: 'шт', article: '00001', categoryName: 'Крепёж', photo: photo('catalog') };
const linked = (num, title, article, image, { qty = 2, unit = 'шт', supplier = 0 } = {}) => ({
  id: 'request-' + num, materialId: catalogItem.id, num, title, article, qty, unit, status: 'requested',
  supplierId: suppliers[supplier].id, supplierName: suppliers[supplier].name,
  ...(image ? { photo: typeof image === 'string' ? photo(image) : image } : {}),
  priceHint: 791003.23, invoiceNo: 'НЕ-ВЫГРУЖАТЬ-СЧЁТ', notes: 'НЕ-ВЫГРУЖАТЬ-ЗАМЕТКУ',
});
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const btn = (page, name) => page.getByRole('button', { name, exact: true });

let browser;
const colors = new Map([
  ['red', [244, 22, 34, 192, 48]], ['green', [21, 222, 54, 48, 192]], ['blue', [23, 45, 237, 80, 80]],
  ['catalog', [224, 225, 21, 85, 37]], ['alternate', [135, 22, 186, 92, 48]],
]);
const png = async ([r, g, b, width, height]) =>
  sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).png().toBuffer();
const defaultPhotos = new Map();
before(async () => {
  browser = await chromium.launch({
    executablePath: findBrowser(), headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  for (const [name, spec] of colors) defaultPhotos.set(name, { image: await png(spec) });
});
after(async () => { await browser?.close(); });

async function fixture(t, rows, { photos = defaultPhotos, role = 'manager', basketRows = [], loginSameUser = true } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const user = { id: 'c319-fixture', role, displayName: 'Проверка C319', sections: ['requests'], requestCartCreate: true, canMoney: false };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dc-theme', 'light');
  }, user);
  const requests = [], writes = [], outbound = [], errors = [], authCalls = [];
  await page.context().addCookies([{ name: 'c319_local_session', value: 'synthetic', url: origin }]);
  let running = 0, peak = 0;
  const basket = { id: 'basket-c31900', revision: 1, rows: basketRows, linkedRequests: rows };
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) {
      outbound.push({ path: url.pathname, type: req.resourceType() });
      return route.abort();
    }
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (path.startsWith('/uploads/c319/')) {
      const key = path.slice('/uploads/c319/'.length, -4), spec = photos.get(key) || { status: 404 };
      const tracked = req.resourceType() === 'fetch' || req.resourceType() === 'xhr';
      if (tracked) {
        requests.push({ key, cookie: (await req.allHeaders()).cookie });
        peak = Math.max(peak, ++running);
      }
      try {
        if (tracked && spec.wait) await spec.wait;
        if (tracked && spec.delay) await new Promise(resolve => setTimeout(resolve, spec.delay));
        if (spec.status) return await route.fulfill({ status: spec.status, headers: { 'cache-control': 'no-store' } });
        return await route.fulfill({ contentType: 'image/png', body: spec.image, headers: { 'cache-control': 'no-store' } });
      } catch (error) {
        if (!spec.wait && !spec.delay) throw error;
      } finally { if (tracked) running--; }
      return;
    }
    if (path === '/api/auth/login' && req.method() === 'POST') {
      authCalls.push('login');
      const signedIn = loginSameUser ? user : { ...user, id: 'c319-new-session' };
      return route.fulfill({ json: { user: signedIn, access: 'synthetic', refresh: 'synthetic' } });
    }
    if (path === '/api/auth/refresh' && req.method() === 'POST') {
      authCalls.push('refresh');
      assert.equal(req.headers().authorization, 'Bearer synthetic');
      return route.fulfill({ json: { access: 'synthetic-rotated', refresh: 'synthetic-refresh-next' } });
    }
    if (path === '/api/test/c319-refresh-probe') {
      if (req.headers().authorization === 'Bearer synthetic-rotated') return route.fulfill({ json: { refreshed: true } });
      return route.fulfill({ status: 401, json: { message: 'Учебное истечение access' } });
    }
    if (req.method() !== 'GET') {
      writes.push({ path, method: req.method() });
      return route.fulfill({ status: 405, json: { message: 'Записи в фикстуре C319 запрещены' } });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/stock/lookup') return route.fulfill({ json: items([catalogItem]) });
    if (path === '/api/partners') return route.fulfill({ json: items(suppliers) });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers, categories: [], requestedBy: [], companies: [] } });
    if (path === stored) return route.fulfill({ json: items([basket]) });
    if (path === stored + '/' + basket.id) return route.fulfill({ json: basket });
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  await page.getByRole('button', { name: /^Открыть (?:и редактировать )?корзину$/ }).click();
  const panel = page.getByRole('dialog');
  await btn(panel, 'Скачать Excel').waitFor();
  return { page, panel, requests, writes, outbound, errors, authCalls, peak: () => peak };
}

async function download(page, click, filename) {
  const start = performance.now();
  const pending = page.waitForEvent('download', { timeout: 24000 });
  await click();
  const file = await pending;
  assert.match(file.suggestedFilename(), /\.xlsx$/i);
  const bytes = await readFile(await file.path());
  const elapsedMs = Math.round(performance.now() - start);
  if (filename && process.env.C319_EVIDENCE) {
    await mkdir(process.env.C319_EVIDENCE, { recursive: true });
    await writeFile(join(process.env.C319_EVIDENCE, filename), bytes);
  }
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  assert.equal(book.worksheets.length, 1);
  const sheet = book.worksheets[0];
  assert.equal(sheet.name, 'Заявки');
  assert.ok(sheet.views.some(view => view.state === 'frozen' && view.ySplit === 1), 'закреплена первая строка');
  const values = [];
  sheet.eachRow(row => values.push(Array.from({ length: sheet.columnCount }, (_, pos) => row.getCell(pos + 1).value)));
  const pictures = await Promise.all(sheet.getImages().map(async item => {
    const { tl, ext, hyperlinks } = item.range;
    assert.equal(hyperlinks, undefined);
    const media = book.getImage(item.imageId);
    const image = sharp(media.buffer);
    const { width, height } = await image.metadata();
    const rgb = [...await image.clone().extract({ left: Math.floor(width / 2), top: Math.floor(height / 2), width: 1, height: 1 })
      .removeAlpha().raw().toBuffer()];
    assert.ok(width <= 96 && height <= 68 && width > 0 && height > 0, 'ограничены физические размеры изображения');
    assert.ok(ext && ext.width <= 96 && ext.height <= 68, 'ограничены размеры изображения в ячейке');
    assert.equal(tl.nativeCol, 1, 'изображение в B (рядом с наименованием)');
    assert.ok(tl.nativeColOff > 0 && tl.nativeRowOff > 0, 'есть отступы от краёв');
    const rowHeight = sheet.getRow(tl.nativeRow + 1).height * 4 / 3;
    const columnWidth = sheet.getColumn(2).width * 7;
    assert.ok(tl.nativeRowOff / 9525 + ext.height <= rowHeight + 0.1,
      'миниатюра не пересекает соседнюю строку');
    assert.ok(tl.nativeColOff / 9525 + ext.width <= columnWidth + 0.1,
      'миниатюра не пересекает соседнюю колонку');
    assert.ok(Math.abs((tl.nativeRowOff / 9525 + ext.height / 2) - rowHeight / 2) <= 0.5,
      'миниатюра по центру высоты строки');
    assert.ok(Math.abs((tl.nativeColOff / 9525 + ext.width / 2) - columnWidth / 2) <= 0.5,
      'миниатюра по центру колонки');
    assert.ok(Math.abs(width / height - ext.width / ext.height) < 0.17, 'размер якоря сохраняет пропорцию');
    return { row: tl.nativeRow + 1, id: item.imageId, rgb, width, height };
  }));
  const zip = await JSZip.loadAsync(bytes);
  const xml = await Promise.all(Object.keys(zip.files).filter(part => /\.(xml|rels)$/.test(part))
    .map(part => zip.file(part).async('string')));
  const serialized = xml.join('\n');
  assert.doesNotMatch(serialized, /TargetMode="External"|<f[\s>]|НЕ-ВЫГРУЖАТЬ-|\/uploads\/c319\/|synthetic/);
  return { sheet, values, pictures, elapsedMs, bytes: bytes.length };
}

function assertPhoto(picture, name) {
  assert.ok(picture, 'есть встроенная картинка ' + name);
  const [r, g, b, sourceWidth, sourceHeight] = colors.get(name);
  for (const [i, expected] of [r, g, b].entries()) assert.ok(Math.abs(picture.rgb[i] - expected) < 20, 'цвет соответствует ' + name);
  assert.ok(Math.abs(picture.width / picture.height - sourceWidth / sourceHeight) < 0.17, 'пропорции исходника сохранены');
}

function sheetLine(workbook, name) {
  return workbook.values.findIndex(row => row[0] === name) + 1;
}

async function plainExcel(page, panel) {
  await btn(panel, 'Действия корзины').click();
  await page.getByRole('menuitem', { name: 'Excel без фото', exact: true }).click();
}

test('C319: скачанный файл различает фото двух артикулов и сохраняет несохранённые значения', async t => {
  const photos = new Map(defaultPhotos);
  photos.set('denied', { status: 403 });
  photos.set('bad', { image: Buffer.from('not a PNG') });
  for (const key of ['red', 'green', 'blue']) photos.set(key, { ...photos.get(key), delay: 120 });
  const first = { ...linked(1156, 'Гайка М8 DIN 6334', '00001', 'red', { qty: 1000 }), photos: [photo('alternate')] };
  const second = linked(1159, 'Гайка М8 DIN 934', '00002', 'green', { qty: 1000 });
  const noPhoto = linked(1160, 'Гайка М8 с другим артикулом, фото отсутствует', '00003', null);
  const denied = linked(1162, 'Шайба: фотография закрыта', '00004', 'denied', { supplier: 1 });
  const missing = linked(1163, 'Пластина: фотография удалена', '00005', 'missing', { supplier: 1 });
  const corrupt = linked(1164, 'Шайба: недопустимое изображение', '00006', 'bad', { supplier: 1 });
  const foreign = linked(1165, 'Внешняя фотография', '00007', { url: 'https://c319.invalid/never-fetch.png' }, { supplier: 1 });
  const longName = 'Профиль учебный с длинным именем, которое должно оставаться читаемым рядом с миниатюрой и в выгрузке';
  const metres = linked(1166, longName, '00008', 'blue', { unit: 'м', qty: 1.75, supplier: 1 });
  const { page, panel, requests, writes, outbound, errors } = await fixture(t, [first, second, noPhoto, denied, missing, corrupt, foreign, metres], { photos });
  const qty = panel.getByLabel('Количество: №1156 · ' + first.title, { exact: true });
  await qty.fill('1001');
  await qty.blur();
  const start = btn(panel, 'Скачать Excel');
  let downloads = 0;
  page.on('download', () => downloads++);
  const decorated = await download(page, async () => {
    await start.evaluate(button => { button.click(); button.click(); });
    await btn(panel, 'Готовим Excel…').waitFor();
    assert.equal(await btn(panel, 'Готовим Excel…').isDisabled(), true);
  }, 'sample.xlsx');
  await page.getByText('Фото пропущены: 5 из 8', { exact: true }).waitFor();
  assert.equal(downloads, 1);
  assert.deepEqual(decorated.values[0], withPhoto);
  assert.equal(decorated.values.length, 9);
  const byName = name => decorated.values[sheetLine(decorated, name) - 1];
  assert.deepEqual(byName(first.title).slice(0, 5), [first.title, null, '00001', 'шт', 1001]);
  assert.deepEqual(byName(second.title).slice(0, 5), [second.title, null, '00002', 'шт', 1000]);
  assert.deepEqual(byName(longName).slice(0, 5), [longName, null, '00008', 'м', 1.75]);
  assert.equal(byName(longName)[8], 1.75);
  assert.equal(byName(first.title)[7], 1001);
  assert.equal(decorated.sheet.getRow(sheetLine(decorated, longName)).getCell(1).alignment.wrapText, true);
  assert.ok(decorated.sheet.getRow(1).height >= 30);
  decorated.sheet.getRow(1).eachCell(cell => {
    assert.equal(cell.font.bold, true);
    assert.equal(cell.fill.pattern, 'solid');
    assert.equal(cell.alignment.wrapText, true);
  });
  for (let r = 2; r <= decorated.values.length; r++) {
    for (let c = 1; c <= withPhoto.length; c++) {
      const cell = decorated.sheet.getRow(r).getCell(c);
      assert.equal(cell.alignment.vertical, 'middle');
      assert.equal(cell.border.bottom.style, 'thin');
    }
    assert.equal(decorated.sheet.getRow(r).getCell(10).border.left.style, 'thin');
  }
  assert.ok(decorated.sheet.getColumn(10).width >= 16, 'колонка поставщика отделена от метров');
  assert.ok(sheetLine(decorated, first.title) < sheetLine(decorated, second.title));
  assert.ok(sheetLine(decorated, second.title) < sheetLine(decorated, denied.title));
  assert.deepEqual([...new Set(decorated.values.slice(1).map(row => row[9]))], ['ПРОММЕТИЗ', 'Север']);
  const byRow = new Map(decorated.pictures.map(picture => [picture.row, picture]));
  assert.equal(byRow.size, 3);
  assertPhoto(byRow.get(sheetLine(decorated, first.title)), 'red');
  assertPhoto(byRow.get(sheetLine(decorated, second.title)), 'green');
  assertPhoto(byRow.get(sheetLine(decorated, longName)), 'blue');
  const downloadedKeys = requests.map(row => row.key).sort();
  assert.deepEqual(downloadedKeys, ['bad', 'blue', 'denied', 'green', 'missing', 'red']);
  assert.ok(requests.every(row => row.cookie?.includes('c319_local_session=synthetic')),
    'загрузка same-origin использует штатный контекст браузера');
  assert.equal(outbound.some(row => row.type === 'fetch' || row.type === 'xhr'), false);

  const ordinary = await download(page, () => plainExcel(page, panel), 'sample-no-photos.xlsx');
  assert.deepEqual(ordinary.values, decorated.values.map(row => [row[0], ...row.slice(2)]));
  assert.equal(ordinary.pictures.length, 0);
  assert.deepEqual(requests.map(row => row.key).sort(), downloadedKeys);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  t.diagnostic(JSON.stringify({ case: 'mixed', photos: 3, requests: requests.length, elapsedMs: decorated.elapsedMs, bytes: decorated.bytes }));
});

test('C319: общий сбой фото по таймауту сохраняет прежнюю схему и обычный Excel доступен роли user с правом корзины', async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const photos = new Map([['slow', { image: defaultPhotos.get('blue').image, wait }]]);
  t.after(() => release());
  const row = linked(1191, 'Просроченная миниатюра', '00301', 'slow');
  const { page, panel, requests, writes } = await fixture(t, [row], { photos, role: 'user' });
  const fallback = await download(page, () => btn(panel, 'Скачать Excel').click());
  await page.getByText('Фото пропущены: 1 из 1', { exact: true }).waitFor();
  assert.deepEqual(fallback.values[0], columns);
  assert.equal(fallback.values[1][1], '00301');
  assert.equal(fallback.pictures.length, 0);
  assert.equal(requests.length, 1);
  assert.ok(fallback.elapsedMs < 8000, 'скачивание завершено по таймауту, пока фото ждёт ответа');
  release();
  const plain = await download(page, () => plainExcel(page, panel));
  assert.deepEqual(plain.values, fallback.values);
  assert.equal(requests.length, 1);
  assert.deepEqual(writes, []);
  t.diagnostic(JSON.stringify({ case: 'timeout', elapsedMs: fallback.elapsedMs, bytes: fallback.bytes }));
});

test('C319: первая своя фотография имеет приоритет, затем используется следующая своя', async t => {
  const photos = new Map(defaultPhotos);
  photos.set('blocked-first-thumb', { status: 403 });
  photos.set('blocked-second-thumb', { status: 403 });
  photos.set('gone-original', { status: 404 });
  const first = { ...linked(1194, 'Оригинал первого фото', '00001', {
    thumb: photoPath('blocked-first-thumb'), url: photoPath('red'),
  }), photos: [photo('alternate')] };
  const second = { ...linked(1195, 'Следующий собственный снимок', '00002', {
    thumb: photoPath('blocked-second-thumb'), url: photoPath('gone-original'),
  }), photos: [photo('green')] };
  const foreign = linked(1196, 'Другой артикул и чужой источник', '00003', { url: 'https://c319.invalid/never-fetch.png' });
  const { page, panel, requests, outbound, writes } = await fixture(t, [first, second, foreign], { photos });
  const book = await download(page, () => btn(panel, 'Скачать Excel').click());
  await page.getByText('Фото пропущены: 1 из 3', { exact: true }).waitFor();
  const byRow = new Map(book.pictures.map(picture => [picture.row, picture]));
  assertPhoto(byRow.get(sheetLine(book, first.title)), 'red');
  assertPhoto(byRow.get(sheetLine(book, second.title)), 'green');
  assert.equal(byRow.has(sheetLine(book, foreign.title)), false);
  const order = requests.map(row => row.key);
  assert.deepEqual(order.filter(key => ['blocked-first-thumb', 'red'].includes(key)), ['blocked-first-thumb', 'red']);
  assert.deepEqual(order.filter(key => ['blocked-second-thumb', 'gone-original', 'green'].includes(key)),
    ['blocked-second-thumb', 'gone-original', 'green']);
  assert.deepEqual(order.toSorted(), ['blocked-first-thumb', 'blocked-second-thumb', 'gone-original', 'green', 'red']);
  assert.equal(outbound.some(row => row.type === 'fetch' || row.type === 'xhr'), false);
  assert.deepEqual(writes, []);
});

test('C319: фоновой refresh того же входа сохраняет текущую выгрузку', async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const photos = new Map([['waiting', { image: defaultPhotos.get('blue').image, wait }]]);
  t.after(() => release());
  const row = linked(1197, 'Фото при обновлении токенов', '00303', 'waiting');
  const { page, panel, authCalls, writes } = await fixture(t, [row], { photos });
  const book = await download(page, async () => {
    const loading = page.waitForRequest(req => req.url().endsWith(photoPath('waiting')) && req.resourceType() === 'fetch');
    await btn(panel, 'Скачать Excel').click();
    await loading;
    const auth = await page.evaluate(async () => {
      const { api, session } = await import('/app/core/api.js');
      const res = await api('/test/c319-refresh-probe');
      return { refreshed: res.refreshed, access: session.access, refresh: session.refresh, user: session.realUser?.id };
    });
    assert.deepEqual(auth, { refreshed: true, access: 'synthetic-rotated', refresh: 'synthetic-refresh-next', user: 'c319-fixture' });
    release();
  });
  assertPhoto(book.pictures[0], 'blue');
  assert.equal(book.values[1][2], '00303');
  assert.deepEqual(authCalls, ['refresh']);
  assert.deepEqual(writes, []);
});

for (const loginSameUser of [false, true]) test('C319: повторный вход отменяет выгрузку, тот же аккаунт=' + loginSameUser, async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const photos = new Map([['waiting', { image: defaultPhotos.get('blue').image, wait }]]);
  t.after(() => release());
  const row = linked(1192, 'Медленная фотография первого пользователя', '00302', 'waiting');
  const { page, panel, writes, authCalls } = await fixture(t, [row], { photos, loginSameUser });
  let downloads = 0;
  page.on('download', () => downloads++);
  const loading = page.waitForRequest(req => req.url().endsWith(photoPath('waiting')) && req.resourceType() === 'fetch');
  await btn(panel, 'Скачать Excel').click();
  await loading;
  const signedInId = await page.evaluate(async () => {
    const { login } = await import('/app/core/api.js');
    const user = await login('c319-fixture', 'учебный');
    return user.id;
  });
  assert.equal(signedInId, loginSameUser ? 'c319-fixture' : 'c319-new-session');
  release();
  await btn(panel, 'Готовим Excel…').waitFor({ state: 'hidden' });
  assert.equal(downloads, 0);
  assert.deepEqual(authCalls, ['login']);
  assert.deepEqual(writes, []);
});

test('C319: большой набор переиспользует фото и ограничивает одновременные загрузки', async t => {
  const photos = new Map();
  const names = ['red', 'green', 'blue', 'catalog', 'alternate'];
  for (let i = 0; i < 10; i++) photos.set('batch-' + i, { image: defaultPhotos.get(names[i % names.length]).image, delay: 120 });
  const rows = Array.from({ length: 120 }, (_, i) =>
    linked(1300 + i, 'Позиция набора ' + (i + 1), 'B' + String(i + 1).padStart(3, '0'), 'batch-' + (i % 10), { qty: i + 1, supplier: i % 2 }));
  const inCart = rows.slice(60).map(({ id, title, num, ...row }) => ({
    ...row, name: title, materialId: 'independent-catalog-' + num,
  }));
  const { page, panel, requests, writes, peak, errors } = await fixture(t, rows.slice(0, 60), { photos, basketRows: inCart });
  const book = await download(page, () => btn(panel, 'Скачать Excel').click());
  assert.deepEqual(book.values[0], withPhoto);
  assert.equal(book.values.length, rows.length + 1);
  assert.equal(book.pictures.length, rows.length);
  assert.ok(new Set(book.pictures.map(item => item.id)).size <= 10);
  assert.equal(requests.length, 10);
  assert.ok(peak() > 0 && peak() <= 4, 'параллельные загрузки ограничены');
  const byRow = new Map(book.pictures.map(picture => [picture.row, picture]));
  for (const [i, row] of rows.entries()) {
    const n = sheetLine(book, row.title);
    assertPhoto(byRow.get(n), names[i % names.length]);
    assert.equal(book.values[n - 1][2], row.article);
    assert.equal(book.values[n - 1][4], row.qty);
  }
  assert.ok(book.bytes < 1024 * 1024, 'в учебном наборе 120 строк реюзят 10 файлов и укладываются в 1 МиБ');
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  t.diagnostic(JSON.stringify({ case: 'large', rows: rows.length, requests: requests.length, peak: peak(), elapsedMs: book.elapsedMs, bytes: book.bytes }));
});

async function localModulePage(t, photos, { worker = false } = {}) {
  const reads = [];
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      res.setHeader('Cache-Control', 'no-store');
      if (pathname === '/app/c319-module') {
        res.setHeader('Content-Type', 'text/html');
        return res.end('<!doctype html><meta charset="utf-8"><title>C319 QA</title><button>Экспорт</button>');
      }
      if (pathname.startsWith('/uploads/c319/')) {
        reads.push({ pathname, cacheControl: req.headers['cache-control'] });
        const image = photos.get(pathname);
        if (!image) { res.statusCode = 404; return res.end(); }
        res.setHeader('Content-Type', image.type || 'image/png');
        return res.end(image.bytes || image);
      }
      if (pathname.startsWith('/app/') && !pathname.includes('%') && !pathname.includes('..')) {
        const file = pathname.slice('/app/'.length);
        const data = await readFile(new URL(file, assets));
        res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
        return res.end(data);
      }
      res.statusCode = 404;
      return res.end();
    } catch (error) {
      res.statusCode = error.code === 'ENOENT' ? 404 : 500;
      return res.end();
    }
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const app = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({ serviceWorkers: worker ? 'allow' : 'block' });
  t.after(async () => {
    try { await page.close(); }
    finally { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); }
  });
  // Playwright routing отключает HTTP cache через CDP, меняя cache mode запроса, который видит SW.
  if (!worker) await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === app ? route.continue() : route.abort();
  });
  await page.goto(app + '/app/c319-module');
  if (worker) {
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' });
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/app/sw.js'));
  }
  return { page, reads };
}

async function moduleDownload(page, photoSources) {
  await page.evaluate(async ({ columns, photoSources }) => {
    const { exportCartWithPhotos } = await import('/app/sections/request-cart-photo-xlsx.js');
    const lines = photoSources.map((photos, index) => ({
      photos, cells: ['Позиция ' + (index + 1), '00' + (index + 1), 'шт', 1, '', '', 1, '', 'Учебный'],
    }));
    document.querySelector('button').onclick = () => exportCartWithPhotos({ columns, lines }, new AbortController().signal, () => true);
  }, { columns, photoSources });
  return download(page, () => btn(page, 'Экспорт').click());
}

test('C319: слишком большие размеры отсекаются до createImageBitmap, encoded separators не запрашиваются', async t => {
  const photos = new Map([[photoPath('valid'), defaultPhotos.get('blue').image]]);
  const withDimensions = (width, height) => {
    // Маркер заголовка для валидатора. Браузерный декодер ниже получает только маленький контрольный объект.
    const header = Buffer.from(defaultPhotos.get('red').image.subarray(0, 33));
    header.writeUInt32BE(width, 16);
    header.writeUInt32BE(height, 20);
    return header;
  };
  photos.set(photoPath('oversize-side'), withDimensions(8193, 10));
  photos.set(photoPath('oversize-area'), withDimensions(5000, 5000));
  const encoded = ['/uploads/c319/dir%2Fvalid.png', '/uploads/c319/dir%5Cvalid.png', '/uploads/c319/dir%252fvalid.png'];
  for (const path of encoded) photos.set(path, defaultPhotos.get('red').image);
  const { page, reads } = await localModulePage(t, photos);
  await page.evaluate(() => {
    const native = window.createImageBitmap.bind(window);
    window.qaBitmapSizes = [];
    window.createImageBitmap = async (blob, ...args) => {
      window.qaBitmapSizes.push(blob.size);
      if (blob.size === 33) throw new Error('Валидатор не должен передавать большой заголовок декодеру');
      return native(blob, ...args);
    };
  });
  const book = await moduleDownload(page, [
    [photo('oversize-side')], [photo('oversize-area')], ...encoded.map(url => [{ url }]), [photo('valid')],
  ]);
  assert.deepEqual(await page.evaluate(() => window.qaBitmapSizes), [photos.get(photoPath('valid')).length]);
  assert.deepEqual(reads.map(item => item.pathname).sort(), [
    photoPath('oversize-area'), photoPath('oversize-side'), photoPath('valid'),
  ]);
  assert.equal(book.pictures.length, 1);
  assert.equal(book.pictures[0].row, 7);
  assertPhoto(book.pictures[0], 'blue');
});

test('C319: логический таймаут завершает выгрузку, физические декоды остаются заняты до завершения', async t => {
  const photos = new Map(Array.from({ length: 5 }, (_, i) => [photoPath('decode-' + i), defaultPhotos.get('blue').image]));
  const { page } = await localModulePage(t, photos);
  const state = () => page.evaluate(() => ({ active: window.qaPendingBitmaps.length, peak: window.qaPeakBitmaps }));
  await page.evaluate(() => {
    const native = window.createImageBitmap.bind(window);
    window.qaPeakBitmaps = 0;
    window.qaPendingBitmaps = [];
    window.createImageBitmap = (...args) => new Promise((resolve, reject) => {
      window.qaPendingBitmaps.push(() => native(...args).then(resolve, reject));
      window.qaPeakBitmaps = Math.max(window.qaPeakBitmaps, window.qaPendingBitmaps.length);
    });
    window.qaFinishBitmaps = () => {
      window.createImageBitmap = native;
      return Promise.all(window.qaPendingBitmaps.splice(0).map(finish => finish()));
    };
  });
  const first = await moduleDownload(page, Array.from({ length: 4 }, (_, i) => [photo('decode-' + i)]));
  assert.ok(first.elapsedMs < 8000);
  assert.deepEqual(first.values[0], columns);
  assert.deepEqual(await state(), { active: 4, peak: 4 });

  const second = await moduleDownload(page, [[photo('decode-4')]]);
  assert.deepEqual(second.values[0], columns);
  assert.deepEqual(await state(), { active: 4, peak: 4 });
  await page.evaluate(() => window.qaFinishBitmaps());
  const third = await moduleDownload(page, [[photo('decode-4')]]);
  assert.equal(third.pictures.length, 1);
  assertPhoto(third.pictures[0], 'blue');
  t.diagnostic(JSON.stringify({ case: 'decode-timeout', elapsedMs: first.elapsedMs, peak: 4 }));
});

test('C319: проверка заголовка пропускает реальные PNG, JPEG и WebP, неподдерживаемый тип остаётся пустым', async t => {
  const png = defaultPhotos.get('blue').image;
  const photos = new Map([
    [photoPath('png'), png],
    [photoPath('jpeg'), { type: 'image/jpeg', bytes: await sharp(png).jpeg({ progressive: true }).toBuffer() }],
    [photoPath('webp'), { type: 'image/webp', bytes: await sharp(png).webp().toBuffer() }],
    [photoPath('webp-lossless'), { type: 'image/webp', bytes: await sharp(png).webp({ lossless: true }).toBuffer() }],
    [photoPath('gif'), { type: 'image/gif', bytes: await sharp(png).gif().toBuffer() }],
  ]);
  const { page, reads } = await localModulePage(t, photos);
  const book = await moduleDownload(page, ['png', 'jpeg', 'webp', 'webp-lossless', 'gif'].map(name => [photo(name)]));
  assert.equal(reads.length, 5);
  assert.deepEqual(book.pictures.map(picture => picture.row).sort(), [2, 3, 4, 5]);
  for (const picture of book.pictures) assertPhoto(picture, 'blue');
});

test('C319: штатный service worker не подменяет сетевое фото кешированным и сохраняет старый PHOTOS', async t => {
  const original = defaultPhotos.get('green').image, stale = defaultPhotos.get('red').image;
  const cachedPath = photoPath('worker-cached'), newPath = photoPath('worker-new');
  const { page, reads } = await localModulePage(t, new Map([[cachedPath, original], [newPath, original]]), { worker: true });
  const bytesOf = async url => page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], url);
  const assertCache = async () => {
    const entries = await page.evaluate(async path => {
      const cache = await caches.open('dc-app-photos-v1');
      const response = await cache.match(path);
      return { bytes: [...new Uint8Array(await response.arrayBuffer())],
        paths: (await cache.keys()).map(req => new URL(req.url).pathname).sort() };
    }, cachedPath);
    assert.deepEqual(entries.bytes, [...stale]);
    assert.deepEqual(entries.paths, [cachedPath]);
  };
  await page.evaluate(async ({ cachedPath, bytes }) => {
    const cache = await caches.open('dc-app-photos-v1');
    await cache.put(cachedPath, new Response(Uint8Array.from(bytes), { headers: { 'Content-Type': 'image/png' } }));
  }, { cachedPath, bytes: [...stale] });

  assert.deepEqual(await bytesOf(cachedPath), [...stale], 'контроль: штатное чтение попадает в SW-кеш');
  assert.equal(reads.length, 0);
  const book = await moduleDownload(page, [[{ url: cachedPath }], [{ url: newPath }]]);
  assert.equal(book.pictures.length, 2);
  assert.deepEqual(reads.map(item => item.pathname).sort(), [cachedPath, newPath]);
  for (const picture of book.pictures) assertPhoto(picture, 'green');
  await assertCache();
  assert.deepEqual(await bytesOf(cachedPath), [...stale], 'обычный запрос по-прежнему видит старый кеш');
  assert.equal(reads.length, 2);
});
