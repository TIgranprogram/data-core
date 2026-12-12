import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4316';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const oid = value => String(value).padStart(24, '0');
const list = rows => ({ items: rows, total: rows.length, page: 1, limit: 100 });
const supplier = { id: oid(10), name: 'Учебный поставщик' };
const invoiceId = oid(20);
const basketOrder = { id: oid(30), operationId: '01234567-abcd-4971-8953-000000000316',
  name: 'Учебная корзина', requestCount: 7, canReturn: true };
const recovery = (screen) => {
  const thumb = '/uploads/c316-' + screen + '-missing-thumb.svg';
  const url = '/uploads/c316-' + screen + '-available-original.svg';
  return { title: 'Строка с доступным оригиналом', photo: { thumb, url }, missing: '/db' + thumb, src: '/db' + url };
};
const duplicate = (screen) => {
  const thumb = '/uploads/c316-' + screen + '-duplicate.svg';
  return { title: 'Строка с одинаковыми путями', photo: { thumb, url: '/db' + thumb }, missing: '/db' + thumb };
};
const gone = { title: 'Строка с ответом 404', photo: { thumb: '/uploads/c316-missing.svg', url: '/uploads/c316-missing-original.svg' },
  missing: '/db/uploads/c316-missing.svg' };
const variants = [
  { title: 'Строка со строковым фото', photo: '/uploads/c316-string.svg', src: '/db/uploads/c316-string.svg' },
  { title: 'Строка с объектом фото', photo: { thumb: '/db/uploads/c316-thumb.svg', url: '/uploads/c316-original.svg' }, src: '/db/uploads/c316-thumb.svg' },
  gone,
  { title: 'Строка без фото' },
  duplicate('board'),
  recovery('board'),
];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="#28736c"/></svg>';
const materialSrc = '/db/uploads/c316-material-only.svg';
const imagePaths = new Set([...variants.flatMap(row => row.src ? [row.src] : []), materialSrc, recovery('invoice').src]);
const missingPaths = new Set([...variants.flatMap(row => row.missing ? [row.missing] : []),
  '/db' + gone.photo.url, duplicate('invoice').missing, recovery('invoice').missing]);
const boardRows = variants.map((row, i) => ({ ...row, id: oid(100 + i), num: 900 + i, status: 'requested',
  qty: 5 + i, unit: 'шт', supplierId: supplier.id, supplierName: supplier.name }));
const invoiceRows = [...variants.slice(0, 4), duplicate('invoice'), recovery('invoice')]
  .map((row, i) => ({ ...row, id: oid(200 + i), title: 'Счёт · ' + row.title, num: 910 + i,
  photo: i === 1 ? null : row.photo, photos: i === 1 ? [row.photo, { url: '/uploads/c316-other.svg' }] : [],
  materialPhoto: row.photo ? { url: '/uploads/c316-material.svg' } : null,
  status: 'ordered', qty: 7 + i, unit: 'шт', supplierId: supplier.id, supplierName: supplier.name, invoiceId }));
invoiceRows.push({ id: oid(206), title: 'Счёт · Только фото материала', num: 916, src: materialSrc,
  materialPhoto: { url: '/uploads/c316-material-only.svg' }, status: 'ordered', qty: 11, unit: 'шт',
  supplierId: supplier.id, supplierName: supplier.name, invoiceId });
const invoice = { id: invoiceId, status: 'draft', version: 3, supplierId: supplier.id, supplierName: supplier.name,
  no: '', currency: 'RUB', vatMode: 'included', vatRate: 22, requests: invoiceRows, files: [], amount: 0 };
const invoiceBoardRows = invoiceRows.map(row => ({ ...row, photo: null, photos: [], materialPhoto: null, basketOrder }));
const productRequests = variants.map((row, i) => ({ ...row, id: oid(500 + i), status: 'open', qtyTotal: i + 1,
  lineCount: 1, orderCount: 1, orderNos: ['C316-' + i], lines: [] }));

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, width) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const user = { id: 'manager', role: 'manager', displayName: 'Учебный сотрудник', canMoney: true,
    sections: ['requests', 'design', 'work', 'products', 'salesorders'] };
  const makeTasks = (label, start) => variants.map((row, i) => ({ ...row, id: oid(start + i), title: label + ' · ' + row.title,
    code: label + '-' + i, seq: i, status: 'work', stepKey: 'generic', currentStep: 'Учебная операция',
    assigneeId: 'fixture-assignee', route: [{ name: 'Учебная операция', workTypeId: 'generic', state: 'current' }] }));
  const design = makeTasks('D', 300), work = makeTasks('W', 400);
  const columns = [{ key: 'waiting', title: 'Ждёт запуска' }, { key: 'generic', title: 'Учебная операция' }, { key: 'done', title: 'Готово' }];
  const writes = [], images = [], errors = [], reads = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/db/app/')) {
      const file = path.slice('/db/app/'.length) || 'index.html';
      const substitute = file === 'ui/kit/stock-pic.js' && process.env.C316_POSITION_NEGATIVE;
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(substitute || new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    if (path.includes('/uploads/c316-')) {
      const status = imagePaths.has(path) || ['/db/uploads/c316-original.svg', '/db/uploads/c316-other.svg',
        '/db/uploads/c316-material.svg'].includes(path) ? 200 : 404;
      images.push({ path, status });
      return route.fulfill(status === 200 ? { contentType: 'image/svg+xml', body: svg } : { status });
    }
    const api = path.slice('/db/api'.length);
    if (!path.startsWith('/db/api/')) return route.fulfill({ status: 404 });
    const method = req.method();
    if (method !== 'GET') writes.push({ method, api, body: req.postDataJSON() });
    else reads.push(api);
    if (api === '/auth/me') return route.fulfill({ json: user });
    if (api === '/incomes/lookups') return route.fulfill({ json: { companies: [] } });
    if (api === '/partners') return route.fulfill({ json: list([supplier]) });
    if (api === '/supply/lookups') return route.fulfill({ json: { invoiceTypes: [], suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (api === '/supply/requests') {
      const statuses = url.searchParams.get('status')?.split(',');
      return route.fulfill({ json: list([...boardRows, ...invoiceBoardRows].filter(row => !statuses || statuses.includes(row.status))) });
    }
    if (api === '/supply/invoices/' + invoiceId) return route.fulfill({ json: invoice });
    if (api === '/design-board') return route.fulfill({ json: { orders: [], tasks: design } });
    if (api === '/product-requests/count') return route.fulfill({ json: { open: productRequests.length } });
    if (api === '/product-requests') return route.fulfill({ json: list(productRequests) });
    const productRequest = productRequests.find(row => api === '/product-requests/' + row.id);
    if (productRequest) return route.fulfill({ json: productRequest });
    for (const [prefix, tasks] of [['/design-tasks', design], ['/work-tasks', work]]) {
      if (api === prefix) {
        const statuses = url.searchParams.get('status')?.split(',');
        const rows = tasks.filter(row => !statuses || statuses.includes(row.status));
        return route.fulfill({ json: { ...list(rows), columns, counts: { all: tasks.length, work: tasks.length } } });
      }
      const task = tasks.find(row => api === prefix + '/' + row.id || api === prefix + '/' + row.id + '/done');
      if (task) {
        if (method === 'PATCH') Object.assign(task, req.postDataJSON());
        if (method === 'POST' && api.endsWith('/done')) task.status = 'done';
        return route.fulfill({ json: task });
      }
    }
    return route.fulfill({ json: list([]) });
  });
  return { page, open: hash => page.goto(origin + '/db/app/#' + hash), design, work, writes, reads, images, errors };
}

async function photo(row, sample, cls) {
  const image = row.locator('img');
  await row.waitFor();
  if (!sample.src) {
    await image.waitFor({ state: 'detached' });
    return;
  }
  await image.waitFor();
  await image.scrollIntoViewIfNeeded();
  await row.locator('img[src=' + JSON.stringify(sample.src) + ']').waitFor();
  assert.equal(await image.count(), 1);
  assert.equal(await image.getAttribute('src'), sample.src);
  assert.equal(await image.getAttribute('alt'), '');
  assert.equal(await image.getAttribute('draggable'), 'false');
  assert.equal(await image.getAttribute('loading'), 'lazy');
  assert.ok(await image.evaluate(async el => {
    await el.decode();
    return el.naturalWidth === 60 && el.naturalHeight === 40;
  }), 'миниатюра действительно декодирована');
  assert.ok(await image.evaluate((el, cls) => el.classList.contains(cls), cls));
}

async function shot(page, name) {
  const dir = process.env.C316_POSITION_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}

const tableRow = (container, title) => container.getByRole('row').filter({ hasText: title });
const boardRow = (page, title) => page.locator('article.tcard').filter({ hasText: title });

function requestsFor(images, ...paths) {
  return images.filter(({ path }) => paths.includes(path));
}

function assertPhotoRequests(images, screen) {
  const { missing, src } = recovery(screen);
  assert.deepEqual(requestsFor(images, missing, src), [{ path: missing, status: 404 }, { path: src, status: 200 }]);
  const duplicatePath = duplicate(screen).missing;
  assert.deepEqual(requestsFor(images, duplicatePath), [{ path: duplicatePath, status: 404 }]);
}

for (const [theme, width] of [['light', 1440], ['dark', 1024]]) {
  test('C316: простая заявка и таблица привязки счёта · ' + theme, async t => {
    const { page, open, images, writes, errors } = await fixture(t, theme, width);
    await open('requests?view=board');
    const simple = page.locator('.col[data-key="requested"]');
    for (const row of boardRows) {
      const card = simple.locator('article.tcard').filter({ hasText: row.title });
      await photo(card, row, 't-pic');
      assert.match(await card.innerText(), new RegExp(row.num + '.*' + row.title, 'u'));
      assert.match(await card.innerText(), new RegExp(row.qty + '\\s+шт', 'u'));
      assert.equal(await card.getByRole('img', { name: 'Нет фото' }).count(), 0);
    }
    assertPhotoRequests(images, 'board');
    await page.locator('[data-ordered-invoice="' + invoiceId + '"] > .k-headbar')
      .getByRole('button', { name: 'Привязать счёт', exact: true }).click();
    const dialog = page.getByRole('dialog'), table = dialog.getByRole('table', { name: 'Товары счёта' });
    for (const row of invoiceRows) {
      const line = tableRow(table, row.title);
      await photo(line, row, 'pic');
      if (!row.src) await line.getByRole('img', { name: 'Нет фото', exact: true }).waitFor();
      else assert.equal(await line.getByRole('img', { name: 'Нет фото', exact: true }).count(), 0);
      assert.equal(await line.getByRole('cell', { name: row.qty + ' шт', exact: true }).count(), 1);
      assert.equal(await line.getByRole('textbox', { name: 'Сумма строки: ' + row.title, exact: true }).count(), 1);
    }
    assertPhotoRequests(images, 'invoice');
    assert.ok(images.some(({ path, status }) => path === '/db' + gone.photo.url && status === 404));
    assert.ok(images.every(({ path }) => imagePaths.has(path) || missingPaths.has(path)), 'не запрашиваются другие фото строки');
    await shot(page, 'invoice-' + theme + '-' + width);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  test('C316: фото на двух досках и в двух таблицах задач · ' + theme, async t => {
    const { page, open, design, work, writes, images, errors } = await fixture(t, theme, width);
    for (const [section, tasks] of [['design', design], ['work', work]]) {
      await open(section + '?view=board');
      for (const task of tasks) await photo(boardRow(page, task.title), task, 't-pic');
      if (section === 'design') {
        const card = boardRow(page, design[0].title);
        const menu = card.getByRole('button', { name: 'Действия', exact: true });
        await menu.click();
        await page.getByRole('menuitem', { name: 'Копировать ссылку', exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('menuitem', { name: 'Копировать ссылку', exact: true }).waitFor({ state: 'hidden' });
        assert.ok(await menu.evaluate(button => button === document.activeElement));
        assert.deepEqual(writes, []);
      }
      await shot(page, section + '-board-' + theme + '-' + width);
      await open(section + '?view=table');
      for (const task of tasks) {
        const row = tableRow(page, task.title);
        const cell = row.locator('td.pic-cell');
        await photo(cell, task, 'pic');
        assert.equal(await row.getByText(task.code, { exact: true }).count(), 1);
        if (!task.src) assert.equal(await cell.innerText(), '');
      }
      await shot(page, section + '-table-' + theme + '-' + width);
    }
    assert.ok(images.some(({ path, status }) => path === variants[2].missing && status === 404));
    assert.ok(images.every(({ path }) => imagePaths.has(path) || missingPaths.has(path)));
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  test('C316: фото в таблице заявок на создание изделия и переход по ID · ' + theme, async t => {
    const { page, open, writes, reads, images, errors } = await fixture(t, theme, width);
    await open('design?tab=requests');
    const table = page.locator('.dr-view').getByRole('table');
    for (const record of productRequests) {
      const cell = tableRow(table, record.title).locator('td.pic-cell');
      await photo(cell, record, 'pic');
      if (!record.src) assert.equal(await cell.innerText(), '');
    }
    assert.ok(images.some(({ path, status }) => path === variants[2].missing && status === 404));
    await shot(page, 'design-requests-' + theme + '-' + width);
    const broken = productRequests[2];
    await tableRow(table, broken.title).press('Enter');
    const hash = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
    assert.equal(hash.get('of'), 'prodreq');
    assert.equal(hash.get('open'), broken.id);
    await page.locator('aside[data-k="drawer"]').getByText(broken.title, { exact: true }).first().waitFor();
    assert.ok(reads.includes('/product-requests/' + broken.id));
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
}

test('C316: перетаскивание за миниатюру переносит только нужную задачу', async t => {
  const { page, open, design, work, writes, errors } = await fixture(t, 'light', 1440);
  for (const [section, tasks] of [['design', design], ['work', work]]) {
    await open(section + '?view=board');
    const source = boardRow(page, tasks[0].title);
    await photo(source, tasks[0], 't-pic');
    const image = source.locator('img');
    const destination = page.locator('.col[data-key="' + (section === 'design' ? 'queue' : 'done') + '"]');
    await destination.scrollIntoViewIfNeeded();
    await image.scrollIntoViewIfNeeded();
    const from = await image.boundingBox(), to = await destination.boundingBox();
    assert.ok(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 110, { steps: 10 });
    await page.mouse.up();
    await destination.locator('article.tcard').filter({ hasText: tasks[0].title }).waitFor();
    const original = page.locator('.col[data-key="' + (section === 'design' ? 'work' : 'generic') + '"]');
    await original.locator('article.tcard').filter({ hasText: tasks[1].title }).waitFor();
  }
  assert.deepEqual(writes, [
    { method: 'PATCH', api: '/design-tasks/' + design[0].id, body: { status: 'queue' } },
    { method: 'POST', api: '/work-tasks/' + work[0].id + '/done', body: null },
  ]);
  assert.deepEqual(errors, []);
});

test('C316: меню карточки закрывается отдельно от панели и снимает обработчик при уходе', async t => {
  const { page, open, writes, errors } = await fixture(t, 'light', 1440);
  const record = productRequests[0];
  const openRequest = () => open('design?tab=requests&of=prodreq&open=' + record.id);
  await openRequest();
  const drawer = page.locator('aside[data-k="drawer"]');
  const toggle = drawer.getByRole('button', { name: 'Ещё действия', exact: true });
  const menu = drawer.getByRole('menu');
  const duplicate = menu.getByRole('menuitem', { name: 'Это дубль существующего', exact: true });
  await toggle.waitFor();
  const cdp = await page.context().newCDPSession(page);
  const { result: { objectId } } = await cdp.send('Runtime.evaluate', { expression: 'document' });
  const clickBindings = async () => {
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId });
    return listeners.filter(event => event.type === 'click' && event.useCapture)
      .map(({ scriptId, lineNumber, columnNumber }) => [scriptId, lineNumber, columnNumber].join(':')).sort();
  };
  try {
    const baseline = await clickBindings();
    await toggle.press('ArrowDown');
    await duplicate.waitFor();
    assert.ok(await duplicate.evaluate(item => item === document.activeElement));
    const active = await clickBindings();
    const local = active.find(binding => !baseline.includes(binding));
    assert.ok(local, 'меню добавило capture-обработчик клика снаружи');
    assert.equal(active.length, baseline.length + 1);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await drawer.isVisible());
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok(await toggle.evaluate(button => button === document.activeElement));
    assert.deepEqual(await clickBindings(), baseline);
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });

    await openRequest();
    await toggle.click();
    await duplicate.waitFor();
    await drawer.getByText(record.title, { exact: true }).first().click();
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await drawer.isVisible());
    assert.deepEqual(await clickBindings(), baseline);

    await toggle.click();
    await menu.waitFor();
    assert.ok((await clickBindings()).includes(local));
    await open('work?view=board');
    await drawer.waitFor({ state: 'detached' });
    assert.ok(!(await clickBindings()).includes(local), 'обработчик снят при навигации в том же документе');
    await boardRow(page, 'W · ' + variants[0].title).waitFor();
  } finally {
    await cdp.detach();
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C316: Escape закрывает только верхнее окно над карточкой', async t => {
  const { page, open, writes, errors } = await fixture(t, 'dark', 1024);
  await open('design?tab=requests&of=prodreq&open=' + productRequests[0].id);
  const drawer = page.locator('aside[data-k="drawer"]');
  const toggle = drawer.getByRole('button', { name: 'Ещё действия', exact: true });
  await toggle.click();
  await drawer.getByRole('menuitem', { name: 'Это дубль существующего', exact: true }).click();
  const product = page.locator('form[role="dialog"]').filter({ hasText: 'Это дубль существующего' });
  const search = product.getByRole('combobox', { name: 'Изделие' });
  await search.waitFor();
  const nested = page.getByRole('dialog').filter({ hasText: 'Учебное подтверждение' });
  const showNested = async () => {
    await search.focus();
    await page.evaluate(async () => {
      const { modal } = await import('/db/app/ui/kit/dialog.js');
      const content = document.createElement('p');
      content.textContent = 'Проверка второго окна поверх выбора изделия';
      void modal({ title: 'Учебное подтверждение', body: content, okText: 'Подтвердить' })
        .then(result => { document.body.dataset.c316NestedResult = String(result); });
    });
    await nested.getByRole('button', { name: 'Подтвердить', exact: true }).focus();
  };

  await showNested();
  await page.keyboard.press('Escape');
  await nested.waitFor({ state: 'detached' });
  assert.ok(await product.isVisible());
  assert.ok(await drawer.isVisible());
  assert.ok(await search.evaluate(input => input === document.activeElement));
  assert.equal(await page.locator('body').getAttribute('data-c316-nested-result'), 'null');
  await showNested();
  await nested.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await nested.waitFor({ state: 'detached' });
  assert.equal(await page.locator('body').getAttribute('data-c316-nested-result'), 'true');
  assert.ok(await product.isVisible());
  assert.ok(await search.evaluate(input => input === document.activeElement));

  await page.keyboard.press('Escape');
  await product.waitFor({ state: 'detached' });
  assert.ok(await drawer.isVisible());
  assert.ok(await toggle.evaluate(button => button === document.activeElement));
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});
