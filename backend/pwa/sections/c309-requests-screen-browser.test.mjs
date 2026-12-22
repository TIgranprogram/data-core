import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4309';
const assets = new URL('../', import.meta.url);
const app = origin + '/db/app/';
const api = '/db/api';
const requests = api + '/supply/requests';
const invoices = api + '/supply/invoices';
const examplePhoto = new URL('ui/catalog-art/types/pipeProf.webp', assets);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const id = value => String(value).padStart(24, 'a');
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const button = (host, name) => host.getByRole('button', { name, exact: true });
const link = (host, name) => host.getByRole('link', { name, exact: true });
const control = (host, name) => button(host, name).or(link(host, name));
const panelOf = page => page.getByRole('dialog').last();
const requestLinkName = row => `№${row.num} · ${row.title}`;
const supplier = { supplierId: id(501), supplierName: 'Учебный поставщик C309' };
const stockPhoto = { url: '/uploads/c309-inherited.webp', medium: '/uploads/c309-inherited.webp' };
const otherStockPhoto = { url: '/uploads/c309-neighbour.webp', medium: '/uploads/c309-neighbour.webp' };
const requestPhoto = { id: id(602), url: '/db/uploads/c309-own.webp', medium: '/db/uploads/c309-own.webp' };
const brokenPhoto = { id: id(603), url: '/uploads/c309-broken.webp', medium: '/uploads/c309-broken.webp' };
const photoPath = photo => photo.url.startsWith('/db/') ? photo.url : '/db' + photo.url;

function row(num, title, invoice, extra = {}) {
  return { id: id(num), num, title, status: 'ordered', qty: 6, unit: 'шт', requestDate: '2026-12-10', priority: 'normal',
    ...supplier, ...invoice, ...extra };
}
const linkTo = (number, invoiceStatus, invoiceNo = '') => ({ invoiceId: id(number), invoiceStatus, invoiceNo, invoiceAmount: 43219,
  ...(invoiceStatus === 'draft' ? { invoiceCanAttach: true } : { invoiceDate: '2026-12-09', invoiceCanReceive: true }) });
const draft = row(1153, 'Профиль для испытания C309', linkTo(2153, 'draft'), { photos: [brokenPhoto] });
const draftNumbered = row(1154, 'Черновик с номером C309', linkTo(2154, 'draft', 'C309-Ч-54'), { materialPhoto: otherStockPhoto });
const issued = row(1155, 'Выставленный счёт C309', linkTo(2155, 'issued', 'C309-В-55'), { priceHint: 43219, photos: [requestPhoto], materialPhoto: stockPhoto });
const advance = row(1156, 'Счёт с авансом C309', { ...linkTo(2156, 'issued', 'C309-А-56'), invoicePaymentState: 'partial' },
  { receivedQty: 4, qty: 6, priceHint: 43219 });
const undated = row(1157, 'Оплата без даты C309', { ...linkTo(2157, 'issued', 'C309-Б-57'), invoiceRequiresPaymentDate: true, invoicePaymentState: 'date_required' });
const legacy = row(1158, 'Старая заявка C309', { invoiceNo: 'АРХ-1158', invoiceDate: '2024-01-15' }, { priceHint: 2345, notes: 'Сохранившееся примечание' });
const received = row(1159, 'Полученная заявка C309', linkTo(2159, 'paid', 'C309-П-59'), { status: 'received', paid: true, receivedQty: 6, receivedTo: 'stock' });
const cancelled = row(1160, 'Отменённая заявка C309', {}, { status: 'cancelled' });
const rows = [draft, draftNumbered, issued, advance, undated, legacy, received, cancelled];
const stockItem = { id: id(901), name: 'Профиль на складе C309', unit: 'шт', categoryName: 'Металл',
  status: 'none', quantity: 0, free: 0, ordered: 10, reservedQty: 0 };
const stockRequest = row(1161, 'Поставка со склада C309', linkTo(2161, 'issued', 'C309-СКЛАД'),
  { qty: 10, materialId: stockItem.id, materialName: stockItem.name });
const formationRequest = row(1162, 'Позиция в формировании C309', {}, { status: 'requested', priceHint: 34567 });
const visualRequest = row(1163, 'Труба профильная прямоугольная 120×60×4, сталь ст3сп, мерная длина 6 м, ГОСТ 8645-68',
  linkTo(2163, 'draft'), { supplierName: 'ООО «Учебный поставщик металлопроката и комплектующих»',
    requestedBy: 'Учебный менеджер', priority: 'urgent', qty: 24, unit: 'м', priceHint: 86400, photos: [requestPhoto] });

const auditPhoto = (key, thumb = key) => ({ url: '/uploads/' + key + '.svg', thumb: '/db/uploads/' + thumb + '.svg' });
const screw40 = auditPhoto('screw40', 'missing-thumb');
const screw50 = auditPhoto('screw50');
const nut = auditPhoto('nut');
const disc = auditPhoto('disc');
const auditRows = [
  row(1156, 'Гайка М8 DIN6334', {}, { status: 'ordered', photo: nut, materialPhoto: nut, photos: [] }),
  row(1160, 'Позиция в формировании', {}, { status: 'requested', photos: [auditPhoto('formation')] }),
  row(1159, 'Позиция к заказу', linkTo(9159, 'draft'), { materialPhoto: auditPhoto('ordered') }),
  row(1136, 'Винт М10×40', {}, { status: 'received', paid: true, photo: screw40, materialPhoto: screw40, photos: [] }),
  row(1135, 'Винт М10×50', {}, { status: 'received', paid: true, photo: screw50, materialPhoto: screw50, photos: [] }),
  row(1134, 'Оплаченная позиция', {}, { paid: true, photos: [auditPhoto('paid')], materialPhoto: screw50 }),
  row(1133, 'Позиция без снимка', {}, { paid: true, photo: auditPhoto('missing-original') }),
];
const auditBasket = { id: id(851), revision: 1, state: 'draft', name: 'Корзина C316', linkedRequests: [],
  rows: [{ materialId: id(852), name: 'Диск без заявки', qty: 1, unit: 'шт', photoThumb: disc.thumb }] };
const auditColors = { nut: 'orange', formation: 'blue', ordered: 'brown', screw40: 'red', screw50: 'green', paid: 'purple', disc: 'black' };

function invoiceFor(entry) {
  return { id: entry.invoiceId, no: entry.invoiceNo, date: entry.invoiceDate || '', status: entry.invoiceStatus, ...supplier,
    amount: 43219, paidAmount: entry.paid ? 43219 : entry.invoicePaymentState === 'partial' ? 10000 : 0,
    balanceDue: entry.paid ? 0 : entry.invoicePaymentState === 'partial' ? 33219 : 43219,
    paymentState: entry.invoicePaymentState, requiresPaymentDate: entry.invoiceRequiresPaymentDate,
    ...(entry.invoiceRequiresPaymentDate ? { undatedConfirmedAmountRub: 43219 } : {}),
    payerCompanyId: id(701), payerName: 'Учебная компания', version: 3,
    requests: [{ ...entry, lineAmount: 43219, orderedQty: entry.qty + (entry.status === 'received' ? 0 : Number(entry.receivedQty || 0)),
      unitPrice: 43219 / 6 }],
  };
}

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { role = 'manager', canMoney = true, theme = 'light', width = 1440,
  stockReceipt = false, tableAudit = false, photoUpload = false, positionPhotos = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 920 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const user = { id: id(999), role, canMoney, requestCartCreate: role === 'manager', sections: ['requests', 'stock'],
    displayName: 'Учебная сессия C309' };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  const reads = [], writes = [], images = [], errors = [], receiptAttempts = [], requestQueries = [];
  const photoWrites = [];
  let attachedPhotoIds = [];
  const visibleRows = positionPhotos ? auditRows.map((entry) => ({ ...entry })) : tableAudit ? [...rows, formationRequest, visualRequest] : [...rows, visualRequest];
  let stockRequestState = stockRequest;
  const stockRequestPath = requests + '/' + stockRequest.id;
  const stockItemPath = api + '/stock/items/' + stockItem.id;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/db/app/')) {
      const file = path.slice('/db/app/'.length) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path.includes('/uploads/')) {
      images.push(path);
      if (positionPhotos && path.startsWith('/db/uploads/')) {
        const key = path.slice('/db/uploads/'.length, -'.svg'.length);
        if (auditColors[key]) return route.fulfill({ contentType: 'image/svg+xml',
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="${auditColors[key]}"/></svg>` });
      }
      if (path === photoPath(stockPhoto) || path === photoPath(otherStockPhoto) || path === photoPath(requestPhoto)) {
        return route.fulfill({ contentType: 'image/webp', body: await readFile(examplePhoto) });
      }
      return route.fulfill({ status: 404, body: 'Недоступное изображение' });
    }
    if (!path.startsWith(api + '/')) return route.fulfill({ status: 404 });
    if (photoUpload && method === 'POST' && path === api + '/photos/upload') {
      const photoId = id(700 + photoWrites.length);
      photoWrites.push({ path, photoId, filename: /filename="([^"]+)"/.exec(request.postDataBuffer().toString())?.[1] });
      return route.fulfill({ json: { ...requestPhoto, id: photoId } });
    }
    if (photoUpload && method === 'POST' && path === requests + '/' + visualRequest.id + '/photos') {
      const { photoId } = request.postDataJSON();
      photoWrites.push({ path, photoId });
      attachedPhotoIds = [...attachedPhotoIds, photoId];
      return route.fulfill({ json: { ...visualRequest, photos: [requestPhoto, ...attachedPhotoIds.map(id => ({ ...requestPhoto, id }))] } });
    }
    if (stockReceipt && path === stockRequestPath + '/receive' && method === 'POST') {
      const body = request.postDataJSON();
      receiptAttempts.push(body);
      if (receiptAttempts.length === 1) {
        stockRequestState = { ...stockRequest, qty: 6, receivedQty: 4 };
        return route.fulfill({ status: 504, json: { message: 'Учебный ответ о приёмке потерян' } });
      }
      return route.fulfill({ json: stockRequestState });
    }
    if (positionPhotos && method === 'PATCH' && path === requests + '/' + auditRows[1].id) {
      writes.push({ path, method, body: request.postDataJSON() });
      const entry = visibleRows[1];
      entry.status = 'in_progress';
      return route.fulfill({ json: entry });
    }
    if (method !== 'GET') {
      writes.push({ path, method });
      return route.fulfill({ status: 405, json: { message: 'Учебный стенд разрешает только чтение' } });
    }
    reads.push(path);
    if (positionPhotos && path === api + '/supply/baskets') return route.fulfill({ json: items([auditBasket]) });
    if (path === api + '/auth/me') return route.fulfill({ json: user });
    if (path === api + '/audit-logs/record' && url.searchParams.get('entityId') === legacy.id) {
      return route.fulfill({ json: items([{ id: id(801), action: 'supply.request.updated', userName: 'Учебный оператор',
        createdAt: '2024-01-16T08:30:00Z', changes: [{ field: 'notes', from: 'Прежнее примечание', to: legacy.notes }] }]) });
    }
    if (path === api + '/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], companies: [], requestedBy: [] } });
    if (stockReceipt && path === stockItemPath) return route.fulfill({ json: stockItem });
    if (stockReceipt && path === stockRequestPath) return route.fulfill({ json: stockRequestState });
    if (stockReceipt && path === stockItemPath + '/ordered') {
      return route.fulfill({ json: { open: [{ ...stockRequestState, statusLabel: 'В работе' }],
        inTransit: stockRequestState.qty, suppliers: [] } });
    }
    if (path === api + '/incomes/lookups') return route.fulfill({ json: { companies: [{ id: id(701), name: 'Учебная компания' }] } });
    if (path === api + '/organizations') return route.fulfill({ json: items([{ id: id(701), name: 'Учебная компания' }]) });
    if (path === requests) {
      const status = url.searchParams.get('status');
      const statuses = status && status !== 'all' ? status.split(',') : [];
      const query = url.searchParams.get('search')?.toLowerCase() || '';
      if (!url.searchParams.has('facets')) requestQueries.push({ status, query });
      const selected = visibleRows.filter(entry => (!statuses.length
        || statuses.includes(entry.status) || (entry.paid && statuses.includes('paid')))
        && (!query || requestLinkName(entry).toLowerCase().includes(query)));
      const sum = selected.reduce((total, entry) => total + Number(entry.priceHint || 0), 0);
      return route.fulfill({ json: { ...items(selected), sum } });
    }
    if (path.startsWith(requests + '/')) {
      const entry = visibleRows.find(row => path === requests + '/' + row.id);
      if (entry) return route.fulfill({ json: entry });
    }
    if (path === invoices) {
      return route.fulfill({ json: items(rows.filter(entry => entry.invoiceId).map(invoiceFor)) });
    }
    if (path.startsWith(invoices + '/')) {
      const entry = visibleRows.find(row => path === invoices + '/' + row.invoiceId);
      if (entry) return route.fulfill({ json: invoiceFor(entry) });
    }
    return route.fulfill({ json: items([]) });
  });
  async function open(entry) {
    await page.goto(app + '#requests?open=' + entry.id);
    const panel = panelOf(page);
    await panel.getByText(requestLinkName(entry), { exact: true }).waitFor();
    return panel;
  }
  return { page, open, reads, writes, images, errors, receiptAttempts, requestQueries, photoWrites };
}

async function shot(page, name) {
  if (!process.env.C309_EVIDENCE) return;
  await mkdir(process.env.C309_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.C309_EVIDENCE, name + '.png'), animations: 'disabled' });
}

async function openLinkedInvoice(page, panel, entry, label) {
  const action = control(panel, label);
  assert.equal(await action.count(), 1);
  await action.click();
  await page.waitForURL(new RegExp('of=invoicecard.*open=' + entry.invoiceId + '|open=' + entry.invoiceId + '.*of=invoicecard'));
  return panelOf(page);
}

async function assertPhoto(panel, photo) {
  const expected = photoPath(photo);
  const image = panel.locator('img[src="' + expected + '"]');
  await image.waitFor();
  await image.scrollIntoViewIfNeeded();
  const loaded = await image.evaluate(node => node.complete ? node.naturalWidth > 0 : new Promise(resolve => {
    node.addEventListener('load', () => resolve(node.naturalWidth > 0), { once: true });
    node.addEventListener('error', () => resolve(false), { once: true });
  }));
  assert.ok(loaded, 'Изображение загрузилось по ' + expected);
}

async function assertNoLegacyPayment(panel) {
  assert.equal(await control(panel, 'Счёт оплачен').count(), 0);
  assert.equal(await panel.getByText(/Ждём оплату/).count(), 0);
  assert.equal(await panel.getByRole('list', { name: 'Этапы заявки', exact: true }).count(), 0);
}

test('C309: оба черновика ведут в существующую привязку, недоступное и унаследованное фото отображаются корректно', async t => {
  const { page, open, reads, writes, images, errors } = await fixture(t);
  let panel = await open(draft);
  await panel.getByText(/Черновик счёта/).first().waitFor();
  await assertNoLegacyPayment(panel);
  assert.equal(await control(panel, 'Открыть счёт').count(), 0);
  assert.equal(await control(panel, 'Привязать счёт').count(), 1);
  await panel.getByText('Фото недоступно', { exact: true }).waitFor();
  assert.ok(images.includes(photoPath(brokenPhoto)));
  assert.equal(await panel.locator('img.g-big:visible').count(), 0);
  await shot(page, 'c309-request-1153-draft-light');
  panel = await openLinkedInvoice(page, panel, draft, 'Привязать счёт');
  await panel.getByRole('table', { name: 'Товары счёта', exact: true }).waitFor();
  await panel.getByLabel('№ счёта', { exact: true }).waitFor();
  assert.equal(await panel.getByLabel('№ счёта', { exact: true }).inputValue(), '');
  assert.ok(reads.includes(invoices + '/' + draft.invoiceId));

  panel = await open(draftNumbered);
  await panel.getByText(/Черновик счёта/).first().waitFor();
  assert.match(await panel.innerText(), /C309-Ч-54/);
  await assertNoLegacyPayment(panel);
  await assertPhoto(panel, otherStockPhoto);
  assert.ok(images.includes(photoPath(otherStockPhoto)));
  assert.equal(await button(panel, 'Убрать фото').count(), 0);
  panel = await openLinkedInvoice(page, panel, draftNumbered, 'Привязать счёт');
  await panel.getByRole('table', { name: 'Товары счёта', exact: true }).waitFor();
  assert.equal(await panel.getByLabel('№ счёта', { exact: true }).inputValue(), draftNumbered.invoiceNo);
  assert.ok(reads.includes(invoices + '/' + draftNumbered.invoiceId));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C309: выставленный счёт открывается для работы, исходная ссылка возвращает заявку и своё фото имеет приоритет', async t => {
  const { page, open, reads, writes, images, errors } = await fixture(t, { theme: 'dark' });
  let panel = await open(issued);
  await assertNoLegacyPayment(panel);
  await assertPhoto(panel, requestPhoto);
  assert.ok(images.includes(photoPath(requestPhoto)));
  assert.ok(!images.includes('/db' + requestPhoto.url));
  assert.ok(!images.includes(photoPath(stockPhoto)));
  await panel.locator('img.g-big').click();
  const zoom = page.getByRole('dialog', { name: 'Фото', exact: true });
  await assertPhoto(zoom, requestPhoto);
  await button(zoom, 'Закрыть фото').click();
  const manage = panel.locator('summary').filter({ hasText: 'Управление фото' });
  await manage.waitFor();
  assert.equal(await button(panel, 'Убрать фото').count(), 0);
  await shot(page, 'c309-request-issued-dark');
  await manage.click();
  await button(panel, 'Убрать фото').waitFor();
  panel = await openLinkedInvoice(page, panel, issued, 'Открыть счёт');
  await panel.getByText(/C309-В-55/).first().waitFor();
  await control(panel, 'Принять на склад').waitFor();
  await assertNoLegacyPayment(panel);
  const source = link(panel, requestLinkName(issued)).and(panel.getByTitle('Открыть исходную заявку', { exact: true }));
  await source.waitFor();
  assert.equal(await source.getAttribute('href'), '#requests?open=' + issued.id);
  await source.click();
  await page.waitForURL(new RegExp('#requests\\?open=' + issued.id + '$'));
  await panel.getByRole('heading', { name: requestLinkName(issued), exact: true }).waitFor();
  await assertPhoto(panel, requestPhoto);
  assert.ok(reads.filter(path => path === requests + '/' + issued.id).length >= 1);
  assert.ok(reads.includes(invoices + '/' + issued.invoiceId));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C309-VISUAL: шапка, поставщик и фото читаются в обеих темах при 1280 и 1440', async t => {
  for (const theme of ['light', 'dark']) for (const width of [1280, 1440]) {
    const { page, open, writes, errors } = await fixture(t, { theme, width });
    const panel = await open(visualRequest);
    const head = panel.locator('.drawer-head');
    await head.getByRole('heading', { name: requestLinkName(visualRequest), exact: true }).waitFor();
    assert.equal(await head.getByText('Заказать', { exact: true }).count(), 1);
    assert.equal(await button(panel, 'Привязать счёт').count(), 1);
    const overview = panel.locator('.k-card-summary');
    await overview.getByText(visualRequest.supplierName, { exact: true }).waitFor();
    await overview.getByText('24 м', { exact: true }).waitFor();
    await assertPhoto(overview, requestPhoto);
    assert.equal(await overview.locator('.photo-drop').isVisible(), false);
    await page.evaluate(() => document.querySelector('.drawer-body').scrollTop = 0);
    for (const el of [head, panel.locator('.drawer-body'), overview]) {
      assert.equal(await el.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    await shot(page, 'c309-visual-' + width + '-' + theme);
  }
});

test('C309-VISUAL: раскрытие с клавиатуры, выбор файла, Ctrl+V и drag/drop ведут к той же заявке', async t => {
  const { page, open, photoWrites, writes, errors } = await fixture(t, { theme: 'dark', photoUpload: true });
  const panel = await open(visualRequest);
  const manage = panel.locator('summary').filter({ hasText: 'Управление фото' });
  const drop = panel.locator('.photo-drop');
  await manage.focus();
  await page.keyboard.press('Enter');
  await drop.waitFor();
  await drop.click({ position: { x: 8, y: 8 } });
  assert.equal(await drop.evaluate(node => document.activeElement === node), true);
  await shot(page, 'c309-visual-photo-expanded');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(drop, 'Выбрать файл').click()]);
  const buffer = await readFile(examplePhoto);
  await chooser.setFiles({ name: 'selected.webp', mimeType: 'image/webp', buffer });
  await drop.waitFor({ state: 'hidden' });
  for (const [type, name] of [['paste', 'pasted.webp'], ['drop', 'dragged.webp']]) {
    await manage.click();
    await drop.waitFor();
    await drop.focus();
    await drop.evaluate((target, { type, name, bytes }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/webp' }));
      target.dispatchEvent(type === 'paste'
        ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
        : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    }, { type, name, bytes: [...buffer] });
    await drop.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(photoWrites.filter(entry => entry.filename).map(entry => entry.filename), ['selected.webp', 'pasted.webp', 'dragged.webp']);
  assert.equal(photoWrites.length, 6);
  for (let i = 0; i < photoWrites.length; i += 2) {
    assert.equal(photoWrites[i + 1].path, requests + '/' + visualRequest.id + '/photos');
    assert.equal(photoWrites[i + 1].photoId, photoWrites[i].photoId);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C309: аванс, оплата без даты и завершённые заявки показывают действия по фактическому состоянию', async t => {
  const { page, open, writes, errors } = await fixture(t);
  let panel = await open(advance);
  await panel.getByText(/Внесён аванс/).first().waitFor();
  await assertNoLegacyPayment(panel);
  panel = await openLinkedInvoice(page, panel, advance, 'Открыть счёт');
  await link(panel, 'Принять часть').click();
  await page.waitForURL(/of=reqreceive/);
  await panel.getByText('Принять заявку', { exact: true }).waitFor();
  assert.equal(await panel.locator('input[name="qty"]').inputValue(), '6');
  panel = await open(undated);
  await assertNoLegacyPayment(panel);
  panel = await openLinkedInvoice(page, panel, undated, 'Заполнить дату');
  await panel.getByText('Заполнить дату подтверждённой оплаты', { exact: true }).waitFor();
  await panel.locator('input[name="date"]').waitFor();

  panel = await open(received);
  await control(panel, 'Открыть счёт').waitFor();
  await assertNoLegacyPayment(panel);
  assert.equal(await control(panel, 'Принять на склад').count(), 0);
  panel = await open(cancelled);
  await assertNoLegacyPayment(panel);
  assert.equal(await control(panel, 'Открыть счёт').count(), 0);
  assert.equal(await control(panel, 'Принять на склад').count(), 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C309: роли без денег открывают документ без сумм и действий привязки', async t => {
  const restricted = await fixture(t, { role: 'manager', canMoney: false });
  let panel = await restricted.open(draftNumbered);
  await assertNoLegacyPayment(panel);
  assert.equal(await control(panel, 'Привязать счёт').count(), 0);
  await openLinkedInvoice(restricted.page, panel, draftNumbered, 'Открыть счёт');
  panel = await restricted.open(issued);
  await assertNoLegacyPayment(panel);
  assert.doesNotMatch(await panel.innerText(), /Сумма с НДС|43[\s\u00a0\u202f]*219/);
  await openLinkedInvoice(restricted.page, panel, issued, 'Открыть счёт');
  await panel.getByText(/C309-В-55/).first().waitFor();
  assert.doesNotMatch(await panel.innerText(), /43[\s\u00a0\u202f]*219|Добавить оплату/);
  assert.deepEqual(restricted.writes, []);
  assert.deepEqual(restricted.errors, []);

  const observer = await fixture(t, { role: 'user', canMoney: false });
  panel = await observer.open(draftNumbered);
  await control(panel, 'Открыть счёт').waitFor();
  assert.equal(await button(panel, 'Убрать фото').count(), 0);
  assert.equal(await button(panel, 'Добавить фото').count(), 0);
  assert.deepEqual(observer.writes, []);
  assert.deepEqual(observer.errors, []);
});

test('C309: самостоятельная историческая заявка сохраняет примечание, историю и свой маршрут', async t => {
  const manager = await fixture(t);
  const panel = await manager.open(legacy);
  await panel.getByText('Сохранившееся примечание', { exact: true }).filter({ visible: true }).first().waitFor();
  await panel.getByText('История изменений', { exact: true }).click();
  await panel.getByText('Прежнее примечание', { exact: true }).waitFor();
  assert.equal(await control(panel, 'Открыть счёт').count(), 0);
  assert.equal(await control(panel, 'Привязать счёт').count(), 0);
  await control(panel, 'Счёт оплачен').click();
  await manager.page.waitForURL(/of=reqstep/);
  assert.deepEqual(manager.writes, []);
  assert.deepEqual(manager.errors, []);
});

for (const [theme, width] of [['light', 1440], ['dark', 1280]]) {
  test('C335: пустой запрос без выгрузки и новая позиция без повторных инструкций — ' + theme, async t => {
    const { page, writes, errors } = await fixture(t, { theme, width });
    const invoice = { ...invoiceFor(draft), requests: [], amount: 0, balanceDue: 0 };
    await page.route('**/supply/invoices/' + invoice.id, route => route.fulfill({ json: invoice }));
    await page.goto(app + '#requests?of=invoicecard&open=' + invoice.id);
    const panel = panelOf(page);
    await panel.getByText('В счёте пока нет позиций').waitFor();
    assert.doesNotMatch(await panel.innerText(), /Excel/);
    await shot(page, 'c335-no-lines-' + theme);
    await page.goto(app + '#stock?new=1');
    await panel.getByText('Что за позиция', { exact: true }).waitFor();
    assert.doesNotMatch(await panel.textContent(), /От категории зависят поля трубы|Перетащите, вставьте Ctrl\+V или выберите файл/);
    await shot(page, 'c335-stock-form-' + theme);
    await panel.getByText('Примечание', { exact: true }).last().scrollIntoViewIfNeeded();
    await shot(page, 'c335-stock-photo-' + theme);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  test('C335: выбор приёмки, пустая выборка и предупреждение о связи — ' + theme, async t => {
    const { page, writes, errors } = await fixture(t, { theme, width });
    const invoice = invoiceFor(issued);
    const line = invoice.requests[0];
    invoice.requests.push({ ...line, id: id(5301), num: 5301, title: 'Профиль 60×30', materialId: stockItem.id },
      { ...line, id: id(5302), num: 5302, title: 'Полученная строка', status: 'received' });
    invoice.amount = invoice.balanceDue = invoice.requests.reduce((sum, row) => sum + row.lineAmount, 0);
    await page.route('**/supply/invoices/' + invoice.id, route => route.request().method() === 'GET'
      ? route.fulfill({ json: invoice }) : route.fallback());
    await page.goto(app + '#requests?of=invoicecard&open=' + invoice.id);
    const panel = panelOf(page);
    const stock = button(panel, 'Принять на склад'), direct = button(panel, 'Принять на объект');
    const checks = panel.getByRole('checkbox', { name: /^Принять №/ });
    await panel.getByText('Выбрано позиций: 2 из 2').waitFor();
    assert.equal(await checks.count(), 2);
    await stock.click();
    const modal = page.locator('.modal');
    await modal.getByText('Проверьте позиции без складской связи').waitFor();
    assert.equal(await modal.getByRole('link').count(), 1);
    assert.ok((await modal.getByRole('link').getAttribute('href')).includes(line.id));
    await shot(page, 'c335-review-' + theme);
    await button(modal, 'Вернуться к счёту').click();
    await checks.first().uncheck();
    await checks.last().uncheck();
    await panel.getByText(/Выбрано позиций: 0 из 2.*Отметьте/).waitFor();
    assert.ok(await stock.isDisabled() && await direct.isDisabled());
    await shot(page, 'c335-empty-' + theme);
    await checks.last().check();
    await panel.getByText('Выбрано позиций: 1 из 2').waitFor();
    await shot(page, 'c335-selected-' + theme);
    await stock.click();
    await modal.getByText(/Выбрано позиций: 1\. Первая приёмка/).waitFor();
    await button(modal, 'Отмена').click();
    await direct.click();
    await modal.getByText(/Позиций: 1\. На склад они не поступят/).waitFor();
    await button(modal, 'Отмена').click();
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  test('C335: в карточке нет движений, открыты заявки в разных единицах — ' + theme, async t => {
    const { page, writes, errors } = await fixture(t, { stockReceipt: true, theme, width });
    const open = [{ ...stockRequest, statusLabel: 'В работе' },
      { ...formationRequest, qty: 6, unit: 'м', statusLabel: 'Формировать' }];
    await page.route('**/stock/items/' + stockItem.id + '/ordered', route =>
      route.fulfill({ json: { open, inTransit: 16, suppliers: [] } }));
    await page.goto(app + '#stock?open=' + stockItem.id);
    const panel = panelOf(page);
    const moves = panel.locator('details').filter({ hasText: 'Движений нет.' });
    await moves.waitFor();
    assert.equal(await moves.getAttribute('open'), null);
    const orders = panel.locator('details').filter({ has: page.getByText('Открытые заявки', { exact: true }) });
    await orders.getByText('10 шт', { exact: true }).waitFor({ state: 'attached' });
    await orders.locator('summary').click();
    await orders.getByText('6 м', { exact: true }).waitFor();
    assert.doesNotMatch(await orders.innerText(), /В пути|Уже заказано|16 шт/);
    assert.equal(await button(orders, 'Принять на склад').count(), 1);
    await shot(page, 'c335-stock-' + theme);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
}

test('C309: открытая заявка на складе принимает 4 из 10 с тем же ключом при повторе и открывает исходную заявку', async t => {
  const { page, reads, writes, errors, receiptAttempts } = await fixture(t, { stockReceipt: true });
  await page.goto(app + '#stock?open=' + stockItem.id);
  const panel = panelOf(page);
  const orders = panel.locator('details').filter({ has: page.getByText('Открытые заявки', { exact: true }) });
  await orders.getByText('10 шт', { exact: true }).waitFor({ state: 'attached' });
  await orders.locator('summary').click();
  await orders.getByText('10 шт', { exact: true }).waitFor();
  await button(orders, 'Принять на склад').click();
  const modal = page.locator('.modal');
  const amount = modal.locator('input[inputmode="decimal"]');
  assert.equal(await amount.inputValue(), '10');
  assert.doesNotMatch(await modal.innerText(), /заявка станет «Получено»/);
  await amount.fill('4');
  await shot(page, 'c309-stock-partial-4-of-10');
  const save = button(modal, 'Принять на склад');
  await save.click();
  await modal.locator('.form-error').waitFor();
  assert.equal(await amount.inputValue(), '4');
  assert.equal(receiptAttempts.length, 1);
  assert.match(receiptAttempts[0].clientUid, /^[a-z\d-]{8,100}$/i);
  assert.deepEqual(receiptAttempts[0], { qty: 4, toStock: true, costCenter: 'workshop', partial: true,
    clientUid: receiptAttempts[0].clientUid });
  await save.click();
  await modal.waitFor({ state: 'hidden' });
  assert.deepEqual(receiptAttempts, [receiptAttempts[0], receiptAttempts[0]]);
  await orders.getByText('6 шт', { exact: true }).waitFor();
  await shot(page, 'c309-stock-partial-6-remain');
  await link(orders, '№' + stockRequest.num).click();
  await page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('open') === stockRequest.id).catch(error => {
    error.message += '\nФактический маршрут: ' + page.url();
    throw error;
  });
  await panel.getByText(requestLinkName(stockRequest), { exact: true }).waitFor();
  assert.ok(reads.includes(requests + '/' + stockRequest.id));
  await page.goBack();
  await page.waitForURL(url => url.hash === '#stock?open=' + stockItem.id);
  await orders.getByText('6 шт', { exact: true }).waitFor({ state: 'attached' });
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C309: явная таблица открывает все заявки, чип «Формировать» фильтрует и строка ведёт к заявке', async t => {
  const manager = await fixture(t, { tableAudit: true });
  const table = manager.page.locator('table.list');
  await manager.page.goto(app + '#requests?view=table');
  await table.getByText(formationRequest.title, { exact: true }).waitFor();
  await table.getByText(issued.title, { exact: true }).waitFor();
  assert.equal(new URLSearchParams(new URL(manager.page.url()).hash.split('?')[1]).get('view'), 'table');
  assert.ok(manager.requestQueries.some(query => !query.status));
  await table.getByText('Формировать', { exact: true }).waitFor();
  await button(manager.page.locator('.chips'), 'Формировать').click();
  await manager.page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('status') === 'requested');
  await table.getByText(issued.title, { exact: true }).waitFor({ state: 'hidden' });
  await table.getByText(formationRequest.title, { exact: true }).waitFor();
  assert.ok(manager.requestQueries.some(query => query.status === 'requested'));
  assert.match(await table.innerText(), /34[\s\u00a0\u202f]*567/);
  assert.match(await manager.page.locator('.sum-line').innerText(), /34[\s\u00a0\u202f]*567/);
  const active = manager.page.locator('.chips .chip.active').filter({ hasText: /^Формировать$/ });
  await active.waitFor();
  await button(manager.page, 'Фильтры · 1').waitFor();
  console.log('C309 «Таблица»: активный статус requested подписан «' + await active.innerText() + '»');
  await shot(manager.page, 'c309-requests-table-formation');
  await button(manager.page.locator('.chips'), 'Все').click();
  await table.getByText(issued.title, { exact: true }).waitFor();
  assert.ok(manager.requestQueries.some(query => !query.status || query.status === 'all'));
  await manager.page.reload();
  await table.getByText(issued.title, { exact: true }).waitFor();
  await table.getByText(issued.title, { exact: true }).click();
  await manager.page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('open') === issued.id);
  await panelOf(manager.page).getByText(requestLinkName(issued), { exact: true }).waitFor();
  assert.deepEqual(manager.writes, []);
  assert.deepEqual(manager.errors, []);

  const restricted = await fixture(t, { tableAudit: true, role: 'manager', canMoney: false });
  await restricted.page.goto(app + '#requests?view=table');
  const readonlyTable = restricted.page.locator('table.list');
  await readonlyTable.getByText(formationRequest.title, { exact: true }).waitFor();
  assert.doesNotMatch(await readonlyTable.innerText(), /34[\s\u00a0\u202f]*567/);
  assert.equal(await restricted.page.locator('.sum-line').count(), 0);
  assert.deepEqual(restricted.writes, []);
  assert.deepEqual(restricted.errors, []);
});

test('C309: справка заявок открывается по atlas и прежнему help, показывает порядок и ведёт на доску', async t => {
  const { page, writes, errors } = await fixture(t);
  for (const route of ['#atlas?n=requests', '#help?n=requests']) {
    await page.goto(app + route);
    const help = page.getByRole('region', { name: 'Заявки', exact: true });
    await button(help, 'Открыть раздел «Заявки»').waitFor();
    const tableRule = help.getByText(/Явная ссылка на таблицу без статуса открывает все заявки/);
    await tableRule.waitFor();
    assert.match(await tableRule.innerText(), /без параметров сохранён вид «Таблица», применяется фильтр «Формировать»/);
    await help.locator('summary').filter({ hasText: 'Как работать — по шагам' }).click();
    const steps = help.locator('.g-chain');
    const invoiceStep = steps.locator('li').filter({ hasText: 'Откройте счёт поставщика' });
    await invoiceStep.getByText(/«Привязать счёт» открывает оформление документа/).waitFor();
    const instructions = await invoiceStep.innerText();
    assert.match(instructions, /«Открыть в редакторе корзины».*открывает штатный редактор корзины с полным составом черновика без номера, оплат и приёмок/);
    assert.match(instructions, /Измените количество в таблице.*«Сохранить корзину»/);
    assert.match(instructions, /выставленного документа выберите «Открыть счёт»/);
    assert.match(instructions, /без даты, нажмите «Заполнить дату»/);
    assert.match(instructions, /При частичной поставке.*«Принять часть»/);
    await steps.getByText(/Перетащите заявку в «Заказать» или выберите «В „Заказать“» в меню/).waitFor();
    await steps.getByText(/Аванс и доплата — отдельные платежи/).waitFor();
    await steps.getByText(/Оплата не подтверждает получение товара/).waitFor();
    if (route.startsWith('#atlas')) {
      await invoiceStep.scrollIntoViewIfNeeded();
      await shot(page, 'c309-requests-help-atlas');
    }
    await button(help, 'Открыть раздел «Заявки»').click();
    await page.waitForURL(/#requests(?:\?|$)/);
    await page.getByRole('region', { name: 'Формировать', exact: true }).waitFor();
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) {
  test('C316: фото позиций на доске и в таблице — ' + theme, async t => {
    const { page, images, errors, writes } = await fixture(t, { theme, positionPhotos: true });
    const decoded = async (label, file, scope = page) => {
      const row = scope.getByText(label, { exact: false }).and(page.locator(':visible')).last();
      await row.waitFor();
      const table = await scope.getByRole('row').filter({ hasText: label }).count();
      const host = table ? scope.getByRole('row').filter({ hasText: label }).first()
        : row.locator('xpath=ancestor::article[1]');
      const image = host.locator('img').first();
      await image.evaluate(img => img.scrollIntoView({ block: 'nearest' }));
      // На доске бывают две копии позиции. Ждём замену миниатюры у выбранной строки.
      await page.waitForFunction(({ img, label, file }) =>
        img.currentSrc.endsWith('/db/uploads/' + file + '.svg') && img.complete && img.naturalWidth === 32
        && (img.closest('tr,article')?.textContent || '').includes(label),
      { img: await image.elementHandle(), label, file });
      assert.equal(await image.evaluate(img => img.decode().then(() => img.draggable)), false);
    };
    await page.goto(app + '#requests?view=board');
    await decoded('Позиция в формировании', 'formation');
    await decoded('Гайка М8 DIN6334', 'nut');
    await decoded('Позиция к заказу', 'ordered');
    await decoded('Оплаченная позиция', 'paid');
    await decoded('Диск без заявки', 'disc');
    const rail = page.locator('#requests-status-tab-in_progress');
    await rail.click();
    const source = page.getByText('Позиция в формировании', { exact: false }).last();
    const target = page.locator('#requests-status-panel .col-body');
    await target.waitFor();
    await source.scrollIntoViewIfNeeded();
    const [start, end] = await Promise.all([source.boundingBox(), target.boundingBox()]);
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + Math.min(end.width / 2, 60), end.y + Math.min(end.height / 2, 40), { steps: 12 });
    await page.mouse.up();
    await decoded('Позиция в формировании', 'formation', page.locator('#requests-status-panel'));
    await rail.click();
    await page.locator('#requests-status-tab-received').click();
    await decoded('Винт М10×40', 'screw40');
    await decoded('Винт М10×50', 'screw50');
    assert.ok(images.includes('/db/uploads/missing-thumb.svg'));
    assert.ok(!images.some(path => path.includes('/db/db/')));
    await shot(page, 'c316-photos-board-' + theme);
    const tableWith = label => page.getByRole('table').filter({
      has: page.getByRole('row').filter({ hasText: label }),
    });
    await page.goto(app + '#requests?view=table&status=received');
    const received = tableWith('Винт М10×40');
    await decoded('Винт М10×40', 'screw40', received);
    await decoded('Винт М10×50', 'screw50', received);
    await page.goto(app + '#requests?view=table&status=paid');
    const paid = tableWith('Оплаченная позиция');
    await decoded('Оплаченная позиция', 'paid', paid);
    const without = paid.getByRole('row').filter({ hasText: 'Позиция без снимка' });
    await without.waitFor();
    await without.evaluate(row => row.scrollIntoView({ block: 'nearest' }));
    await without.locator('img').waitFor({ state: 'detached' });
    await shot(page, 'c316-photos-table-' + theme);
    await page.goto(app + '#requests?of=invoicecard&open=' + auditRows[2].invoiceId);
    await decoded('Позиция к заказу', 'ordered', panelOf(page));
    await shot(page, 'c316-photos-invoice-' + theme);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, [{ path: requests + '/' + auditRows[1].id, method: 'PATCH', body: { statusLabel: 'Ожидает' } }]);
  });
}
