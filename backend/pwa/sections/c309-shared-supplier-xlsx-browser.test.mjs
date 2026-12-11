import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4393';
const assets = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const oid = value => String(value).padStart(24, '0');
const invoiceId = oid(601), supplierId = oid(410), basketId = oid(801);
const supplierName = 'Заглушка.ру';
const lines = [
  { title: 'Труба для монтажа', qty: 6, orderedQty: 12, unit: 'м', orderLengthM: 6, grade: 'Ст3' },
  { title: '№7 · Болт', qty: 7, orderedQty: null, unit: 'шт', article: '001249' },
  { title: 'Колпачок', qty: 4, unit: 'шт', article: '001250' },
].map((line, index) => ({ id: oid(index + 1), materialId: oid(90 + index), invoiceId, supplierId, supplierName,
  num: index + 900, status: 'ordered', priceHint: 991111, ...line }));
const unrelated = { ...lines[0], id: oid(9), invoiceId: oid(999), title: 'Чужой счёт' };
const catalogue = [
  { article: '001245', materialGrade: 'Ст3', metal: 'pipe', dims: { length: 6000 } },
  { article: '001249' },
  { article: 'НЕ-ЧУЖОЙ', materialGrade: 'Чужая марка' },
].map((material, index) => ({ id: oid(190 + index), materialId: lines[index].materialId, unit: lines[index].unit, ...material }));
const sections = ['requests'];
const user = { id: oid(700), role: 'manager', sections, canMoney: true, requestCartCreate: true };

test('Кнопки счёта и корзины скачивают один XLSX-шаблон с разрешёнными позициями', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7000);
  let lookupStatus = 200, lookups = 0, downloads = 0;
  const errors = [], writes = [];
  page.on('download', () => downloads++);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
  }, user);
  const draft = { id: invoiceId, version: 3, status: 'draft', supplierId, supplierName, amount: 991111,
    requests: [...lines, unrelated, { ...unrelated, id: oid(8), invoiceId, status: 'cancelled', title: 'Отменённая' }] };
  const shared = { id: basketId, revision: 1, name: 'Заглушки', rows: [],
    linkedRequests: lines.map((row, i) => ({ ...row, qty: i === 0 ? 12 : row.qty, invoiceId: undefined, status: 'requested' })) };
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c309-test' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/stock/lookup') {
      lookups++;
      return route.fulfill({ status: lookupStatus, json: lookupStatus === 200 ? items(catalogue) : { message: 'Учебный справочник недоступен' } });
    }
    if (path === '/api/supply/invoices/' + invoiceId) return route.fulfill({ json: draft });
    if (path === '/api/supply/baskets/' + basketId) return route.fulfill({ json: shared });
    if (path === '/api/partners') return route.fulfill({ json: items([{ id: supplierId, name: supplierName }]) });
    if (!['GET', 'HEAD'].includes(req.method()) && !path.includes('/client-errors')) writes.push({ path, method: req.method() });
    return route.fulfill({ json: items([]) });
  });
  const panel = page.getByRole('dialog');
  const to = async (type, id) => {
    await page.goto(origin + '/app/#requests?view=board&of=' + type + '&open=' + id);
    await page.reload();
    await panel.waitFor();
  };
  async function download(label, evidence) {
    const action = panel.getByRole('button', { name: label, exact: true });
    await action.waitFor();
    assert.equal(await action.count(), 1);
    const started = page.waitForEvent('download');
    await action.click();
    const file = await started;
    const bytes = await readFile(await file.path());
    if (process.env.C309_XLSX_EVIDENCE) {
      await mkdir(process.env.C309_XLSX_EVIDENCE, { recursive: true });
      await file.saveAs(join(process.env.C309_XLSX_EVIDENCE, evidence + '.xlsx'));
    }
    const table = await page.evaluate(async bytes => {
      const { readTableFile } = await import('/app/core/xlsx-read.js');
      return readTableFile(new File([Uint8Array.from(bytes)], 'проверка.xlsx'));
    }, [...bytes]);
    assert.match(bytes.toString('utf8'), /t="inlineStr"[^>]*><is><t xml:space="preserve">001250<\/t>/);
    return table.split('\n').map(line => line.split('\t'));
  }
  await to('invoicecard', invoiceId);
  const countBefore = lookups;
  const fromInvoice = await download('Скачать Excel для поставщика', 'invoice');
  assert.equal(lookups - countBefore, 1, 'одна загрузка справочника');
  await to('requestcart', basketId);
  await panel.getByRole('button', { name: 'Редактировать', exact: true }).click();
  const fromCart = await download('Скачать Excel', 'basket');
  assert.deepEqual(fromInvoice[0], ['Наименование', 'Артикул', 'Единица', 'Количество', 'Марка', 'Длина хлыста, м', 'Штуки', 'Метры', 'Поставщик']);
  assert.deepEqual(fromInvoice[0], fromCart[0]);
  assert.deepEqual(fromInvoice[1], ['Труба для монтажа', '001245', 'м', '12', 'Ст3', '6', '2', '12', supplierName]);
  assert.deepEqual(fromInvoice[1], fromCart[1]);
  assert.deepEqual(fromInvoice[2], ['№7 · Болт', '001249', 'шт', '', '', '', '', '', supplierName]);
  assert.deepEqual(fromInvoice[3], ['Колпачок', '001250', 'шт', '4', '', '', '4', '', supplierName]);
  assert.equal(fromInvoice.length, 4);
  assert.doesNotMatch(JSON.stringify(fromInvoice), /991111|Чужой счёт|Чужая марка|Отменённая|№90[0-2]/);
  lookupStatus = 403;
  await to('invoicecard', invoiceId);
  const limited = await download('Скачать Excel для поставщика', 'invoice-limited');
  assert.equal(limited[1][1], '');
  assert.equal(limited[3][1], '001250');
  lookupStatus = 503;
  await to('invoicecard', invoiceId);
  await panel.getByRole('button', { name: 'Скачать Excel для поставщика', exact: true }).click();
  await page.getByText(/Не удалось скачать Excel для поставщика/i).waitFor();
  assert.equal(downloads, 3);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});
