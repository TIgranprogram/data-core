import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const serveFromStand = process.env.C280_LOCAL_ASSETS === '1';
const origin = serveFromStand ? 'http://localhost:3102' : 'http://localhost:4280';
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

async function fixture(t, { role = 'manager', requestCartCreate = true, theme = 'light', loseFirstResponse = false, catalog = stock, shared = new Map(), userId = 'c280-user', loseSharedSubmit = false, loseOrderSelection, loseMoveResponse = false, suppliers = [], initialRequests = [], priceHistory = {}, sections = ['requests'], products = [], templates = new Map(), loseTemplateResponse = false, canMoney = false, loseReturnResponse = false, invoiceMocks = new Map(), invoiceMerge, receiptMock, priceOffer, priceListMock, supplyContract, rejectStockCreate = false, testBrowser = browser } = {}) {
  const page = await testBrowser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7000);
  const requests = new Map(initialRequests.map(row => [row.id, row])), posts = [], patches = [], errors = [];
  const receipts = new Map(), submits = [], orders = [], moves = [], requestPatches = [];
  const templateSaves = [], templateCommands = [], templateReceipts = new Map();
  const invoiceWrites = [], basketPatches = [], receiptWrites = [], stockMoves = [];
  const returns = [], returnReceipts = new Map(), originsQueries = [];
  const user = { id: userId, role, requestCartCreate, displayName: 'Проверка корзины', sections, canMoney };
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
      if (serveFromStand) return route.continue();
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (invoiceMerge?.match(path)) return invoiceMerge.run({ route, path, req, url, requests });
    const invoiceMatch = /^\/api\/supply\/invoices\/([^/]+)(.*)$/.exec(path);
    if (invoiceMatch && invoiceMocks.has(invoiceMatch[1])) {
      const [, id, command] = invoiceMatch;
      const invoice = invoiceMocks.get(id);
      if (req.method() === 'GET') return route.fulfill({ json: invoice });
      const body = req.postDataJSON();
      invoiceWrites.push({ id, command, method: req.method(), body });
      if (req.method() === 'PATCH' && !command) Object.assign(invoice, body);
      return route.fulfill({ json: invoice });
    }
    if (path === '/api/incomes/lookups') return route.fulfill({ json: { companies: [{ id: 'payer', name: 'Плательщик' }] } });
    if (supplyContract && path === '/api/supply/contracts/' + supplyContract.id) return route.fulfill({ json: supplyContract });
    if (path === '/api/supply/contracts') return route.fulfill({ json: items(supplyContract ? [supplyContract] : []) });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (priceListMock && path === '/api/supply/catalog/counts') return route.fulfill({ json: priceListMock.counts });
    if (priceListMock && path === '/api/supply/catalog/items') return route.fulfill({ json: priceListMock.list(url.searchParams) });
    if (priceOffer && path === '/api/supply/catalog/counts') return route.fulfill({ json: {
      suppliers: [], categories: [], noCategory: 1, unmatched: priceOffer.materialId ? 0 : 1,
    } });
    if (priceOffer && path === '/api/supply/catalog/items') return route.fulfill({ json: items([priceOffer]) });
    if (priceOffer && path === '/api/supply/catalog/items/' + priceOffer.id) {
      if (req.method() === 'PATCH') {
        const update = req.postDataJSON();
        patches.push({ offerId: priceOffer.id, body: update });
        Object.assign(priceOffer, update);
      }
      return route.fulfill({ json: priceOffer });
    }
    if (priceOffer && path === '/api/stock/items' && req.method() === 'GET') {
      const search = (url.searchParams.get('search') || '').toLocaleLowerCase('ru');
      return route.fulfill({ json: items(catalog.filter(row => [row.name, row.article].some(value => value?.toLocaleLowerCase('ru').includes(search)))) });
    }
    if (path === '/api/stock/items' && req.method() === 'POST') {
      const body = req.postDataJSON();
      const item = { ...material(8, body.name, body.unit, body.article, body.categoryName), quantity: 0 };
      patches.push({ create: body, createOnly: url.searchParams.get('createOnly') });
      if (rejectStockCreate) return route.fulfill({ status: 409, json: { message: 'Позиция уже существует' } });
      catalog.push(item);
      return route.fulfill({ json: item });
    }
    if (/^\/api\/stock\/items\/[^/]+\/move$/.test(path) && req.method() === 'POST') {
      stockMoves.push({ path, ...req.postDataJSON() });
      const item = catalog.find(row => path.endsWith(`/${row.id}/move`));
      return route.fulfill({ json: item });
    }
    if (/^\/api\/stock\/items\/[^/]+\/ordered$/.test(path) && req.method() === 'GET') {
      return route.fulfill({ json: { open: [], inTransit: 0, suppliers: [] } });
    }
    const stockItem = /^\/api\/stock\/items\/([^/]+)$/.exec(path);
    if (stockItem && req.method() === 'GET') {
      const item = catalog.find(row => (row.materialId || row.id) === stockItem[1]);
      return route.fulfill(item ? { json: item } : { status: 404 });
    }
    if (path.startsWith('/api/stock/items/') && req.method() === 'PATCH') {
      const id = path.slice('/api/stock/items/'.length), body = req.postDataJSON();
      patches.push({ id, body });
      const material = catalog.find(row => (row.materialId || row.id) === id);
      if (!material) return route.fulfill({ status: 404 });
      Object.assign(material, { ...body, dims: { ...material.dims, ...body.dims } });
      return route.fulfill({ json: material });
    }
    if (path === '/api/stock/lookup') {
      const q = (url.searchParams.get('search') || url.searchParams.get('q') || '').toLowerCase();
      return route.fulfill({ json: items(catalog.filter(row => (row.name + ' ' + row.article).toLowerCase().includes(q))) });
    }
    if (path === '/api/partners' && url.searchParams.get('type') === 'supplier') return route.fulfill({ json: items(suppliers) });
    const prices = /^\/api\/materials\/([^/]+)\/prices$/.exec(path);
    if (prices) return route.fulfill({ json: items(priceHistory[prices[1]] || []) });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (path.startsWith('/api/showcase/')) {
      const row = products.find(product => path === '/api/showcase/' + product.id);
      if (row) return route.fulfill({ json: row });
    }
    const templateList = '/api/supply/basket-templates';
    if (path === templateList + '/products') {
      const matches = (url.searchParams.get('search') || '').toLocaleLowerCase('ru');
      return route.fulfill({ json: items(products.filter(row => (row.sku + ' ' + row.name).toLocaleLowerCase('ru').includes(matches))) });
    }
    if (path === templateList) return route.fulfill({ json: items([...templates.values()]
      .filter(template => template.productId === url.searchParams.get('productId'))) });
    if (path.startsWith(templateList + '/')) {
      const [id, action] = path.slice(templateList.length + 1).split('/');
      const template = templates.get(id);
      if (!template) return route.fulfill({ status: 404 });
      if (action === 'preview') {
        const qty = Number(url.searchParams.get('qty'));
        return route.fulfill({ json: { qty, templateRevision: template.revision, warnings: ['Сверка рассчитана по текущему остатку'],
          rows: template.rows.map(row => ({ ...row, qty: row.qty * qty / template.baseQty, shortageQty: 1 })) } });
      }
      if (action === 'order') {
        const command = req.postDataJSON();
        templateCommands.push(command);
        if (templateReceipts.has(command.operationId)) return route.fulfill({ json: templateReceipts.get(command.operationId) });
        const requestIds = template.rows.map((row, i) => {
          const id = 'template-request-' + templateReceipts.size + '-' + i;
          requests.set(id, { ...row, id, status: 'ordered', title: row.name, qty: row.qty * command.qty / template.baseQty });
          return id;
        });
        const receipt = { operationId: command.operationId, requestIds, invoiceIds: [], basketId: 'purchase-' + templateReceipts.size };
        templateReceipts.set(command.operationId, receipt);
        if (loseTemplateResponse && templateCommands.length === 1) return route.fulfill({ status: 504, json: { message: 'Сервер записал запрос, но ответ потерян' } });
        return route.fulfill({ json: receipt });
      }
    }
    if (path === '/api/supply/baskets') {
      if (req.method() === 'GET') return route.fulfill({ json: items([...shared.values()]) });
      const { rows, clientUid, name, productId } = req.postDataJSON();
      assert.match(clientUid, /^[\da-f-]{36}$/i);
      const product = products.find(item => item.id === productId);
      const basket = { id: `c301-${shared.size + 1}`, state: 'draft', revision: 1, rows, name, productId,
        productName: product?.name, productSku: product?.sku };
      shared.set(basket.id, basket);
      return route.fulfill({ status: 201, json: basket });
    }
    if (path === '/api/supply/baskets/request-move' && req.method() === 'POST') {
      const body = req.postDataJSON();
      moves.push(body);
      if (body.newBasketUid) {
        const id = 'collect-' + body.newBasketUid;
        if (!shared.has(id)) {
          shared.set(id, { id, revision: 1, rows: [], linkedRequests: body.requestIds.map(id => requests.get(id)) });
          if (loseMoveResponse) return route.fulfill({ status: 504, json: { message: 'Ответ переноса потерян' } });
        }
        return route.fulfill({ json: { targetId: id, requestIds: body.requestIds } });
      }
      const source = body.source && shared.get(body.source.id);
      const target = body.target && shared.get(body.target.id);
      if ((source && source.revision !== body.source.revision) || (target && target.revision !== body.target.revision)) {
        return route.fulfill({ status: 409, json: { message: 'Корзина была изменена' } });
      }
      const linked = body.requestIds.map(id => requests.get(id));
      if (source) shared.set(source.id, { ...source, revision: source.revision + 1,
        linkedRequests: source.linkedRequests.filter(row => !body.requestIds.includes(row.id)) });
      if (target) shared.set(target.id, { ...target, revision: target.revision + 1,
        linkedRequests: [...(target.linkedRequests || []), ...linked] });
      return route.fulfill({ json: { requestIds: body.requestIds } });
    }
    if (path.startsWith('/api/supply/baskets/')) {
      const [id, action] = path.slice('/api/supply/baskets/'.length).split('/');
      if (action === 'return-order') {
        const body = req.postDataJSON();
        const { operationId, detachInvoice } = body;
        returns.push({ id, ...body });
        if (returnReceipts.has(operationId)) return route.fulfill({ json: returnReceipts.get(operationId) });
        const rows = [...requests.values()].filter(row => row.basketOrder?.id === id && row.basketOrder.operationId === operationId);
        if (!rows.length || rows.some(row => {
          const preview = row.basketOrder.returnWithDetach;
          const confirmed = preview && detachInvoice?.id === preview.invoiceId && detachInvoice.version === preview.version;
          return row.status !== 'ordered' || (!row.basketOrder.canReturn && !confirmed);
        })) {
          return route.fulfill({ status: 409, json: { message: 'Корзина изменилась' } });
        }
        const linkedRequests = rows.map(row => ({ ...row, status: 'requested', invoiceId: undefined, invoiceNo: undefined, invoiceDate: undefined, basketOrder: undefined }));
        linkedRequests.forEach(row => requests.set(row.id, row));
        shared.set(id, { id, revision: 3, name: rows[0].basketOrder.name, rows: [], linkedRequests });
        const receipt = { basketId: id, operationId, requestIds: linkedRequests.map(row => row.id) };
        returnReceipts.set(operationId, receipt);
        if (loseReturnResponse) return route.fulfill({ status: 504, json: { message: 'Ответ о возврате потерян' } });
        return route.fulfill({ json: receipt });
      }
      if (action === 'submit') {
        submits.push(req.postDataJSON());
        if (receipts.has(id)) return route.fulfill({ json: receipts.get(id) });
      }
      if (action === 'order') {
        const body = req.postDataJSON();
        orders.push(body);
        assert.match(body.operationId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
        if (receipts.has(body.operationId)) return route.fulfill({ json: receipts.get(body.operationId) });
        const saved = shared.get(id);
        if (!saved || saved.revision !== body.revision) {
          return route.fulfill({ status: 409, json: { message: 'Корзина была изменена' } });
        }
        const selected = row => body.selection === 'all'
          || (body.selection === 'unassigned' ? !row.supplierId : body.selection === 'supplier' && row.supplierId === body.supplierId);
        const catalogSelection = (row, index) => body.selection === 'catalog' ? index === body.rowIndex : selected(row);
        const chosen = saved.rows.filter(catalogSelection);
        const left = saved.rows.filter((row, index) => !catalogSelection(row, index));
        const linked = saved.linkedRequests || [];
        const chosenLinks = linked.filter(row => body.selection === 'requests' ? body.requestIds.includes(row.id) : selected(row));
        const remainingLinks = linked.filter(row => !chosenLinks.includes(row));
        assert.deepEqual(body.requestIds || [], chosenLinks.map(row => row.id));
        assert.deepEqual(body.items, chosen.map(({ materialId, qty, supplierId }) => ({ materialId, qty, ...(supplierId ? { supplierId } : {}) })));
        const requestIds = body.items.map(line => {
          const row = saved.rows.find(item => item.materialId === line.materialId);
          const created = { ...row, id: 'ordered-' + row.materialId, title: row.name, status: 'ordered' };
          requests.set(created.id, created);
          return created.id;
        });
        for (const row of chosenLinks) {
          requests.set(row.id, { ...requests.get(row.id), status: 'ordered' });
          requestIds.push(row.id);
        }
        const invoiceIds = [...new Set([...chosen, ...chosenLinks].map(row => row.supplierId).filter(Boolean))].map(id => 'invoice-' + id);
        const receipt = { operationId: body.operationId, revision: body.revision + 1,
          remaining: left.length + remainingLinks.length, requestIds, invoiceIds };
        receipts.set(body.operationId, receipt);
        if (receipt.remaining) shared.set(id, { ...saved, revision: receipt.revision, rows: left, linkedRequests: remainingLinks });
        else shared.delete(id);
        if (body.selection === loseOrderSelection) return route.fulfill({ status: 504, json: { message: 'Ответ потерян после записи' } });
        return route.fulfill({ json: receipt });
      }
      const basket = shared.get(id);
      if (!basket) return route.fulfill({ status: 404, json: { message: 'Корзина не найдена' } });
      if (req.method() === 'GET') return route.fulfill({ json: basket });
      if (req.method() === 'DELETE') {
        if (Number(url.searchParams.get('revision')) !== basket.revision) return route.fulfill({ status: 409, json: { message: 'Корзина была изменена' } });
        shared.delete(id);
        return route.fulfill({ status: 204 });
      }
      const body = req.postDataJSON();
      if (body.revision !== basket.revision) return route.fulfill({ status: 409, json: { message: 'Корзина была изменена' } });
      if (action === 'save-template') {
        templateSaves.push(body);
        const id = basket.id + '-template-' + basket.revision + '-' + body.baseQty;
        const product = products.find(item => item.id === basket.productId);
        if (!templates.has(id)) templates.set(id, { id, revision: 1, productId: basket.productId, name: basket.name || product?.name,
          baseQty: body.baseQty, rows: structuredClone(basket.rows) });
        return route.fulfill({ json: templates.get(id) });
      }
      if (req.method() === 'PATCH') {
        basketPatches.push(body);
        const { linkedEdits = [], ...changes } = body;
        const next = { ...basket, ...changes, revision: basket.revision + 1 };
        if (linkedEdits.length) next.linkedRequests = (basket.linkedRequests || []).flatMap(row => {
          const edit = linkedEdits.find(item => item.requestId === row.id);
          if (!edit) return [row];
          if (edit.detach) return [];
          const supplier = suppliers.find(item => item.id === edit.supplierId);
          const saved = { ...row, ...(edit.qty === undefined ? {} : { qty: edit.qty }),
            ...(Object.hasOwn(edit, 'supplierId') ? { supplierId: edit.supplierId, supplierName: supplier?.name || '' } : {}) };
          requests.set(row.id, saved);
          return [saved];
        });
        if (Object.hasOwn(body, 'productId')) {
          const product = products.find(item => item.id === body.productId);
          next.productName = product?.name;
          next.productSku = product?.sku;
        }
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
    if (receiptMock && path === list + '/' + receiptMock.id) return route.fulfill({ json: receiptMock });
    if (receiptMock && path === list + '/' + receiptMock.id + '/receive' && req.method() === 'POST') {
      const body = req.postDataJSON();
      receiptWrites.push(body);
      if (receiptWrites.length === 1) return route.fulfill({ status: 503, json: { message: 'Тест потери ответа' } });
      const received = { ...receiptMock, receivedQty: body.qty, qty: receiptMock.qty - body.qty };
      requests.set(received.id, received);
      const invoice = invoiceMocks.get(encodeURIComponent(receiptMock.invoiceId));
      if (invoice) invoice.requests = invoice.requests.map(row => row.id === received.id ? received : row);
      return route.fulfill({ json: received });
    }
    if (path.startsWith(list + '/') && req.method() === 'PATCH') {
      const id = path.slice(list.length + 1);
      const body = req.postDataJSON();
      requestPatches.push({ id, body });
      const row = requests.get(id);
      const partner = suppliers.find(supplier => supplier.id === body.supplierId);
      const saved = { ...row, supplierId: body.supplierId ?? null, supplierName: partner?.name || '' };
      requests.set(id, saved);
      for (const [basketId, basket] of shared) {
        if (basket.linkedRequests?.some(item => item.id === id)) {
          shared.set(basketId, { ...basket, linkedRequests: basket.linkedRequests.map(item => item.id === id ? saved : item) });
        }
      }
      return route.fulfill({ json: saved });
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
      if (first && loseFirstResponse === 'broken-json') return route.fulfill({ status: 201, contentType: 'application/json', body: '{' });
      if (first) return route.fulfill({ status: 500, json: { message: 'Ответ потерян после записи первой строки' } });
      return route.fulfill({ status: 201, json: items(rows) });
    }
    if (path === list) {
      const status = url.searchParams.get('status');
      const origins = url.searchParams.get('basketOrigins') === '1';
      originsQueries.push({ status, origins });
      const hidden = url.searchParams.get('excludeBaskets') === '1'
        ? new Set([...shared.values()].flatMap(basket => (basket.linkedRequests || []).map(row => row.id))) : new Set();
      const rows = [...requests.values()].filter(row => !hidden.has(row.id) && (!status || status.split(',').includes(row.status)));
      return route.fulfill({ json: items(origins ? rows : rows.map(row => ({ ...row, basketOrder: undefined }))) });
    }
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  return { page, requests, posts, patches, errors, invoiceWrites, basketPatches, receiptWrites, stockMoves, submits, orders, moves, requestPatches, templateSaves, templateCommands, returns, originsQueries };
}

async function enter(page) {
  await page.getByRole('button', { name: 'Из каталога', exact: true }).click();
  return page.getByRole('dialog');
}

const add = (panel, item) => panel.getByRole('button', { name: 'В корзину: ' + item.name, exact: true }).click();
const quantity = (panel, item) => panel.getByLabel('Количество: ' + item.name, { exact: true });
const btn = (panel, name) => panel.getByRole('button', { name, exact: true });
async function saveBasketToBoard(panel, page) {
  await btn(panel, 'Сохранить на доске').click();
  await btn(page.locator('.modal'), 'Сохранить').click();
}
async function shot(page, file) {
  const dir = process.env.C280_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, file + '.png'), animations: 'disabled' });
}

async function assertCatalogFits(panel, table, controls) {
  await table.evaluate(async () => { await document.fonts.ready; });
  await table.waitFor({ state: 'visible' });
  await (await table.elementHandle()).waitForElementState('stable');
  const clip = await table.evaluate(node => {
    const wrap = node.parentElement;
    const { left } = wrap.getBoundingClientRect();
    return { left, right: left + wrap.clientWidth, overflow: wrap.scrollWidth - wrap.clientWidth };
  });
  assert.ok(clip.overflow <= 1, 'каталог шире видимой области: ' + clip.overflow + ' px');
  const headers = await table.getByRole('columnheader').all();
  for (const control of [...headers, ...controls]) {
    const box = await control.boundingBox();
    assert.ok(box && box.x >= clip.left - 1 && box.x + box.width <= clip.right + 1,
      'элемент обрезан в панели при ' + (await panel.boundingBox()).width + ' px');
  }
  for (const header of headers) await assertTextWithinCell(header);
}

async function assertTextWithinCell(locator) {
  const problem = await locator.evaluate(node => {
    const rect = node.closest('td, th').getBoundingClientRect();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      for (const match of walker.currentNode.textContent.matchAll(/\S+/gu)) {
        range.setStart(walker.currentNode, match.index);
        range.setEnd(walker.currentNode, match.index + match[0].length);
        const parts = [...range.getClientRects()];
        if (parts.length !== 1 || parts.some(part =>
          part.left < rect.left - 1 || part.right > rect.right + 1 || part.top < rect.top - 1 || part.bottom > rect.bottom + 1)) return match[0];
      }
    }
    return null;
  });
  assert.equal(problem, null, 'слово разбито или выходит за ячейку: ' + (await locator.innerText()));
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

const buildingProfile = (id, description, quantity, dims = { length: 3000 }) => ({
  ...material(id, 'Профиль строительный ' + description, 'шт', 'ПР-' + id, 'Металл'),
  typeName: 'Профиль строительный', quantity, dims,
});

function profileAxis(panel, name, selectName = name) {
  const group = panel.getByRole('group', { name, exact: true });
  const select = panel.getByRole('combobox', { name: selectName, exact: true });
  return {
    options: async () => await group.count()
      ? group.locator('button:not(:disabled)').evaluateAll(nodes => nodes.map(node => node.lastChild.textContent))
      : select.locator('option').allTextContents(),
    choose: async label => await group.count() ? btn(group, label).click() : select.selectOption({ label }),
    value: async () => await group.count() ? group.locator('[aria-pressed=true]').getAttribute('data-key') : select.inputValue(),
    count: async () => (await group.count()) + (await select.count()),
  };
}

for (const theme of ['light', 'dark']) test('C315: профили · прямой выбор, смена сечения и сохранение строк · ' + theme, async t => {
  const dims = (width, thickness, length = 3000) => ({ width, height: 40, thickness, length });
  const profile = (id, label, size, color) => ({
    ...buildingProfile(id, label, 7, size), color, photo: { url: '/uploads/c315-' + id + '.svg' },
  });
  const first = profile(41, 'ПН Объект', dims(50, 0.5), 'белый');
  const second = profile(42, 'ПН Объект', dims(50, 0.5), 'чёрный');
  const other = profile(43, 'ПН Объект 60', dims(60, 0.8), 'серый');
  const economy = buildingProfile(46, 'ПН 50×40 эконом', 0, {});
  const catalog = [first, second, other, profile(44, 'ПН Складское исполнение', dims(60, 0.5)),
    profile(45, 'ПН Объект длинный', dims(50, 0.8, 4000)), economy];
  const shared = new Map();
  const { page, errors } = await fixture(t, { theme, catalog, shared });
  await page.route('**/uploads/c315-*.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="' +
      (route.request().url().endsWith('-41.svg') ? 'silver' : 'black') + '"/></svg>' }));
  let lookups = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/stock/lookup') lookups++; });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Профили\s/u }).click();
  const group = name => panel.getByRole('group', { name, exact: true });
  const size = group('Сечение, мм'), wall = group('Толщина, мм'), length = group('Длина, мм');
  const table = panel.getByRole('table', { name: 'Товары каталога' });
  const row = item => table.getByRole('row').filter({ hasText: 'Арт. ' + item.article });
  const query = panel.getByLabel('Поиск по каталогу', { exact: true });
  await table.waitFor();
  assert.equal(lookups, 1);
  assert.equal(await panel.getByRole('combobox', { name: 'Толщина, мм', exact: true }).count(), 0);
  await query.fill('Объект');
  await panel.getByText('Подходит: 4 позиции', { exact: true }).waitFor();
  await query.clear();
  await qtyIn(first).fill('3');
  await btn(size, '50×40').focus();
  await page.keyboard.press('Space');
  assert.equal(await btn(size, '50×40').getAttribute('aria-pressed'), 'true');
  assert.ok(await btn(size, '50×40').evaluate(node => document.activeElement === node && node.matches(':focus-visible')));
  const controlTop = () => btn(panel, 'Сбросить фильтры').evaluate(node => node.getBoundingClientRect().top);
  const top = await controlTop();
  await row(economy).waitFor();
  await btn(wall, '0,50').click();
  await row(economy).waitFor({ state: 'hidden' });
  assert.equal(await panel.getByText('Подходит: 2 позиции', { exact: true }).count(), 1);
  await btn(length, '3000').click();
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    await assertCatalogFits(panel, table, [row(first).getByText(first.name, { exact: true }),
      row(first).getByText(/Арт\. ПР-41/), qtyIn(first), btn(row(first), 'В корзину: ' + first.name)]);
    await shot(page, 'c315-profile-short-' + theme + '-' + width);
  }
  await query.fill('Объект');
  await query.press('Enter');
  await btn(size, '60×40').focus();
  await page.keyboard.press('Enter');
  assert.equal(await controlTop(), top, 'панель фильтров осталась на месте');
  assert.equal(await btn(wall, 'Все').getAttribute('aria-pressed'), 'true', '0,50 есть вне поиска, но для выдачи несовместима');
  assert.equal(await btn(wall, '0,50').isDisabled(), true);
  assert.equal(await btn(length, '3000').getAttribute('aria-pressed'), 'true', 'общая длина сохранена');
  await row(other).waitFor();
  assert.ok(await btn(size, '60×40').evaluate(node => document.activeElement === node));
  await btn(size, '50×40').click();
  assert.equal(await qtyIn(first).inputValue(), '3');
  assert.equal(await qtyIn(second).inputValue(), '1');
  for (const item of [first, second]) {
    const img = row(item).locator('img');
    assert.ok(await img.evaluate(async node => { await node.decode(); return node.naturalWidth > 0; }));
    assert.ok(await img.getAttribute('src').then(url => url.endsWith(item.photo.url)));
    await btn(row(item), 'В корзину: ' + item.name).click();
  }
  await query.fill('неттакогопрофиля');
  await panel.getByText('Ничего не найдено', { exact: true }).waitFor();
  assert.equal(await panel.getByText('Подходит: 0 позиций', { exact: true }).count(), 1);
  await btn(panel, 'Сбросить фильтры').click();
  assert.ok(await btn(panel, 'Сбросить фильтры').evaluate(node => document.activeElement === node));
  assert.equal(await table.getByRole('row').count(), catalog.length + 1);
  assert.equal(lookups, 1, 'фильтры и добавление не повторяют загрузку каталога');
  await btn(panel, 'Корзина (2)').click();
  const done = page.waitForEvent('download');
  await btn(panel, 'Скачать Excel').click();
  const xml = await sheetFrom(await done);
  assert.match(xml, /<row r="2">.*ПР-41.*<c r="D2"><v>3<\/v>/u);
  assert.match(xml, /<row r="3">.*ПР-42.*<c r="D3"><v>1<\/v>/u);
  await saveBasketToBoard(panel, page);
  await panel.waitFor({ state: 'hidden' });
  const saved = [...shared.values()][0];
  assert.deepEqual(saved.rows.map(({ materialId, qty }) => [materialId, qty]), [[first.id, 3], [second.id, 1]]);
  await page.reload();
  await btn(page.getByRole('region', { name: 'Формировать' }), 'Открыть и редактировать корзину').click();
  const review = panel.getByRole('table', { name: 'Корзина', exact: true });
  for (const [item, amount] of [[first, '3'], [second, '1']]) {
    const line = review.getByRole('row').filter({ hasText: 'Арт. ' + item.article });
    assert.equal(await line.getByRole('textbox').inputValue(), amount);
  }
  assert.deepEqual(errors, []);

  function qtyIn(item) { return row(item).getByLabel('Количество: ' + item.name, { exact: true }); }
});

test('C315: профили · длинный и смешанный наборы оставляют один список на ось', async t => {
  const catalog = Array.from({ length: 9 }, (_, i) => buildingProfile(60 + i, 'ПН 0,5 · ' + i, 1,
    { width: i < 5 ? 50 : 60, height: 40, thickness: i === 8 ? undefined : 0.5 + i / 10, length: 3000 + i * 100 }));
  catalog[8].name = 'Профиль строительный ПН 60×40×0,7 запасная запись';
  const missing = buildingProfile(69, 'ПН без обмера стенки', 1, { width: 60, height: 40, length: 3800 });
  const { page } = await fixture(t, { catalog: [...catalog, missing] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Профили\s/u }).click();
  const size = panel.getByRole('group', { name: 'Сечение, мм', exact: true });
  const wall = panel.getByRole('combobox', { name: 'Толщина, мм', exact: true });
  const length = panel.getByRole('combobox', { name: 'Длина, мм', exact: true });
  assert.equal(await panel.getByRole('group', { name: 'Толщина, мм', exact: true }).count(), 0);
  assert.equal(await panel.getByRole('group', { name: 'Длина, мм', exact: true }).count(), 0);
  assert.deepEqual(await length.locator('option').allTextContents(), ['Все', ...catalog.map((_, i) => String(3000 + i * 100))]);
  await length.selectOption('3800');
  assert.equal(await length.inputValue(), '3800');
  await length.focus();
  await shot(page, 'c315-profile-long');
  await btn(size, '60×40').click();
  assert.equal(await length.inputValue(), '3800');
  assert.ok(await wall.locator('option', { hasText: '0,70' }).count(), 'доступен прежний разбор исторической строки');
  const table = panel.getByRole('table', { name: 'Товары каталога' });
  await table.getByText(catalog[8].name, { exact: true }).waitFor();
  const unknown = table.getByText(missing.name, { exact: true });
  await unknown.waitFor();
  await wall.selectOption('0.7');
  await unknown.waitFor({ state: 'hidden' });
  await wall.selectOption('');
  await unknown.waitFor();
});

test('C315: профили · исчезнувший после обновления размер не оставляет скрытый фильтр', async t => {
  const profile = (id, width) => buildingProfile(id, 'ПН образец ' + width, 1, { width, height: 40, thickness: 0.5 });
  const changed = profile(21, 50);
  const { page } = await fixture(t, { catalog: [changed, profile(22, 60), profile(23, 70)], sections: ['requests', 'stock'] });
  let lookups = 0;
  await page.route('**/api/stock/lookup?*', route => {
    if (++lookups === 2) changed.dims.width = 55;
    return route.fallback();
  });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Профили\s/u }).click();
  const size = panel.getByRole('group', { name: 'Сечение, мм', exact: true });
  await btn(size, '50×40').click();
  await btn(panel, changed.name + ' · 50×40').click();
  await btn(panel, 'Редактировать').click();
  await panel.getByRole('textbox', { name: /Короткое название/ }).fill('Профиль строительный ПН обновлён');
  await btn(panel, 'Сохранить').click();
  await btn(size, '55×40').waitFor();
  await btn(panel, 'Профиль строительный ПН обновлён · 55×40').waitFor();
  assert.equal(await btn(size, '50×40').count(), 0);
  assert.equal(await btn(size, 'Все').getAttribute('aria-pressed'), 'true');
  await panel.getByText('Подходит: 3 позиции', { exact: true }).waitFor();
});

for (const theme of ['light', 'dark']) test('C309: профили · совместимые фильтры, клавиатура и корзина · ' + theme, async t => {
  const economy = buildingProfile(21, 'ПН 28х27 эконом · дл=3.0м', 0);
  const target = buildingProfile(22, 'ПС 50х50 х0,60 · дл=3.0м', 7);
  const catalog = [economy, target,
    buildingProfile(23, 'ПН 28 x 27 x 0,45 · дл=3.0м', 4),
    buildingProfile(24, 'ПС 50×50×0,45 · дл=3.0м', 0),
    buildingProfile(25, 'ПС 75×50×0,50 · дл=3.0м', 3),
    buildingProfile(26, 'ПН 100х40 х0,60 · дл=3.0м', 0)];
  const { page, posts, errors } = await fixture(t, { theme, catalog });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Профили\s/u }).click();
  const table = panel.getByRole('table', { name: 'Товары каталога' });
  const by = name => panel.getByRole('combobox', { name, exact: true });
  const types = by('Тип профиля'), sizes = profileAxis(panel, 'Сечение, мм', 'Сечение'), thickness = profileAxis(panel, 'Толщина, мм');
  const names = control => control.locator('option').allTextContents();
  assert.deepEqual(await names(types), ['Все', 'ПН', 'ПС']);
  assert.deepEqual(await sizes.options(), ['Все', '28×27', '50×50', '75×50', '100×40']);
  assert.deepEqual(await thickness.options(), ['Все', '0,45', '0,50', '0,60']);
  assert.equal(await profileAxis(panel, 'Длина, мм').count(), 0);
  assert.equal(await table.getByText(economy.name, { exact: true }).count(), 1);
  await types.focus();
  await page.keyboard.press('End');
  assert.equal(await types.inputValue(), 'ПС');
  assert.equal(await types.evaluate(node => document.activeElement === node), true);
  assert.deepEqual(await sizes.options(), ['Все', '50×50', '75×50']);
  await sizes.choose('50×50');
  assert.deepEqual(await thickness.options(), ['Все', '0,45', '0,60']);
  await thickness.choose('0,60');
  await by('Наличие').selectOption('in');
  await by('Сортировка').selectOption('thickness');
  assert.equal(await table.locator('tbody tr').count(), 1);
  await table.getByText(target.name, { exact: true }).waitFor();
  await panel.getByLabel('Поиск по каталогу', { exact: true }).fill('ПР-22');
  await table.getByText(target.name, { exact: true }).waitFor();
  assert.equal(await sizes.value(), '50×50');
  await shot(page, 'c309-profile-filters-' + theme);
  await quantity(panel, target).fill('3');
  await add(panel, target);
  assert.equal(await table.getByLabel('В корзине: ' + target.name, { exact: true }).inputValue(), '3');
  await shot(page, 'c309-profile-cart-' + theme);
  await btn(panel, 'Сбросить фильтры').click();
  assert.equal(await table.locator('tbody tr').count(), catalog.length);
  assert.equal(await types.inputValue(), '');
  assert.equal(await by('Сортировка').inputValue(), 'name');
  assert.equal(await panel.getByLabel('Поиск по каталогу', { exact: true }).inputValue(), '');
  await btn(panel, 'Корзина (1)').click();
  await panel.getByText(target.name, { exact: true }).waitFor();
  assert.equal(await panel.getByText(economy.name, { exact: true }).count(), 0);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C309: профили · характеристики приоритетны, разные длины и толщины сортируются численно', async t => {
  const a = buildingProfile(21, 'ПН 100×50×0,2 · дл=12 м', 0, { width: 90, height: 45, thickness: 0.9, length: 12000 });
  const b = buildingProfile(22, 'ПП 60 x 27 x 0,12 · дл=3 м', 3, {});
  const c = { ...buildingProfile(23, 'CD 42×26×0,45 (описание)', 1, { length: 950 }),
    typeName: 'ПП', assortment: '60×27×0,55' };
  const { page, errors } = await fixture(t, { catalog: [a, b, c] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Профили\s/u }).click();
  const by = name => panel.getByRole('combobox', { name, exact: true });
  assert.deepEqual(await by('Тип профиля').locator('option').allTextContents(), ['Все', 'ПН', 'ПП']);
  assert.deepEqual(await profileAxis(panel, 'Сечение, мм', 'Сечение').options(), ['Все', '60×27', '90×45']);
  assert.deepEqual(await profileAxis(panel, 'Толщина, мм').options(), ['Все', '0,12', '0,55', '0,90']);
  const length = profileAxis(panel, 'Длина, мм');
  assert.deepEqual(await length.options(), ['Все', '950', '3000', '12000']);
  const body = panel.getByRole('table', { name: 'Товары каталога' }).locator('tbody');
  await by('Сортировка').selectOption('length');
  const rowNames = () => body.locator('tr td:first-child strong').allTextContents();
  assert.deepEqual(await rowNames(), [c.name, b.name, a.name]);
  await by('Сортировка').selectOption('thickness');
  assert.deepEqual(await rowNames(), [b.name, c.name, a.name]);
  await length.choose('3000');
  await body.getByText(b.name, { exact: true }).waitFor();
  assert.equal(await body.locator('tr').count(), 1);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C280: иллюстрации семейств металлопроката и расположение отрезного круга · ' + theme, async t => {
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
  for (const [i, category] of ['Крепёж', 'Фурнитура', 'Инструменты', 'Оснастка', 'Измерение', 'Безопасность'].entries()) {
    catalog.push(material(40 + i, 'Образец ' + i, 'шт', 'К-' + i, category));
  }
  const { page, errors } = await fixture(t, { catalog, theme });
  const panel = await enter(page);
  const shelf = panel.locator('.k-catalog-shelves > section').filter({ has: page.getByRole('heading', { name: 'Металлопрокат', exact: true }) });
  await shelf.waitFor();
  assert.equal(await shelf.getByRole('button').count(), products.length + 2);
  const shelves = panel.locator('.k-catalog-shelves');
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 1000 });
    const layout = await shelves.evaluate(root => Array.from(root.children, group => ({
      width: group.getBoundingClientRect().width,
      count: group.querySelector('.k-tilegrid').childElementCount,
      overflow: group.scrollWidth > group.clientWidth + 1,
      artHeight: group.querySelector('.k-tile-art').getBoundingClientRect().height,
      total: root.clientWidth,
    })));
    assert.deepEqual(layout.map(group => group.count).sort((a, b) => a - b), [1, 2, 4, products.length + 2]);
    assert.ok(layout.every(group => Math.abs(group.width - group.total) < 2 && !group.overflow && group.artHeight < 130));
    if (width === 900) await shelves.locator('section').last().scrollIntoViewIfNeeded();
    await shot(page, 'catalog-shelves-' + theme + '-' + width);
  }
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
  const counter = panel.getByLabel('В корзине: ' + stock[0].name, { exact: true });
  await counter.fill('5');
  await counter.press('Enter');
  const selectedRow = panel.getByRole('row').filter({ hasText: stock[0].name });
  assert.equal(await selectedRow.getByLabel('В корзине: ' + stock[0].name, { exact: true }).inputValue(), '5');
  assert.doesNotMatch(await selectedRow.locator('td').first().innerText(), /В корзине:/);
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
  await btn(panel, 'Добавить позицию').click();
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
  await btn(page, 'Скрыть позиции: Без поставщика').waitFor();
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
  await saveBasketToBoard(panel, author.page);
  await panel.waitFor({ state: 'hidden' });
  assert.equal(new URLSearchParams(new URL(author.page.url()).hash.split('?')[1]).has('new'), false);
  const card = page => page.getByRole('region', { name: 'Формировать' }).locator('[data-supply-basket]');
  await card(author.page).getByText(stock[0].name, { exact: false }).waitFor();
  assert.equal(author.posts.length, 0);
  await partner.page.reload();
  await btn(card(partner.page), 'Открыть и редактировать корзину').click();
  const editor = partner.page.locator('.drawer').last();
  await quantity(editor, stock[0]).fill('7');
  await btn(editor, 'Убрать: ' + stock[1].name).click();
  await btn(editor, 'Сохранить корзину').click();
  await editor.getByText(/^7 м(?: · |$)/).waitFor();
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

for (const theme of ['light', 'dark']) test('C280/C315: один сортамент, остатки по мойке и закупка целыми трубами через корзину · ' + theme, async t => {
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
  const { page, posts, errors } = await fixture(t, { catalog, theme });
  let lookups = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/stock/lookup') lookups++; });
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
  const length = panel.getByRole('group', { name: 'Длина хлыста: ' + profile, exact: true });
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
  await btn(panel, 'Добавить позицию').click();
  await toggle.click();
  const pieces = panel.getByLabel('Штуки: ' + profile, { exact: true });
  const metres = panel.getByLabel('Метры: ' + profile, { exact: true });
  assert.equal(await btn(length, '2 м').getAttribute('aria-pressed'), 'true');
  await stockBalance('Мытые', 8);
  await stockBalance('Немытые', 10);
  await stockTotals(9, 18);
  await metres.fill('7');
  assert.equal(await pieces.inputValue(), '4');
  await btn(length, '4 м').focus();
  await page.keyboard.press('Space');
  assert.equal(await btn(length, '4 м').getAttribute('aria-pressed'), 'true');
  assert.ok(await btn(length, '4 м').evaluate(node => document.activeElement === node && node.matches(':focus-visible')));
  assert.equal(await metres.inputValue(), '4', 'ввод 7 м остаётся у двухметрового хлыста');
  await stockBalance('Мытые', 12);
  await stockBalance('Немытые', 24);
  await stockTotals(9, 36);
  for (const [key, pieces, metres] of [['reserved', '3 шт', '12 м'], ['ordered', '5,25 шт', '21 м']]) {
    const cells = table.locator('tr[data-pipe-commitment="' + key + '"] td');
    assert.equal(await cells.nth(1).innerText(), pieces);
    assert.equal(await cells.nth(2).innerText(), metres);
  }
  const history = table.locator('tr[data-pipe-history]');
  const lastPurchase = await history.getByText(/^Последний заказ:/).innerText();
  assert.match(lastPurchase, /25\.11\.2026/);
  assert.match(lastPurchase, /456/);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    await assertCatalogFits(panel, table, [toggle, pieces, metres, rows.getByRole('button', { name: /В корзину/ })]);
    const paid = history.getByText('Оплачено, ждём поставку: 9 м', { exact: true });
    await assertTextWithinCell(paid);
    for (const label of await table.locator('[data-stock-label], tr[data-pipe-commitment] > td:first-child').all()) {
      await assertTextWithinCell(label);
    }
    const orderRow = await table.locator('tr[data-pipe-commitment="ordered"]').boundingBox();
    assert.ok((await paid.boundingBox()).y >= orderRow.y + orderRow.height - 1, 'плашка не перекрывает «Заказано»');
    const lengths = await Promise.all(['2 м', '4 м'].map(label => btn(length, label).boundingBox()));
    assert.ok(Math.abs(lengths[0].y - lengths[1].y) <= 1, 'длины видны рядом');
    for (const label of [toggle, table.getByRole('columnheader', { name: 'Материал' })]) {
      assert.equal(await label.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      }), 1, 'сортамент и заголовок «Материал» читаются целиком');
    }
    for (const field of [pieces, metres]) {
      const geometry = await field.evaluate(node => {
        const { font, paddingLeft, paddingRight } = getComputedStyle(node);
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = font;
        const unit = node.closest('.k-actions').querySelector('span');
        const range = document.createRange();
        range.selectNodeContents(unit);
        return { unitLines: range.getClientRects().length, input: node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
          digits: ctx.measureText('1234').width };
      });
      assert.ok(geometry.unitLines === 1 && geometry.input >= geometry.digits,
        width + ' px: единица не разрывается, поле вмещает четыре цифры · ' + JSON.stringify(geometry));
    }
    await shot(page, 'c315-pipe-paid-stock-' + theme + '-' + width);
  }
  await btn(length, '2 м').click();
  assert.equal(await metres.inputValue(), '8');
  assert.equal(await pieces.inputValue(), '4');
  assert.equal(lookups, 1, 'смена длины не запрашивает каталог повторно');
  await btn(length, '4 м').click();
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

test('C315: трубы · обе длины сохраняются и возвращаются отдельными строками', async t => {
  const short = stockPipe(46, false, 16, 2), long = stockPipe(47, false, 24, 4), shared = new Map();
  const { page, errors } = await fixture(t, { catalog: [short, long], shared });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await panel.getByRole('button', { name: /^Круглые трубы/ }).click();
  await btn(panel, profile).click();
  const group = panel.getByRole('group', { name: 'Длина хлыста: ' + profile, exact: true });
  const pieces = panel.getByLabel('Штуки: ' + profile, { exact: true });
  const addLength = btn(panel, 'В корзину: ' + profile);
  await pieces.fill('3');
  await addLength.click();
  await btn(group, '4 м').click();
  assert.equal(await pieces.inputValue(), '1', 'количество соседней длины не перенесено');
  await pieces.fill('2');
  await addLength.click();
  await btn(panel, 'Корзина (2)').click();
  await saveBasketToBoard(panel, page);
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual([...shared.values()][0].rows.map(({ materialId, qty }) => [materialId, qty]), [[short.id, 6], [long.id, 8]]);
  await page.reload();
  await btn(page.getByRole('region', { name: 'Формировать' }), 'Открыть и редактировать корзину').click();
  const review = panel.getByRole('table', { name: 'Корзина', exact: true });
  const line = item => review.getByRole('row').filter({ hasText: new RegExp(item.article) });
  for (const [item, count, metres] of [[short, '3', '6'], [long, '2', '8']]) {
    assert.equal(await line(item).getByLabel('Штуки: ' + profile, { exact: true }).inputValue(), count);
    assert.equal(await line(item).getByLabel('Метры: ' + profile, { exact: true }).inputValue(), metres);
  }
  const download = page.waitForEvent('download');
  await btn(panel, 'Скачать Excel').click();
  const xml = await sheetFrom(await download);
  assert.match(xml, /<row r="2">.*СКЛ-46.*<c r="F2"><v>2<\/v><\/c><c r="G2"><v>3<\/v><\/c><c r="H2"><v>6<\/v>/u);
  assert.match(xml, /<row r="3">.*СКЛ-47.*<c r="F3"><v>4<\/v><\/c><c r="G3"><v>2<\/v><\/c><c r="H3"><v>8<\/v>/u);
  assert.deepEqual(errors, []);
});

test('C315: трубы · одинаковая, неизвестная и многочисленные длины в полном списке', async t => {
  const duplicate = stockPipe(32, false, 40, 4);
  duplicate.standardRef = 'СТАНДАРТ Б';
  const original = stockPipe(31, false, 20, 4);
  original.standardRef = 'СТАНДАРТ А';
  const unknown = stockPipe(33, false, 30, null);
  delete unknown.dims.length;
  for (const [label, catalog] of [
    ['неоднозначный', [original, duplicate, unknown]],
    ['длинный', Array.from({ length: 8 }, (_, i) => stockPipe(51 + i, false, 40, i + 2))],
  ]) {
    const { page } = await fixture(t, { catalog });
    const panel = await enter(page);
    await panel.getByRole('button', { name: /^Трубы/ }).click();
    await panel.getByRole('button', { name: /^Круглые трубы/ }).click();
    await btn(panel, profile).click();
    const select = panel.getByRole('combobox', { name: 'Длина хлыста: ' + profile, exact: true });
    assert.equal(await panel.getByRole('group', { name: 'Длина хлыста: ' + profile, exact: true }).count(), 0);
    assert.equal(await select.locator('option').count(), catalog.length);
    if (label === 'неоднозначный') {
      assert.deepEqual(await select.locator('option').allTextContents(), ['4 м · СТАНДАРТ А', '4 м · СТАНДАРТ Б', 'Не указана · Без стандарта']);
      await select.selectOption(duplicate.id);
      assert.equal(await select.inputValue(), duplicate.id);
      assert.equal(await panel.locator('[data-pipe-variant-detail]').innerText(), 'СТАНДАРТ Б');
      assert.equal(await panel.locator('[data-stock-total=metres]').innerText(), '40 м');
      await select.selectOption(unknown.id);
      const manual = panel.getByLabel('Длина хлыста для заказа, м: ' + profile, { exact: true });
      await manual.fill('5');
      await select.selectOption(original.id);
      assert.equal(await manual.count(), 0);
      await select.selectOption(unknown.id);
      assert.equal(await manual.inputValue(), '5');
    } else {
      await select.selectOption(catalog.at(-1).id);
      assert.equal(await select.inputValue(), catalog.at(-1).id);
    }
    await shot(page, 'c315-pipe-select-' + label);
  }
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
  assert.equal(await row.locator('input:visible').count(), 2);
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
  await btn(panel, 'Добавить позицию').click();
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
  await shot(page, 'pipe-table-material-' + theme);
  const geometry = await rows.evaluateAll(nodes => nodes.map(row => [row.offsetHeight, ...Array.from(row.cells, cell => cell.offsetLeft)]));
  assert.deepEqual(geometry[0], geometry[1]);
  await assertTextWithinCell(rows.nth(1).getByRole('cell', { name: 'Нержавейка', exact: true }));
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

for (const stage of ['активный', 'пакет']) {
  test(`C303: квота в ключе «${stage}» сохраняет черновик, повтор отправляет только сохранённый UID`, async t => {
    const { page, posts, requests, errors } = await fixture(t, { loseFirstResponse: true });
    const key = 'dc-requestcart:c280-user';
    let panel = await enter(page);
    await panel.getByRole('button', { name: /^Балки/ }).click();
    await quantity(panel, stock[0]).fill('6');
    await quantity(panel, stock[0]).press('Enter');
    await btn(panel, 'Корзина (1)').click();
    const saved = await page.evaluate(({ key, stage }) => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (id, value) {
        const blocked = stage === 'активный' ? id === key && JSON.parse(value)?.pending : id.startsWith(key + ':send:');
        if (blocked) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return original.call(this, id, value);
      };
      return localStorage.getItem(key);
    }, { key, stage });
    assert.ok(saved);
    await btn(panel, 'Создать заявки').click();
    await panel.getByText(/^Не удалось сохранить отправку в браузере/).waitFor();
    assert.equal(await quantity(panel, stock[0]).inputValue(), '6');
    assert.equal(await quantity(panel, stock[0]).isEditable(), true);
    assert.deepEqual(await page.evaluate(key => [localStorage.getItem(key),
      Object.keys(localStorage).filter(id => id.startsWith(key + ':send:'))], key), [saved, []]);
    assert.equal(posts.length, 0);
    assert.equal(requests.size, 0);

    await btn(panel, 'Отмена').click();
    await page.reload();
    panel = await enter(page);
    assert.equal(await quantity(panel, stock[0]).inputValue(), '6');
    assert.equal(posts.length, 0);
    await btn(panel, 'Создать заявки').click();
    await btn(panel, 'Повторить отправку').waitFor();
    assert.equal(posts.length, 1);
    const storedId = key + ':send:' + posts[0].clientUid;
    const stored = await page.evaluate(id => localStorage.getItem(id), storedId);
    assert.deepEqual(JSON.parse(stored).pending, posts[0]);

    await page.reload();
    await btn(panel, 'Повторить отправку').waitFor();
    await page.evaluate(id => localStorage.removeItem(id), storedId);
    await btn(panel, 'Повторить отправку').click();
    await panel.getByText(/Не сохранено: Не удалось сохранить отправку в браузере/).waitFor();
    assert.equal(posts.length, 1);
    await page.evaluate(({ id, value }) => localStorage.setItem(id, value), { id: storedId, value: stored });
    await btn(panel, 'Повторить отправку').click();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1], posts[0]);
    assert.equal(requests.size, 1);
    assert.equal(await page.evaluate(id => localStorage.getItem(id), storedId), null);
    assert.deepEqual(errors, []);
  });
}

test('C303: квота не теряет ожидающий пакет старого формата и повтор очищает только его', async t => {
  const { page, posts, requests, errors } = await fixture(t);
  const key = 'dc-requestcart:c280-user';
  const legacy = { rows: [{ ...stock[0], qty: 6 }], pending: {
    clientUid: 'ab000000-0000-4000-8000-000000000001', items: [{ materialId: stock[0].materialId, qty: 6 }],
  } };
  const sibling = { rows: [{ ...stock[1], qty: 3 }], pending: {
    clientUid: 'ab000000-0000-4000-8000-000000000002', items: [{ materialId: stock[1].materialId, qty: 3 }],
  } };
  const siblingKey = key + ':send:' + sibling.pending.clientUid;
  await page.evaluate(({ key, legacy, siblingKey, sibling }) => {
    localStorage.setItem(key, JSON.stringify(legacy));
    localStorage.setItem(siblingKey, JSON.stringify(sibling));
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (id, value) {
      if (id === key + ':send:' + legacy.pending.clientUid) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return original.call(this, id, value);
    };
  }, { key, legacy, siblingKey, sibling });
  const panel = await enter(page);
  await btn(panel, 'Повторить отправку').waitFor();
  await btn(panel, 'К каталогу').click();
  await panel.getByText(/^Не удалось сохранить отправку в браузере/).waitFor();
  assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key), legacy);
  assert.equal(posts.length, 0);

  await btn(panel, 'Повторить отправку').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(posts, [legacy.pending]);
  assert.equal(requests.size, 1);
  assert.deepEqual(await page.evaluate(({ key, siblingKey }) => [localStorage.getItem(key), JSON.parse(localStorage.getItem(siblingKey))],
    { key, siblingKey }), [null, sibling]);
  assert.deepEqual(errors, []);
});

test('C303: подтверждённый повтор сохранения уже отправленной корзины не создаёт новый черновик', async t => {
  const { page, posts, requests, errors } = await fixture(t);
  const attempts = [];
  await page.route('**/api/supply/baskets', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (attempts.length === 1) return route.fulfill({ status: 500, json: { message: 'Ответ о сохранении потерян' } });
    return route.fulfill({ status: 200, json: { id: 'existing-basket', state: 'submitted', rows: body.rows } });
  });

  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await add(panel, stock[0]);
  await btn(panel, 'Корзина (1)').click();
  const failed = page.waitForResponse(response => response.url().endsWith('/api/supply/baskets') && response.status() === 500);
  await saveBasketToBoard(panel, page);
  await failed;
  await panel.locator('button:enabled').getByText('Сохранить на доске', { exact: true }).waitFor();
  assert.equal(attempts.length, 1);
  assert.ok(await quantity(panel, stock[0]).isEditable());
  await saveBasketToBoard(panel, page);
  await panel.waitFor({ state: 'hidden' });
  await page.getByText('Из этой корзины уже созданы заявки', { exact: true }).waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(await page.evaluate(() => localStorage.getItem('dc-requestcart:c280-user')), null);
  assert.equal(await page.getByText('Общие корзины: 1', { exact: true }).count(), 0);
  assert.equal(posts.length, 0);
  assert.equal(requests.size, 0);
  assert.deepEqual(errors, []);
});


const orderSuppliers = [
  { supplierId: '5f0000000000000000000001', supplierName: 'Альфа' },
  { supplierId: '5f0000000000000000000002', supplierName: 'Бета' },
];
function boardBasket(rows, id = 'basket-123456') {
  return { id, revision: 1, rows };
}
const boardOrderRow = (item, supplier) => ({
  ...item, qty: 2, ...(orderSuppliers[supplier] || {}),
});
async function openSharedBasket(page, basket) {
  const opening = page.getByRole('article').filter({ hasText: basket.id.slice(-6).toUpperCase() });
  const entry = opening.getByRole('button', { name: /^Открыть (?:и редактировать )?корзину$/ });
  await entry.waitFor();
  const editable = (await entry.getAttribute('aria-label')) === 'Открыть и редактировать корзину';
  await entry.click();
  const panel = page.getByRole('dialog');
  if (editable) {
    await btn(panel, 'Действия корзины').click();
    const positions = page.getByRole('menuitem', { name: 'Действия по поставщикам и позициям', exact: true });
    if (await positions.count()) await positions.click();
    else { await page.keyboard.press('Escape'); await btn(panel, 'Отмена').click(); }
    await btn(panel, 'Редактировать').waitFor();
  }
  return panel;
}

const basketSupplierInput = (panel, group) => panel.getByRole('combobox', { name: 'Поставщик: ' + group, exact: true });
async function chooseBasketSupplier(panel, group, name) {
  await basketSupplierInput(panel, group).click();
  await panel.getByRole('option', { name, exact: true }).click();
}

test('C303: по поставщику, точный повтор после потери ответа и завершение на доске', async t => {
  const alpha = boardOrderRow(stock[0], 0);
  const beta = boardOrderRow(stock[1], 1);
  const basket = boardBasket([alpha, beta]);
  const unrelated = boardBasket([boardOrderRow(stock[2], 0)], 'unrelated-654321');
  const shared = new Map([[basket.id, basket], [unrelated.id, unrelated]]);
  const { page, orders, requests, errors } = await fixture(t, { shared, loseOrderSelection: 'all' });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'В «Заказать» всю корзину').waitFor();
  await shot(page, 'basket-order-two-suppliers');
  await btn(panel, 'В «Заказать»: Альфа').click();
  await panel.getByText('Бета', { exact: true }).waitFor();
  await panel.getByText('Альфа', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(orders[0].selection, 'supplier');
  assert.equal(orders[0].supplierId, alpha.supplierId);
  assert.equal(await btn(panel, 'В «Заказать»: Бета').count(), 0);
  await btn(panel, 'В «Заказать» всю корзину').click();
  await btn(panel, 'Проверить перевод в «Заказать»').waitFor();
  assert.equal(orders[1].revision, 2);
  assert.equal(shared.has(basket.id), false);
  await panel.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.reload();
  const recovery = page.getByRole('region', { name: 'Формировать' }).getByRole('article')
    .filter({ hasText: basket.id.slice(-6).toUpperCase() });
  await btn(recovery, 'Проверить перевод в «Заказать»').click();
  await btn(panel, 'Проверить перевод в «Заказать»').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(orders[1], orders[2]);
  assert.match(page.url(), /status=ordered/);
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  for (const row of [alpha, beta]) await ordered.getByText(row.name, { exact: false }).first().waitFor();
  assert.equal(requests.size, 2);
  assert.deepEqual([...shared.values()], [unrelated]);
  assert.deepEqual(errors, []);
});

test('C303: новая ревизия после конфликта и отдельный заказ при строке без поставщика', async t => {
  const alpha = boardOrderRow(stock[0], 0);
  const withoutSupplier = boardOrderRow(stock[1]);
  const basket = boardBasket([alpha, withoutSupplier]);
  const shared = new Map([[basket.id, basket]]);
  const supplier = orderSuppliers[1];
  const { page, orders, errors } = await fixture(t, { shared, suppliers: [{ id: supplier.supplierId, name: supplier.supplierName }] });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'В «Заказать»: Без поставщика').waitFor();
  assert.equal(await btn(panel, 'В «Заказать» всю корзину').isEnabled(), true);
  shared.set(basket.id, { ...basket, revision: 2, rows: [{ ...alpha, qty: 7 }, withoutSupplier] });
  await btn(panel, 'В «Заказать»: Альфа').click();
  await panel.getByText(/^7 м(?: · |$)/).waitFor();
  await btn(panel, 'В «Заказать»: Альфа').click();
  await panel.getByText('Альфа', { exact: true }).waitFor({ state: 'hidden' });
  assert.deepEqual(orders.map(order => order.revision), [1, 2]);
  assert.notEqual(orders[0].operationId, orders[1].operationId);
  assert.deepEqual(shared.get(basket.id).rows, [withoutSupplier]);
  await btn(panel, 'Редактировать').click();
  await chooseBasketSupplier(panel, 'Без поставщика', supplier.supplierName);
  await basketSupplierInput(panel, 'Бета').waitFor();
  await btn(panel, 'Сохранить корзину').click();
  await btn(panel, 'В «Заказать» всю корзину').waitFor();
  assert.equal(await btn(panel, 'В «Заказать» всю корзину').isEnabled(), true);
  assert.deepEqual(shared.get(basket.id).rows.map(row => [row.supplierId, row.supplierName]), [[supplier.supplierId, supplier.supplierName]]);
  assert.deepEqual(errors, []);
});

test('C303: доступ к обычному созданию без права перевода в «Заказать»', async t => {
  const basket = boardBasket(stock.slice(0, 2).map(boardOrderRow));
  const { page, orders, submits, requests } = await fixture(t, { role: 'user', shared: new Map([[basket.id, basket]]) });
  const shell = page.locator('[data-supply-basket="' + basket.id + '"]');
  await btn(shell, 'Открыть и редактировать корзину').click();
  const panel = page.getByRole('dialog');
  await btn(panel, 'Действия корзины').click();
  const menu = page.getByRole('menu');
  assert.equal(await menu.getByRole('menuitem', {name:/В «Заказать»/}).count(), 0);
  assert.equal(await menu.getByRole('menuitem', {name:/Действия по поставщикам/}).count(), 0);
  await menu.getByRole('menuitem', {name:'Создать заявки',exact:true}).click();
  await btn(page.locator('.modal'), 'Создать заявки').click();
  await panel.waitFor({state:'hidden'});
  assert.equal(submits.length, 1);
  assert.deepEqual([...requests.values()].map(row => row.status), ['requested','requested']);
  assert.deepEqual(orders, []);
});


test('C303: замена и снятие поставщика действуют на все длины материала', async t => {
  const suppliers = orderSuppliers.map(({ supplierId, supplierName }) => ({ id: supplierId, name: supplierName }));
  const material = stockPipe(8, false, 0, null);
  delete material.dims.length;
  const catalog = [{ ...material, ...orderSuppliers[0] }];
  const alpha = { ...boardOrderRow(material, 0), name: profile, orderLengthM: 1, pipe: { unitMode: 'metres' } };
  const variants = [alpha, { ...alpha, qty: 6, orderLengthM: 3 }];
  const basket = boardBasket(variants);
  const shared = new Map([[basket.id, basket]]);
  const { page, orders, errors } = await fixture(t, { role: 'director', shared, suppliers, catalog });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'В «Заказать» всю корзину').waitFor();
  await btn(panel, 'Редактировать').click();
  const picker = basketSupplierInput(panel, 'Альфа');
  await picker.waitFor();
  assert.equal(await picker.count(), 1);
  assert.equal(await picker.inputValue(), suppliers[0].name);
  await chooseBasketSupplier(panel, 'Альфа', suppliers[1].name);
  await shot(page, 'basket-order-change-supplier');
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText('Бета', { exact: true }).waitFor();
  assert.deepEqual(shared.get(basket.id).rows.map(row => row.supplierId), [suppliers[1].id, suppliers[1].id]);
  await btn(panel, 'Редактировать').click();
  await chooseBasketSupplier(panel, 'Бета', 'Без поставщика');
  await btn(panel, 'Добавить позицию').click();
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await panel.getByRole('button', { name: /^Круглые трубы/ }).click();
  await btn(panel, profile).click();
  await panel.getByLabel('Длина хлыста для заказа, м: ' + profile, { exact: true }).fill('4');
  await panel.getByLabel('Штуки: ' + profile, { exact: true }).fill('2');
  await panel.getByRole('button', { name: /^В корзину:/ }).click();
  await btn(panel, 'Готово').click();
  await btn(panel, 'Сохранить корзину').click();
  await panel.locator('.request-basket-group').getByText('Без поставщика', { exact: true }).waitFor();
  assert.equal(await btn(panel, 'В «Заказать» всю корзину').isEnabled(), true);
  assert.deepEqual(shared.get(basket.id).rows.map(row => [row.supplierId, row.qty]), [[null, 2], [null, 6], [null, 8]]);
  assert.deepEqual(orders, []);
  assert.deepEqual(errors, []);
});


for (const selection of ['all', 'unassigned']) {
  test('C303: позиции без поставщика переводятся без счёта — ' + selection, async t => {
    const alpha = boardOrderRow(stock[0], 0);
    const unassigned = { ...boardOrderRow(stock[1]), supplierName: 'Старое название без ID' };
    const basket = boardBasket([alpha, unassigned]);
    const shared = new Map([[basket.id, basket]]);
    const { page, orders, requests } = await fixture(t, { shared });
    const panel = await openSharedBasket(page, basket);
    await btn(panel, selection === 'all' ? 'В «Заказать» всю корзину' : 'В «Заказать»: Без поставщика').click();
    if (selection === 'all') await panel.waitFor({ state: 'hidden' });
    else await panel.locator('.request-basket-group').getByText('Без поставщика', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(orders[0].selection, selection);
    assert.equal('supplierId' in orders[0], false);
    assert.equal('supplierId' in orders[0].items.at(-1), false);
    assert.deepEqual(shared.get(basket.id)?.rows ?? [], selection === 'all' ? [] : [alpha]);
    assert.equal([...requests.values()].filter(row => !row.supplierId && row.status === 'ordered').length, 1);
  });
}


test('C303: длинный список поставщиков в узкой панели поддерживает поиск, клавиатуру и точный ID', async t => {
  const name = 'Производственное объединение «Северный металлопрокат и комплексное машиностроение»';
  const suppliers = Array.from({ length: 85 }, (_, i) => ({
    id: '300000000000000000' + String(i).padStart(6, '0'),
    name: i > 82 ? name : 'Снабжение и поставки для металлообработки № ' + i,
    inn: '770000' + String(i).padStart(4, '0'),
  }));
  const row = boardOrderRow(stock[0]);
  const basket = boardBasket([row]);
  const shared = new Map([[basket.id, basket]]);
  const { page, errors } = await fixture(t, { shared, suppliers });
  await page.setViewportSize({ width: 1024, height: 768 });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const picker = panel.getByRole('combobox', { name: /^Поставщик: / });
  await picker.waitFor();
  await panel.evaluate(drawer => { drawer.style.width = '420px'; });
  await picker.click();
  const list = panel.getByRole('listbox');
  await list.waitFor();
  const bounds = await list.boundingBox();
  const anchor = await picker.boundingBox();
  const drawer = await panel.boundingBox();
  assert.equal(drawer.width, 420);
  assert.ok(anchor.width >= 180);
  assert.ok(bounds.x >= drawer.x && bounds.x + bounds.width <= 1024);
  assert.ok(Math.abs(bounds.x - anchor.x) < 70);
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 768);
  assert.ok(await list.evaluate(node => node.scrollHeight > node.clientHeight));
  await picker.fill('северный металлопрокат');
  assert.equal(await list.getByRole('option').count(), 2);
  assert.equal(await list.getByRole('option', { name: /7700000084/ }).count(), 1);
  await shot(page, 'basket-order-search-supplier-narrow');
  await picker.press('ArrowDown');
  await picker.press('ArrowDown');
  await picker.press('Enter');
  assert.equal(await picker.inputValue(), name);
  await picker.fill('несуществующий вариант');
  await picker.press('Tab');
  assert.equal(await picker.inputValue(), name);
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText(name, { exact: true }).waitFor();
  assert.equal(shared.get(basket.id).rows[0].supplierId, suppliers[84].id);
  await btn(panel, 'Редактировать').click();
  await picker.click();
  await picker.fill('северный металлопрокат');
  assert.equal(await list.getByRole('option', { selected: true }).count(), 1);
  assert.equal(await list.getByRole('option', { selected: true, name: /7700000084/ }).count(), 1);
  await picker.press('Escape');
  await list.waitFor({ state: 'hidden' });
  assert.equal(await picker.inputValue(), name);
  await chooseBasketSupplier(panel, name, 'Без поставщика');
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText('Без поставщика', { exact: true }).waitFor();
  assert.equal(shared.get(basket.id).rows[0].supplierId, null);
  assert.deepEqual(errors, []);
});


test('C303: поставщик в шапке применяется к группе, действие позиции позволяет разделить её', async t => {
  const suppliers = orderSuppliers.map(({ supplierId, supplierName }) => ({ id: supplierId, name: supplierName }));
  const rows = stock.slice(0, 3).map(item => boardOrderRow(item));
  const basket = boardBasket(rows);
  const shared = new Map([[basket.id, basket]]);
  const { page, errors } = await fixture(t, { shared, suppliers });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const picker = basketSupplierInput(panel, 'Без поставщика');
  await picker.waitFor();
  assert.equal(await panel.getByRole('combobox').count(), 1);
  assert.equal(await picker.evaluate(el => !!el.closest('.k-sec-fhead')), true);
  assert.ok(await picker.evaluate(el =>
    el.closest('.k-cart-supplier').querySelector('table').getBoundingClientRect().top - el.getBoundingClientRect().bottom < 48));

  await btn(panel, rows[0].name).click();
  await page.getByText('Выбрать из справочника', { exact: true }).click();
  await panel.getByText('Для позиции: ' + rows[0].name, { exact: true }).waitFor();
  await panel.getByRole('option', { name: 'Альфа', exact: true }).click();
  await basketSupplierInput(panel, 'Альфа').waitFor();
  await chooseBasketSupplier(panel, 'Без поставщика', 'Бета');
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText('Бета', { exact: true }).waitFor();
  assert.deepEqual(shared.get(basket.id).rows.map(row => row.supplierId), [suppliers[0].id, suppliers[1].id, suppliers[1].id]);
  assert.deepEqual(errors, []);
});


test('C304: корзина переводит исходные номера без дублирования и учитывает каталог отдельно', async t => {
  const suppliers = orderSuppliers;
  const linked = [
    { id: 'existing-451', num: 451, title: 'Винт из заявки', status: 'requested', qty: 7, unit: 'шт', ...suppliers[0] },
    { id: 'existing-452', num: 452, title: 'Гайка из заявки', status: 'requested', qty: 11, unit: 'шт', ...suppliers[1] },
    { id: 'existing-456', num: 456, title: 'Крепёж без поставщика', status: 'requested', qty: 4, unit: 'шт' },
  ];
  const basket = { ...boardBasket([boardOrderRow(stock[0], 1)]), linkedRequests: linked };
  const shared = new Map([[basket.id, basket]]);
  const { page, orders, requests, posts, errors } = await fixture(t, { shared, initialRequests: linked });
  const panel = await openSharedBasket(page, basket);
  await panel.getByRole('heading', { name: 'Корзина', exact: true }).waitFor();
  const position = btn(panel, '№451 · Винт из заявки');
  await position.click();
  const detail = panel.getByRole('region', { name: 'Подробности: №451 · Винт из заявки' });
  assert.match(await detail.getByRole('link', { name: 'Открыть заявку', exact: true }).getAttribute('href'), /open=existing-451/);
  await position.press('Enter');
  await detail.waitFor({ state: 'hidden' });
  assert.equal(await position.evaluate(el => el === document.activeElement), true);
  await panel.getByText(/^7 шт(?: · |$)/).waitFor();
  await shot(page, 'basket-linked-original-requests');
  await btn(panel, 'В «Заказать»: №451 · Винт из заявки').click();
  await position.waitFor({ state: 'hidden' });
  assert.deepEqual([orders[0].selection, orders[0].requestIds, orders[0].items], ['requests', ['existing-451'], []]);
  assert.equal(requests.get('existing-451').status, 'ordered');
  assert.equal(requests.get('existing-451').num, 451);
  await btn(panel, 'В «Заказать»: Бета').click();
  await panel.getByRole('button', { name: /^№452 ·/ }).waitFor({ state: 'hidden' });
  assert.deepEqual([orders[1].selection, orders[1].requestIds, orders[1].items.map(item => item.materialId)],
    ['supplier', ['existing-452'], [stock[0].materialId]]);
  await btn(panel, 'В «Заказать» всю корзину').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual([orders[2].selection, orders[2].requestIds, orders[2].items], ['all', ['existing-456'], []]);
  assert.equal(requests.get('existing-452').num, 452);
  assert.equal(requests.get('existing-456').supplierId, undefined);
  assert.equal(requests.size, 4);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C304: связанная позиция переносится в другую корзину через «Переместить»', async t => {
  const row = { id: 'existing-453', num: 453, title: 'Шайба из заявки', status: 'requested', qty: 14, unit: 'шт', ...orderSuppliers[0] };
  const source = { ...boardBasket([]), linkedRequests: [row] };
  const target = { ...boardBasket([boardOrderRow(stock[0], 1)], 'basket-654321'), linkedRequests: [] };
  const shared = new Map([[source.id, source], [target.id, target]]);
  const { page, posts, moves, requests } = await fixture(t, { shared, initialRequests: [row] });
  const panel = await openSharedBasket(page, source);
  await btn(panel, 'В «Заказать» всю корзину').waitFor();
  assert.equal(await btn(panel, 'Создать заявки').count(), 0);
  await btn(panel, 'Переместить: №453 · Шайба из заявки').click();
  const dialog = page.locator('.modal');
  await dialog.getByLabel('Куда переместить').selectOption(target.id);
  await btn(dialog, 'Переместить').click();
  await panel.getByRole('button', { name: /^№453 ·/ }).waitFor({ state: 'hidden' });
  assert.deepEqual(moves, [{ requestIds: [row.id], source: { id: source.id, revision: 1 }, target: { id: target.id, revision: 1 } }]);
  assert.deepEqual(shared.get(target.id).linkedRequests, [row]);
  assert.deepEqual([...requests.values()], [row]);
  assert.deepEqual(posts, []);
});


async function dragBetween(page, from, to, { cancel = false, during } = {}) {
  await from.waitFor();
  await to.waitFor();
  const [start, end] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  const point = { x: end.x + Math.min(end.width / 2, 60), y: end.y + Math.min(end.height / 2, 40) };
  await page.mouse.move(point.x, point.y, { steps: 12 });
  if (during) await during(point);
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
}

test('C304: перетаскивание связанной позиции между корзинами и в «Заказать»', async t => {
  const row = { id: 'existing-454', num: 454, title: 'Прокладка из заявки', status: 'requested', qty: 16, unit: 'шт', ...orderSuppliers[0] };
  const source = { ...boardBasket([]), linkedRequests: [row] };
  const target = { ...boardBasket([boardOrderRow(stock[0], 1)], 'basket-654321'), linkedRequests: [] };
  const shared = new Map([[source.id, source], [target.id, target]]);
  const { page, orders, moves, requests, errors } = await fixture(t, { shared, initialRequests: [row] });
  const locate = basket => page.locator('[data-supply-basket="' + basket.id + '"]');
  await dragBetween(page, locate(source).getByText('16 шт', { exact: true }), locate(target));
  await locate(target).getByRole('link', { name: /№454/ }).waitFor();
  assert.deepEqual(moves[0].requestIds, [row.id]);
  assert.equal(moves[0].target.id, target.id);
  await dragBetween(page, locate(target).getByText('16 шт', { exact: true }), page.getByRole('region', { name: 'Заказать', exact: true }));
  assert.equal(await page.locator('.modal').count(), 0);
  await locate(target).getByRole('link', { name: /№454/ }).waitFor({ state: 'hidden' });
  assert.equal(orders[0].selection, 'requests');
  assert.deepEqual(orders[0].requestIds, [row.id]);
  assert.deepEqual(orders[0].items, []);
  assert.equal(requests.get(row.id).num, 454);
  assert.equal(requests.get(row.id).status, 'ordered');
  assert.deepEqual(errors, []);
});

test('C303: название позиции открывает историю её поставщиков и меняет только этот материал', async t => {
  const suppliers = orderSuppliers.map(({ supplierId, supplierName }) => ({ id: supplierId, name: supplierName }));
  const rows = stock.slice(0, 2).map(item => boardOrderRow(item));
  const priceHistory = { [rows[0].materialId]: [{ supplierId: suppliers[0].id, supplierName: suppliers[0].name, date: '2026-10-10', price: 200 }] };
  const basket = boardBasket(rows);
  const shared = new Map([[basket.id, basket]]);
  const { page, errors } = await fixture(t, { shared, suppliers, priceHistory });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const response = page.waitForRequest(req => req.url().includes('/materials/' + rows[0].materialId + '/prices'));
  await btn(panel, rows[0].name).click();
  assert.equal((await response).method(), 'GET');
  const detail = panel.getByRole('region', { name: 'Подробности: ' + rows[0].name, exact: true });
  await detail.getByText('Альфа', { exact: true }).click();
  await basketSupplierInput(panel, 'Альфа').waitFor();
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText('Альфа', { exact: true }).waitFor();
  assert.deepEqual(shared.get(basket.id).rows.map(row => row.supplierId), [suppliers[0].id, null]);
  assert.deepEqual(errors, []);
});


test('C304: связанная заявка доступна в редакторе корзины без каталожных строк', async t => {
  const row = { id: 'existing-501', num: 501, title: 'Связанная гайка', status: 'requested', qty: 6, unit: 'шт', materialId: stock[2].materialId };
  const withoutMaterial = { id: 'existing-502', num: 502, title: 'Ручная позиция', status: 'requested', qty: 2, unit: 'шт' };
  const basket = { ...boardBasket([]), linkedRequests: [row, withoutMaterial] };
  const shared = new Map([[basket.id, basket]]);
  const { page, requestPatches, basketPatches, posts } = await fixture(t, { shared, initialRequests: [row, withoutMaterial] });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, '№501 · Связанная гайка').waitFor();
  await btn(panel, 'Редактировать').click();
  await btn(panel, 'Добавить позицию').waitFor();
  await btn(panel, '№501 · Связанная гайка').waitFor();
  await btn(panel, '№502 · Ручная позиция').click();
  const fallback = panel.getByRole('region', {name: /^Подробности:/});
  await fallback.getByText('Позиция без связи с номенклатурой', { exact: true }).waitFor();
  assert.match(await fallback.getByRole('link', { name: 'Открыть заявку', exact: true }).getAttribute('href'), /open=existing-502/);
  assert.equal(await fallback.getByRole('button', { name: 'Выбрать из справочника', exact: true }).count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await panel.getByText('Корзина пуста', { exact: true }).count(), 0);
  assert.equal(await btn(panel, 'Сохранить корзину').isDisabled(), true);
  await btn(panel, '№501 · Связанная гайка').click();
  const menu = panel.getByRole('region', {name: /^Подробности:/});
  const open = menu.getByRole('link', { name: 'Открыть заявку', exact: true });
  assert.match(await open.getAttribute('href'), /open=existing-501/);
  assert.equal(await menu.getByRole('button', { name: 'Выбрать из справочника', exact: true }).count(), 1);
  await shot(page, 'basket-linked-only-editor');
  await panel.getByRole('heading', { name: 'Корзина', exact: true }).click();
  await btn(panel, 'Добавить позицию').click();
  await btn(panel, 'Готово').click();
  await quantity(panel, { name: '№501 · Связанная гайка' }).fill('7');
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText('7 шт', { exact: true }).waitFor();
  assert.equal(Object.hasOwn(basketPatches[0], 'rows'), false);
  assert.equal(basketPatches[0].linkedEdits[0].qty, 7);
  assert.deepEqual(requestPatches, []);
  assert.deepEqual(posts, []);
});

test('C304: связанная заявка и каталог редактируются в общей таблице и сохраняются одним запросом', async t => {
  const alpha = orderSuppliers[0];
  const beta = orderSuppliers[1];
  const suppliers = [alpha, beta].map(({ supplierId, supplierName }) => ({ id: supplierId, name: supplierName }));
  const row = { id: 'existing-503', num: 503, title: 'Связанная шайба', status: 'requested', qty: 6, unit: 'шт', materialId: stock[2].materialId, ...alpha };
  const detached = { ...row, id: 'existing-504', num: 504, title: 'Лишняя шайба' };
  const raw = boardOrderRow(stock[0], 0);
  const basket = { ...boardBasket([raw]), linkedRequests: [row, detached] };
  const shared = new Map([[basket.id, basket]]);
  const priceHistory = { [row.materialId]: [{ supplierId: beta.supplierId, supplierName: beta.supplierName, date: '2026-10-10', price: 250 }] };
  const { page, requestPatches, basketPatches, posts, requests, errors } = await fixture(t, { shared, suppliers, initialRequests: [row, detached], priceHistory });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const linkedName = '№503 · Связанная шайба';
  const review = panel.getByRole('table', { name: 'Корзина', exact: true });
  await quantity(review, raw).fill('9');
  await quantity(review, { name: linkedName }).fill('8');
  await shot(page, 'basket-linked-mixed-editor');
  await btn(panel, 'Добавить позицию').click();
  await btn(panel, 'Готово').click();
  assert.equal(await quantity(review, raw).inputValue(), '9');
  assert.equal(await quantity(review, { name: linkedName }).inputValue(), '8');
  await btn(panel, linkedName).click();
  await panel.getByRole('region',{ name:/^Подробности:/ }).getByRole('button', { name: /Бета/ }).click();
  await panel.getByLabel('Поставщик: Бета', { exact: true }).waitFor();
  await btn(panel, 'Убрать: №504 · Лишняя шайба').click();
  assert.deepEqual(basketPatches, []);
  assert.deepEqual(requestPatches, []);
  assert.equal(requests.get(row.id).qty, row.qty);
  await btn(panel, 'Сохранить корзину').click();
  await panel.getByText(/^9 м(?: · |$)/).waitFor();
  assert.equal(shared.get(basket.id).rows[0].qty, 9);
  assert.equal(requests.get(row.id).qty, 8);
  assert.equal(requests.get(row.id).supplierId, beta.supplierId);
  assert.equal(requests.get(row.id).num, row.num);
  assert.equal(requests.get(detached.id).num, detached.num);
  assert.deepEqual(basketPatches[0].linkedEdits, [
    { requestId: row.id, expectedQty: row.qty, expectedSupplierId: alpha.supplierId, qty: 8, supplierId: beta.supplierId },
    { requestId: detached.id, expectedQty: detached.qty, expectedSupplierId: alpha.supplierId, detach: true },
  ]);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});


test('C309: подбор меняет состав одной корзины с 6 до 7 и сохраняет тот же ID одним PATCH', async t => {
  const target = buildingProfile(21, 'ПС 50×50×0,60', 5);
  const other = buildingProfile(22, 'ПН 28×27×0,45', 2);
  const supplier = orderSuppliers[0];
  const linked = Array.from({ length: 6 }, (_, index) => ({
    id: 'existing-one-' + index, num: 570 + index, title: 'Связанная позиция ' + (index + 1), status: 'requested',
    qty: 2 + index, unit: 'шт', ...supplier,
  }));
  const basket = { ...boardBasket([], 'basket-240931'), revision: 4, linkedRequests: linked };
  const shared = new Map([[basket.id, basket]]);
  const suppliers = [{ id: supplier.supplierId, name: supplier.supplierName }];
  const { page, posts, basketPatches, requestPatches, errors } = await fixture(t, {
    catalog: [target, other], shared, suppliers, initialRequests: linked,
  });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const review = panel.getByRole('table', { name: 'Корзина', exact: true });
  await quantity(review, { name: '№570 · Связанная позиция 1' }).fill('8');
  await btn(panel, 'Добавить позицию').click();
  const composition = panel.getByRole('list', { name: 'Позиции в составе', exact: true });
  const count = panel.getByLabel('Позиций в составе', { exact: true });
  assert.equal(await composition.locator('li').count(), 6);
  assert.equal(await count.textContent(), '6');
  assert.equal(await panel.locator('.drawer-head').getByText('№240931', { exact: true }).count(), 1);
  assert.equal(await panel.getByRole('heading', { name: 'Корзина', exact: true }).count(), 1);
  assert.equal(await btn(panel, 'Корзина (6)').count(), 0);
  assert.equal(await btn(panel, 'Сохранить корзину').count(), 0);
  await panel.getByRole('heading', { name: 'Подбор позиций', exact: true }).waitFor();
  await panel.getByRole('button', { name: /^Профили\s/u }).click();
  await panel.getByRole('combobox', { name: 'Тип профиля', exact: true }).selectOption('ПС');
  await add(panel, target);
  const picked = composition.locator('li').filter({ hasText: target.name });
  assert.match(await picked.innerText(), /1\s*шт/);
  assert.equal(await composition.locator('li').count(), 7);
  assert.equal(await count.textContent(), '7');
  await btn(panel, 'Увеличить: ' + target.name).click();
  assert.match(await picked.innerText(), /2\s*шт/);
  assert.equal(await count.textContent(), '7');
  const minus = btn(panel, 'Уменьшить: ' + target.name);
  await minus.click();
  await minus.click();
  assert.equal(await picked.count(), 0);
  assert.equal(await count.textContent(), '6');
  await add(panel, target);
  assert.match(await picked.innerText(), /1\s*шт/);
  assert.equal(await count.textContent(), '7');
  await shot(page, 'c309-one-basket-picker');
  assert.deepEqual(basketPatches, []);
  await btn(panel, 'Готово').click();
  assert.equal(await panel.getByRole('heading', { name: 'Позиции · 7', exact: true }).count(), 1);
  assert.equal(await quantity(panel, { name: '№570 · Связанная позиция 1' }).inputValue(), '8');
  assert.equal(await quantity(panel, target).inputValue(), '1');
  await shot(page, 'c309-one-basket-seven');
  await btn(panel, 'Сохранить корзину').click();
  await btn(panel, 'Редактировать').waitFor();
  assert.equal(shared.size, 1);
  assert.equal(shared.get(basket.id).revision, 5);
  assert.deepEqual(shared.get(basket.id).linkedRequests.map(row => [row.id, row.supplierId]), linked.map(row => [row.id, row.supplierId]));
  assert.equal(shared.get(basket.id).rows.length, 1);
  assert.equal(shared.get(basket.id).rows[0].materialId, target.materialId);
  assert.equal(basketPatches.length, 1);
  assert.equal(basketPatches[0].revision, 4);
  assert.equal(basketPatches[0].linkedEdits[0].qty, 8);
  assert.deepEqual(posts, []);
  assert.deepEqual(requestPatches, []);
  await page.goto(origin + '/app/#requests?of=requestcart&open=' + basket.id);
  await panel.getByText(target.name, { exact: true }).waitFor();
  assert.equal(shared.get(basket.id).rows[0].qty, 1);
  assert.deepEqual(errors, []);
});

test('C309: отмена в подборе оставляет исходную корзину, защищённая корзина открывается только для просмотра', async t => {
  const existing = boardOrderRow(stock[0], 0);
  const target = stock[1];
  const basket = boardBasket([existing], 'basket-907611');
  const shared = new Map([[basket.id, basket]]);
  const { page, basketPatches, posts, errors } = await fixture(t, { shared });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  await btn(panel, 'Добавить позицию').click();
  await panel.getByRole('button', { name: /^Балки\s/u }).click();
  await add(panel, target);
  await panel.getByRole('list', { name: 'Позиции в составе', exact: true }).getByText(target.name, { exact: true }).waitFor();
  await btn(panel, 'Отмена').click();
  await btn(page.locator('.modal'), 'Да, отменить').click();
  await btn(panel, 'Редактировать').waitFor();
  assert.equal(await panel.getByText(target.name, { exact: true }).count(), 0);
  assert.deepEqual(shared.get(basket.id), basket);
  assert.deepEqual(basketPatches, []);
  await page.evaluate(basketId => localStorage.setItem('dc-requestcart-order:c280-user:' + basketId,
    JSON.stringify({ operationId: 'protected-fixture', items: [] })), basket.id);
  await page.goto(origin + '/app/#requests?of=requestcart&open=' + basket.id + '&fill=edit');
  await page.reload();
  await btn(panel, 'Проверить перевод в «Заказать»').waitFor();
  assert.equal(await btn(panel, 'Добавить позицию').count(), 0);
  assert.equal(await btn(panel, 'Готово').count(), 0);
  assert.equal(await btn(panel, 'Редактировать').count(), 0);
  assert.deepEqual(basketPatches, []);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C304: группа сворачивается, а перетаскивание каталожной строки передаёт её индекс', async t => {
  const available = boardOrderRow(stock[0], 0);
  const unassigned = { ...boardOrderRow(stock[1]), qty: 6 };
  const basket = boardBasket([available, unassigned]);
  const shared = new Map([[basket.id, basket]]);
  const { page, orders, requests } = await fixture(t, { shared });
  const locate = page.locator('[data-supply-basket="' + basket.id + '"]');
  const group = locate.locator('details').filter({ hasText: 'Без поставщика' });
  const title = group.locator('summary');
  const row = group.getByText(/^6 м(?: · |$)/);
  await row.waitFor();
  await title.click();
  await row.waitFor({ state: 'hidden' });
  await title.focus();
  await title.press('Space');
  await row.waitFor();
  const orderColumn = page.getByRole('region', { name: 'Заказать', exact: true });
  const [start, end] = await Promise.all([row.boundingBox(), orderColumn.boundingBox()]);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 40, end.y + 75, { steps: 12 });
  await page.mouse.up();
  await row.waitFor({ state: 'hidden' });
  assert.equal(orders[0].selection, 'catalog');
  assert.equal(orders[0].rowIndex, 1);
  assert.deepEqual(orders[0].items, [{ materialId: unassigned.materialId, qty: 6 }]);
  assert.deepEqual(shared.get(basket.id).rows, [available]);
  assert.equal(requests.size, 1);

  const handle = locate.locator('summary').filter({ hasText: 'Альфа' });
  await handle.waitFor();
  const head = await handle.boundingBox();
  await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 40, end.y + 75, { steps: 12 });
  await page.mouse.up();
  await locate.waitFor({ state: 'hidden' });
  assert.equal(orders[1].selection, 'supplier');
  assert.equal(orders[1].supplierId, available.supplierId);
  assert.deepEqual(orders[1].items, [{ materialId: available.materialId, qty: 2, supplierId: available.supplierId }]);
});

for (const theme of ['light', 'dark']) {
  test('C304: корзины и заявки прокручиваются в одной колонке — ' + theme, async t => {
    const baskets = Array.from({ length: 3 }, (_, i) => boardBasket([
      { ...boardOrderRow(stock[0], i), name: 'Позиция корзины ' + (i + 1) },
      { ...boardOrderRow(stock[1], i), name: 'Дополнительная позиция корзины ' + (i + 1) },
    ], 'scroll-00000' + (i + 1)));
    const loose = { id: 'outside-basket', num: 801, title: 'Отдельная заявка', status: 'requested', qty: 1, unit: 'шт', ...orderSuppliers[0] };
    const { page, errors } = await fixture(t, { theme, shared: new Map(baskets.map(basket => [basket.id, basket])), initialRequests: [loose] });
    await page.setViewportSize({ width: 1100, height: 720 });
    const column = page.locator('.col[data-key="requested"]');
    const header = column.getByText('Формировать', { exact: true });
    const body = column.locator('.col-body');
    const lastBasket = column.locator('[data-supply-basket="scroll-000003"]');
    const looseCard = column.getByText(/№801 · Отдельная заявка/);
    await lastBasket.waitFor();
    await looseCard.waitFor();
    const styles = await column.locator('.request-basket-group').evaluateAll(groups => groups.map(group => {
      const groupStyle = getComputedStyle(group);
      const cardStyle = getComputedStyle(group.querySelector('.tcard'));
      return { index: group.dataset.oc, color: groupStyle.borderInlineStartColor,
        accent: groupStyle.borderInlineStartWidth, outline: cardStyle.borderTopWidth };
    }));
    assert.equal(styles.length, 3);
    assert.equal(new Set(styles.map(style => style.color)).size, 3);
    assert.equal(styles[2].index, '0');
    assert.ok(styles.every(style => style.accent === '4px' && style.outline === '2px'));
    const headerY = (await header.boundingBox()).y;
    assert.ok(await body.evaluate(el => el.scrollHeight > el.clientHeight), 'Корзины должны увеличивать высоту прокручиваемого списка');
    await column.getByText('Позиция корзины 1', { exact: true }).hover();
    const lastPosition = lastBasket.getByText('Позиция корзины 3', { exact: true });
    const wheelDelta = Math.round((await lastPosition.boundingBox()).y - (await body.boundingBox()).y - 24);
    assert.ok(wheelDelta > 0);
    await page.mouse.wheel(0, wheelDelta);
    await page.waitForFunction(el => {
      const row = el.getBoundingClientRect();
      const scroller = el.closest('.col-body');
      const clip = scroller?.getBoundingClientRect();
      return scroller?.scrollTop > 0 && row.top >= clip.top && row.bottom <= clip.bottom;
    }, await lastPosition.elementHandle());
    assert.equal((await header.boundingBox()).y, headerY);
    await shot(page, 'basket-column-scroll-' + theme);
    await lastPosition.hover();
    await page.mouse.wheel(0, 1200);
    await page.waitForFunction(() => {
      const el = document.querySelector('.col[data-key="requested"] .col-body');
      return el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
    });
    const viewport = await body.boundingBox();
    const last = await looseCard.boundingBox();
    assert.ok(last.y >= viewport.y && last.y + last.height <= viewport.y + viewport.height);
    await looseCard.hover();
    await page.mouse.wheel(0, -1200);
    await page.waitForFunction(() => document.querySelector('.col[data-key="requested"] .col-body').scrollTop === 0);
    for (const id of ['scroll-000001', 'scroll-000002']) {
      const group = column.locator('[data-supply-basket="' + id + '"] .request-basket-group');
      await group.locator('summary').click();
      assert.equal(await group.getAttribute('open'), null);
    }
    await shot(page, 'basket-group-colors-' + theme);
    assert.deepEqual(errors, []);
  });
}


const c305Products = [
  { id: '771111111111111111111111', sku: 'П-013', name: 'Стойка опорная', composition: [] },
  { id: '772222222222222222222222', sku: 'П-014', name: 'Стойка опорная', composition: [] },
];

test('C305: в закрытой «Продукции» корзине можно дать название без поиска изделий', async t => {
  const shared = new Map();
  const { page, errors } = await fixture(t, { shared, products: c305Products, sections: ['requests'] });
  const lookups = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/supply/basket-templates/products') lookups.push(request.method());
  });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await add(panel, stock[0]);
  await btn(panel, 'Корзина (1)').click();
  await btn(panel, 'Сохранить на доске').click();
  const dialog = page.locator('.modal');
  await dialog.getByLabel('Название корзины', { exact: true }).fill('Крепёж на склад');
  assert.equal(await dialog.getByRole('combobox', { name: 'Изделие', exact: true }).count(), 0);
  await btn(dialog, 'Сохранить').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal([...shared.values()][0].name, 'Крепёж на склад');
  assert.equal([...shared.values()][0].productId, undefined);
  assert.deepEqual(lookups, []);
  assert.deepEqual(errors, []);
});

test('C305: именованная корзина выбирает точное изделие и сохраняет состав без закупки', async t => {
  const { page, posts, templateSaves, errors } = await fixture(t, { products: c305Products, sections: ['requests', 'products'] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await add(panel, stock[0]);
  await btn(panel, 'Корзина (1)').click();
  await btn(panel, 'Сохранить на доске').click();
  const dialog = page.locator('.modal');
  await dialog.getByLabel('Название корзины', { exact: true }).fill('Подборка крепежа');
  await dialog.getByRole('combobox', { name: 'Изделие', exact: true }).fill('П-014');
  await dialog.getByRole('option', { name: 'П-014 — Стойка опорная', exact: true }).click();
  await shot(page, 'basket-metadata');
  await btn(dialog, 'Сохранить').click();
  await panel.waitFor({ state: 'hidden' });
  const saved = page.locator('[data-supply-basket]').filter({ hasText: 'Подборка крепежа' });
  await saved.getByText('П-014 — Стойка опорная', { exact: false }).waitFor();
  await openSharedBasket(page, { id: await saved.getAttribute('data-supply-basket') });
  await btn(panel, 'Ещё действия').click();
  await panel.getByRole('menuitem', { name: 'Название и изделие', exact: true }).click();
  await dialog.getByLabel('Название корзины', { exact: true }).fill('Состав стойки');
  await btn(dialog, 'Сохранить').click();
  await panel.getByRole('heading', { name: 'Состав стойки', exact: true }).waitFor();
  await btn(panel, 'Сохранить для изделия').click();
  await dialog.getByLabel('Базовое количество изделий', { exact: true }).fill('2');
  await btn(dialog, 'Сохранить').click();
  await page.getByText('Состав сохранён в карточке изделия', { exact: true }).waitFor();
  assert.deepEqual(templateSaves, [{ revision: 2, baseQty: 2 }]);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C305: предпросмотр двух изделий, повтор того же заказа после перезагрузки и новый запуск', async t => {
  const product = c305Products[0];
  const rows = [boardOrderRow(stock[0], 0), boardOrderRow(stock[2])];
  const template = { id: 'template-305', productId: product.id, name: 'Подборка стойки', revision: 1, baseQty: 1, rows };
  const templates = new Map([[template.id, structuredClone(template)]]);
  const { page, templateCommands, requests, errors } = await fixture(t, {
    products: c305Products, templates, sections: ['requests', 'products'], loseTemplateResponse: true,
  });
  const panel = page.getByRole('dialog');
  async function visit() {
    await page.goto(origin + '/app/#products?open=' + product.id);
    await panel.getByRole('heading', { name: 'Сохранённые корзины', exact: true }).waitFor();
  }
  await visit();
  await btn(panel, 'Заказать по сохранённой корзине').click();
  await panel.getByText('Сверка рассчитана по текущему остатку', { exact: true }).waitFor();
  await panel.getByLabel('Количество изделий', { exact: true }).fill('2');
  await btn(panel, 'Проверить состав').click();
  const preview = panel.getByRole('table', { name: 'Состав закупки' });
  await preview.getByText('4 м', { exact: true }).waitFor();
  await preview.getByText('4 шт', { exact: true }).waitFor();
  await preview.getByText('Без поставщика', { exact: true }).waitFor();
  assert.deepEqual(templateCommands, []);
  await shot(page, 'product-purchase-preview');
  await btn(panel, 'Заказать').click();
  await btn(page.locator('.modal'), 'Перевести').click();
  await panel.getByText('Сервер ещё не подтвердил заказ. Проверьте прежнюю отправку.', { exact: true }).waitFor();
  assert.equal(templateCommands.length, 1);
  assert.equal(templateCommands[0].qty, 2);
  assert.equal(templateCommands[0].mode, 'all');
  await page.reload();
  await btn(panel, 'Проверить заказ').click();
  await panel.locator('[data-k="section"]').filter({ hasText: 'Проверьте прежнюю отправку' }).last()
    .getByRole('button', { name: 'Проверить заказ', exact: true }).click();
  await page.waitForURL(/status=ordered/);
  assert.deepEqual(templateCommands[0], templateCommands[1]);
  assert.equal(requests.size, 2);
  await panel.waitFor({ state: 'hidden' });
  await visit();
  await btn(panel, 'Заказать по сохранённой корзине').click();
  await btn(panel, 'Заказать').click();
  await btn(page.locator('.modal'), 'Перевести').click();
  await page.waitForURL(/status=ordered/);
  assert.notEqual(templateCommands[1].operationId, templateCommands[2].operationId);
  assert.deepEqual(templates.get(template.id), template);
  assert.equal(requests.size, 4);
  assert.deepEqual(errors, []);
});


const c307Op = {
  split: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000307',
  active: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000308',
};
function purchasedRow(id, count, status, supplier, origin, suffix) {
  return { id: 'existing-' + id, num: id, title: 'Позиция ' + id, status, qty: count, unit: 'шт',
    basketOrder: origin, ...orderSuppliers[supplier],
    ...(suffix ? { invoiceId: 'inv-' + suffix, invoiceNo: suffix } : {}),
  };
}

for (const theme of ['light', 'soft', 'dark']) test('C335: группа → черновик поставщика и исходные корзины · ' + theme, async t => {
  const sourceBasket = { id: 'basket-DE0DB4', operationId: c307Op.split, name: 'Метизы', productSku: '6108', productName: 'Геометрия', requestCount: 1, canReturn: false };
  const targetBasket = { id: 'basket-F229CA', operationId: c307Op.active, name: 'Товар в корзине', requestCount: 1, canReturn: false };
  const draft = (num, qty, invoiceId, basketOrder, supplier = 0) => ({
    ...purchasedRow(num, qty, 'ordered', supplier, basketOrder), title: num === 1159 ? 'Винт М6' : 'Гайка М6',
    invoiceId, invoiceStatus: 'draft', invoiceCanAttach: true, ...(supplier === 0 ? { supplierName: 'Все инструменты.ру' } : {}),
  });
  const source = draft(1159, 3, 'source', sourceBasket);
  const target = draft(1160, 1, 'target', targetBasket);
  const other = { ...draft(1161, 2, 'other', { ...targetBasket, id: 'basket-111111' }, 1), supplierName: source.supplierName };
  const forming = purchasedRow(1162, 6, 'requested', 0);
  const posted = [], previews = [];
  const targetInvoice = { id: 'target', status: 'draft', version: 2, requests: [target], supplierId: target.supplierId, basketContext: { kind: 'invoice' },
    supplierName: target.supplierName, amount: 0 };
  const moved = { ...source, invoiceId: 'target', basketOrder: { ...sourceBasket, canReturn: false } };
  const path = '/api/supply/invoices/source/';
  const history = '/api/supply/baskets/' + sourceBasket.id + '/orders/' + sourceBasket.operationId;
  const { page, requests, errors } = await fixture(t, {
    theme, canMoney: true, initialRequests: [target, source, other, forming],
    invoiceMocks: new Map([['target', targetInvoice]]),
    invoiceMerge: {
      match: value => value.startsWith(path) || value === history,
      run: ({ route, req, url, path: requestPath, requests }) => {
        if (requestPath === history) return route.fulfill({ json: { ...sourceBasket, requests: [moved] } });
        if (requestPath.endsWith('/merge-preview')) {
          previews.push(Object.fromEntries(url.searchParams));
          return route.fulfill({ json: { source: { id: 'source', version: 1, requestIds: [source.id], lines: 1, amount: 0 },
            target: { id: 'target', version: 2, requestIds: [target.id], lines: 1, amount: 0 } } });
        }
        posted.push(req.postDataJSON());
        if (posted.length === 1) return route.abort('failed');
        requests.set(source.id, moved);
        targetInvoice.requests.push(moved);
        targetInvoice.version++;
        return route.fulfill({ json: { targetInvoiceId: 'target', moved: 1, amount: 0, invoice: targetInvoice } });
      },
    },
  });
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  const shell = id => ordered.locator('[data-ordered-invoice="' + id + '"]');
  const handle = shell('source').locator('.request-basket-group > summary .form-sec-t');
  const dialog = page.getByRole('dialog');
  await page.setViewportSize({ width: 1024, height: 1100 });
  await shell('source').locator('.request-basket-group > summary[data-basket-drag]').waitFor();
  const narrow = await handle.evaluate(el => [
    el.textContent, el.offsetHeight,
  ]);
  assert.equal(narrow[0], 'Все инструменты.ру');
  assert.ok(narrow[1] < 45, 'имя поставщика читается в штатной шапке');
  await shot(page, 'C335-compact-' + theme);
  await page.setViewportSize({ width: 1440, height: 1450 });
  const summary = shell('source').locator('.request-basket-group > summary');
  if (await summary.evaluate(el => el.parentElement.open)) await summary.press('Enter');
  assert.equal(await summary.evaluate(el => el.parentElement.open), false);
  await dragBetween(page, handle, shell('other').locator('.t-meta').last());
  await page.locator('.toasts').getByText('Выберите открытый черновик того же поставщика.').waitFor();
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(previews, []);
  assert.equal(await btn(shell('source'), 'Объединить со счётом…').count(), 0);
  await page.locator('.drag-ghost').first().waitFor({ state: 'hidden' });
  await page.locator('.toasts .toast').first().waitFor({ state: 'hidden' });
  await dragBetween(page, handle, shell('target').locator(':scope > .k-headbar'), { cancel: true, during: async point => {
    const ghost = page.locator('.drag-ghost.k-drag-caption');
    assert.equal(await ghost.textContent(), '1 поз. · Все инструменты.ру');
    const detail = await ghost.evaluate((el, point) => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      const target = document.elementFromPoint(point.x, point.y)?.closest('[data-ordered-invoice]');
      return { clear: point.y >= rect.bottom, transparent: style.pointerEvents === 'none', opacity: style.opacity,
        background: style.backgroundColor, target: target?.dataset.orderedInvoice, drop: target?.hasAttribute('data-drag-frame-target') };
    }, point);
    assert.ok(detail.clear && detail.transparent && detail.opacity === '1' && detail.background !== 'rgba(0, 0, 0, 0)');
    assert.equal(detail.target, 'target');
    assert.equal(detail.drop, true);
    await shot(page, 'C335-drag-caption-' + theme);
  } });
  await page.locator('.drag-ghost').first().waitFor({ state: 'hidden' });
  await page.locator('.toasts .toast').first().waitFor({ state: 'hidden' });
  await shot(page, 'C335-board-before-' + theme);
  assert.deepEqual(posted, []);
  const targetLine = shell('target').getByRole('link', { name: '№1160' });
  await dragBetween(page, handle, targetLine);
  await shell('source').waitFor({ state: 'hidden' });
  assert.equal(await dialog.count(), 0);
  const movedLine = shell('target').locator('a').filter({ hasText: '№1159' });
  await movedLine.waitFor({ state: 'attached' });
  assert.equal(posted.length, 2);
  assert.deepEqual(posted[0], posted[1]);
  assert.deepEqual(previews[0], { mode: 'basketDraft', targetId: 'target', sourceBasketId: sourceBasket.id, sourceOperationId: sourceBasket.operationId });
  assert.deepEqual(posted[0].sourceRequestIds, [source.id]);
  assert.deepEqual(posted[0].targetRequestIds, [target.id]);
  assert.equal(requests.get(forming.id), forming);
  assert.equal(requests.get(other.id), other);
  await page.reload();
  await movedLine.waitFor({ state: 'attached' });
  await btn(shell('target'), 'Открыть в редакторе корзины').click();
  await page.waitForURL(url => decodeURIComponent(url.hash).includes('open=invoice-draft:target'));
  await page.locator('.toasts .toast').waitFor({ state: 'hidden' });
  await shot(page, 'C335-merged-' + theme);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C335: из Формировать в уже объединённый черновик · ' + theme, async t => {
  const supplier = { ...orderSuppliers[0], supplierName: 'Все инструменты.ру' };
  const targetBasket = { id: 'basket-F229CA', operationId: c307Op.active, name: 'Стяжка', requestCount: 1, canReturn: false };
  const previousBasket = { id: 'basket-DE0DB4', operationId: c307Op.split, name: 'Метизы', requestCount: 1, canReturn: false };
  const incoming = [
    { ...purchasedRow(1181, 1, 'requested', 0), ...supplier, title: 'Трещотка' },
    { ...purchasedRow(1182, 5, 'requested', 0), ...supplier, title: 'Биты' },
  ];
  const neighbor = { ...purchasedRow(1183, 12, 'requested', 1), title: 'Прокладка другого поставщика' };
  const single = { ...purchasedRow(1184, 2, 'requested', 0), ...supplier, title: 'Переходник' };
  const sourceBasket = { ...boardBasket([], 'basket-654321'), name: 'Ожидают заказа', linkedRequests: [...incoming, neighbor] };
  const singleBasket = { ...boardBasket([], 'basket-543210'), name: 'Одна строка', linkedRequests: [single] };
  const shared = new Map([[sourceBasket.id, sourceBasket], [singleBasket.id, singleBasket]]);
  for (let i = 0; i < 9; i++) {
    const basket = boardBasket([boardOrderRow(stock[0], 1)], 'basket-extra-' + i);
    shared.set(basket.id, basket);
  }
  const target = [
    { ...purchasedRow(1185, 3, 'ordered', 0, targetBasket), ...supplier, title: 'Стяжка' },
    { ...purchasedRow(1186, 8, 'ordered', 0, previousBasket), ...supplier, title: 'Шайба' },
  ].map(row => ({ ...row, invoiceId: 'target', invoiceStatus: 'draft', invoiceCanAttach: true }));
  const invoice = { id: 'target', status: 'draft', version: 7, requests: [...target], basketContext: { kind: 'invoice' }, ...supplier };
  const otherInvoices = Array.from({ length: 10 }, (_, i) => ({
    ...purchasedRow(1190 + i, 1, 'ordered', 1, { ...previousBasket, id: 'extra-invoice-basket-' + i, name: 'Дополнительная корзина' }),
    invoiceId: 'other-invoice-' + i, invoiceStatus: 'draft', invoiceCanAttach: true,
  }));
  const posted = [];
  const { page, requests, errors } = await fixture(t, { canMoney: true, shared, theme,
    initialRequests: [...target, ...incoming, neighbor, single, ...otherInvoices], invoiceMocks: new Map([['target', invoice]]),
    invoiceMerge: {
      match: path => [sourceBasket.id, singleBasket.id].some(id => path === '/api/supply/baskets/' + id + '/order'),
      run: ({ route, req, path, requests }) => {
        const body = req.postDataJSON();
        posted.push(body);
        if (!Array.isArray(body.items)) return route.fulfill({ status: 400, json: { message: 'items must be an array' } });
        const basket = path.includes(sourceBasket.id) ? sourceBasket : singleBasket;
        const toMove = basket.linkedRequests.filter(row => body.requestIds.includes(row.id));
        const ordered = toMove.map(row => ({ ...row, status: 'ordered', invoiceId: 'target', invoiceStatus: 'draft', invoiceCanAttach: true,
          basketOrder: { id: basket.id, name: basket.name, operationId: body.operationId, requestCount: toMove.length, canReturn: false } }));
        for (const row of ordered) requests.set(row.id, row);
        invoice.requests.push(...ordered);
        invoice.version++;
        const remaining = basket.linkedRequests.filter(row => !body.requestIds.includes(row.id));
        if (remaining.length) shared.set(basket.id, { ...basket, linkedRequests: remaining, revision: 2 });
        else shared.delete(basket.id);
        return route.fulfill({ json: { operationId: body.operationId, revision: 2, remaining: remaining.length, requestIds: body.requestIds, invoiceIds: ['target'] } });
      },
    },
  });
  await page.setViewportSize({ width: 1440, height: 950 });
  const source = page.locator('[data-supply-basket="' + sourceBasket.id + '"]');
  const destination = page.locator('[data-ordered-invoice="target"]');
  const summary = source.locator('.request-basket-group > summary').filter({ hasText: supplier.supplierName });
  const sibling = source.locator('.request-basket-group').filter({ hasText: neighbor.supplierName });
  const previous = destination.locator('.request-basket-group');
  const destinationHead = previous.locator('summary');
  const blade = page.locator('[data-supply-basket="' + singleBasket.id + '"]').getByText('2 шт', { exact: true });
  const dialog = page.getByRole('dialog');
  await sibling.locator('summary .form-sec-t').click();
  await previous.locator('summary .form-sec-t').click();
  assert.equal(await sibling.evaluate(node => node.open), false);
  assert.equal(await previous.evaluate(node => node.open), false);
  const requestedScroll = page.locator('.col[data-key="requested"] .col-body');
  const orderedScroll = page.locator('.col[data-key="ordered"] .col-body');
  await requestedScroll.evaluate(node => { node.scrollTop = 55; });
  await orderedScroll.evaluate(node => { node.scrollTop = 60; });
  const scrollPair = () => Promise.all([requestedScroll, orderedScroll].map(node => node.evaluate(el => el.scrollTop)));
  assert.deepEqual(await scrollPair(), [55, 60], JSON.stringify(await Promise.all([requestedScroll, orderedScroll]
    .map(node => node.evaluate(el => [el.clientHeight, el.scrollHeight, getComputedStyle(el).overflowY])))));
  await dragBetween(page, summary.locator('.form-sec-t'), destinationHead, { cancel: true });
  await page.locator('.drag-ghost').first().waitFor({ state: 'hidden' });
  await shot(page, 'C335-formation-before-' + theme);
  assert.deepEqual(posted, []);
  const beforeScroll = await scrollPair();
  assert.ok(beforeScroll.every(top => top > 0));
  const apiCalls = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.method()); });
  let startTime = performance.now(), callStart = apiCalls.length;
  await dragBetween(page, summary.locator('.form-sec-t'), destinationHead);
  await destination.getByRole('link', { name: '№1182', includeHidden: true }).waitFor({ state: 'attached' });
  assert.equal(await dialog.count(), 0);
  await source.getByText(/Позиций: 1$/).waitFor();
  assert.equal(await sibling.evaluate(node => node.open), false);
  assert.equal(await previous.evaluate(node => node.open), false);
  assert.equal(await source.getByText(/Трещотка/).count(), 0);
  t.diagnostic('Учебный API, две позиции: ' + Math.round(performance.now() - startTime) + ' мс, ' + (apiCalls.length - callStart) + ' HTTP запросов до обновления обеих колонок.');
  assert.deepEqual(await scrollPair(), beforeScroll);
  assert.equal(posted[0].selection, 'supplier');
  assert.deepEqual(posted[0].requestIds, incoming.map(row => row.id));
  assert.deepEqual(posted[0].items, []);
  assert.equal(posted[0].rowIndexes, undefined);
  assert.deepEqual(posted[0].targetRequestIds, target.map(row => row.id));
  assert.equal(requests.get(neighbor.id), neighbor);
  startTime = performance.now();
  callStart = apiCalls.length;
  await dragBetween(page, blade, destinationHead);
  await destination.getByRole('link', { name: '№1184', includeHidden: true }).waitFor({ state: 'attached' });
  assert.equal(posted[1].selection, 'requests');
  assert.deepEqual(posted[1].requestIds, [single.id]);
  assert.deepEqual(posted[1].items, []);
  assert.equal(posted[1].rowIndex, undefined);
  assert.equal(posted[1].targetVersion, 8);
  t.diagnostic('Учебный API, одна позиция: ' + Math.round(performance.now() - startTime) + ' мс, ' + (apiCalls.length - callStart) + ' HTTP запросов до обновления строки счёта.');
  await page.locator('.col[data-key="requested"] .col-head .n').getByText('0', { exact: true }).waitFor();
  await page.locator('.toasts').getByText(/^Добавлено в счёт:/).last().waitFor({ state: 'hidden' });
  await previous.locator('summary .form-sec-t').click();
  assert.equal(await previous.locator('.tcard').count(), 5);
  await shot(page, 'C335-formation-merged-' + theme);
  assert.deepEqual(errors, []);
});

test('C335: частичная строка между черновиками и адресный возврат в Формировать', async t => {
  const sourceBasket = { id: 'basket-DE0DB4', operationId: c307Op.split, name: 'Метизы', requestCount: 2, canReturn: false };
  const targetBasket = { id: 'basket-F229CA', operationId: c307Op.active, name: 'Стяжка', requestCount: 1, canReturn: false };
  const row = (n, qty, invoiceId, basketOrder) => ({ ...purchasedRow(n, qty, 'ordered', 0, basketOrder),
    invoiceId, invoiceStatus: 'draft', invoiceCanAttach: true });
  const source = [row(1187, 3, 'source', sourceBasket), row(1188, 4, 'source', sourceBasket)];
  const target = row(1189, 2, 'target', targetBasket);
  const unknown = row(1199, 1, 'unknown');
  const explicit = boardBasket([], 'basket-654321');
  const shared = new Map([[explicit.id, explicit]]);
  const invoices = new Map([
    ['source', { id: 'source', status: 'draft', version: 3, requests: [...source] }],
    ['target', { id: 'target', status: 'draft', version: 4, requests: [target] }],
  ]);
  const previewCalls = [], mergeCalls = [], returnCalls = [];
  const { page, requests, errors } = await fixture(t, { canMoney: true, shared, invoiceMocks: invoices,
    initialRequests: [...source, target, unknown], invoiceMerge: {
      match: path => ['/merge-preview', '/merge', '/return-basket-lines'].some(suffix => path.endsWith(suffix)),
      run: ({ route, req, url, path, requests }) => {
        const id = path.split('/').at(-2);
        const from = invoices.get(id);
        if (path.endsWith('/merge-preview')) {
          previewCalls.push(Object.fromEntries(url.searchParams));
          const to = invoices.get('target');
          return route.fulfill({ json: { source: { id, version: from.version, requestIds: from.requests.map(row => row.id) },
            target: { id: 'target', version: to.version, requestIds: to.requests.map(row => row.id) } } });
        }
        const body = req.postDataJSON();
        const moved = from.requests.filter(row => body.moveRequestIds.includes(row.id));
        from.requests = from.requests.filter(row => !body.moveRequestIds.includes(row.id));
        from.version++;
        if (path.endsWith('/merge')) {
          mergeCalls.push(body);
          const to = invoices.get('target');
          to.requests.push(...moved.map(row => ({ ...row, invoiceId: 'target' })));
          to.version++;
          for (const row of to.requests) requests.set(row.id, row);
          return route.fulfill({ json: { targetInvoiceId: 'target', moved: moved.length } });
        }
        returnCalls.push(body);
        const basketId = body.targetBasketId || body.sourceBasketId;
        const basket = shared.get(basketId) || boardBasket([], basketId);
        for (const row of moved) requests.set(row.id, { ...row, invoiceId: undefined, basketOrder: undefined, status: 'requested' });
        const linkedRequests = [...(basket.linkedRequests || []), ...moved.map(row => requests.get(row.id))];
        shared.set(basketId,{ ...basket, linkedRequests, revision: basket.revision + 1 });
        return route.fulfill({ json: { sourceInvoiceId: id, operationId: body.operationId, requestIds: body.moveRequestIds,
          basketId, revision: basket.revision + 1, remaining: linkedRequests.length } });
      },
    },
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  const box = id => page.locator('[data-ordered-invoice="' + id + '"]');
  const formation = page.locator('.col[data-key="requested"]');
  const beforeConflict = await box('unknown').elementHandle();
  await dragBetween(page, box('unknown').getByText('1 шт', { exact: true }), formation.locator('.col-head'));
  // После отказа 409 доска обновляется. Следующий захват должен идти уже по новой разметке.
  await page.waitForFunction(node => !node.isConnected, beforeConflict);
  assert.deepEqual(returnCalls, []);
  await dragBetween(page, box('source').getByText('3 шт', { exact: true }), box('target').getByRole('link', { name: '№1189' }));
  await box('target').getByRole('link', { name: '№1187' }).waitFor();
  await box('source').getByRole('link', { name: '№1188' }).waitFor();
  assert.deepEqual(mergeCalls[0].moveRequestIds, [source[0].id]);
  assert.deepEqual(mergeCalls[0].sourceRequestIds, source.map(row => row.id));
  assert.equal(previewCalls[0].moveRequestIds, source[0].id);
  await dragBetween(page, box('target').getByText('3 шт', { exact: true }), page.locator('[data-supply-basket="' + explicit.id + '"] > .k-headbar'));
  await page.locator('[data-supply-basket="' + explicit.id + '"]').getByText(/№1187/).waitFor();
  assert.equal(returnCalls[0].targetBasketId, explicit.id);
  assert.equal(returnCalls[0].targetRevision, explicit.revision);
  assert.deepEqual(returnCalls[0].moveRequestIds, [source[0].id]);
  await dragBetween(page, box('source').locator('.form-sec-t'), formation.locator('.col-head'));
  await page.locator('[data-supply-basket="' + sourceBasket.id + '"]').getByText(/№1188/).waitFor();
  assert.equal(returnCalls[1].targetBasketId, undefined);
  assert.deepEqual(returnCalls[1].moveRequestIds, [source[1].id]);
  await box('source').waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(errors, []);
});

test('C335: каталожная строка и смешанная группа между корзинами Формировать', async t => {
  const linked = { ...purchasedRow(1197, 5, 'requested', 0), title: 'Связанная позиция' };
  const basket = { ...boardBasket([{ ...boardOrderRow(stock[0], 0), qty: 3 }, { ...boardOrderRow(stock[1], 0), qty: 6 }]),
    linkedRequests: [linked] };
  const destination = boardBasket([], 'basket-654321');
  const shared = new Map([[basket.id, basket], [destination.id, destination]]);
  const moves = [];
  const { page, errors } = await fixture(t, { shared, initialRequests: [linked], canMoney: true, invoiceMerge: {
    match: path => path === '/api/supply/baskets/request-move',
    run: ({ route, req }) => {
      const body = req.postDataJSON();
      moves.push(body);
      const source = shared.get(basket.id), target = shared.get(destination.id);
      const raw = source.rows.filter((_, n) => body.rowIndexes.includes(n));
      const linked = source.linkedRequests.filter(row => body.requestIds.includes(row.id));
      shared.set(source.id, { ...source, revision: source.revision + 1, rows: source.rows.filter((_, n) => !body.rowIndexes.includes(n)),
        linkedRequests: source.linkedRequests.filter(row => !body.requestIds.includes(row.id)) });
      shared.set(target.id, { ...target, revision: target.revision + 1, rows: [...target.rows, ...raw], linkedRequests: [...(target.linkedRequests || []), ...linked] });
      return route.fulfill({ json: { requestIds: body.requestIds, rowIndexes: body.rowIndexes } });
    },
  } });
  await page.setViewportSize({ width: 1440, height: 1100 });
  const box = id => page.locator('[data-supply-basket="' + id + '"]');
  await dragBetween(page, box(basket.id).getByText(/^3 м/),
    box(destination.id).locator(':scope > .k-headbar'));
  await box(destination.id).getByText(/Балка 10/).waitFor();
  assert.deepEqual(moves[0].rowIndexes, [0]);
  assert.deepEqual(moves[0].requestIds, []);
  assert.equal(moves[0].supplierId, undefined);
  await dragBetween(page, box(basket.id).locator('.form-sec-t'), box(destination.id).locator(':scope > .k-headbar'));
  await btn(box(destination.id), 'Показать ещё 1').click();
  await box(destination.id).getByText(/Связанная позиция/).waitFor();
  assert.deepEqual(moves[1].rowIndexes, [0]);
  assert.deepEqual(moves[1].requestIds, [linked.id]);
  assert.equal(moves[1].supplierId, orderSuppliers[0].supplierId);
  assert.equal(moves[1].source.revision, 2);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C335: свёрнутая группа в шапку соседней корзины · ' + theme, async t => {
  const part = { ...boardOrderRow(stock[0], 0), qty: 17, note: 'Исполнение 6108' };
  const sibling = { ...boardOrderRow(stock[1], 1), supplierName: 'СТИЛМАН' };
  const source = { ...boardBasket([part, sibling], 'basket-DE0DB4'), name: 'Метизы',
    productId: 'product-6108', productSku: '6108', productName: 'Геометрия', linkedRequests: [] };
  const oldLines = [1196, 1197, 1198].map(num => purchasedRow(num, 1, 'requested', 0));
  const destination = { ...boardBasket([boardOrderRow(stock[2], 0)], 'basket-F229CA'), linkedRequests: oldLines };
  const shared = new Map([[destination.id, destination], [source.id, source]]);
  const commands = [];
  const { page, errors, basketPatches } = await fixture(t, { theme, shared, initialRequests: oldLines, canMoney: true, invoiceMerge: {
    match: path => path === '/api/supply/baskets/request-move',
    run: ({ route, req }) => {
      const body = req.postDataJSON();
      commands.push(body);
      const from = shared.get(body.source.id), to = shared.get(body.target.id);
      if (body.source.revision !== from.revision || body.target.revision !== to.revision) {
        return route.fulfill({ status: 409, json: { message: 'Устаревшая корзина' } });
      }
      const raw = from.rows.filter((_, n) => body.rowIndexes.includes(n)).map(row => row.rowId ? row
        : { ...row, rowId: '000000000000000000001245' });
      shared.set(from.id, { ...from, revision: from.revision + 1, rows: from.rows.filter((_, n) => !body.rowIndexes.includes(n)) });
      shared.set(to.id, { ...to, revision: to.revision + 1, rows: [...to.rows, ...raw] });
      return route.fulfill({ json: { requestIds: body.requestIds, rowIndexes: body.rowIndexes } });
    },
  } });
  await page.setViewportSize({ width: 1440, height: 1500 });
  const locate = basket => page.locator('[data-supply-basket="' + basket.id + '"]');
  const group = basket => locate(basket).locator('.request-basket-group > summary').filter({ hasText: 'Альфа' });
  await group(destination).click();
  await group(source).click();
  assert.equal(await group(source).evaluate(el => el.parentElement.open), false);
  assert.equal(await group(destination).evaluate(el => el.parentElement.open), false);
  await dragBetween(page, group(source), locate(destination).locator(':scope > .k-headbar'));
  await locate(destination).getByText(/Позиций: 5/).waitFor();
  await locate(source).getByText(/Позиций: 1/).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(commands[0].rowIndexes, [0]);
  assert.deepEqual(commands[0].requestIds, []);
  assert.deepEqual(shared.get(source.id).rows, [sibling]);
  await shot(page, 'C335-product-transfer-' + theme);
  assert.equal(shared.get(source.id).productId, source.productId);
  assert.deepEqual(shared.get(destination.id).linkedRequests, oldLines);
  await page.reload();
  await locate(destination).getByText(/Позиций: 5/).waitFor();
  const editor = await openSharedBasket(page, destination);
  await btn(editor, 'Редактировать').click();
  const materialRow = editor.locator('tr').filter({ hasText: stock[0].name }).first();
  await materialRow.getByRole('button', { name: /увеличить/i }).click();
  await btn(editor, 'Сохранить корзину').click();
  assert.ok(basketPatches.some(patch => patch.rows?.some(row => row.rowId === '000000000000000000001245' &&
    row.note === 'Исполнение 6108' && row.qty === 18)));
  await editor.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.reload();
  await locate(destination).getByText(/Позиций: 5/).waitFor();
  if (!(await group(destination).evaluate(el => el.parentElement.open))) await group(destination).click();
  const more = locate(destination).getByRole('button', { name: /^Показать ещё/ });
  if (await more.isVisible()) await more.click();
  const moved = locate(destination).getByText(/^18 *(м|шт)(?: · |$)/);
  const reverseTarget = locate(source).locator('.request-basket-group > summary').filter({ hasText: 'СТИЛМАН' });
  await reverseTarget.scrollIntoViewIfNeeded();
  await moved.scrollIntoViewIfNeeded();
  await dragBetween(page, moved, reverseTarget);
  await page.waitForTimeout(350);
  assert.equal(commands.length, 2);
  await locate(source).getByText(/Позиций: 2/).waitFor();
  assert.equal(commands[1].target.id, source.id);
  assert.equal(shared.get(source.id).rows[1].rowId, '000000000000000000001245');
  assert.equal(shared.get(destination.id).rows.length, 1);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C335: изделие смешанного счёта видно у своей компактной строки · ' + theme, async t => {
  const origin = { id: 'basket-DE0DB4', operationId: c307Op.active, name: 'Метизы', requestCount: 2,
    productId: 'product-6108', productSku: '6108', productName: 'Геометрия', canReturn: true };
  const withoutProduct = { ...origin, productId: undefined, productSku: undefined, productName: undefined };
  const rows = [origin, withoutProduct].map((basketOrder, index) => ({
    ...purchasedRow(1190 + index, index + 1, 'ordered', 0, basketOrder),
    invoiceId: 'mixed-invoice', invoiceStatus: 'draft', invoiceCanAttach: true,
  }));
  const { page, errors } = await fixture(t, { theme, canMoney: true, initialRequests: rows });
  const shell = page.locator('[data-ordered-invoice="mixed-invoice"]');
  const heading = shell.locator(':scope > .k-headbar .t-title');
  assert.doesNotMatch(await heading.innerText(), /Метизы/u);
  await shell.getByText('Альфа', { exact: true }).waitFor();
  assert.doesNotMatch(await shell.locator(':scope > .t-meta').innerText(), /6108|Геометрия/);
  const position = num => shell.locator('.request-basket-group .tcard').filter({ has: page.getByRole('link', { name: '№' + num, exact: true }) });
  await position(1190).getByText('6108 — Геометрия', { exact: true }).waitFor();
  assert.equal(await position(1191).getByText('6108 — Геометрия', { exact: true }).count(), 0);
  assert.equal(await shell.getByRole('button', { name: /Подробности/ }).count(), 0);
  assert.deepEqual(errors, []);
});

test('C335: свободные заявки двигаются в черновик и возвращаются без создания корзины', async t => {
  const basketOrder = { id: 'basket-F229CA', operationId: c307Op.active, name: 'Основная корзина', requestCount: 1, canReturn: false };
  const target = { ...purchasedRow(1191, 3, 'ordered', 0, basketOrder), invoiceId: 'target', invoiceStatus: 'draft', invoiceCanAttach: true };
  const free = [purchasedRow(1192, 1, 'requested', 0), purchasedRow(1193, 5, 'requested', 0)];
  const invoice = { id: 'target', status: 'draft', version: 3, requests: [target], ...orderSuppliers[0] };
  const writes = [];
  const { page, errors } = await fixture(t, { canMoney: true, invoiceMocks: new Map([['target', invoice]]),
    initialRequests: [target, ...free], invoiceMerge: {
      match: path => path.endsWith('/attach-free-draft') || path.endsWith('/return-basket-lines'),
      run: ({ route, req, path, requests }) => {
        const body = req.postDataJSON();
        writes.push(body);
        invoice.version++;
        if (path.endsWith('/attach-free-draft')) {
          for (const id of body.requestIds) {
            const row = { ...requests.get(id), status: 'ordered', invoiceId: 'target', invoiceStatus: 'draft',
              invoiceCanAttach: true, freeDraftOrigin: true };
            invoice.requests.push(row);
            requests.set(id, row);
          }
          return route.fulfill({ json: { targetInvoiceId: 'target', requestIds: body.requestIds, version: invoice.version } });
        }
        invoice.requests = invoice.requests.filter(row => !body.moveRequestIds.includes(row.id));
        for (const id of body.moveRequestIds) requests.set(id, { ...requests.get(id), status: 'requested',
          invoiceId: undefined, freeDraftOrigin: undefined });
        return route.fulfill({ json: { sourceInvoiceId: 'target', operationId: body.operationId, requestIds: body.moveRequestIds,
          basketId: null, revision: null, remaining: free.length } });
      } } });
  const formation = page.locator('.col[data-key="requested"]');
  const ordered = page.locator('[data-ordered-invoice="target"]');
  const name = formation.locator('.db-oh-main').getByText('Альфа');
  await dragBetween(page, name, ordered.getByRole('link', { name: '№1191' }));
  await ordered.getByRole('link', { name: '№1193' }).waitFor();
  assert.deepEqual(writes[0].requestIds, free.map(row => row.id));
  assert.deepEqual(writes[0].targetRequestIds, [target.id]);
  assert.equal(writes[0].version, 3);
  await dragBetween(page, ordered.getByText('5 шт', { exact: true }), formation.locator('.col-head'));
  await formation.getByText(/№1193/).waitFor();
  const result = page.locator('.toasts .toast[data-pointer-through]');
  await result.getByText('Возвращено в «Формировать»: 1').waitFor();
  assert.equal(await result.count(), 1);
  assert.equal(await result.evaluate(node => {
    const r = node.getBoundingClientRect();
    return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.toasts');
  }), false);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].moveRequestIds, [free[1].id]);
  assert.equal(writes[1].sourceBasketId, undefined);
  assert.equal(writes[1].targetBasketId, undefined);
  await ordered.getByRole('link', { name: '№1192' }).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'soft', 'dark']) test('C335 один список: свободная заявка к пяти строкам корзины · ' + theme, async t => {
  const supplier = { ...orderSuppliers[0], supplierName: 'ПРОММЕТИЗ' };
  const sourceBasket = { id: 'basket-A2245A', operationId: c307Op.active, name: 'Метизы', requestCount: 5,
    productId: 'product-6108', productSku: '6108', productName: 'Геометрия', canReturn: true };
  const draft = { invoiceId: '000000000000000000000335', invoiceStatus: 'draft', invoiceCanAttach: true };
  const photo = { url: '/uploads/c335-supplier-list.svg' };
  const starting = Array.from({ length: 5 }, (_, i) => ({
    ...purchasedRow(1167 + i, 20 + i, 'ordered', 0, sourceBasket), ...supplier, ...draft, photo, article: 'C335-' + i,
  }));
  const free = { ...purchasedRow(1166, 9, 'requested', 0), ...supplier, photo, article: 'C335-FREE' };
  const other = { ...starting[0], id: 'supplier-list-neighbor', num: 1172, invoiceId: 'other-supplier-list',
    supplierId: orderSuppliers[1].supplierId, basketOrder: undefined };
  const invoice = { id: draft.invoiceId, status: 'draft', version: 3, basketContext: { kind: 'invoice' },
    ...supplier, requests: [...starting] };
  const attachWrites = [], returns = [];
  const { page, requests, errors, returns: wholeReturns } = await fixture(t, { theme, canMoney: true, invoiceMocks: new Map([[invoice.id, invoice]]),
    initialRequests: [...starting, free, other], invoiceMerge: {
      match: path => path.startsWith('/api/supply/invoices/' + invoice.id + '/') &&
        (path.endsWith('/attach-free-draft') || path.endsWith('/return-basket-lines')),
      run: ({ route, req, path, requests }) => {
        const body = req.postDataJSON();
        invoice.version++;
        if (path.endsWith('/attach-free-draft')) {
          attachWrites.push(body);
          const moved = { ...free, ...draft, status: 'ordered', freeDraftOrigin: true };
          requests.set(free.id, moved);
          invoice.requests.push(moved);
          return route.fulfill({ json: { targetInvoiceId: invoice.id, requestIds: [free.id], version: invoice.version } });
        }
        returns.push(body);
        invoice.requests = invoice.requests.filter(row => !body.moveRequestIds.includes(row.id));
        for (const id of body.moveRequestIds) requests.set(id, { ...requests.get(id), status: 'requested',
          invoiceId: undefined, basketOrder: undefined, freeDraftOrigin: undefined });
        return route.fulfill({ json: { sourceInvoiceId: invoice.id, operationId: body.operationId, requestIds: body.moveRequestIds,
          basketId: body.sourceBasketId ?? null, revision: body.sourceBasketId ? 2 : null, remaining: invoice.requests.length } });
      } } });
  await page.route('**/uploads/c335-supplier-list.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><rect width="36" height="36" fill="#6c8c9a"/><path d="M7 25l16-16 5 5-16 16z" fill="#fff"/></svg>' }));
  const width = theme === 'soft' ? 1024 : 1440;
  await page.setViewportSize({ width, height: 1100 });
  const forming = page.locator('.col[data-key="requested"]');
  const ordered = page.locator('[data-ordered-invoice="' + invoice.id + '"]');
  const groups = ordered.locator('.request-basket-group');
  const summary = groups.locator('summary');
  const line = num => groups.getByRole('link', { name: '№' + num, exact: true });
  const numbers = group => group.getByRole('link', { name: /^№\d+$/u }).allTextContents();
  await line(1167).waitFor();
  assert.equal(await groups.count(), 1);
  assert.equal((await numbers(groups)).length, 5);
  await dragBetween(page, forming.locator('.db-oh-main').getByText(supplier.supplierName, { exact: true }), ordered.locator(':scope > .k-headbar'));
  await line(1166).waitFor();
  assert.deepEqual(attachWrites.map(body => body.requestIds), [[free.id]]);
  assert.deepEqual(attachWrites[0].targetRequestIds, starting.map(row => row.id));
  assert.equal(await groups.count(), 1);
  assert.equal(await ordered.locator('[data-basket-order]').count(), 0);
  assert.equal(await summary.locator('.form-sec-t').textContent(), supplier.supplierName);
  assert.equal(await summary.locator('.k-sec-n').textContent(), '6');
  const description = ordered.locator(':scope > .t-meta');
  assert.doesNotMatch(await description.textContent(), /ПРОММЕТИЗ/);
  await btn(ordered, 'Свернуть счёт').click();
  await line(1166).waitFor({ state: 'hidden' });
  assert.match(await description.textContent(), /ПРОММЕТИЗ/);
  await btn(ordered, 'Раскрыть счёт').click();
  await line(1166).waitFor();
  assert.doesNotMatch(await description.textContent(), /ПРОММЕТИЗ/);
  assert.equal(await summary.getAttribute('data-basket-drag'), null);
  assert.doesNotMatch(await groups.innerText(), /A2245A|Отдельные заявки|Вернуть всю корзину|Перетащите нужную группу/u);
  const transfers = btn(groups, 'Перенести группу заявок');
  await transfers.click();
  const sourceHandle = groups.getByText('№1167, №1168, №1169, №1170, №1171', { exact: true });
  assert.equal(await sourceHandle.getAttribute('data-basket-drag'), '1');
  assert.match(await sourceHandle.getAttribute('title'), /Заявки: №1167, №1168, №1169, №1170, №1171/u);
  const whole = groups.getByRole('group', { name: /Вернуть в «Формировать».*позиций: 5/u });
  assert.match(await whole.textContent(), /В «Формировать» · 5 поз./u);
  assert.equal(await whole.getAttribute('data-basket-drag'), '1');
  assert.ok((await whole.boundingBox()).y > (await sourceHandle.boundingBox()).y);
  await whole.click();
  await shot(page, 'C335-transfers-' + theme);
  await transfers.click();
  assert.equal(await sourceHandle.isVisible(), false);
  assert.deepEqual(wholeReturns, []);
  await line(1166).waitFor();
  const visible = await numbers(groups);
  assert.deepEqual(new Set(visible), new Set([...starting, free].map(row => '№' + row.num)));
  assert.equal(visible.length, 6);
  const neighbor = page.locator('[data-ordered-invoice="other-supplier-list"]');
  assert.deepEqual(await numbers(neighbor), ['№1172']);
  await summary.locator('.form-sec-chev').click();
  await line(1166).waitFor({ state: 'hidden' });
  await summary.locator('.form-sec-chev').click();
  await line(1166).waitFor();
  assert.equal(await groups.locator('img').count(), 6);
  await groups.locator('img').evaluateAll(async images => {
    images.forEach(image => { image.loading = 'eager'; });
    await Promise.all(images.map(image => image.decode()));
  });
  await page.locator('.toasts .toast').first().waitFor({ state: 'hidden' });
  if (process.env.C280_EVIDENCE) {
    await mkdir(process.env.C280_EVIDENCE, { recursive: true });
    await page.setViewportSize({ width, height: 1550 });
    await ordered.screenshot({ path: join(process.env.C280_EVIDENCE, 'C335-one-supplier-' + theme + '.png'), animations: 'disabled' });
    await page.setViewportSize({ width, height: 1100 });
  }
  await page.reload();
  await line(1166).waitFor();
  assert.deepEqual(await numbers(groups), visible);
  if (theme === 'light') {
    const partialRows = [starting[0], requests.get(free.id)].map(row => ({ ...row, invoicePartial: true }));
    await page.route('**/api/supply/requests?*', route => {
      const { searchParams } = new URL(route.request().url());
      const search = searchParams.get('search');
      if (!['C335-filter', 'C335-empty'].includes(search)) return route.fallback();
      const rows = search === 'C335-filter' && searchParams.get('status')?.includes('ordered') ? partialRows : [];
      return route.fulfill({ json: items(rows) });
    });
    // №1166 есть в обоих наборах. Сначала ждём ответ фильтра и уход старой строки.
    const filtered = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/supply/requests' && url.searchParams.get('search') === 'C335-filter'
        && url.searchParams.get('status') === 'ordered' && response.ok();
    });
    await page.goto(origin + '/app/#requests?view=board&q=C335-filter');
    await filtered;
    await line(1168).waitFor({ state: 'detached' });
    await line(1166).waitFor();
    assert.equal(await groups.count(), 1);
    assert.deepEqual(await numbers(groups), ['№1167', '№1166']);
    assert.equal(await groups.locator('[data-basket-drag]').count(), 0);
    await page.goto(origin + '/app/#requests?view=board&q=C335-empty');
    await ordered.waitFor({ state: 'detached' });
    await page.goto(origin + '/app/#requests?view=board');
    await line(1166).waitFor();
    assert.deepEqual(await numbers(groups), visible);
  }
  await btn(ordered, 'Открыть в редакторе корзины').click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('heading', { name: 'Состав черновика' }).waitFor();
  const editorRows = panel.getByRole('table', { name: 'Корзина', exact: true }).locator('tbody tr');
  // Шапка редактора видна до получения состава.
  await editorRows.first().waitFor();
  assert.equal(await editorRows.count(), 6);
  assert.deepEqual((await editorRows.allTextContents()).map(text => text.match(/№\d+/u)?.[0]), visible);
  await btn(panel, 'Закрыть').click();
  await line(1166).waitFor();
  assert.deepEqual(await numbers(groups), visible);
  await btn(ordered, 'Привязать счёт').click();
  await panel.getByRole('table', { name: 'Товары счёта' }).locator('tbody tr').last().waitFor();
  assert.equal(await panel.getByRole('table', { name: 'Товары счёта' }).locator('tbody tr').count(), 6);
  await btn(panel, 'Отмена').click();
  await btn(panel, 'Закрыть').click();
  await panel.waitFor({ state: 'hidden' });

  for (const [row, source] of [[starting[0], sourceBasket], [free, undefined]]) {
    await forming.locator('.col-head').scrollIntoViewIfNeeded();
    const quantity = groups.getByText(new RegExp('^' + row.qty + ' шт'));
    await quantity.scrollIntoViewIfNeeded();
    await dragBetween(page, quantity, forming.locator('.col-head'));
    await line(row.num).waitFor({ state: 'detached' });
    assert.deepEqual(returns.at(-1).moveRequestIds, [row.id]);
    assert.equal(returns.at(-1).sourceBasketId, source?.id);
    assert.equal(returns.at(-1).sourceOperationId, source?.operationId);
  }
  assert.equal(returns.length, 2);
  assert.equal((await numbers(groups)).length, 4);
  assert.equal(requests.get(other.id), other);
  assert.deepEqual(requests.get(starting[1].id), starting[1]);
  assert.deepEqual(errors, []);
});

test('C335 один список: равные части одной корзины имеют разные захваты', async t => {
  const basketOrder = { id: 'basket-A2245A', name: 'Метизы', requestCount: 2, canReturn: false };
  const rows = [c307Op.active, c307Op.split].flatMap((operationId, i) => [0, 1].map(offset => ({
    ...purchasedRow(1166 + i * 2 + offset, 2, 'ordered', 0, { ...basketOrder, operationId }),
    invoiceId: 'target', invoiceStatus: 'draft', invoiceCanAttach: true,
  })));
  const invoice = { id: 'target', status: 'draft', version: 3, requests: rows, ...orderSuppliers[0] };
  const { page, errors } = await fixture(t, { canMoney: true, invoiceMocks: new Map([['target', invoice]]), initialRequests: rows,
    invoiceMerge: {
      match: path => path.endsWith('/target/return-basket-lines'),
      run: ({ route, req, requests }) => {
        const body = req.postDataJSON();
        assert.equal(body.sourceOperationId, c307Op.split);
        assert.equal(body.sourceBasketId, basketOrder.id);
        assert.deepEqual(body.sourceRequestIds, rows.map(row => row.id));
        assert.deepEqual(body.moveRequestIds, rows.slice(2).map(row => row.id));
        for (const id of body.moveRequestIds) requests.set(id, { ...requests.get(id), status: 'requested', invoiceId: undefined, basketOrder: undefined });
        return route.fulfill({ json: { sourceInvoiceId: 'target', operationId: body.operationId, requestIds: body.moveRequestIds,
          basketId: basketOrder.id, revision: 2, remaining: 2 } });
      } } });
  const group = page.locator('[data-ordered-invoice="target"] .request-basket-group');
  await btn(group, 'Перенести группу заявок').click();
  const first = group.getByText('№1166, №1167', { exact: true });
  const second = group.getByText('№1168, №1169', { exact: true });
  assert.match(await first.getAttribute('title'), /Заявки: №1166, №1167$/u);
  assert.match(await second.getAttribute('title'), /Заявки: №1168, №1169$/u);
  await dragBetween(page, second, page.locator('.col[data-key="requested"] .col-head'));
  await group.getByRole('link', { name: '№1168', exact: true }).waitFor({ state: 'detached' });
  assert.deepEqual(await group.getByRole('link', { name: /^№\d+$/u }).allTextContents(), ['№1166', '№1167']);
  assert.deepEqual(errors, []);
});

test('C335: подбор свободной заявки в счёт сохраняет перенос строки исходной корзины', async t => {
  const basketOrder = { id: 'basket-F229CA', operationId: c307Op.active, name: 'Основная корзина', requestCount: 1 };
  const orderedRow = { ...purchasedRow(1194, 3, 'ordered', 0, basketOrder), invoiceId: 'target', invoiceStatus: 'draft', invoiceCanAttach: true };
  const free = { ...purchasedRow(1195, 1, 'requested', 0), title: 'Отдельная заявка для счёта' };
  const linked = { ...purchasedRow(1196, 1, 'requested', 0), title: 'Заявка соседней корзины' };
  const invoice = { id: 'target', status: 'draft', version: 3, requests: [orderedRow], ...orderSuppliers[0] };
  const basket = { ...boardBasket([]), id: 'basket-123456', linkedRequests: [linked] };
  const shared = new Map([[basket.id, basket]]);
  const writes = [];
  const { page, errors, invoiceWrites } = await fixture(t, { canMoney: true, invoiceMocks: new Map([['target', invoice]]),
    shared, initialRequests: [orderedRow, free, linked], invoiceMerge: {
      match: path => path.endsWith('/attach-free-draft') || path.endsWith('/return-basket-lines'),
      run: ({ route, req, path, requests }) => {
        const body = req.postDataJSON();
        writes.push(body);
        invoice.version++;
        if (path.endsWith('/attach-free-draft')) {
          const row = { ...free, status: 'ordered', invoiceId: invoice.id, invoiceStatus: 'draft', invoiceCanAttach: true, freeDraftOrigin: true };
          invoice.requests.push(row);
          requests.set(row.id, row);
          return route.fulfill({ json: { targetInvoiceId: invoice.id, requestIds: [row.id], version: invoice.version } });
        }
        assert.deepEqual(new Set(body.sourceRequestIds), new Set([orderedRow.id, free.id]));
        assert.deepEqual(body.moveRequestIds, [orderedRow.id]);
        assert.equal(body.sourceBasketId, basketOrder.id);
        assert.equal(body.sourceOperationId, basketOrder.operationId);
        invoice.requests = invoice.requests.filter(row => row.id !== orderedRow.id);
        const returned = { ...orderedRow, status: 'requested', invoiceId: undefined, basketOrder: undefined };
        requests.set(orderedRow.id, returned);
        shared.set(basketOrder.id, { ...boardBasket([], basketOrder.id), revision: 4, linkedRequests: [returned] });
        return route.fulfill({ json: { sourceInvoiceId: invoice.id, operationId: body.operationId, requestIds: [orderedRow.id],
          basketId: basketOrder.id, revision: 4, remaining: 1 } });
      } } });
  await page.goto(origin + '/app/#requests?of=invoicecard&open=target');
  await page.getByLabel('Добавить в счёт позицию из заявок').click();
  const option = page.getByRole('option', { name: /Отдельная заявка для счёта/ });
  await option.waitFor();
  assert.equal(await page.getByRole('option', { name: /Заявка соседней корзины/ }).count(), 0);
  await option.click();
  await page.getByRole('table', { name: 'Позиции счёта' }).getByText(/Отдельная заявка для счёта/).waitFor();
  assert.deepEqual(writes[0].targetRequestIds, [orderedRow.id]);
  assert.deepEqual(writes[0].requestIds, [free.id]);
  assert.equal(invoiceWrites.some(write => write.command === '/requests'), false);
  await page.goto(origin + '/app/#requests?view=board');
  await page.reload();
  const ordered = page.locator('[data-ordered-invoice="target"]');
  const formation = page.locator('.col[data-key="requested"]');
  await dragBetween(page, ordered.getByText('3 шт', { exact: true }), formation.locator('.col-head'));
  await page.locator('.toasts .toast[data-pointer-through]').getByText('Возвращено в «Формировать»: 1').waitFor();
  await ordered.getByRole('link', { name: '№1195' }).waitFor();
  await ordered.getByRole('link', { name: '№1194' }).waitFor({ state: 'hidden' });
  await formation.locator('[data-supply-basket="' + basketOrder.id + '"]').getByRole('link', { name: /№1194/ }).waitFor();
  assert.equal(writes.length, 2);
  assert.deepEqual(errors, []);
});

test('C335: поиск в счёте загружается по фокусу, исходный счёт читается только при выборе', async t => {
  const basketOrder = { id: 'basket-search', operationId: c307Op.active, name: 'Учебная корзина', requestCount: 1 };
  const supplier = orderSuppliers[0];
  const existing = { ...purchasedRow(1219, 2, 'ordered', 0, { ...basketOrder, id: 'basket-search-target' }),
    invoiceId: 'target', invoiceStatus: 'draft', invoiceCanAttach: true };
  const target = { id: 'target', status: 'draft', version: 2, requests: [existing], ...supplier };
  const rows = Array.from({ length: 4 }, (_, n) => ({
    ...purchasedRow(1220 + n, n + 1, 'ordered', 0, basketOrder), title: 'Винт учебный поиск ' + n,
    invoiceId: 'lookup-source-' + n, invoiceStatus: 'draft', invoiceCanAttach: true,
  }));
  const invoiceMocks = new Map([['target', target], ...rows.map(row =>
    [row.invoiceId, { id: row.invoiceId, status: 'draft', version: 1, requests: [row], ...supplier }])]);
  const writes = [];
  const { page, errors } = await fixture(t, { canMoney: true, initialRequests: [existing, ...rows], invoiceMocks, invoiceMerge: {
    match: path => path.endsWith('/merge-preview') || path.endsWith('/merge'),
    run: ({ route, req, path, requests }) => {
      if (path.endsWith('/merge-preview')) {
        return route.fulfill({ json: { source: { id: rows[0].invoiceId, version: 1, requestIds: [rows[0].id] },
          target: { id: 'target', version: 2, requestIds: [existing.id] } } });
      }
      writes.push(req.postDataJSON());
      const moved = { ...rows[0], invoiceId: 'target' };
      target.requests.push(moved);
      requests.set(moved.id, moved);
      return route.fulfill({ json: { targetInvoiceId: 'target', moved: 1, invoice: target } });
    } } });
  const calls = [];
  page.on('request', request => calls.push({ method: request.method(), url: new URL(request.url()) }));
  await page.goto(origin + '/app/#requests?of=invoicecard&open=target');
  const picker = page.getByLabel('Добавить в счёт позицию из заявок');
  await picker.waitFor();
  const searches = () => calls.filter(({ url }) => url.pathname === list && url.searchParams.get('limit') === '80');
  const fullSources = () => calls.filter(({ url }) => /^\/api\/supply\/invoices\/lookup-source-\d+$/.test(url.pathname));
  assert.deepEqual(searches(), []);
  await picker.click();
  await page.getByRole('option', { name: /Винт учебный поиск 0/ }).waitFor();
  assert.equal(searches().length, 2);
  assert.equal(searches().some(({ url }) => url.searchParams.has('basketOrigins')), false);
  assert.equal(fullSources().length, 0);
  let releaseOldSearch;
  const oldSearch = new Promise(resolve => { releaseOldSearch = resolve; });
  let signalOldSearch;
  const oldStarted = new Promise(resolve => { signalOldSearch = resolve; });
  await page.route('**/api/supply/requests?*', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('search') !== 'старый поиск' || query.get('status') !== 'ordered') return route.fallback();
    signalOldSearch();
    await oldSearch;
    await route.fulfill({ json: items([{ ...rows[0], title: 'Винт учебный поиск 0 устарел' }]) });
  });
  await picker.fill('старый поиск');
  await oldStarted;
  await picker.fill('Винт учебный поиск 0');
  const newResult = page.getByRole('option', { name: /Винт учебный поиск 0/ });
  await newResult.waitFor();
  const staleResponse = page.waitForResponse(response => {
    const query = new URL(response.url()).searchParams;
    return query.get('search') === 'старый поиск' && query.get('status') === 'ordered';
  });
  releaseOldSearch();
  await staleResponse;
  assert.equal(await page.getByRole('option', { name: /устарел/ }).count(), 0);
  await page.getByRole('option', { name: /Винт учебный поиск 0/ }).click();
  await page.getByRole('table', { name: 'Позиции счёта' }).getByText(/Винт учебный поиск 0/).waitFor();
  assert.equal(fullSources().length, 1);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].sourceRequestIds, [rows[0].id]);
  assert.deepEqual(writes[0].targetRequestIds, [existing.id]);
  assert.equal(calls.some(({ method }) => method === 'DELETE'), false);
  t.diagnostic('Открытие поля: 2 списочных GET, 0 GET исходных счетов (старый код на этих четырёх источниках: ещё 4 GET). Выбор: 1 GET исходного счёта, 1 preview, 1 POST.');
  assert.deepEqual(errors, []);
});

test('C307: партии не сливаются, в «Заказать» и «Оплачено» остаются свои позиции и действия счетов', async t => {
  const split = { id: 'basket-123456', operationId: c307Op.split, name: 'Уличные опоры', requestCount: 3, canReturn: false };
  const again = { ...split, operationId: c307Op.active, name: 'Следующая закупка', requestCount: 1, canReturn: true };
  const rows = [
    purchasedRow(701, 5, 'ordered', 0, split, 'А-701'),
    purchasedRow(702, 4, 'ordered', 1, split, 'Б-702'),
    purchasedRow(703, 8, 'paid', 1, split, 'Б-703'),
    purchasedRow(704, 3, 'ordered', 0, again, 'А-704'),
    purchasedRow(705, 2, 'ordered', 1, undefined, 'В-705'),
  ];
  const sourceBasket = { ...boardBasket([boardOrderRow(stock[0])]), id: split.id, name: split.name };
  const shared = new Map([[sourceBasket.id, sourceBasket]]);
  const { page, originsQueries, posts, returns, errors } = await fixture(t, { canMoney: true, initialRequests: rows, shared });
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  const paid = page.getByRole('region', { name: 'Оплачено', exact: true });
  const firstInvoice = ordered.locator('[data-ordered-invoice="inv-А-701"]');
  const secondInvoice = ordered.locator('[data-ordered-invoice="inv-Б-702"]');
  const first = firstInvoice;
  const second = paid.locator('[data-paid-invoice="inv-Б-703"]');
  const paidNumber = second.getByRole('link', { name: 'Счёт № Б-703', exact: true });
  await first.getByRole('link', { name: 'Счёт № А-701', exact: true }).waitFor();
  await second.getByRole('link', { name: '№703', exact: true }).waitFor();
  await paidNumber.waitFor();
  assert.doesNotMatch(await second.innerText(), /Уличные опоры|123456/u);
  const draft = page.getByRole('region', { name: 'Формировать', exact: true }).locator('[data-supply-basket="' + split.id + '"]');
  await btn(draft, 'Открыть и редактировать корзину').waitFor();
  const metrics = await Promise.all([draft, first, second].map(shell => shell.evaluate(card => {
    const header = card.querySelector(':scope > .k-headbar').getBoundingClientRect();
    const arrow = card.querySelector('.request-basket-fold').getBoundingClientRect();
    const meta = card.querySelector(':scope > .t-meta').getBoundingClientRect();
    return [header.height, header.right - arrow.right, arrow.top - header.top, meta.top - header.top].map(Math.round);
  })));
  assert.deepEqual(metrics.slice(1), [metrics[0], metrics[0]]);
  assert.equal(await first.getByText('Альфа', { exact: true }).count(), 1);
  assert.equal(await secondInvoice.getByText('Бета', { exact: true }).count(), 1);
  assert.equal(await first.getByRole('link', { name: /№703/ }).count(), 0);
  assert.equal(await second.getByRole('link', { name: /№701|№702/ }).count(), 0);
  await first.getByText(/Позиций: 1$/u).waitFor();
  await second.getByText(/(?:^| · )Позиций: 1$/).waitFor();
  for (const invoice of [firstInvoice, secondInvoice]) {
    assert.equal(await btn(invoice, 'Добавить оплату').count(), 1);
    assert.equal(await invoice.getByRole('link', { name: /^Счёт №/u }).count(), 1);
  }
  assert.equal(await btn(second.locator(':scope > .k-headbar'), 'Принять').count(), 1);
  assert.equal(await btn(second, 'Принять').count(), 1);
  assert.equal(await btn(first, 'Вернуть в «Формировать»').count(), 0);
  assert.equal(await btn(second, 'Вернуть в «Формировать»').count(), 0);
  const next = ordered.locator('[data-ordered-invoice="inv-А-704"]');
  assert.equal(await btn(next, 'Вернуть в «Формировать»').count(), 0);
  assert.equal(await next.getAttribute('data-basket-drag'), '1');
  await ordered.getByText('Счёт № В-705', { exact: true }).waitFor();
  assert.ok(originsQueries.some(query => query.status === 'ordered' && query.origins));
  assert.ok(originsQueries.some(query => query.status === 'paid' && query.origins));
  await shot(page, 'basket-ordered-and-paid');
  for (const shell of [first, second]) {
    const word = 'счёт';
    const fold = btn(shell, 'Свернуть ' + word);
    assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    const region = page.locator('#' + await fold.getAttribute('aria-controls'));
    await fold.click();
    await region.waitFor({ state: 'hidden' });
    assert.equal(await btn(shell, 'Раскрыть ' + word).getAttribute('aria-expanded'), 'false');
  }
  await first.getByText(/Альфа · Позиций: 1/u).waitFor();
  await paidNumber.waitFor();
  await btn(second, 'Принять').waitFor();
  await page.reload();
  for (const shell of [first, second]) {
    const word = 'счёт';
    await btn(shell, 'Раскрыть ' + word).click();
    assert.equal(await btn(shell, 'Свернуть ' + word).getAttribute('aria-expanded'), 'true');
  }
  await second.getByRole('link', { name: '№703', exact: true }).waitFor();
  await paidNumber.waitFor();
  assert.equal(await btn(second, 'Открыть счёт').count(), 0);
  await btn(firstInvoice, 'Добавить оплату').click();
  await page.waitForURL(/open=inv-А-701|open=inv-%D0%90-701/);
  assert.deepEqual(returns, []);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C307: черновик счёта привязывается из шапки группы в форме реквизитов', async t => {
  const operation = { id: 'basket-123456', operationId: c307Op.active, name: 'Поставка', requestCount: 1, canReturn: true };
  const id = 'draft-attach';
  const row = { ...purchasedRow(731, 2, 'ordered', 0, operation), invoiceId: id, invoiceStatus: 'draft', invoiceCanAttach: true };
  const invoice = { id, status: 'draft', no: '', supplierId: row.supplierId, supplierName: row.supplierName,
    payerCompanyId: 'payer', requests: [row], amount: 0, basketContext: { kind: 'order', basketId: operation.id, operationId: operation.operationId } };
  const suppliers = [{ id: row.supplierId, name: row.supplierName }];
  const { page, invoiceWrites, errors } = await fixture(t, { canMoney: true, initialRequests: [row], suppliers, invoiceMocks: new Map([[id, invoice]]) });
  await page.route('**/api/supply/baskets/' + operation.id + '/orders/' + operation.operationId,
    route => route.fulfill({ json: { ...operation, requests: [row] } }));
  const supplierGroup = page.locator('[data-ordered-invoice="' + id + '"]');
  const attach = btn(supplierGroup.locator(':scope > .k-headbar'), 'Привязать счёт');
  await attach.waitFor();
  await btn(supplierGroup.locator(':scope > .k-headbar'), 'Открыть в редакторе корзины').click();
  await page.waitForURL(/of=requestcart/);
  const editor = page.getByRole('dialog');
  await editor.getByRole('table', { name: 'Корзина', exact: true }).waitFor();
  await btn(editor, 'Сохранить корзину').waitFor();
  assert.equal(await editor.locator('[data-invoice-workspace]').count(), 0);
  await btn(editor, 'Отмена').click();
  await editor.getByRole('button', { name: 'Закрыть', exact: true }).click();
  assert.equal(await btn(supplierGroup, 'Добавить оплату').count(), 0);
  assert.equal(await btn(supplierGroup, 'Открыть счёт').count(), 0);
  assert.equal(await btn(supplierGroup, 'Изменить позиции').count(), 0);
  await shot(page, 'basket-attach-invoice');
  await attach.click();
  const panel = page.getByRole('dialog');
  await panel.getByLabel('№ счёта', { exact: true }).fill('СЧ-731');
  assert.equal(await panel.getByLabel('Фактическая дата оплаты', { exact: true }).count(), 0);
  assert.equal(invoiceWrites.length, 0);
  assert.deepEqual(errors, []);
});

test('C307: частичная приёмка из выставленного счёта показывает остаток и сохраняет цену за единицу', async t => {
  const operation = { id: 'basket-123456', operationId: c307Op.active, name: 'Поставка с авансом', requestCount: 1, canReturn: false };
  const id = 'inv-А-732';
  const base = { ...purchasedRow(732, 10, 'ordered', 0, operation, 'А-732'), invoiceCanReceive: true,
    materialId: stock[2].materialId, priceHint: 1000, unitPrice: 100, orderedQty: 10 };
  const invoice = { id, status: 'issued', no: 'А-732', supplierId: base.supplierId, supplierName: base.supplierName,
    payerCompanyId: 'payer', requests: [base], amount: 1000, paidAmount: 400, balanceDue: 600, paymentState: 'partial' };
  const receiptMock = { ...base };
  const { page, invoiceWrites, receiptWrites, errors } = await fixture(t, { canMoney: true, initialRequests: [base], receiptMock,
    invoiceMocks: new Map([[encodeURIComponent(id), invoice]]) });
  const col = page.getByRole('region', { name: 'Заказать', exact: true });
  await btn(col, 'Принять').click();
  const panel = page.getByRole('dialog');
  await btn(panel, 'Принять на склад').waitFor();
  await panel.getByRole('link', { name: 'Принять часть', exact: true }).click();
  await page.waitForURL(/of=reqreceive/);
  await panel.locator('[name="qty"]').fill('4');
  await btn(panel, 'Принять на склад').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(receiptWrites.length, 2);
  assert.deepEqual(receiptWrites[0], receiptWrites[1]);
  assert.match(receiptWrites[0].clientUid, /[-a-z0-9]{10,}/i);
  assert.equal(receiptWrites[0].partial, true);
  assert.equal(receiptWrites[0].qty, 4);
  await btn(col, 'Принять').click();
  await panel.getByText('Осталось 6 шт', { exact: true }).waitFor();
  await panel.getByText('Принято 4 шт', { exact: true }).waitFor();
  await panel.getByText(/^100[,.]00\s*₽ \/ ед\.$/u).waitFor();
  await shot(page, 'basket-invoice-partial-receipt');
  await page.goto(origin + '/app/#requests?view=board');
  invoice.requests = [{ ...base, status: 'received', qty: 6, receivedQty: 10 }];
  await btn(col, 'Принять').click();
  const rows = panel.getByRole('table', { name: 'Позиции счёта', exact: true });
  await rows.getByText('10 шт', { exact: true }).waitFor();
  await rows.getByText(/^100[,.]00\s*₽ \/ ед\.$/u).waitFor();
  assert.equal(await btn(panel, 'Принять на склад').count(), 0);
  assert.equal(await panel.getByRole('link', { name: 'Принять часть', exact: true }).count(), 0);
  assert.deepEqual(invoiceWrites, []);
  assert.deepEqual(errors, []);
});

test('C307: мышь открывает нужный счёт оплаты и приёмки, обратный перенос оплаченной корзины запрещён', async t => {
  const basketOrigin = { id: 'basket-123456', operationId: c307Op.split, name: 'Поставка', requestCount: 2, canReturn: false };
  const rows = [purchasedRow(721, 2, 'ordered', 0, basketOrigin, 'А-721'), purchasedRow(722, 4, 'paid', 1, basketOrigin, 'Б-722')];
  const { page, returns, posts, requests, errors } = await fixture(t, { canMoney: true, initialRequests: rows });
  const col = name => page.getByRole('region', { name, exact: true });
  const handle = parent => parent.locator('[data-paid-invoice="inv-Б-722"] > .k-headbar');
  await dragBetween(page, col('Заказать').locator('[data-ordered-invoice] > .k-headbar'), col('Оплачено'));
  await page.waitForURL(/open=inv-А-721|open=inv-%D0%90-721/);
  await page.goto(origin + '/app/#requests?view=board');
  await dragBetween(page, handle(col('Оплачено')), col('Формировать'));
  assert.equal(await page.locator('.modal').count(), 0);
  assert.deepEqual(returns, []);
  await dragBetween(page, handle(col('Оплачено')), btn(page, 'Получено'));
  await page.waitForURL(/open=inv-Б-722|open=inv-%D0%91-722/);
  assert.deepEqual(posts, []);
  assert.equal(requests.get(rows[1].id).status, rows[1].status);
  assert.deepEqual(errors, []);
});

test('C307: после потери ответа возврат повторяет UUID и возвращает все исходные номера', async t => {
  const origin = { id: 'basket-654321', operationId: c307Op.active, name: 'Партия на формирование', requestCount: 2, canReturn: true };
  const rows = [purchasedRow(711, 2, 'ordered', 0, origin, 'А-711'), purchasedRow(712, 4, 'ordered', 1, origin, 'Б-712')];
  const { page, returns, posts, requests, errors } = await fixture(t, { canMoney: true, initialRequests: rows, loseReturnResponse: true });
  const invoice = page.locator('[data-ordered-invoice="inv-А-711"]');
  await btn(invoice, 'Перенести группу заявок').click();
  const order = invoice.getByRole('group', { name: /Вернуть в «Формировать».*позиций: 2/u });
  await dragBetween(page, order, page.getByRole('region', { name: 'Формировать', exact: true }));
  assert.equal(await page.locator('.modal').count(), 0);
  assert.equal(await page.evaluate(() => getSelection().toString()), '');
  await page.getByText('Возврат не подтверждён. Перетащите корзину повторно.', { exact: true }).waitFor();
  if (!await order.isVisible()) await btn(invoice, 'Перенести группу заявок').click();
  await dragBetween(page, order, page.getByRole('region', { name: 'Формировать', exact: true }));
  await order.waitFor({ state: 'hidden' });
  assert.equal(await page.getByText('Возврат не подтверждён. Перетащите корзину повторно.', { exact: true }).count(), 0);
  assert.deepEqual(returns, [{ id: origin.id, operationId: origin.operationId }, { id: origin.id, operationId: origin.operationId }]);
  assert.deepEqual([...requests.values()].map(row => [row.num, row.status]), [[711, 'requested'], [712, 'requested']]);
  assert.deepEqual(posts, []);
  const basket = page.getByRole('region', { name: 'Формировать', exact: true }).locator('[data-supply-basket="' + origin.id + '"]');
  await basket.getByRole('link', { name: '№711', exact: true }).waitFor();
  await basket.getByRole('link', { name: '№712', exact: true }).waitFor();
  assert.equal(await btn(basket, 'Открыть').count(), 0);
  assert.equal(await btn(basket, 'Редактировать').count(), 0);
  const pencil = btn(basket, 'Открыть и редактировать корзину');
  assert.equal(await pencil.getAttribute('title'), 'Открыть и редактировать корзину');
  const pencilSize = await pencil.boundingBox();
  assert.equal(pencilSize.width, 36);
  assert.equal(pencilSize.height, 36);
  const arrow = btn(basket, 'Свернуть корзину');
  assert.equal(await arrow.locator('.form-sec-chev').innerText(), '›');
  const arrowSize = await arrow.boundingBox();
  assert.ok(pencilSize.x + pencilSize.width <= arrowSize.x);
  assert.ok(Math.abs((arrowSize.y + arrowSize.height / 2) - (pencilSize.y + pencilSize.height / 2)) <= 2);
  await shot(page, 'basket-returned-formation');
  await btn(basket, 'Свернуть корзину').click();
  assert.equal(await btn(basket, 'Раскрыть корзину').getAttribute('aria-expanded'), 'false');
  await basket.getByRole('link', { name: '№711', exact: true }).waitFor({ state: 'hidden' });
  await basket.getByText('№654321 · Позиций: 2', { exact: true }).waitFor();
  await shot(page, 'basket-collapsed-pencil');
  await basket.locator(':scope > .t-meta').click();
  await basket.getByRole('link', { name: '№711', exact: true }).waitFor();
  await basket.locator(':scope > .k-headbar .t-title').click();
  assert.equal(await btn(basket, 'Раскрыть корзину').getAttribute('aria-expanded'), 'false');
  await pencil.click();
  const panel = page.getByRole('dialog');
  await btn(panel, 'Действия корзины').click();
  await page.getByRole('menuitem', { name: 'Переместить все связанные заявки', exact: true }).waitFor();
  await page.getByRole('menuitem', { name: 'В «Заказать» всю корзину', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});


test('C307: свёрнутая партия переносится в пустую колонку, оформленный счёт остаётся в заказах', async t => {
  const working = { id: 'basket-111111', operationId: c307Op.active, name: 'Шесть на формирование', requestCount: 6, canReturn: true };
  const numbered = { id: 'basket-D9A910', operationId: c307Op.split, name: 'С номером счёта', requestCount: 6, canReturn: false };
  const good = Array.from({ length: 6 }, (_value, index) => purchasedRow(801 + index, 1, 'ordered', 0, working));
  const locked = Array.from({ length: 6 }, (_value, index) => purchasedRow(811 + index, 1, 'ordered', 1, numbered, 'Ф-111'));
  const { page, returns, requests, errors } = await fixture(t, { canMoney: true, initialRequests: [...good, ...locked] });
  const forOrder = operation => page.locator('[data-basket-order="' + operation + '"]');
  const accepted = forOrder(working.operationId);
  const rejected = page.locator('[data-ordered-invoice="inv-Ф-111"]');
  const formation = page.getByRole('region', { name: 'Формировать', exact: true });
  await btn(rejected, 'Свернуть счёт').click();
  await btn(accepted, 'Свернуть корзину').click();
  assert.doesNotMatch(await rejected.innerText(), /D9A910|партии/u);
  await shot(page, 'basket-collapsed-return-reason');
  await dragBetween(page, rejected.locator(':scope > .k-headbar'), formation);
  assert.deepEqual(returns, []);
  assert.equal(await btn(rejected, 'Раскрыть счёт').getAttribute('aria-expanded'), 'false');
  await dragBetween(page, accepted.locator(':scope > .k-headbar'), formation);
  await accepted.waitFor({ state: 'hidden' });
  assert.deepEqual(returns, [{ id: working.id, operationId: working.operationId }]);
  assert.ok(good.every(row => requests.get(row.id).status === 'requested'));
  assert.ok(locked.every(row => requests.get(row.id).status === 'ordered'));
  await rejected.getByRole('link', { name: 'Счёт № Ф-111' }).click();
  await page.waitForURL(/open=inv-Ф-111|open=inv-%D0%A4-111/);
  assert.deepEqual(errors, []);
});

test('C307: черновик с номером при возврате свёрнутой корзины можно оставить либо отвязать', async t => {
  const operation = { id: 'basket-D9A910', operationId: c307Op.active, name: 'Шесть позиций', requestCount: 6, canReturn: false,
    returnWithDetach: { invoiceId: 'inv-913', version: 7, no: '913', amount: 35750 } };
  const rows = Array.from({ length: 6 }, (_value, index) => purchasedRow(821 + index, 1, 'ordered', 0, operation, '913'));
  const { page, returns, posts, requests, errors } = await fixture(t, { canMoney: true, initialRequests: rows, loseReturnResponse: true });
  const ordered = page.locator('[data-ordered-invoice="inv-913"]');
  const formation = page.getByRole('region', { name: 'Формировать', exact: true });
  const dialog = page.locator('.modal');
  await btn(ordered, 'Свернуть счёт').click();
  assert.doesNotMatch(await ordered.innerText(), /D9A910/u);
  await dragBetween(page, ordered.locator(':scope > .k-headbar'), formation);
  await dialog.getByRole('heading', { name: 'Отвязать счёт и переместить?', exact: true }).waitFor();
  await dialog.getByText(/Счёт № 913.+35\s*750/).waitFor();
  await shot(page, 'basket-collapsed-detach-confirm');
  await btn(dialog, 'Отмена').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(returns, []);
  assert.ok(rows.every(row => requests.get(row.id).status === 'ordered'));
  await dragBetween(page, ordered.locator(':scope > .k-headbar'), formation);
  await btn(dialog, 'Отвязать счёт и переместить').click();
  await page.getByText('Возврат не подтверждён. Перетащите корзину повторно.', { exact: true }).waitFor();
  await dragBetween(page, ordered.locator(':scope > .k-headbar'), formation);
  await ordered.waitFor({ state: 'hidden' });
  assert.equal(await dialog.count(), 0);
  const command = { id: operation.id, operationId: operation.operationId, detachInvoice: { id: 'inv-913', version: 7 } };
  assert.deepEqual(returns, [command, command]);
  assert.ok(rows.every(row => requests.get(row.id).status === 'requested'));
  assert.ok(rows.every(row => !requests.get(row.id).invoiceId));
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C307: роль просмотра открывает корзину одной иконкой без редактирования', async t => {
  const basket = boardBasket([boardOrderRow(stock[0], 0)]);
  const shared = new Map([[basket.id, basket]]);
  const { page } = await fixture(t, { role: 'user', requestCartCreate: false, shared });
  const shell = page.locator('[data-supply-basket="' + basket.id + '"]');
  await btn(shell, 'Открыть корзину').click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('heading', { name: 'Корзина', exact: true }).waitFor();
  assert.equal(await btn(panel, 'Редактировать').count(), 0);
  assert.equal(await btn(panel, 'Действия корзины').count(), 0);
});


test('C307: действия редактора защищены при несохранённом составе и используют новую ревизию после сохранения', async t => {
  const row = boardOrderRow(stock[0], 0);
  const basket = boardBasket([row]);
  const shared = new Map([[basket.id, basket]]);
  const { page, orders, moves, errors } = await fixture(t, { shared });
  const shell = page.locator('[data-supply-basket="' + basket.id + '"]');
  await btn(shell, 'Открыть и редактировать корзину').click();
  const panel = page.getByRole('dialog');
  await quantity(panel, row).fill('9');
  await btn(panel, 'Действия корзины').click();
  const menu = page.getByRole('menu');
  const orderAll = menu.getByRole('menuitem', {name:'В «Заказать» всю корзину'});
  await orderAll.waitFor();
  assert.equal(await page.locator('.modal').count(),0);
  await page.keyboard.press('Escape');
  assert.equal(await quantity(panel,row).inputValue(),'9');
  await btn(panel,'Действия корзины').click();
  await shot(page,'c309-menu-dirty');
  await orderAll.click();
  const prompt = page.locator('.modal');
  await prompt.getByRole('heading', { name: 'Сохранить изменения корзины?', exact: true }).waitFor();
  await btn(prompt, 'Отмена').click();
  assert.equal(await quantity(panel, row).inputValue(), '9');
  assert.equal(shared.get(basket.id).revision,1);
  assert.deepEqual(orders, []);
  assert.deepEqual(moves, []);
  await btn(panel,'Действия корзины').click();
  await orderAll.click();
  await btn(prompt,'Сохранить и продолжить').click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(orders[0].revision, 2);
  assert.equal(orders[0].items[0].qty, 9);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C309: шапка категории швеллера и выбранные фильтры · ' + theme, async t => {
  const catalog = Array.from({ length: 5 }, (_, i) => ({ ...material(70 + i, 'Швеллер гнутый ' + (80 + i * 10) + '×40', 'м', 'ШВ-0' + i, 'Швеллер'),
    metal: 'channel', typeName: i === 4 ? 'Швеллер горячекатаный' : 'Швеллер гнутый', materialGrade: i % 2 ? '09Г2С' : 'Ст3', quantity: i % 2 ? 0 : 6 }));
  const { page } = await fixture(t, { theme, catalog });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Швеллер/ }).click();
  const header = panel.locator('.k-cart-toolbar');
  const grade = panel.getByLabel('Марка', { exact: true });
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const correct = await panel.locator('.k-cart-filters').evaluate(el => {
      const fields = [...el.querySelectorAll('select')];
      return el.scrollWidth <= el.clientWidth + 1 && fields.every(s => s.clientWidth >= 122);
    });
    assert.ok(correct, 'Геометрия фильтров ' + width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const baseColor = await grade.evaluate(el => getComputedStyle(el).backgroundColor);
  const sort = panel.getByLabel('Сортировка', { exact: true });
  await grade.selectOption('Ст3');
  assert.notEqual(await grade.evaluate(el => getComputedStyle(el).backgroundColor), baseColor);
  assert.equal(await sort.evaluate(el => getComputedStyle(el).backgroundColor), baseColor);
  const before = await header.boundingBox();
  await quantity(panel, catalog[0]).fill('2');
  await add(panel, catalog[0]);
  const after = await header.boundingBox();
  assert.ok(Math.abs(before.y - after.y) < 1);
  await shot(page, 'catalog-header-' + theme);
  await btn(panel, 'Сбросить фильтры').click();
  assert.equal(await grade.evaluate(el => getComputedStyle(el).backgroundColor), baseColor);
});

for (const theme of ['light', 'dark']) test('C309: степпер выбранного товара, возврат к кнопке · ' + theme, async t => {
  const item = { ...material(80, 'ПН «эконом» 50×40', 'шт', 'ПН-80', 'Профили'), typeName: 'Профиль направляющий' };
  const { page, posts } = await fixture(t, { theme, catalog: [item] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Профили/ }).click();
  const plus = btn(panel, 'Увеличить: ' + item.name);
  const minus = btn(panel, 'Уменьшить: ' + item.name);
  const count = panel.getByLabel('В корзине: ' + item.name, { exact: true });
  const addButton = btn(panel, 'В корзину: ' + item.name);
  await addButton.click();
  assert.equal(await count.inputValue(), '1');
  await plus.click();
  assert.equal(await count.inputValue(), '2');
  await shot(page, 'catalog-stepper-' + theme);
  for (let i = 0; i < 3; i++) await plus.click();
  assert.equal(await count.inputValue(), '5');
  for (let i = 0; i < 4; i++) await minus.click();
  assert.equal(await count.inputValue(), '1');
  await minus.click();
  assert.ok(await addButton.evaluate(el => el === document.activeElement));
  assert.equal(await count.isVisible(), false);
  await btn(panel, 'Корзина (0)').waitFor();
  await quantity(panel, item).fill('500');
  await addButton.click();
  assert.equal(await count.inputValue(), '500');
  await btn(panel, 'Корзина (1)').click();
  assert.equal(await panel.getByLabel('Количество: ' + item.name, { exact: true }).inputValue(), '500');
  assert.deepEqual(posts, []);
});

test('C309: общая корзина, выбор конкретной строки для изменения и удаления', async t => {
  const item = { ...stock[0], materialId: stock[0].id };
  const basket = boardBasket([boardOrderRow(item, 0), { ...boardOrderRow(item, 1), qty: 6 }]);
  const shared = new Map([[basket.id, basket]]);
  const { page } = await fixture(t, { role: 'director', shared, catalog: [item] });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  await btn(panel, 'Добавить позицию').click();
  await panel.getByRole('button', {name: /^Балки/}).click();
  const picker = panel.getByLabel('Позиция в корзине: ' + item.name);
  await picker.selectOption('0');
  const current = panel.getByLabel('В корзине: ' + item.name, { exact: true });
  assert.equal(await current.inputValue(), '2');
  await btn(panel, 'Уменьшить: ' + item.name).click();
  await btn(panel, 'Уменьшить: ' + item.name).click();
  assert.equal(await current.inputValue(), '6');
  assert.equal(await picker.isVisible(), false);
  assert.deepEqual(shared.get(basket.id).rows.map(r => r.qty), [2, 6]);
  await btn(panel, 'Уменьшить: ' + item.name).click();
  await btn(panel, 'Готово').click();
  await btn(panel, 'Сохранить корзину').click();
  await page.waitForFunction(() => !document.querySelector('.k-cart-counter'));
  assert.deepEqual(shared.get(basket.id).rows.map(r => [r.supplierId,r.qty]), [[orderSuppliers[1].supplierId,5]]);
});

for (const theme of ['light', 'dark']) test('C309: компактный состав, ввод партии и выбор строк для удаления — ' + theme, async t => {
  const names = ['Шайба увеличенная М10', 'Болт М10×80', 'Гайка самоконтрящаяся М10', 'Анкер клиновой М12×150', 'Швеллер 10П, 12 м', 'Диск отрезной 125 мм'];
  const catalog = names.map((name, i) => material(i + 1, name, i === 4 ? 'м' : 'шт', 'АРТ-' + (100 + i), 'Металл'));
  const originals = catalog.map((item, i) => boardOrderRow(item, i % 2));
  originals[4].qty = 2.5;
  const linked = { id: 'existing-review-7', num: 570, title: 'Профиль из заявки', status: 'requested', qty: 6, unit: 'шт', ...orderSuppliers[0] };
  const basket = { ...boardBasket(originals, 'basket-130507'), linkedRequests: [linked] };
  const shared = new Map([[basket.id, basket]]);
  const { page, basketPatches, requests, errors } = await fixture(t, { theme, catalog, shared, initialRequests: [linked] });
  await page.setViewportSize({ width: theme === 'dark' ? 1280 : 1440, height: 900 });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const checks = panel.getByRole('checkbox', { name: /^Выбрать:/ });
  await checks.first().waitFor();
  assert.equal(await checks.count(), 7);
  const channelAmount = quantity(panel, catalog[4]);
  await btn(panel, 'Увеличить количество: ' + catalog[4].name).click();
  assert.equal(await channelAmount.inputValue(), '3.5');
  await btn(panel, 'Уменьшить количество: ' + catalog[4].name).click();
  assert.equal(await channelAmount.inputValue(), '2.5');
  await quantity(panel, catalog[0]).fill('500');
  await panel.getByRole('checkbox', { name: 'Выбрать: ' + names[0], exact: true }).check();
  await panel.getByRole('checkbox', { name: /Выбрать: №570/ }).check();
  const selectAll = panel.getByRole('checkbox', { name: 'Выбрать все', exact: true });
  assert.ok(await selectAll.evaluate(el => el.indeterminate));
  const measures = await panel.locator('.k-cart-review tbody tr').evaluateAll(nodes => nodes.map(node => {
    const table = node.closest('table');
    return { height:node.getBoundingClientRect().height, overflow:table.scrollWidth-table.parentElement.clientWidth };
  }));
  assert.ok(measures.every(row => row.height < 95 && row.overflow <= 2), JSON.stringify(measures));
  await shot(page, 'c309-compact-review-' + theme);
  await btn(panel, 'Убрать выбранные (2)').click();
  assert.equal(await checks.count(), 5);
  assert.equal(await quantity(panel, catalog[0]).count(), 0);
  assert.equal(await requests.has(linked.id), true);
  await btn(panel, 'Убрать: ' + names[2]).click();
  assert.equal(await checks.count(), 4);
  await selectAll.check();
  await btn(panel, 'Убрать выбранные (4)').click();
  await panel.getByText('Корзина пуста', { exact: true }).waitFor();
  assert.equal(basketPatches.length, 0);
  await btn(panel, 'Сохранить корзину').click();
  await btn(panel, 'Редактировать').waitFor();
  assert.equal(basketPatches.length, 1);
  assert.ok(basketPatches[0].linkedEdits.some(edit => edit.requestId === linked.id && edit.detach));
  assert.ok(requests.has(linked.id));
  assert.deepEqual(errors, []);
});

test('C309: минус отвязывает существующую заявку при сохранении общей корзины', async t => {
  const item = { ...stock[0], materialId: stock[0].id };
  const existing = { id: 'existing-stepper', num: 741, materialId: item.id, title: item.name, qty: 1, unit: item.unit, status: 'requested' };
  const basket = { ...boardBasket([]), linkedRequests: [existing] };
  const shared = new Map([[basket.id, basket]]);
  const { page, basketPatches } = await fixture(t, { role: 'director', shared, catalog: [item], initialRequests: [existing] });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  await btn(panel, 'Добавить позицию').click();
  await panel.getByRole('button', {name: /^Балки/}).click();
  assert.equal(await panel.getByLabel('В корзине: ' + item.name, { exact:true }).inputValue(), '1');
  await btn(panel, 'Уменьшить: ' + item.name).click();
  assert.deepEqual(basketPatches, []);
  assert.equal(shared.get(basket.id).linkedRequests.length, 1);
  await btn(panel, 'Готово').click();
  await btn(panel, 'Сохранить корзину').click();
  await page.waitForFunction(() => !document.querySelector('.k-cart-counter'));
  await btn(panel, 'Редактировать').waitFor();
  assert.deepEqual(basketPatches[0].linkedEdits, [{ requestId: existing.id, expectedQty: 1, expectedSupplierId: null, detach: true }]);
  assert.equal(shared.get(basket.id).linkedRequests.length, 0);
});

test('C309: дробная единица в каталоге сохраняет дробную часть при изменении', async t => {
  const item = { ...stock[0], unit: 'м' };
  const { page } = await fixture(t, { catalog: [item] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Балки/ }).click();
  await quantity(panel, item).fill('0,35');
  await add(panel, item);
  const c = panel.getByLabel('В корзине: ' + item.name, { exact: true });
  assert.equal(await c.inputValue(), '0.35');
  await btn(panel, 'Увеличить: ' + item.name).click();
  assert.equal(await c.inputValue(), '1.35');
  await btn(panel, 'Уменьшить: ' + item.name).click();
  assert.equal(await c.inputValue(), '0.35');
  await btn(panel, 'Уменьшить: ' + item.name).click();
  await btn(panel, 'В корзину: ' + item.name).waitFor();
});

for (const theme of ['light', 'dark']) test('C309: раскрытие товарной строки внутри таблицы — ' + theme, async t => {
  const suppliers = orderSuppliers.map(({ supplierId, supplierName }) => ({ id: supplierId, name: supplierName }));
  const rows = stock.map(item => boardOrderRow(item, 0));
  const history = { supplierId: suppliers[1].id, supplierName: suppliers[1].name, date: '2026-10-10', price: 250 };
  const basket = boardBasket(rows);
  const shared = new Map([[basket.id, basket]]);
  const { page, basketPatches } = await fixture(t, { theme, shared, suppliers, sections:['stock','requests'], canMoney: theme === 'light',
    priceHistory: { [rows[0].materialId]: [history] } });
  const panel = await openSharedBasket(page, basket);
  await btn(panel,'Редактировать').click();
  const first = btn(panel,rows[0].name);
  await first.waitFor();
  const second=btn(panel,rows[1].name);
  const before=await second.boundingBox();
  await panel.getByText('Арт. ' + rows[0].article,{exact:true}).click();
  const region = panel.getByRole('region', { name:'Подробности: ' + rows[0].name, exact:true });
  await region.getByRole('button',{name:/Бета/}).waitFor();
  assert.equal(await first.getAttribute('aria-expanded'),'true');
  assert.match(await region.getByRole('link',{name:'Открыть карточку позиции'}).getAttribute('href'), /#stock\?open=/);
  assert.equal(await region.getByText(/без НДС/).count(),theme === 'light' ? 1 : 0);
  assert.ok((await second.boundingBox()).y > before.y + 20);
  assert.equal(await panel.locator('.cart-review-detail').count(),1);
  assert.equal(await page.getByRole('menu').count(),0);
  await shot(page,'c309-cart-revealed-'+theme);
  await btn(panel,'Увеличить количество: '+rows[0].name).click();
  await panel.getByRole('checkbox',{name:'Выбрать: '+rows[0].name,exact:true}).check();
  assert.equal(await first.getAttribute('aria-expanded'),'true');
  await second.click();
  assert.equal(await first.getAttribute('aria-expanded'),'false');
  assert.equal(await second.getAttribute('aria-expanded'),'true');
  await second.press('Escape');
  assert.equal(await panel.locator('.cart-review-detail').count(),0);
  assert.ok(await second.evaluate(el=>el===document.activeElement));
  await first.click();await first.click();
  assert.equal(await panel.locator('.cart-review-detail').count(),0);
  assert.equal(basketPatches.length,0);
});

test('C309: в новой корзине карточка материала доступна и при ошибке истории', async t => {
  const { page, posts } = await fixture(t, { sections:['stock','requests'] });
  const panel = await enter(page);
  await panel.getByRole('button',{name:/^Балки/}).click();
  await add(panel,stock[0]);
  await btn(panel,'Корзина (1)').click();
  await page.route('**/api/materials/*/{prices,summary}*', route => route.fulfill({ status:503, json:{message:'Загрузка недоступна'} }));
  await btn(panel,stock[0].name).click();
  const region=panel.getByRole('region',{name:'Подробности: '+stock[0].name});
  await region.getByText('История закупок не загрузилась',{exact:true}).waitFor();
  assert.match(await region.getByRole('link',{name:'Открыть карточку позиции'}).getAttribute('href'),/#stock\?open=/);
  assert.equal(await region.getByRole('button',{name:'Выбрать из справочника'}).count(),0);
  assert.equal(posts.length,0);
});

for (const entry of ['board', 'card']) test('C309: поставщик одной строки №1157 из ' + entry, async t => {
  const suppliers = [{ id: '5f0000000000000000000071', name: 'Поставщик Севера', inn: '7700001234' }];
  const row = { id: '5f0000000000000000001157', num: 1157, title: 'Профиль №1157', status: 'ordered', statusLabel: 'Заказать', qty: 10, unit: 'м' };
  const sibling = { ...row, id: '5f0000000000000000001158', num: 1158, title: 'Соседняя позиция' };
  const { page, requestPatches, requests, errors } = await fixture(t, { suppliers, initialRequests: [row,sibling] });
  await page.route('**/api/supply/requests/' + row.id, route => route.request().method() === 'GET'
    ? route.fulfill({ json: requests.get(row.id) }) : route.fallback());
  const button = () => entry === 'card' ? btn(page.locator('.drawer'), 'Выбрать поставщика') :
    btn(page.locator('.col[data-key="ordered"] article').filter({ hasText: row.title }).last(), 'Выбрать поставщика');
  if (entry === 'card') await page.goto(origin + '/app/#requests?open=' + row.id);
  else {
    const group = page.locator('.col[data-key="ordered"] details:not([open]) > summary').filter({ hasText: 'Без поставщика' });
    if (await group.count()) await group.first().click();
  }
  await button().click();
  const dialog = page.locator('form.modal');
  await dialog.getByRole('combobox').fill('770000');
  await dialog.getByText('Поставщик Севера', { exact: true }).click();
  await btn(dialog,'Отмена').click();
  assert.deepEqual(requestPatches, []);
  await button().click();
  await dialog.getByRole('combobox').fill('север');
  await dialog.getByText('Поставщик Севера', { exact: true }).waitFor();
  if (entry === 'card') await shot(page, 'request-supplier-picker');
  await dialog.getByText('Поставщик Севера', { exact: true }).click();
  await btn(dialog,'Назначить').click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(requestPatches, [{ id: row.id, body: { supplierId: suppliers[0].id } }]);
  assert.equal(requests.get(sibling.id).supplierId, undefined);
  await page.goto(origin + '/app/#requests?open=' + row.id);
  await page.locator('.drawer').getByText(suppliers[0].name, { exact:true }).first().waitFor();
  assert.equal(await btn(page.locator('.drawer'), 'Выбрать поставщика').count(), 0);
  assert.deepEqual(errors, []);
});

test('C309: назначение поставщика недоступно для чтения', async t => {
  const row = { id:'5f0000000000000000001157', num:1157, title:'Товар', status:'ordered', qty:10, unit:'м' };
  const { page, requestPatches } = await fixture(t, { role:'user', initialRequests:[row] });
  await page.route('**/api/supply/requests/' + row.id, route => route.fulfill({ json:row }));
  await page.goto(origin + '/app/#requests?open=' + row.id);
  await page.locator('.drawer h2').waitFor();
  assert.equal(await btn(page.locator('.drawer'),'Выбрать поставщика').count(),0);
  assert.deepEqual(requestPatches,[]);
});

test('C309: новый поставщик, ошибка назначения и повтор без дубликата', async t => {
  const suppliers = [], id = '5f0000000000000000000073';
  const row = { id:'5f0000000000000000001157', num:1157, title:'Профиль', status:'ordered', qty:10, unit:'м' };
  const { page, requests, requestPatches } = await fixture(t, { suppliers, initialRequests:[row] });
  let creates = 0, rejected = false;
  await page.route('**/api/partners', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    creates++;
    const data = route.request().postDataJSON();
    assert.deepEqual(data, { kind:'supplier', name:'Завод Урала' });
    suppliers.push({ id, name:data.name });
    return route.fulfill({ json:suppliers[0] });
  });
  await page.route('**/api/supply/requests/' + row.id, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json:requests.get(row.id) });
    if (!rejected) { rejected=true; return route.fulfill({ status:409, json:{message:'Заявка была изменена'} }); }
    return route.fallback();
  });
  await page.goto(origin + '/app/#requests?open=' + row.id);
  await btn(page.locator('.drawer'), 'Выбрать поставщика').click();
  const dialog = page.locator('form.modal');
  await dialog.getByRole('combobox').fill('Завод Урала');
  await dialog.getByText('Создать «Завод Урала»', {exact:true}).click();
  await page.waitForFunction(() => document.querySelector('.modal [role=combobox]').getAttribute('aria-expanded') === 'false');
  await btn(dialog,'Назначить').click();
  await dialog.getByText('Заявка была изменена', {exact:true}).waitFor();
  assert.equal(creates,1);
  assert.deepEqual(requestPatches,[]);
  await btn(dialog,'Назначить').click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(creates,1);
  assert.deepEqual(requestPatches,[{ id:row.id, body:{ supplierId:id } }]);
});


test('C309: пустая корзина — только название и подтверждённое удаление', async t => {
  const basket = boardBasket([]);
  const shared = new Map([[basket.id, basket]]);
  const { page, errors } = await fixture(t, { shared });
  const shell = page.locator('[data-supply-basket="' + basket.id + '"]');
  await btn(shell, 'Открыть и редактировать корзину').click();
  const panel = page.getByRole('dialog');
  const menu = page.getByRole('menu');
  const prompt = page.locator('.modal');
  await btn(panel, 'Действия корзины').click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Название корзины', 'Удалить корзину', 'Excel без фото']);
  await menu.getByText('Удалить корзину').click();
  await btn(prompt, 'Отмена').click();
  assert.ok(shared.has(basket.id));
  await btn(panel, 'Действия корзины').click();
  await menu.getByText('Удалить корзину').click();
  await btn(prompt, 'Удалить').click();
  await shell.waitFor({state:'hidden'});
  assert.equal(shared.has(basket.id), false);
  assert.deepEqual(errors, []);
});

test('C309: перенос всех связанных заявок не зависит от флажков удаления', async t => {
  const rows = [453,454].map(num => ({id:'existing-'+num, num, title:'Шайба '+num, status:'requested', qty:2, unit:'шт'}));
  const source = { ...boardBasket([]), linkedRequests: rows };
  const target = boardBasket([], 'basket-654321');
  const shared = new Map([[source.id, source], [target.id,target]]);
  const {page, moves, errors} = await fixture(t, {shared, initialRequests:rows});
  await btn(page.locator('[data-supply-basket="' + source.id + '"]'), 'Открыть и редактировать корзину').click();
  const panel = page.getByRole('dialog');
  const selected = panel.getByRole('checkbox', {name:/Выбрать: №453/});
  await selected.check();
  const move = page.getByRole('menuitem', {name:'Переместить все связанные заявки',exact:true});
  const prompt = page.locator('.modal');
  await btn(panel,'Действия корзины').click(); await move.click();
  await btn(prompt,'Отмена').click();
  assert.ok(await selected.isChecked());
  assert.deepEqual(moves, []);
  await btn(panel,'Действия корзины').click(); await move.click();
  await prompt.getByLabel('Куда переместить').selectOption(target.id);
  await btn(prompt,'Переместить').click();
  await prompt.waitFor({state:'hidden'});
  assert.deepEqual(moves, [{requestIds:rows.map(row=>row.id),source:{id:source.id,revision:1},target:{id:target.id,revision:1}}]);
  assert.deepEqual(shared.get(target.id).linkedRequests, rows);
  assert.deepEqual(errors, []);
});

for (const role of ['manager', 'user']) test('C309: раскрытие номенклатуры и штатная дочерняя форма · ' + role, async t => {
  const item = { ...material(3, 'Винт М6', 'шт', 'UNIQUE-6', 'Крепёж'), quantity: 12, reservedQty: 4 };
  const { page, patches, errors } = await fixture(t, { role, sections: ['requests', 'stock'], catalog: [item] });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(panel, 'Все позиции категории').click();
  const line = btn(panel, item.name);
  await line.press('Enter');
  assert.equal(await line.getAttribute('aria-expanded'), 'true');
  await panel.getByText('На складе 12 шт', { exact: false }).waitFor();
  if (role === 'user') {
    assert.equal(await btn(panel, 'Редактировать').count(), 0);
    assert.equal(await btn(panel, 'Создать похожую').count(), 0);
    return;
  }
  const search = panel.getByPlaceholder('Название или артикул');
  await search.fill('Винт');
  await add(panel, item);
  await btn(panel, 'Редактировать').click();
  const name = panel.getByRole('textbox', { name: /Короткое название/ });
  await name.waitFor();
  await btn(panel, 'Отмена').click();
  await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  assert.equal(patches.length, 0);
  await btn(panel, 'Редактировать').click();
  await name.fill('Винт М6 оцинкованный');
  await btn(panel, 'Сохранить').click();
  await btn(panel, 'Винт М6 оцинкованный').waitFor();
  assert.equal(patches[0].id, item.materialId);
  await btn(panel, 'Создать похожую').click();
  await name.waitFor();
  assert.equal(await panel.getByRole('textbox', { name: /Артикул/ }).inputValue(), '');
  await name.fill('Винт М6 новый');
  await btn(panel, 'Создать').click();
  await btn(panel, 'Винт М6 новый').waitFor();
  assert.equal(await search.inputValue(), 'Винт');
  const created = patches.find(write => write.create);
  assert.equal(created.createOnly, '1');
  for (const key of ['article', 'initial', 'quantity', 'reservedQty', 'id', 'openPurchases']) assert.ok(!(key in created.create), key);
  await add(panel, { name: 'Винт М6 новый' });
  assert.ok(await panel.getByRole('button', { name: /Корзина \(2\)/ }).count());
  await shot(page, 'catalog-position-edit-copy');
  assert.deepEqual(errors, []);
});

test('C309: конкретный материал трубы 60×60 и раскрытие листа, металла и строки без категории', async t => {
  const pipe = (id, thickness, length) => ({ ...stockPipe(id, false, 1, length),
    name: 'Труба 60×60×' + thickness, assortment: '60×60×' + thickness, typeName: 'Профильная труба',
    sectionProfile: { shape: 'square', label: '60×60×' + thickness, state: 'complete' },
    dims: { width: 60, height: 60, thickness, length: length * 1000 } });
  const selected = { ...pipe(52, 2, 6), id: 'alternate-stock-row-id' };
  const catalog = [pipe(51, 2, 2), selected, pipe(53, 3, 6), pipe(54, 4, 6),
    { ...material(55, 'Лист ГК 2', 'шт', 'Л2', 'Листы'), metal: 'sheet', dims: { thickness: 2 } },
    { ...material(56, 'Балка 10', 'м', 'Б10', 'Металл'), materialGrade: 'Ст3' },
    material(57, 'Деталь без категории', 'шт', 'Д1', '')];
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock'], catalog });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Трубы/ }).click();
  await panel.getByRole('button', { name: /^Квадратные трубы/ }).click();
  for (const thickness of [2, 3, 4]) await btn(panel, '60×60×' + thickness).waitFor();
  await btn(panel, '60×60×2').press('Enter');
  const selector = panel.getByLabel('Конкретная позиция склада');
  assert.equal(await btn(panel, 'Редактировать').isDisabled(), true);
  await selector.selectOption(selected.materialId);
  const itemRead = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stock/items/' + selected.materialId);
  await btn(panel, 'Редактировать').click();
  await itemRead;
  await panel.getByRole('textbox', { name: /Короткое название/ }).waitFor();
  await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  for (const [category, title, detail] of [
    ['Листы', 'Лист ГК 2', 'Толщина 2 мм'],
    ['Балки', 'Балка 10', 'Марка Ст3'],
    ['Без категории', 'Деталь без категории', 'Арт. Д1'],
  ]) {
    await btn(panel, 'Все категории').click();
    await panel.getByRole('button', { name: new RegExp('^' + category) }).click();
    if (await btn(panel, 'Все позиции категории').count()) await btn(panel, 'Все позиции категории').click();
    await btn(panel, title).press('Space');
    assert.equal(await btn(panel, title).getAttribute('aria-expanded'), 'true');
    await panel.getByText(detail, { exact: false }).waitFor();
  }
  await shot(page, 'catalog-position-no-category');
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark', 'soft']) test('C303 вход в каталог: витрина, черновик и повтор меню · ' + theme, async t => {
  const catalog = [6, 8, 10, 12].map((size, index) => ({
    ...material(index + 4, 'Гайка М' + size, 'шт', 'Г-' + size, 'Крепёж'),
    supplierId: 'fixture-supplier', supplierName: 'Учебный поставщик',
  }));
  const { page, errors } = await fixture(t, { theme, sections: ['requests', 'stock', 'suppliercatalog'], catalog });
  const key = 'dc-requestcart:c280-user';
  const rows = catalog.slice(0, 3).map((row, index) => ({ ...row, qty: index + 2 }));
  const writes = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push(req.method());
  });
  await page.evaluate(({ key, rows }) => localStorage.setItem(key, JSON.stringify({ rows, pending: null })), { key, rows });
  const menu = page.getByRole('link', { name: 'Каталог номенклатуры', exact: true });
  const work = page.locator('#page');
  const showcase = work.getByRole('heading', { name: 'Категории номенклатуры' });
  const cartTitle = work.getByRole('heading', { name: 'Корзина · 3 позиции' });
  await menu.click();
  await showcase.or(cartTitle).waitFor();
  if (await cartTitle.isVisible()) await shot(page, 'C303-catalog-entry-before-' + theme);
  assert.equal(await showcase.isVisible(), true, 'пункт меню должен открыть витрину даже с непустой корзиной');
  const counter = btn(work, 'Корзина (3)');
  await counter.waitFor();
  assert.equal(await counter.count(), 1);
  const box = await counter.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width);
  assert.equal(await btn(work, 'Создать заявки').count(), 0);
  await shot(page, 'C303-catalog-entry-' + theme);

  await page.reload();
  await showcase.waitFor();
  await btn(work, 'Корзина (3)').click();
  await cartTitle.waitFor();
  for (const row of rows) {
    await btn(work, row.name).waitFor();
    assert.equal(await quantity(work, row).inputValue(), String(row.qty));
  }
  await menu.click();
  await showcase.waitFor();
  await btn(work, 'Корзина (3)').waitFor();
  await work.getByRole('button', { name: /^Крепёж/ }).click();
  if (await btn(work, 'Все позиции категории').count()) await btn(work, 'Все позиции категории').click();
  await work.getByPlaceholder('Название или артикул').fill('Гайка');
  await add(work, catalog[3]);
  await btn(work, 'Корзина (4)').click();
  await work.getByRole('heading', { name: 'Корзина · 4 позиции' }).waitFor();
  for (const row of catalog) await btn(work, row.name).waitFor();
  await btn(work, 'Добавить позицию').click();
  assert.equal(await work.getByPlaceholder('Название или артикул').inputValue(), 'Гайка');
  await btn(work, 'Корзина (4)').waitFor();
  await page.goto(origin + '/app/#catalog');
  await page.reload();
  await showcase.waitFor();
  await btn(work, 'Корзина (4)').click();
  for (const row of rows) {
    await btn(work, row.name).waitFor();
    assert.equal(await quantity(work, row).inputValue(), String(row.qty));
  }
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  assert.deepEqual(stored.rows.slice(0, 3).map(({ materialId, article, qty }) => ({ materialId, article, qty })),
    rows.map(({ materialId, article, qty }) => ({ materialId, article, qty })));
  assert.equal(stored.rows.length, 4);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C303 вход в каталог: повторный выбор из корзины во время загрузки соседнего раздела', async t => {
  const { page, posts, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'] });
  const menu = page.getByRole('link', { name: 'Каталог номенклатуры', exact: true });
  const work = page.locator('#page');
  const showcase = work.getByRole('heading', { name: 'Категории номенклатуры' });
  const cart = work.getByRole('heading', { name: 'Корзина · 1 позиция' });
  await page.evaluate(row => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify({ rows: [row], pending: null })),
    { ...stock[2], qty: 6 });
  await menu.click();
  await btn(work, 'Корзина (1)').click();
  await cart.waitFor();
  const moduleUrl = '**/sections/supplier-catalog.js';
  let release;
  const awaitRelease = new Promise(resolve => { release = resolve; });
  await page.route(moduleUrl, async route => { await awaitRelease; await route.fallback(); });
  const started = page.waitForRequest(moduleUrl);
  try {
    await work.getByRole('link', { name: 'Прайсы поставщиков', exact: true }).click();
    await started;
    await page.waitForURL(/#suppliercatalog$/);
    await cart.waitFor();
    await menu.click();
    await page.waitForURL(/#catalog$/);
    await showcase.waitFor();
  } finally { release(); }
  await page.evaluate(() => import('./sections/supplier-catalog.js').then(() => null));
  await showcase.waitFor();
  await btn(work, 'Корзина (1)').click();
  assert.equal(await quantity(work, stock[2]).inputValue(), '6');
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C303 вход в каталог: повтор отправки только явной кнопкой и с исходным пакетом', async t => {
  const { page, posts, requests, errors } = await fixture(t, { loseFirstResponse: true, sections: ['requests', 'stock', 'suppliercatalog'] });
  const menu = page.getByRole('link', { name: 'Каталог номенклатуры', exact: true });
  const work = page.locator('#page');
  const showcase = work.getByRole('heading', { name: 'Категории номенклатуры' });
  const key = 'dc-requestcart:c280-user';
  await page.evaluate(({ key, row }) => localStorage.setItem(key, JSON.stringify({ rows: [row], pending: null })),
    { key, row: { ...stock[2], qty: 6 } });
  await menu.click();
  await showcase.waitFor();
  await btn(work, 'Корзина (1)').click();
  await btn(work, 'Создать заявки').click();
  const retry = btn(work, 'Повторить отправку');
  await retry.waitFor();
  assert.equal(posts.length, 1);
  assert.equal(requests.size, 1);

  const active = { rows: [{ ...stock[0], qty: 8 }], pending: null };
  await page.evaluate(({ key, active }) => localStorage.setItem(key, JSON.stringify(active)), { key, active });
  await page.reload();
  await showcase.waitFor();
  await btn(work, 'Корзина (1)').waitFor();
  assert.equal(await retry.count(), 0);
  const pending = btn(work, 'Проверить отправку (1)');
  await pending.click();
  await retry.waitFor();
  assert.ok(await quantity(work, stock[2]).isDisabled());
  assert.equal(await quantity(work, stock[2]).inputValue(), '6');
  assert.equal(await quantity(work, stock[0]).count(), 0);
  await btn(work, 'Убрать из списка').waitFor();
  await menu.click();
  await showcase.waitFor();
  assert.equal(posts.length, 1);
  await pending.click();
  await retry.click();
  await page.waitForURL(/#requests(?:\?|$)/);
  await work.getByRole('region', { name: 'Формировать', exact: true }).waitFor();
  await work.locator('.k-embedded-card').waitFor({ state: 'detached' });
  await menu.click();
  await showcase.waitFor();
  assert.equal(posts.length, 2);
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(requests.size, 1);
  assert.equal(await pending.count(), 0);
  await btn(work, 'Корзина (1)').click();
  assert.equal(await quantity(work, stock[0]).inputValue(), '8');
  assert.deepEqual(errors, []);
});

test('C303 вход в каталог: неполный ответ после записи не блокирует витрину и явный повтор', async t => {
  const { page, posts, requests, errors } = await fixture(t, { loseFirstResponse: 'broken-json', sections: ['requests', 'stock', 'suppliercatalog'] });
  const menu = page.getByRole('link', { name: 'Каталог номенклатуры', exact: true });
  const work = page.locator('#page');
  const showcase = work.getByRole('heading', { name: 'Категории номенклатуры' });
  await page.evaluate(row => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify({ rows: [row], pending: null })),
    { ...stock[2], qty: 6 });
  await menu.click();
  await btn(work, 'Корзина (1)').click();
  await btn(work, 'Создать заявки').click();
  await work.getByText('Сервер не подтвердил сохранение.', { exact: true }).waitFor();
  await menu.click();
  await showcase.waitFor();
  assert.equal(posts.length, 1);
  assert.equal(requests.size, 1);
  await btn(work, 'Проверить отправку (1)').click();
  assert.ok(await quantity(work, stock[2]).isDisabled());
  await btn(work, 'Повторить отправку').click();
  await page.waitForURL(/#requests(?:\?|$)/);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(requests.size, 1);
  assert.deepEqual(errors, []);
});

test('C303 вход в каталог: недоступное хранилище оставляет пакет старого формата доступным для просмотра', async t => {
  const { page, posts, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'] });
  const key = 'dc-requestcart:c280-user';
  const legacy = { rows: [{ ...stock[2], qty: 6 }], pending: {
    clientUid: 'ab000000-0000-4000-8000-000000000003', items: [{ materialId: stock[2].materialId, qty: 6 }],
  } };
  await page.evaluate(({ key, legacy }) => {
    localStorage.setItem(key, JSON.stringify(legacy));
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (id, value) {
      if (id.startsWith(key + ':send:')) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return original.call(this, id, value);
    };
  }, { key, legacy });
  const menu = page.getByRole('link', { name: 'Каталог номенклатуры', exact: true });
  const work = page.locator('#page');
  const showcase = work.getByRole('heading', { name: 'Категории номенклатуры' });
  await menu.click();
  await showcase.waitFor();
  assert.equal(await btn(work, 'Корзина (1)').count(), 0);
  await btn(work, 'Проверить отправку (1)').click();
  await btn(work, 'Повторить отправку').waitFor();
  assert.ok(await quantity(work, stock[2]).isDisabled());
  assert.equal(await quantity(work, stock[2]).inputValue(), '6');
  await btn(work, 'К каталогу').click();
  await showcase.waitFor();
  assert.equal(await btn(work, 'Повторить отправку').count(), 0);
  await work.getByRole('button', { name: /^Балки/ }).click();
  await quantity(work, stock[0]).fill('5');
  await quantity(work, stock[0]).press('Enter');
  await work.getByText(/^Не удалось сохранить отправку в браузере/).waitFor();
  assert.equal(await btn(work, 'Корзина (1)').count(), 0);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), JSON.stringify(legacy));
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

test('C303 вход в каталог: при ошибке чтения витрины корзина доступна', async t => {
  const { page, posts, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'] });
  await page.route('**/api/stock/lookup?*', route => {
    const url = new URL(route.request().url());
    return url.searchParams.get('catalog') === '1' ? route.fulfill({ status: 503, json: { message: 'Учебный сбой каталога' } })
      : route.fallback();
  });
  await page.evaluate(row => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify({ rows: [row], pending: null })),
    { ...stock[2], qty: 6 });
  await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
  const work = page.locator('#page');
  await work.getByText('Каталог не загрузился', { exact: true }).waitFor();
  await btn(work, 'Корзина (1)').click();
  assert.equal(await quantity(work, stock[2]).inputValue(), '6');
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

for (const requestCartCreate of [true, false]) test('C309: входы в каталог и старый прайс · ' + requestCartCreate, async t => {
  const item = material(3, 'Винт М6', 'шт', '00006', 'Крепёж');
  const offer = { id: 'existing-price', name: 'Винт М6 (прайс)', supplierId: 'vendor', supplierName: 'Поставщик', unit: 'шт', materialId: null };
  const { page, patches, errors } = await fixture(t, { role: requestCartCreate ? 'manager' : 'user', requestCartCreate,
    sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item], priceOffer: offer });
  const primary = page.locator('.side-link').filter({ hasText: 'Каталог номенклатуры' });
  assert.equal(await primary.count(), 1);
  assert.equal(await page.locator('.side-link').filter({ hasText: 'Прайсы поставщиков' }).count(), 0);
  await page.setViewportSize({ width: 1680, height: 1000 });
  await primary.click();
  const work = page.locator('#page');
  if (requestCartCreate) {
    await work.getByRole('heading', { name: 'Категории номенклатуры' }).waitFor();
    assert.equal(await work.getByRole('heading', { name: 'Категории номенклатуры' }).count(), 1);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await work.locator('.k-landing').count(), 0);
    await page.getByRole('navigation', { name: 'Где вы' }).getByText('Каталог номенклатуры', { exact: true }).waitFor();
    assert.equal(await work.getByText('Выгрузить в Excel', { exact: true }).count(), 0);
    assert.ok(await primary.evaluate(el => el.classList.contains('active')));
    const geometry = await work.locator('.k-embedded-card').evaluate(el => ({
      width: el.getBoundingClientRect().width, parentWidth: el.parentElement.clientWidth,
    }));
    assert.ok(geometry.width >= geometry.parentWidth - 4);
    assert.ok((await work.getByPlaceholder('Название или артикул').boundingBox()).width >= 220);
    await shot(page, 'catalog-full-work-area');
    await work.getByRole('button', { name: /^Крепёж/ }).click();
    await btn(work, 'Все позиции категории').click();
    await add(work, item);
  }
  await work.getByRole('link', { name: 'Прайсы поставщиков', exact: true }).click();
  await page.waitForURL(/#suppliercatalog$/);
  if (requestCartCreate) {
    const categories = work.getByRole('heading', { name: 'Категории номенклатуры' });
    const cart = btn(work, 'Корзина (1)');
    await work.getByRole('link', { name: 'К подбору в каталог' }).waitFor();
    await page.goBack();
    await categories.waitFor();
    await cart.waitFor();
    await page.goForward();
    await work.getByRole('link', { name: 'К подбору в каталог' }).click();
    await categories.waitFor();
    await cart.waitFor();
    await page.reload();
    await categories.waitFor();
    await cart.click();
    await work.getByRole('heading', { name: 'Корзина · 1 позиция' }).waitFor();
    assert.equal(await quantity(work, item).inputValue(), '1');
    await page.getByRole('link', { name: 'Заявки', exact: true }).click();
    const picker = await enter(page);
    await picker.getByRole('heading', { name: 'Корзина · 1 позиция' }).waitFor();
    assert.equal(await quantity(picker, item).inputValue(), '1');
    assert.equal(await page.getByRole('dialog').count(), 1);
    await btn(picker, 'Отмена').click();
    await primary.click();
    await categories.waitFor();
    await cart.waitFor();
    await work.getByRole('link', { name: 'Прайсы поставщиков', exact: true }).click();
  }
  if (requestCartCreate) {
    await page.getByRole('button', { name: 'Посмотреть несопоставленные строки' }).click();
    assert.match(page.url(), /flag=unmatched/);
    await page.getByRole('button', { name: 'Выбрать складскую позицию' }).waitFor();
  }
  await page.goto(origin + '/app/#suppliercatalog?flag=unmatched&open=' + offer.id);
  const panel = page.getByRole('dialog');
  await panel.getByText(offer.name, { exact: true }).first().waitFor();
  if (!requestCartCreate) {
    assert.equal(await page.getByRole('button', { name: 'Выбрать складскую позицию' }).count(), 0);
    assert.equal(patches.length, 0);
    return;
  }
  await page.goto(origin + '/app/#suppliercatalog?flag=unmatched&all=1&view=table');
  const pick = page.getByRole('button', { name: 'Выбрать складскую позицию' });
  await pick.click();
  const search = panel.getByPlaceholder('Найти на складе: название или артикул');
  await panel.getByText('Заполните:', { exact: false }).waitFor();
  assert.equal(await panel.getByText('Это поле здесь не заполняется', { exact: false }).count(), 0);
  await search.fill('Винт');
  await panel.getByRole('button', { name: 'Выбрать: Винт М6 · 00006', exact: true }).click();
  await btn(panel, 'Отмена').click();
  await page.getByRole('button', { name: 'Да, отменить', exact: true }).click();
  assert.equal(patches.length, 0);
  await page.goto(origin + '/app/#suppliercatalog?flag=unmatched&all=1&view=table');
  await pick.click();
  await search.fill('Винт');
  await panel.getByRole('button', { name: 'Выбрать: Винт М6 · 00006', exact: true }).click();
  const chosen = panel.getByText('Выбрано: Винт М6 · 00006', { exact: true });
  await chosen.waitFor();
  await search.fill('Гайка неизвестная');
  await search.press('Tab');
  await panel.getByText('Складские позиции не найдены', { exact: true }).waitFor();
  assert.equal(patches.length, 0);
  await panel.getByRole('button', { name: 'Очистить поиск', exact: true }).click();
  assert.equal(await search.inputValue(), '');
  await chosen.waitFor();
  await shot(page, 'catalog-supplier-price-selection');
  await btn(panel, 'Сохранить').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(patches.map(write => [write.offerId, write.body.materialId]), [[offer.id, item.id]]);
  await shot(page, 'catalog-supplier-price-link');
  assert.deepEqual(errors, []);
});

test('C309: навигация снабжения — заявки, счета и договоры после Back и обновления', async t => {
  const deal = { id: 'contract-c309', no: 'СН-309', supplierName: 'Учебный поставщик', supplierId: 'vendor', date: '2026-12-11', status: 'active' };
  const { page, errors } = await fixture(t, { sections: ['requests', 'suppliercatalog'], supplyContract: deal, canMoney: true });
  const work = page.locator('#page');
  const menu = title => page.locator('.side-link').filter({ hasText: title });
  const active = title => menu(title).and(page.locator('.side-link.active')).waitFor();
  await active('Заявки');
  await work.getByText('Счета', { exact: true }).click();
  await page.waitForURL(/tab=invoices/);
  await page.reload();
  await work.getByText('Счета', { exact: true }).first().waitFor();
  await active('Заявки');
  await menu('Договоры поставщиков').click();
  await work.getByText(deal.no, { exact: true }).waitFor();
  await active('Договоры поставщиков');
  await work.getByText(deal.no, { exact: true }).click();
  const panel = page.getByRole('dialog');
  await panel.getByText('Договор № СН-309', { exact: true }).waitFor();
  await page.reload();
  await panel.getByText('Договор № СН-309', { exact: true }).waitFor();
  await page.goBack();
  await panel.waitFor({ state: 'hidden' });
  await work.getByText(deal.no, { exact: true }).waitFor();
  await active('Договоры поставщиков');
  assert.deepEqual(errors, []);
});

for (const sharedMode of [false, true]) test('C309: Excel сохраняет артикулы и текущих поставщиков · ' + (sharedMode ? 'общая' : 'черновик'), async t => {
  const suppliers = [{ id: 'vendor1', name: 'ПРОММЕТИЗ' }, { id: 'vendor2', name: 'Метизы Север', shortName: 'Север' }];
  const rings = [1, 2, 3].map(i => ({ ...material(i, 'Круг ' + i, 'м', 'К' + i, 'Круг'),
    qty: i + 1, grade: 'Ст3', supplierId: 'vendor1', supplierName: 'ПРОММЕТИЗ' }));
  const pipes = [4, 5, 6].map(i => ({ ...material(i, 'Раскрой трубы ' + i, 'м', 'Т' + i, 'Трубы'),
    qty: 6, article: 'Артикул произвольного варианта', grade: 'Ст3', orderLengthM: i - 2,
    pipe: { unitMode: 'metres', lengthM: 6, material: 'Сталь' } }));
  pipes[2].qty = 8;
  const hexes = [7, 8].map(i => ({ ...material(i, 'Шестигранник ' + i, 'шт', 'Ш' + i, 'Шестигранник'),
    qty: 2, supplierName: 'Старое неподтверждённое имя' }));
  const pipeCodes = ['Т001', 'Т002', 'Т003'];
  pipes[2].pipe.sourceMaterials = [
    { materialId: pipes[0].materialId, article: 'Чужой вариант' },
    { materialId: pipes[2].materialId, article: pipeCodes[2] },
  ];
  delete hexes[0].article;
  delete hexes[1].article;
  const rows = [...rings, ...pipes, ...hexes];
  const original = material(9, 'Номенклатура заявки', 'шт', 'Л001', 'Крепёж');
  const linked = { id: 'existing-899', materialId: original.materialId, num: 899, title: 'Связанная строка', qty: 4, unit: 'шт', supplierId: 'vendor2', supplierName: 'Север' };
  const catalog = [
    ...pipes.slice(0, 2).map((pipe, index) => ({ ...pipe, materialGrade: 'Ст3', article: pipeCodes[index] })),
    { ...hexes[0], article: '001245' }, hexes[1], original,
  ];
  const basket = { ...boardBasket(rows), linkedRequests: [linked] };
  const shared = sharedMode ? new Map([[basket.id, basket]]) : undefined;
  const { page, errors, basketPatches } = await fixture(t, { shared, suppliers, catalog });
  const catalogReads = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/stock/') && request.method() === 'GET') catalogReads.push(url);
  });
  if (!sharedMode) await page.evaluate(rows => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify({ rows, pending: null })), rows);
  if (sharedMode) await btn(page, 'Открыть и редактировать корзину').click();
  const panel = sharedMode ? page.getByRole('dialog') : await enter(page);
  await panel.getByRole('checkbox', { name: 'Выбрать: Круг 1' }).check();
  await panel.getByRole('checkbox', { name: 'Выбрать: Шестигранник 7' }).check();

  async function downloadRows(file) {
    const pending = page.waitForEvent('download');
    await btn(panel, 'Скачать Excel').click();
    const download = await pending, xml = await sheetFrom(download);
    const values = await page.evaluate(xml => [...new DOMParser().parseFromString(xml, 'application/xml').querySelectorAll('row')].map(row => {
      const cells = Array(9).fill('');
      for (const cell of row.querySelectorAll('c')) {
        const col = cell.getAttribute('r').charCodeAt(0) - 65;
        cells[col] = cell.getAttribute('t') === 'inlineStr' ? cell.querySelector('t')?.textContent || '' : Number(cell.querySelector('v').textContent);
      }
      return cells;
    }), xml);
    assert.deepEqual(values.shift(), ['Наименование', 'Артикул', 'Единица', 'Количество', 'Марка', 'Длина хлыста, м', 'Штуки', 'Метры', 'Поставщик']);
    const count = sharedMode ? 9 : 8;
    assert.equal(values.length, count);
    assert.equal(new Set(values.map(row => row[0])).size, count);
    const dir = process.env.C280_EVIDENCE;
    if (dir && file) { await mkdir(dir, { recursive: true }); await download.saveAs(join(dir, file)); }
    return Object.fromEntries(values.map(([name, ...values]) => [name, values]));
  }

  const before = await downloadRows(sharedMode ? null : 'cart-draft-suppliers.xlsx');
  for (const [i, row] of rings.entries()) assert.deepEqual(before[row.name], [row.article, 'м', i + 2, 'Ст3', '', '', i + 2, 'ПРОММЕТИЗ']);
  for (const [i, row] of pipes.entries()) assert.deepEqual(before[row.name], [pipeCodes[i], 'м', row.qty, 'Ст3', row.orderLengthM, row.qty / row.orderLengthM, row.qty, 'Без поставщика']);
  for (const [i, row] of hexes.entries()) assert.deepEqual(before[row.name], [i === 0 ? '001245' : '', 'шт', 2, '', '', 2, '', 'Без поставщика']);
  if (sharedMode) assert.deepEqual(before['Связанная строка'], ['Л001', 'шт', 4, '', '', 4, '', 'Север']);
  if (sharedMode) {
    await basketSupplierInput(panel, 'ПРОММЕТИЗ').click();
    await panel.getByRole('option', { name: /^Север/ }).click();
  }
  await quantity(panel, rings[0]).fill('7');
  await quantity(panel, rings[0]).blur();
  const after = await downloadRows(sharedMode ? 'cart-shared-suppliers.xlsx' : null);
  assert.deepEqual(after[rings[0].name], ['К1', 'м', 7, 'Ст3', '', '', 7, sharedMode ? 'Север' : 'ПРОММЕТИЗ']);
  assert.equal(after[rings[1].name].at(-1), sharedMode ? 'Север' : 'ПРОММЕТИЗ');
  assert.equal(after[pipes[0].name].at(-1), 'Без поставщика');
  assert.equal(catalogReads.filter(url => url.pathname === '/api/stock/lookup' && url.searchParams.get('catalog') === '1').length, 1);
  assert.equal(catalogReads.filter(url => url.pathname.startsWith('/api/stock/items/')).length, 0);
  assert.equal(basketPatches.length, 0);
  assert.deepEqual(errors, []);
});


test('C309: Excel сообщает об ошибке пакетного каталога и повторяет загрузку по клику', async t => {
  const item = material(8, 'Старая строка для экспорта', 'шт', '001245', 'Крепёж');
  const basket = boardBasket([{ ...item, article: undefined, qty: 2 }]);
  const { page } = await fixture(t, { shared: new Map([[basket.id, basket]]) });
  let blocked = true, attempts = 0, downloads = 0;
  page.on('download', () => downloads++);
  await page.route('**/api/stock/lookup?*', route => {
    if (new URL(route.request().url()).searchParams.get('catalog') !== '1') return route.fallback();
    attempts++;
    return blocked ? route.fulfill({ status: 403, json: { message: 'Не удалось прочитать каталог' } })
      : route.fulfill({ json: items([item]) });
  });
  await btn(page, 'Открыть и редактировать корзину').click();
  const panel = page.getByRole('dialog'), excel = btn(panel, 'Скачать Excel');
  await excel.focus();
  await page.keyboard.press('Enter');
  await page.getByText('Не удалось скачать Excel', { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Скачать Excel');
  assert.equal(downloads, 0);
  assert.equal(attempts, 2);
  blocked = false;
  const pending = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  assert.match(await sheetFrom(await pending), /001245/);
  assert.equal(attempts, 3);
});

for (const pendingMode of [false, true]) test('C309: Excel сохраняет два точных ID одного сортамента · ' + (pendingMode ? 'пакет' : 'черновик'), async t => {
  const sources = [
    { ...stockPipe(4, false, 24, 6), article: '00041' },
    { ...stockPipe(5, true, 12, 6), article: '00052' },
  ];
  const rows = sources.map((row, i) => ({ ...row, article: 'Старая подпись', qty: 6 + i * 6, orderLengthM: 6,
    pipe: { unitMode: 'metres', lengthM: 6 } }));
  const pending = pendingMode ? { clientUid: 'article-basket-pending', items: rows.map(row => ({ materialId: row.materialId, qty: row.qty })) } : null;
  const { page, posts } = await fixture(t, { catalog: sources });
  await page.evaluate(draft => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify(draft)), { rows, pending });
  const panel = await enter(page);
  const event = page.waitForEvent('download');
  await btn(panel, 'Скачать Excel').click();
  const xml = await sheetFrom(await event);
  const articles = await page.evaluate(xml => [...new DOMParser().parseFromString(xml, 'application/xml').querySelectorAll('c[r^=B] t')]
    .map(cell => cell.textContent), xml);
  assert.deepEqual(articles, ['Артикул', '00041', '00052']);
  if (pending) {
    const packet = await page.evaluate(uid => JSON.parse(localStorage.getItem('dc-requestcart:c280-user:send:' + uid)), pending.clientUid);
    assert.deepEqual(packet.pending, pending);
    assert.deepEqual(packet.rows, rows);
  }
  assert.equal(posts.length, 0);
});

test('C309: группа собирается в одну корзину с повтором после потери ответа и с отменой', async t => {
  const rows = [1, 2, 3].map(i => ({ id: 'group-row-' + i, num: 801 + i, title: 'Позиция группы ' + i,
    status: 'requested', qty: 3 * i, unit: 'шт', priceHint: 100 * i, ...orderSuppliers[i < 3 ? 0 : 1] }));
  const shared = new Map();
  const { page, moves, requests, posts } = await fixture(t, { shared, initialRequests: rows, loseMoveResponse: true });
  const column = page.locator('.col[data-key="requested"]');
  const collect = btn(column, 'Собрать в корзину (2)');
  await collect.click();
  const dialog = page.locator('.modal');
  assert.equal(await dialog.getByLabel('Корзина', { exact: true }).inputValue(), 'new');
  await btn(dialog, 'Отмена').click();
  assert.deepEqual(moves, []);
  await collect.click();
  await btn(dialog, 'Собрать').click();
  await dialog.getByText(/Сервер не ответил вовремя/).waitFor();
  await btn(dialog, 'Собрать').click();
  await dialog.waitFor({ state: 'hidden' });
  await collect.waitFor({ state: 'hidden' });
  assert.deepEqual(moves.map(move => move.requestIds), [[rows[0].id, rows[1].id], [rows[0].id, rows[1].id]]);
  assert.match(moves[0].newBasketUid, /^[\da-f-]{36}$/i);
  assert.deepEqual(moves[0], moves[1]);
  assert.equal(shared.size, 1);
  await column.locator('[data-supply-basket]').waitFor();
  assert.deepEqual([...shared.values()][0].linkedRequests, rows.slice(0, 2));
  assert.deepEqual([...requests.values()], rows);
  assert.deepEqual(posts, []);
});

test('C309: отмеченные заявки разных поставщиков добавляются в выбранную корзину', async t => {
  const rows = [0, 1].map(i => ({ id: 'checked-row-' + i, num: 805 + i, title: 'Отмеченная позиция ' + i,
    status: 'requested', qty: 7 + i, unit: 'шт', priceHint: 70 + i, ...orderSuppliers[i] }));
  const target = { ...boardBasket([]), name: 'На учебное изделие', linkedRequests: [] };
  const shared = new Map([[target.id, target]]);
  const { page, moves, requests, posts } = await fixture(t, { shared, initialRequests: rows });
  const column = page.locator('.col[data-key="requested"]');
  await column.getByRole('checkbox', { name: 'Выбрать заявку', exact: true }).nth(0).check();
  await column.getByRole('checkbox', { name: 'Выбрать заявку', exact: true }).nth(1).check();
  const selected = page.getByRole('toolbar', { name: 'Выбранные заявки' });
  await btn(selected, 'Собрать в корзину (2)').click();
  const dialog = page.locator('.modal');
  const targetPicker = dialog.getByLabel('Корзина', { exact: true });
  assert.match(await targetPicker.locator('option').nth(1).textContent(), /На учебное изделие/);
  await targetPicker.selectOption(target.id);
  await btn(dialog, 'Собрать').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(moves, [{ requestIds: rows.map(row => row.id), target: { id: target.id, revision: target.revision } }]);
  assert.equal(shared.size, 1);
  assert.deepEqual(shared.get(target.id).linkedRequests, rows);
  assert.deepEqual([...requests.values()], rows);
  assert.deepEqual(posts, []);
});


test('C309: раскрытие остальных позиций поставщика сохраняет фокус и состояние соседних групп', async t => {
  const entry = (index, supplier) => ({ ...boardOrderRow(stock[index % stock.length], supplier),
    name: 'Каталог · позиция ' + index, qty: index });
  const linked = { id: 'existing-expansion-883', num: 883, title: 'Позиция из заявки', status: 'requested',
    qty: 17, unit: 'шт', ...orderSuppliers[0] };
  const basket = { ...boardBasket([entry(1, 0), entry(2, 0), ...Array.from({ length: 10 }, (_, index) => entry(10 + index, 1)), entry(3)]),
    linkedRequests: [linked] };
  const shared = new Map([[basket.id, basket]]);
  const { page, errors } = await fixture(t, { shared, initialRequests: [linked] });
  const writes = [];
  page.on('request', request => {
    if (/\/api\/supply\//.test(request.url()) && request.method() !== 'GET') writes.push(request.method());
  });
  const shell = page.locator(`[data-supply-basket="${basket.id}"]`);
  const supplierGroup = label => shell.locator('details.request-basket-group').filter({ has: page.locator('summary').getByText(label, { exact: true }) });
  const mixed = supplierGroup(orderSuppliers[0].supplierName);
  const large = supplierGroup(orderSuppliers[1].supplierName);
  const unassigned = supplierGroup('Без поставщика');
  const shown = group => group.locator('article.tcard:visible');
  await shown(mixed).first().waitFor();
  assert.equal(await shown(mixed).count(), 2);
  assert.equal(await shown(large).count(), 2);
  assert.equal(await unassigned.getByRole('button', { name: /Показать ещё/ }).count(), 0);
  await unassigned.locator('summary').click();
  await btn(large, 'Показать ещё 8').click();
  assert.equal(await shown(large).count(), 10);

  const more = btn(mixed, 'Показать ещё 1');
  const id = await more.getAttribute('aria-controls');
  await more.focus();
  const top = (await more.boundingBox()).y;
  await page.keyboard.press('Enter');
  const less = btn(mixed, 'Свернуть');
  assert.equal(await less.getAttribute('aria-expanded'), 'true');
  assert.equal(await less.getAttribute('aria-controls'), id);
  assert.equal((await less.boundingBox()).y, top);
  assert.ok(await less.evaluate(element => element === document.activeElement));
  assert.equal(await shown(mixed).count(), 3);
  const linkedPosition = mixed.locator('.request-basket-position-head').filter({ has: page.getByRole('link', { name: '№883', exact: true }) });
  await linkedPosition.getByText('Позиция из заявки', { exact: true }).waitFor();
  await linkedPosition.getByText('17 шт', { exact: true }).waitFor();
  await page.keyboard.press('Space');
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  assert.ok(await more.evaluate(element => element === document.activeElement));
  assert.equal(await shown(mixed).count(), 2);
  assert.equal(await shown(large).count(), 10);
  assert.equal(await shown(unassigned).count(), 0);
  await btn(large, 'Свернуть').click();
  assert.equal(await shown(large).count(), 2);
  assert.equal(await shell.getByRole('button', { name: 'Свернуть корзину' }).count(), 1);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});


for (const theme of ['light', 'dark']) {
test('C335 корзина: после изменения названия в товаре обновляется точная строка без потери правок · ' + theme, async t => {
  const item = material(3, 'Круг лепестковый P40', 'шт', '72-12540', 'Крепёж');
  const next = 'Круг лепестковый P40 125 мм';
  const linked = { id: 'request-1170', materialId: item.id, num: 1170, title: item.name, article: item.article,
    unit: 'шт', qty: 100, ...orderSuppliers[0] };
  const basket = { ...boardBasket([]), linkedRequests: [linked, { ...linked, id: 'request-1171', num: 1171, title: 'Круг P120', article: 'OTHER' }] };
  const shared = new Map([[basket.id, basket]]);
  const { page, basketPatches, patches, errors } = await fixture(t, { theme, shared, sections: ['requests', 'stock'], catalog: [item] });
  await page.setViewportSize({ width: theme === 'dark' ? 1024 : 1440, height: 1000 });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  const old = '№1170 · ' + item.name;
  await panel.getByLabel('Количество: ' + old, { exact: true }).fill('103');
  await btn(panel, old).click();
  await panel.getByRole('link', { name: 'Открыть карточку позиции' }).click();
  const child = page.getByRole('dialog').last();
  await child.getByRole('heading', { name: item.name, exact: true }).waitFor();
  await btn(child, 'Ещё действия').click();
  await page.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
  await child.getByRole('textbox', { name: /Короткое название/ }).fill(next);
  await btn(child, 'Сохранить').click();
  await child.getByRole('heading', { name: next, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await btn(panel, '№1170 · ' + next).waitFor();
  assert.equal(await panel.getByLabel('Количество: №1170 · ' + next, { exact: true }).inputValue(), '103');
  assert.equal(await btn(panel, '№1171 · Круг P120').count(), 1);
  assert.equal(await btn(panel, old).count(), 0);
  assert.equal(patches.length, 1);
  assert.equal(basketPatches.length, 0);
  assert.equal(linked.title, 'Круг лепестковый P40');
  await shot(page, 'C335-cart-renamed-' + theme);
  await btn(panel, 'Сохранить корзину').click();
  await btn(panel, 'Редактировать').waitFor();
  assert.equal(basketPatches.length, 1);
  await btn(panel, 'Закрыть').click();
  await panel.waitFor({ state: 'hidden' });
  await page.reload();
  const reopened = await openSharedBasket(page, basket);
  await btn(reopened, 'Редактировать').click();
  await btn(reopened, '№1170 · ' + next).waitFor();
  assert.equal(await reopened.getByLabel('Количество: №1170 · ' + next, { exact: true }).inputValue(), '103');
  assert.deepEqual(errors, []);
});

test('C335 корзина: создать отсутствующий товар в подборе и добавить его в открытую корзину · ' + theme, async t => {
  const item = material(3, 'Винт М6', 'шт', 'M6', 'Крепёж');
  const basket = boardBasket([boardOrderRow(item, 0)]);
  const shared = new Map([[basket.id, basket]]);
  const { page, basketPatches, patches, posts, errors } = await fixture(t, { theme, shared, sections: ['requests', 'stock'], catalog: [item] });
  await page.setViewportSize({ width: theme === 'dark' ? 1024 : 1440, height: 1000 });
  const panel = await openSharedBasket(page, basket);
  await btn(panel, 'Редактировать').click();
  await quantity(panel, item).fill('23');
  await btn(panel, 'Добавить позицию').click();
  await panel.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(panel, 'Все позиции категории').click();
  await panel.getByPlaceholder('Название или артикул').fill('Ничего похожего');
  await panel.getByText('Ничего не найдено', { exact: true }).waitFor();
  await shot(page, 'C335-cart-create-' + theme);
  await btn(panel, '+ Создать позицию').click();
  const dialog = page.getByRole('dialog', { name: 'Новая позиция склада' });
  assert.equal(await dialog.getByRole('combobox', { name: /Категория/ }).inputValue(), 'Крепёж');
  const name = 'Винт М8';
  await dialog.getByRole('textbox', { name: /Короткое название/ }).fill(name);
  await btn(dialog, 'Создать').click();
  await dialog.waitFor({ state: 'hidden' });
  await add(panel, { name });
  await btn(panel, 'Готово').click();
  assert.equal(await quantity(panel, item).inputValue(), '23');
  assert.equal(await quantity(panel, { name }).inputValue(), '1');
  assert.equal(patches.length, 1);
  assert.equal(patches[0].createOnly, '1');
  assert.equal(basketPatches.length, 0);
  await btn(panel, 'Сохранить корзину').click();
  await btn(panel, 'Редактировать').waitFor();
  assert.equal(basketPatches.length, 1);
  await btn(panel, 'Закрыть').click();
  await panel.waitFor({ state: 'hidden' });
  await page.reload();
  const reopened = await openSharedBasket(page, basket);
  await btn(reopened, 'Редактировать').click();
  await quantity(reopened, item).waitFor();
  assert.equal(await quantity(reopened, item).inputValue(), '23');
  assert.equal(await quantity(reopened, { name }).inputValue(), '1');
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

}

test('C309: основной каталог создаёт позицию с нуля и сохраняет контекст корзины', async t => {
  const item = { ...material(3, 'Винт М6', 'шт', 'UNIQUE-6', 'Крепёж'), quantity: 0 };
  const { page, patches, posts, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item] });
  const picker = await enter(page);
  await btn(picker, '+ Создать позицию').waitFor();
  await btn(picker, 'Отмена').click();
  await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
  const work = page.locator('#page');
  const create = btn(work, '+ Создать позицию');
  const dialog = page.getByRole('dialog', { name: 'Новая позиция склада' });
  const name = dialog.getByRole('textbox', { name: /Короткое название/ });
  const category = dialog.getByRole('combobox', { name: /Категория/ });
  await create.click();
  await name.waitFor();
  assert.equal(await name.inputValue(), '');
  assert.equal(await category.inputValue(), '');
  await btn(dialog, 'Отмена').click();
  await dialog.waitFor({ state: 'hidden' });

  await work.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(work, 'Все позиции категории').click();
  await add(work, item);
  const search = work.getByPlaceholder('Название или артикул');
  await search.fill('Винт новый');
  await work.getByText('Ничего не найдено', { exact: true }).waitFor();
  await work.getByLabel('Наличие', { exact: true }).selectOption('out');
  await create.click();
  await name.waitFor();
  assert.equal(await name.inputValue(), '');
  assert.equal(await category.inputValue(), 'Крепёж');
  await btn(dialog, 'Отмена').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), 'Винт новый');
  assert.equal(await work.getByLabel('Наличие', { exact: true }).inputValue(), 'out');
  assert.deepEqual(patches, []);
  await create.click();
  await name.fill('Винт новый');
  await shot(page, 'catalog-create-position-form');
  await btn(dialog, 'Создать').click();
  await dialog.waitFor({ state: 'hidden' });
  await btn(work, 'Винт новый').waitFor();
  assert.equal(await search.inputValue(), 'Винт новый');
  assert.equal(await work.getByLabel('Наличие', { exact: true }).inputValue(), 'out');
  await add(work, { name: 'Винт новый' });
  await btn(work, 'Корзина (2)').click();
  await work.getByRole('heading', { name: 'Корзина · 2 позиции' }).waitFor();
  assert.equal(await btn(work, item.name).count(), 1);
  assert.equal(await btn(work, 'Винт новый').count(), 1);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].create.name, 'Винт новый');
  assert.equal(patches[0].create.categoryName, 'Крепёж');
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

for (const [role, requestCartCreate] of [['manager', true], ['user', true], ['manager', false]]) {
  test(`C309: создание в пустом каталоге · ${role} / ${requestCartCreate}`, async t => {
    const { page, patches } = await fixture(t, { role, requestCartCreate, sections: ['requests', 'stock', 'suppliercatalog'], catalog: [] });
    const work = page.locator('#page');
    await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
    if (requestCartCreate) await work.getByText('В каталоге пока нет позиций', { exact: true }).waitFor();
    else await work.getByText('Для вашей роли доступен просмотр прайсов.', { exact: true }).waitFor();
    const create = btn(work, '+ Создать позицию');
    if (role === 'user') {
      assert.equal(await create.count(), 0);
    } else {
      await create.click();
      const dialog = page.getByRole('dialog', { name: 'Новая позиция склада' });
      await dialog.getByRole('textbox', { name: /Короткое название/ }).waitFor();
      await btn(dialog, 'Отмена').click();
      await dialog.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(patches, []);
  });
}


const sampleFastener = () => ({ ...material(3, 'Винт ISO 7380 A2, M6×25', 'шт', '001245', 'Крепёж'), quantity: 12 });

test('C309: поиск по артикулу и выбор точного ID возвращают к подбору без создания', async t => {
  const item = sampleFastener();
  const { page, patches, stockMoves, posts } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item] });
  await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
  const work = page.locator('#page');
  await btn(work, '+ Создать позицию').click();
  const dialog = page.getByRole('dialog', { name: 'Новая позиция склада' });
  const similar = dialog.getByRole('combobox', { name: 'Похожие позиции' });
  await similar.fill('001245');
  const option = dialog.getByRole('option', { name: /001245/ });
  await option.waitFor();
  await similar.press('ArrowDown');
  await similar.press('Enter');
  await btn(dialog, 'Использовать существующую').click();
  await dialog.waitFor({ state: 'hidden' });
  await add(work, item);
  await btn(work, 'Корзина (1)').waitFor();
  assert.deepEqual(patches, []);
  assert.deepEqual(stockMoves, []);
  assert.deepEqual(posts, []);
});

for (const rejectStockCreate of [false, true]) test(`C309: шаблон сохраняет новый размер и строгий POST с остатком · ${rejectStockCreate}`, async t => {
  const item = sampleFastener();
  const { page, patches, stockMoves } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item], rejectStockCreate });
  await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
  await btn(page.locator('#page'), '+ Создать позицию').click();
  const dialog = page.getByRole('dialog', { name: 'Новая позиция склада' });
  const name = dialog.getByRole('textbox', { name: /Короткое название/ });
  const article = dialog.getByRole('textbox', { name: /Артикул номенклатуры/ });
  const invoiceName = dialog.getByRole('textbox', { name: /Название в счёте/ });
  await name.fill('Винт ISO 7380 A2, M6×30');
  await article.fill('000731');
  await dialog.getByText('Ещё названия', { exact: true }).click();
  await invoiceName.fill('ВИНТ A2 M6x30 шаг 1,0');
  await dialog.getByRole('combobox', { name: 'Похожие позиции' }).fill('ISO 7380 М6x25');
  await dialog.getByRole('option', { name: /001245/ }).click();
  await btn(dialog, 'Заполнить из шаблона').click();
  assert.equal(await dialog.getByRole('listbox').filter({ visible: true }).count(), 0);
  assert.equal(await dialog.getByRole('combobox', { name: /Категория/ }).inputValue(), 'Крепёж');
  assert.equal(await name.inputValue(), 'Винт ISO 7380 A2, M6×30');
  assert.equal(await article.inputValue(), '000731');
  assert.equal(await invoiceName.inputValue(), 'ВИНТ A2 M6x30 шаг 1,0');
  await dialog.getByPlaceholder('0', { exact: true }).fill('7');
  await shot(page, 'stock-create-template');
  await btn(dialog, 'Создать').click();
  if (rejectStockCreate) {
    const alert = dialog.getByRole('alert').filter({ hasText: /Позиция уже существует/ });
    await alert.waitFor();
    assert.equal(await alert.evaluate(el => document.activeElement === el), true);
    assert.ok(await alert.evaluate(el => {
      const area = el.closest('.drawer-body').getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return bounds.top >= area.top && bounds.bottom <= area.bottom;
    }));
    assert.ok(await dialog.isVisible());
    assert.deepEqual(stockMoves, []);
  } else {
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(stockMoves.length, 1);
    assert.equal(stockMoves[0].path, `/api/stock/items/${material(8).id}/move`);
    assert.equal(stockMoves[0].qty, 7);
    assert.match(stockMoves[0].clientUid, /^[a-f0-9-]{36}$/i);
  }
  assert.equal(patches.length, 1);
  assert.equal(patches[0].createOnly, '1');
  assert.equal(patches[0].create.article, '000731');
  assert.equal(patches[0].create.invoiceName, 'ВИНТ A2 M6x30 шаг 1,0');
  assert.equal(item.quantity, 12);
});


for (const fromPrice of [false, true]) test(`C309: склад открывает существующий ID или связывает только исходную строку прайса · ${fromPrice}`, async t => {
  const item = sampleFastener();
  const priceOffer = { id: 'existing-price', name: 'Винт из прайса A2', supplierId: 'vendor', supplierName: 'Поставщик', unit: 'шт', article: '009999' };
  const { page, patches, stockMoves } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item], priceOffer });
  const initial = fromPrice ? '?new=1&fromCatalog=existing-price&name=Винт%20из%20прайса%20A2&article=009999' : '?new=1';
  await page.goto(origin + '/app/#stock' + initial);
  const dialog = page.getByRole('dialog', { name: 'Новая позиция склада' });
  assert.equal(await dialog.getByRole('textbox', { name: /Артикул номенклатуры/ }).inputValue(), '');
  await dialog.getByRole('combobox', { name: 'Похожие позиции' }).fill('001245');
  await dialog.getByRole('option', { name: /001245/ }).click();
  await btn(dialog, 'Использовать существующую').click();
  await dialog.waitFor({ state: 'hidden' });
  if (fromPrice) {
    await page.waitForURL(url => {
      const [route, query] = url.hash.split('?');
      const params = new URLSearchParams(query);
      return (route === '#suppliercatalog' || params.get('of') === 'suppliercatalog') && params.get('open') === priceOffer.id;
    });
    assert.deepEqual(patches.filter(write => write.offerId), [{ offerId: priceOffer.id, body: { materialId: item.materialId } }]);
    assert.equal(priceOffer.materialId, item.materialId);
    assert.equal(priceOffer.article, '009999');
  } else {
    await page.waitForURL(new RegExp('#stock\\?open=' + item.materialId + '$'));
  }
  assert.equal(patches.filter(write => write.create).length, 0);
  assert.deepEqual(stockMoves, []);
});

for (const theme of ['light', 'dark']) test('C309: условия и независимая сортировка прайсов · ' + theme, async t => {
  const cat = 'category-fasteners', vendor = 'vendor-price';
  const zero = { id: 'zero', name: 'Винт нулевой', categoryId: cat, supplierId: vendor, supplierName: 'Поставщик А', priceHint: 0, priceDate: null };
  const top = { ...zero, id: 'high', name: 'Винт дорогой', priceHint: 25, priceDate: '2026-09-10' };
  const unknown = { ...zero, id: 'unknown', name: 'Винт без цены', priceHint: null, priceDate: '2026-10-17' };
  const noOffer = { id: 'm:stock', kind: 'material', materialId: 'stock', name: 'Винт складской', categoryId: cat };
  const observed = [];
  const priceListMock = {
    counts: { categories: [{ id: cat, name: 'Метизы', count: 147 }], suppliers: [
      { id: vendor, name: 'Поставщик А', count: 987, cats: [cat] },
    ], noSupplier: 543, noPrice: 56 },
    list(q) {
      let rows = [zero, top, unknown, noOffer];
      if (q.get('supplierId') === 'none') rows = [noOffer];
      else if (q.get('supplierId') || q.get('view') === 'offers') rows = rows.filter(row => row.supplierId === vendor);
      if (q.get('noPrice')) rows = rows.filter(row => row.id === unknown.id);
      if (q.get('search')) rows = rows.filter(row => row.name.toLowerCase().includes(q.get('search').toLowerCase()));
      if (q.get('sort')?.includes('price')) rows.sort((a, b) => {
        const col = q.get('sort').includes('Date') ? 'priceDate' : 'priceHint';
        if (a[col] == null && b[col] == null) return a.name.localeCompare(b.name, 'ru');
        if (a[col] == null) return 1;
        if (b[col] == null) return -1;
        const compare = typeof a[col] === 'number' ? a[col] - b[col] : a[col].localeCompare(b[col]);
        return compare * (q.get('dir') === 'desc' || q.get('sort').startsWith('-') ? -1 : 1);
      });
      const limit = Number(q.get('limit')) || 100, pageNo = Number(q.get('page')) || 1;
      const slice = rows.slice((pageNo - 1) * limit, pageNo * limit);
      observed.push({ query: Object.fromEntries(q), ids: slice.map(row => row.id), total: rows.length });
      return { ...items(slice), total: rows.length, limit, page: pageNo };
    },
  };
  const { page, errors } = await fixture(t, { theme, canMoney: true, sections: ['requests', 'stock', 'suppliercatalog'], priceListMock });
  await page.goto(origin + '/app/#suppliercatalog?catId=' + cat + '&supplierId=' + vendor + '&flag=noPrice&sort=-priceDate&view=table');
  const work = page.locator('#page');
  const sort = work.getByRole('combobox', { name: 'Сортировка' });
  const panel = work.getByRole('complementary', { name: 'Фильтры' });
  const row = value => work.locator('tbody').getByText(value, { exact: true });
  const first = value => work.locator('tbody tr').first().getByText(value, { exact: true }).waitFor();
  await row(unknown.name).waitFor();
  assert.equal(await sort.inputValue(), '-priceDate');
  assert.equal(observed.at(-1).query.noPrice, '1');
  await sort.selectOption('price');
  await row(unknown.name).waitFor();
  await btn(work, 'Фильтры · 3').click();
  assert.equal(await panel.getByRole('combobox', { name: 'Категория' }).inputValue(), cat);
  assert.equal(await panel.getByRole('combobox', { name: 'Поставщик' }).inputValue(), vendor);
  assert.equal(await panel.getByRole('combobox', { name: 'Цена' }).inputValue(), 'noPrice');
  assert.doesNotMatch(await panel.innerText(), /543|987|147|Показано/);
  await panel.getByRole('combobox', { name: 'Цена' }).selectOption('');
  await first(zero.name);
  const ids = ['zero', 'high', 'unknown'];
  assert.deepEqual(observed.at(-1).ids, ids);
  assert.equal(observed.at(-1).total, 3);
  assert.match(await work.locator('tbody tr').first().innerText(), /0/);
  assert.doesNotMatch(await work.locator('tbody tr').first().innerText(), /устарела/);
  await sort.selectOption('priceDate');
  await first(top.name);
  assert.deepEqual(observed.at(-1).ids, ['high', 'unknown', 'zero']);
  await sort.selectOption('-priceDate');
  await first(unknown.name);
  assert.deepEqual(observed.at(-1).ids, ['unknown', 'high', 'zero']);
  await sort.selectOption('price');
  await first(zero.name);
  if (theme === 'light') await shot(page, 'c309-prices-filters-' + theme);
  await btn(work, 'Галерея').click();
  await work.locator('.gcard').first().waitFor();
  assert.deepEqual(await work.locator('.gcard').evaluateAll(cards => cards.map(card => card.dataset.id)), ids);
  assert.equal(observed.at(-1).total, 3);
  await panel.getByRole('combobox', { name: 'Предложения' }).selectOption('none');
  await work.locator('.gcard[data-id="m:stock"]').waitFor();
  assert.equal(observed.at(-1).query.supplierId, 'none');
  assert.deepEqual(observed.at(-1).ids, ['m:stock']);
  assert.equal(observed.at(-1).query.noPrice, undefined);
  const search = work.getByPlaceholder('Название, артикул, категория…');
  await search.fill('несуществующая позиция');
  await work.getByText('По «несуществующая позиция» ничего не найдено.', { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(observed.at(-1).total, 0);
  assert.equal(await btn(work, 'Сбросить всё').count(), 1);
  assert.equal(await btn(work, 'Сбросить поиск').count(), 0);
  if (theme === 'dark') await shot(page, 'c309-prices-empty-' + theme);
  await btn(work.locator('.filter-tools'), 'Сбросить всё').click();
  await work.locator('.gcard').first().waitFor();
  assert.equal(await sort.inputValue(), 'price');
  assert.deepEqual(observed.at(-1).ids, [...ids, 'm:stock']);
  assert.equal(observed.at(-1).total, 4);
  const reset = new URL(page.url()).hash;
  assert.match(reset, /view=gallery/);
  assert.match(reset, /ord=price/);
  assert.doesNotMatch(reset, /supplierId|catId|flag=|q=/);
  await work.getByRole('link', { name: 'К подбору в каталог' }).click();
  await page.waitForURL(/#catalog$/);
  await page.goBack();
  await page.waitForURL(url => url.hash === reset);
  await work.locator('.gcard').first().waitFor();
  assert.equal(await sort.inputValue(), 'price');

  await page.goto(origin + '/app/#suppliercatalog?catId=category-root&subId=' + cat + '&view=table');
  await btn(work, 'Фильтры · 1').waitFor();
  assert.equal(observed.at(-1).query.categoryId, cat);
  await btn(work.locator('.filter-tools'), 'Сбросить всё').click();
  await page.waitForURL(url => !/catId|subId/.test(url.hash));

  const startPaging = observed.length;
  await page.goto(origin + '/app/#suppliercatalog?ord=price&view=table&all=1&limit=2&page=2');
  await page.reload();
  await row(noOffer.name).waitFor();
  assert.deepEqual(observed.slice(startPaging).find(response => response.query.page === '2'), {
    query: { view: 'all', catalogFacets: '1', page: '2', limit: '2', sort: 'price' }, ids: ['unknown', 'm:stock'], total: 4,
  });
  const from = observed.length;
  await sort.selectOption('-price');
  await first(top.name);
  assert.doesNotMatch(new URL(page.url()).hash, /page=/);
  assert.deepEqual(observed.slice(from).find(response => response.query.page === '1')?.ids, ['high', 'zero']);
  assert.deepEqual(errors, []);
});

test('C309: старая ссылка m:id открывает каноническую карточку товара', async (t) => {
  const item = { ...material(8, 'Учебный канонический товар', 'шт', '001245', 'Крепёж'), quantity: 0 };
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item] });
  await page.route(/\/api\/supply\/requests\/product-links\//, async (route) => route.fulfill({ json: items([
    { requestId: 'old', num: 25, productUrl: 'https://requests.example/old', supplierId: 'first', supplierName: 'Первый поставщик' },
    { requestId: 'new', num: 26, productUrl: 'https://requests.example/current' },
  ]) }));
  await page.route('**/api/supply/catalog/items?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('materialId') !== item.id) return route.fallback();
    return route.fulfill({ json: items([
      { id: 'offer1', supplierName: 'Первый поставщик', article: 'A01', productUrl: 'https://one.example/part' },
      { id: 'offer2', supplierName: 'Второй поставщик', article: 'B02', productUrl: 'https://two.example/part' },
    ]) });
  });
  const stockRead = page.waitForRequest(request => new URL(request.url()).pathname === '/api/stock/items/' + item.id);
  await page.goto(origin + '/app/#suppliercatalog?view=table&open=m:' + item.id);
  await stockRead;
  await page.getByRole('heading', { name: item.name, exact: true }).waitFor();
  await page.getByText('Ссылки из заявок', { exact: true }).waitFor();
  assert.match(page.url(), /#suppliercatalog\?.*of=stock/);
  assert.match(page.url(), /view=table/);
  const drawer = page.locator('.drawer').last();
  await drawer.getByText('Предложения поставщиков', { exact: true }).click();
  await drawer.getByRole('link', { name: 'https://two.example/part' }).waitFor();
  await drawer.getByText('Ссылки из заявок', { exact: true }).click();
  await drawer.getByRole('link', { name: 'Заявка №26' }).waitFor();
  if (process.env.C309_MATERIAL_SHOTS) {
    await mkdir(process.env.C309_MATERIAL_SHOTS, { recursive: true });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await page.screenshot({ path: join(process.env.C309_MATERIAL_SHOTS, 'material-' + theme + '.png') });
    }
  }
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C309: отдельный черновик с доски открывает состав и проверяет версию каждой команды · ' + theme, async t => {
  const id = 'draft-lines-standalone';
  const base = { ...purchasedRow(751, 2, 'ordered', 0), invoiceId: id, invoiceStatus: 'draft', invoiceCanAttach: true, priceHint: 200 };
  const free = { ...purchasedRow(752, 1, 'requested', 0), priceHint: 50 };
  let invoice = { id, status: 'draft', version: 1, no: '', supplierId: base.supplierId, supplierName: base.supplierName,
    payerCompanyId: 'payer', requests: [base], amount: 200 };
  const { page, errors } = await fixture(t, { theme, canMoney: true, initialRequests: [base, free],
    suppliers: [{ id: base.supplierId, name: base.supplierName }] });
  await page.setViewportSize({ width: 1366, height: 768 });
  const commands = [];
  await page.route('**/api/supply/invoices/' + id + '**', async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'GET') return route.fulfill({ json: invoice });
    const version = Number(url.searchParams.get('draftVersion'));
    const body = req.postDataJSON();
    commands.push({ method: req.method(), version, body });
    if (version !== invoice.version) return route.fulfill({ status: 409, json: { message: 'Счёт изменился — обновите карточку' } });
    const requests = req.method() === 'PATCH'
      ? invoice.requests.map(row => row.id === base.id ? { ...row, qty: body.qty, priceHint: body.lineAmount } : row)
      : req.method() === 'POST' ? [...invoice.requests, free]
        : invoice.requests.filter(row => row.id !== free.id);
    invoice = { ...invoice, version: version + 1, requests, amount: requests.reduce((sum, row) => sum + row.priceHint, 0) };
    return route.fulfill({ json: invoice });
  });
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  const drawer = page.getByRole('dialog');
  await btn(ordered, 'Привязать счёт').click();
  await drawer.locator('[data-invoice-operation=attach]').waitFor();
  await btn(drawer, 'Отмена').click();
  await drawer.getByRole('button', { name: 'Закрыть', exact: true }).click();
  // Штатный старый редактор остаётся доступен по глубокому адресу.
  await page.evaluate(id => { location.hash = '#requests?view=board&of=invoicecard&open=' + id + '&draftLines=1'; }, id);
  await page.waitForURL(/draftLines=1/);
  const position = drawer.getByRole('row').filter({ hasText: base.title });
  await position.waitFor();
  assert.match(await drawer.locator('.iw-screen > .k-sec').first().textContent(), /^Позиции/);
  assert.equal(await drawer.locator('[data-invoice-operation=attach]').count(), 0);
  assert.equal(await btn(drawer, '+ Новая позиция').count(), 0);
  const edit = async () => {
    await position.click();
    await btn(drawer, 'Изменить позицию').click();
  };
  await edit();
  assert.equal(await btn(drawer, 'Добавить заявки').count(), 0);
  assert.equal(await btn(drawer, 'Создать заявку').count(), 0);
  await shot(page, 'draft-line-' + theme);
  await drawer.locator('[name=qty]').fill('8');
  await btn(drawer, 'Отмена').click();
  await btn(page.locator('.modal'), 'Да, отменить').click();
  await position.waitFor();
  assert.equal(commands.length, 0);

  await edit();
  await drawer.locator('[name=unitPrice]').fill('120');
  await drawer.locator('[name=qty]').fill('3');
  assert.equal(await drawer.locator('[name=lineAmount]').inputValue(), '360');
  await btn(drawer, 'Сохранить').click();
  await position.getByText('360').first().waitFor();
  assert.equal(commands[0].version, 1);
  assert.equal(commands[0].body.qty, 3);

  await page.reload();
  await position.getByText('360').first().waitFor();
  await drawer.getByLabel('Добавить в счёт позицию из заявок').click();
  await page.getByRole('option', { name: new RegExp(free.title) }).click();
  const added = drawer.getByRole('row').filter({ hasText: free.title });
  await added.waitFor();
  assert.equal(commands[1].version, 2);
  assert.deepEqual(commands[1].body.requestIds, [free.id]);
  await added.click();
  await btn(drawer, 'Убрать из счёта').click();
  await btn(page.locator('.modal'), 'Убрать').click();
  await added.waitFor({ state: 'hidden' });
  assert.equal(commands[2].version, 3);

  await edit();
  await drawer.locator('[name=qty]').fill('10');
  invoice = { ...invoice, version: 5, receiptBoundaryAt: '2026-12-10' };
  await btn(drawer, 'Сохранить').click();
  await drawer.getByText('Счёт изменился.', { exact: false }).first().waitFor();
  assert.equal(commands[3].version, 4);
  assert.equal(invoice.requests[0].qty, 3);
  assert.equal(await btn(drawer, 'Сохранить').isDisabled(), true);
  const refresh = btn(drawer, 'Обновить счёт');
  assert.equal(await drawer.locator('.form-error:visible').count(), 1);
  assert.equal(await refresh.evaluate(element => element === document.activeElement), true);
  const control = await refresh.boundingBox(), viewport = await drawer.locator('.drawer-body').boundingBox();
  assert.ok(control.y >= viewport.y && control.y + control.height <= viewport.y + viewport.height,
    'Кнопка обновления полностью видна в прокручиваемой панели');
  await shot(page, 'draft-conflict-' + theme);
  await refresh.press('Enter');
  await btn(page.locator('.modal'), 'Выйти').click();
  await position.waitFor();
  const lockedReason = drawer.getByText('По счёту уже есть приёмка. Состав доступен только для просмотра.', { exact: true });
  await lockedReason.waitFor();
  assert.equal(await lockedReason.count(), 1);
  assert.equal(await btn(drawer, 'Изменить позицию').count(), 0);
  assert.equal(await drawer.getByLabel('Добавить в счёт позицию из заявок').count(), 0);
  assert.equal(invoice.no, '');
  await drawer.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.waitForURL(url => !new URLSearchParams(url.hash.split('?')[1]).has('draftLines'));
  assert.deepEqual(errors, []);
});

for (const role of ['user', 'manager']) test('C309: правка состава не предлагается без полномочий · ' + role, async t => {
  const id = 'draft-no-lines';
  const row = { ...purchasedRow(753, 2, 'ordered', 0), invoiceId: id, invoiceStatus: 'draft', invoiceCanAttach: true };
  const { page } = await fixture(t, { role, canMoney: false, initialRequests: [row] });
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  await ordered.getByText('Счёт без номера', { exact: true }).waitFor();
  assert.equal(await btn(ordered, 'Изменить позиции').count(), 0);
});

test('C309: «Заказать» и просмотр показывают только текущий счёт, без соседних заявок', async t => {
  const operation = { id: 'basket-shared-901234', operationId: c307Op.active, name: 'Комплект площадки', requestCount: 3,
    productId: '5f0000000000000000009012', productSku: 'И-100', productName: 'Качели', canReturn: true };
  const alpha = { ...purchasedRow(771, 2, 'ordered', 0, operation, 'А-771'), invoiceStatus: 'issued', priceHint: 200 };
  const beta = { ...purchasedRow(772, 3, 'ordered', 1, operation, 'Б-772'), invoiceStatus: 'issued', priceHint: 300 };
  const free = { ...purchasedRow(773, 1, 'ordered', 1, operation), priceHint: 0 };
  const independent = { ...purchasedRow(774, 1, 'ordered', 0, null, 'В-774'), invoiceStatus: 'issued', lineAmount: 0, sourceGrossAmount: 0 };
  const invoice = row => ({ id: row.invoiceId, status: 'issued', no: row.invoiceNo, supplierName: row.supplierName, amount: row.priceHint,
    requests: [row], basketContext: row.basketOrder ? { kind: 'order', basketId: operation.id, operationId: operation.operationId } : { kind: 'invoice' } });
  const fixtures = new Map([
    [encodeURIComponent(alpha.invoiceId), invoice(alpha)], [encodeURIComponent(beta.invoiceId), invoice(beta)],
    [encodeURIComponent(independent.invoiceId), { ...invoice(independent), currency: 'USD' }],
  ]);
  const { page, invoiceWrites, errors } = await fixture(t, { canMoney: true, initialRequests: [alpha, beta, free, independent], invoiceMocks: fixtures });
  let sourceReads = 0, blockSource = false;
  await page.route('**/api/supply/baskets/' + operation.id + '/orders/' + operation.operationId, async route => {
    assert.equal(route.request().method(), 'GET');
    sourceReads++;
    return blockSource ? route.fulfill({ status: 403, json: { message: 'Недостаточно прав' } })
      : route.fulfill({ json: { ...operation, requests: [alpha, beta, free] } });
  });
  const writes = [];
  page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method()) && new URL(request.url()).pathname.includes('/supply/')) writes.push(request.url()); });
  const ordered = page.getByRole('region', { name: 'Заказать', exact: true });
  const alphaCard = ordered.locator('[data-ordered-invoice="' + alpha.invoiceId + '"]');
  const betaCard = ordered.locator('[data-ordered-invoice="' + beta.invoiceId + '"]');
  const independentCard = ordered.locator('[data-ordered-invoice="' + independent.invoiceId + '"]');
  await alphaCard.waitFor();
  await betaCard.waitFor();
  await independentCard.waitFor();
  for (const [view, row, other] of [[alphaCard, alpha, beta], [betaCard, beta, alpha]]) {
    await view.getByText(/И-100 — Качели/).waitFor();
    await view.getByText(row.supplierName, { exact: true }).waitFor();
    await view.getByRole('link', { name: '№' + row.num, exact: true }).waitFor();
    assert.equal(await view.getByRole('link', { name: '№' + other.num, exact: true }).count(), 0);
    assert.equal(await view.getByRole('link', { name: '№' + free.num, exact: true }).count(), 0);
  }
  assert.equal(await btn(ordered, 'Перенести группу заявок').count(), 1);
  await btn(alphaCard, 'Свернуть счёт').click();
  assert.equal(await btn(betaCard, 'Свернуть счёт').count(), 1);
  await page.reload();
  await btn(alphaCard, 'Раскрыть счёт').waitFor();
  await btn(betaCard, 'Свернуть счёт').waitFor();
  await shot(page, 'invoice-origin-board');
  const drawer = page.getByRole('dialog');
  await alphaCard.getByRole('link', { name: 'Счёт № А-771' }).click();
  await page.evaluate(id => { location.hash = '#requests?of=invoicebasket&open=' + encodeURIComponent(id); }, alpha.invoiceId);
  await drawer.getByRole('heading', { name: 'Позиции счёта' }).waitFor();
  await drawer.getByRole('link', { name: new RegExp(alpha.title) }).waitFor();
  assert.equal(await drawer.getByRole('link', { name: new RegExp(beta.title) }).count(), 0);
  assert.equal(await drawer.getByRole('link', { name: new RegExp(free.title) }).count(), 0);
  await drawer.getByText('2 шт · 200,00 ₽', { exact: true }).waitFor();
  assert.equal(await drawer.locator('[data-basket-drag]').count(), 0);
  await page.reload();
  await drawer.getByRole('heading', { name: 'Позиции счёта' }).waitFor();
  assert.equal(sourceReads, 0);
  await drawer.getByRole('link', { name: 'К счёту', exact: true }).click();
  await drawer.locator('[data-invoice-workspace]').waitFor();
  assert.equal(await drawer.getByRole('link', { name: 'Открыть в корзине', exact: true }).count(), 0);
  blockSource = true;
  await page.evaluate(id => { location.hash = '#requests?of=invoicebasket&open=' + encodeURIComponent(id); }, alpha.invoiceId);
  await drawer.getByRole('link', { name: new RegExp(alpha.title) }).waitFor();
  assert.equal(await drawer.getByRole('link', { name: new RegExp(beta.title) }).count(), 0);
  await page.goBack();
  await drawer.locator('[data-invoice-workspace]').waitFor();
  assert.equal(await drawer.getByRole('link', { name: 'Открыть в корзине', exact: true }).count(), 0);
  await drawer.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await independentCard.getByRole('link', { name: 'Счёт № В-774' }).click();
  await page.evaluate(id => { location.hash = '#requests?of=invoicebasket&open=' + encodeURIComponent(id); }, independent.invoiceId);
  await drawer.getByRole('heading', { name: 'Позиции счёта' }).waitFor();
  await drawer.getByRole('link', { name: new RegExp(independent.title) }).waitFor();
  await drawer.getByText(/0,00(?:\s|\u00a0)+USD/).waitFor();
  assert.equal(await drawer.getByText(/№901234/).count(), 0);
  assert.equal(sourceReads, 0);
  assert.deepEqual(invoiceWrites, []);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C309: один поставщик в двух корзинах, неполный счёт доступен без сумм и операций', async t => {
  const first = { id: 'basket-first-111111', operationId: c307Op.split, name: 'Первая корзина', requestCount: 1, canReturn: false };
  const second = { id: 'basket-second-222222', operationId: c307Op.active, name: 'Вторая корзина', requestCount: 1, canReturn: true };
  const a = { ...purchasedRow(781, 2, 'ordered', 0, first, 'А-781'), invoiceStatus: 'issued', invoicePartial: true, priceHint: 200 };
  const b = { ...purchasedRow(782, 3, 'ordered', 0, second, 'А-782'), invoiceStatus: 'draft', invoiceCanAttach: true, priceHint: 300 };
  const invoice = { id: a.invoiceId, requests: [a], status: 'issued', partial: true, amount: 200, basketContext: { kind: 'invoice' } };
  const { page, invoiceWrites, errors } = await fixture(t, { canMoney: false, initialRequests: [a, b],
    invoiceMocks: new Map([[encodeURIComponent(a.invoiceId), invoice]]) });
  const col = page.getByRole('region', { name: 'Заказать', exact: true });
  const firstCard = col.locator('[data-ordered-invoice="' + a.invoiceId + '"]');
  const secondCard = col.locator('[data-ordered-invoice="' + b.invoiceId + '"]');
  await firstCard.getByRole('link', { name: '№781', exact: true }).waitFor();
  await secondCard.getByRole('link', { name: '№782', exact: true }).waitFor();
  assert.equal(await firstCard.getByText('Вторая корзина · Альфа', { exact: true }).count(), 0);
  assert.equal(await secondCard.getByText('Первая корзина · Альфа', { exact: true }).count(), 0);
  assert.equal(await firstCard.locator('[data-basket-drag]').count(), 0);
  for (const command of ['Добавить оплату', 'Принять', 'Привязать счёт', 'Изменить позиции']) {
    assert.equal(await btn(firstCard, command).count(), 0);
  }
  assert.equal(await firstCard.getByText(/200,00/).count(), 0);
  await firstCard.getByRole('link', { name: 'Счёт № А-781' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.locator('[data-invoice-workspace]').waitFor();
  assert.equal(await btn(drawer, 'Открыть в корзине').count(), 0);
  await page.evaluate(id => { location.hash = '#requests?of=invoicebasket&open=' + encodeURIComponent(id); }, a.invoiceId);
  await drawer.getByRole('heading', { name: 'Позиции счёта' }).waitFor();
  assert.equal(await drawer.getByText(/200,00/).count(), 0);
  assert.equal(await drawer.getByText('Вторая корзина', { exact: true }).count(), 0);
  assert.deepEqual(invoiceWrites, []);
  assert.deepEqual(errors, []);
});

test('C321: карточка обновляет миниатюру в открытом подборе и черновике без потери количества', async t => {
  const picture = key => ({ url: '/uploads/c321-' + key + '.svg', thumb: '/uploads/c321-' + key + '.svg' });
  const a = { ...material(8, 'Саморез потайной 5х30 DIN 7982', 'шт', 'СКЛ-2026-126', 'Крепёж'),
    quantity: 500, free: 500, status: 'ok', internalCode: 'СКЛ-2026-126', photo: picture('washer') };
  const b = { ...material(9, 'Саморез потайной 6х140 DIN 7982', 'шт', 'СКЛ-2026-125', 'Крепёж'), photo: picture('long') };
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [a, b] });
  const reads = [];
  page.on('request', req => { const path = new URL(req.url()).pathname; if (/^\/api\/stock\/items\/[^/]+$/.test(path)) reads.push(path); });
  await page.route('**/uploads/c321-*.svg', route => {
    const key = route.request().url().split('c321-').at(-1).split('.')[0];
    const shape = key === 'washer' ? '<circle cx="36" cy="36" r="15" stroke-width="8" fill="none"/>'
      : '<path d="M10 56L' + (key === 'long' ? '57 9l6 6L16 62' : '41 25l6 6L16 62') + 'Z"/>';
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" stroke="#345" fill="#789">' + shape + '</svg>' });
  });
  const panel = await enter(page);
  await panel.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(panel, 'Все позиции категории').click();
  const row = name => page.getByRole('row').filter({ has: btn(page, name) });
  const image = (name, key) => row(name).locator('img[src="' + picture(key).url + '"]').waitFor();
  await image(a.name, 'washer');
  await assertCatalogFits(panel, panel.getByRole('table', { name: 'Товары каталога' }),
    [quantity(panel, a), row(a.name).getByRole('button', { name: /В корзину/ })]);
  await quantity(panel, a).fill('7');
  await add(panel, a);
  await btn(panel, a.name).click();
  await shot(page, 'c321-before');
  assert.deepEqual(reads, []);
  delete a.photo;
  a.photos = [picture('short')];
  const link = page.getByRole('link', { name: 'Открыть товар', exact: true });
  assert.equal(await link.getAttribute('href'), '#stock?open=' + a.id);
  await link.click();
  await page.getByRole('heading', { name: a.name, exact: true }).waitFor();
  await page.locator('.k-card-summary img.g-big').evaluate(img => img.decode());
  assert.equal(await page.locator('.k-card-summary img.g-big').getAttribute('src'), picture('short').url);
  await shot(page, 'c321-card');
  await page.keyboard.press('Escape');
  await image(a.name, 'short');
  await image(b.name, 'long');
  assert.equal(await btn(panel, a.name).getAttribute('aria-expanded'), 'true');
  assert.deepEqual(reads, ['/api/stock/items/' + a.id]);
  await shot(page, 'c321-after');
  await btn(panel, 'Корзина (1)').click();
  await panel.locator('img[src="' + picture('short').url + '"]').waitFor();
  assert.equal(await panel.locator('img[src="' + picture('washer').url + '"]').count(), 0);
  assert.equal(await quantity(panel, a).inputValue(), '7');
  await shot(page, 'c321-cart');
  await page.reload();
  const reopened = await enter(page);
  await reopened.locator('img[src="' + picture('short').url + '"]').waitFor();
  assert.equal(await quantity(reopened, a).inputValue(), '7');
  await page.goto(origin + '/app/#stock?open=' + a.id);
  await page.getByRole('heading', { name: a.name, exact: true }).waitFor();
  await page.locator('.k-card-summary img.g-big').evaluate(img => img.decode());
  assert.equal(await page.locator('.k-card-summary img.g-big').getAttribute('src'), picture('short').url);
  await page.getByText('Открытых заявок нет.', { exact: false }).waitFor({ state: 'attached' });
  await shot(page, 'c321-stock');
  assert.deepEqual(errors, []);
});

test('C321: медленный список не откатывает просмотренное фото и обновляет соседнее', async t => {
  const { page } = await fixture(t);
  let release, started;
  const held = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  t.after(() => release());
  await page.route('**/api/stock/lookup?*', async route => {
    started();
    await held;
    await route.fulfill({ json: items([{ materialId: 'a', photo: { url: 'old' } }, { materialId: 'b', photo: { url: 'next' } }]) });
  });
  const response = page.evaluate(async () => {
    const { catalogCardEvents } = await import('/app/sections/request-catalog-position.js');
    let result;
    const flow = catalogCardEvents({ active: () => true, viewed() {}, loaded: rows => { result = rows; }, failed: e => { throw e; } });
    const waiting = flow.refreshed();
    flow.viewed({ materialId: 'a', photos: [{ url: 'new' }] });
    await waiting;
    return result.map(row => row.photo.url);
  });
  await Promise.race([ready, response]);
  release();
  assert.deepEqual(await response, ['new', 'next']);
});

test('C321: удаление фото очищает старый черновик только при точном соответствии', async t => {
  const { page } = await fixture(t);
  const result = await page.evaluate(async () => {
    const { syncCatalogPhotos } = await import('/app/sections/request-cart-catalog.js');
    const saved = { materialId: 'm', article: 'A', photo: { url: 'old' }, photoThumb: 'old', materialPhoto: 'old' };
    const rows = [{ ...saved }, { ...saved, linked: true }, { ...saved, variantOnly: true },
      { ...saved, article: 'B' }, { ...saved, materialId: 'another' }];
    const fresh = [{ id: 'm', article: 'A', photos: [] }];
    syncCatalogPhotos(rows, fresh);
    return [rows[0], rows.slice(1).map(row => row.photo.url), syncCatalogPhotos(rows, fresh)];
  });
  assert.deepEqual(result, [{ materialId: 'm', article: 'A', photos: [], photo: null }, Array(4).fill('old'), false]);
});

test('C321: фото единственной точной заявки сохраняется в товаре по отдельной команде', async t => {
  const item = { ...material(6, 'Саморез 6×35', 'шт', 'СКЛ-2026-636', 'Крепёж'),
    quantity: 0, free: 0, status: 'none', internalCode: 'СКЛ-2026-636', photos: [] };
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock'], catalog: [item] });
  const image = '/uploads/c321-request.svg';
  const order = { id: 'q636', num: 1172, title: item.name, qty: 500, unit: 'шт', status: 'in_progress' };
  const request = { ...order, materialId: item.id, photos: [{ id: '000000000000000000000009', url: image }] };
  let reads = 0, listReads = 0;
  const open = [order];
  await page.route('**/api/stock/items/*/ordered', route => {
    listReads++;
    return route.fulfill({ json: { open, inTransit: 500, suppliers: [] } });
  });
  await page.route('**/api/supply/requests/q636', route => {
    reads++;
    return route.fulfill({ json: request });
  });
  await page.route('**/uploads/c321-request.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><path d="M12 57L48 21L42 11L60 29L51 25Z" fill="#627d98"/></svg>' }));
  await page.goto(origin + '/app/#stock?open=' + item.id);
  const overview = page.locator('.k-card-summary');
  const source = overview.getByRole('link', { name: 'Из заявки №1172' });
  await source.waitFor();
  assert.equal(await source.getAttribute('href'), '#requests?open=q636');
  await overview.locator('img.g-big').evaluate(img => img.decode());
  assert.equal(await overview.locator('.pf-main,.g-del').count(), 0);
  assert.equal(listReads, 1);
  assert.equal(reads, 1);
  await shot(page, 'c321-request');
  request.article = 'ДРУГОЙ';
  const finished = page.waitForResponse('**/api/supply/requests/q636');
  await page.reload();
  await (await finished).finished();
  await overview.getByText('Фото товара не добавлено').waitFor();
  assert.equal(await source.count(), 0);
  assert.equal(await overview.locator('img').count(), 0);
  assert.equal(reads, 2);
  delete request.article;
  request.status = 'received';
  const closed = page.waitForResponse('**/api/supply/requests/q636');
  await page.reload();
  await (await closed).finished();
  await overview.getByText('Фото товара не добавлено').waitFor();
  assert.equal(await overview.locator('img').count(), 0);
  assert.equal(reads, 3);
  request.status = order.status;
  open.push({ ...order, id: 'q637', num: 1173 });
  await page.reload();
  await page.getByText('№1173', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await overview.locator('img').count(), 0);
  assert.equal(reads, 3);
  assert.equal(await btn(overview, 'Сохранить фото в товаре').count(), 0);
  open.pop();
  request.photos.unshift({ id: '000000000000000000000008', url: '/uploads/first.svg' });
  await page.route('**/uploads/first.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><circle r="8" cx="30" cy="30"/></svg>' }));
  let writes = 0;
  await page.route('**/api/stock/items/*/photos', route => {
    assert.equal(route.request().method(), 'POST');
    assert.deepEqual(route.request().postDataJSON(), { photoId: request.photos[1].id });
    writes++;
    item.photos = [request.photos[1]];
    return route.fulfill({ json: item });
  });
  await page.reload();
  await overview.locator('.g-strip img').nth(1).click();
  await btn(overview, 'Сохранить фото в товаре').click();
  await source.waitFor({ state: 'hidden' });
  assert.equal(writes, 1);
  await page.reload();
  await overview.locator('img.g-big').evaluate(img => img.decode());
  assert.equal(await source.count(), 0);
  await btn(page, 'Ещё действия').click();
  await page.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
  await page.getByRole('textbox', { name: /Короткое название/ }).waitFor();
  await page.locator('.photo-field img[src*="c321-request"]').evaluate(img => img.decode());
  await shot(page, 'c321-edit-saved');
  assert.equal(writes, 1);
  assert.deepEqual(errors, []);
});

test('C321: товар без фото имеет одно место для снимка в складе и подборе', async t => {
  const item = { ...material(6, 'Саморез 6×35', 'шт', 'СКЛ-2026-636', 'Крепёж'),
    quantity: 0, free: 0, status: 'none', internalCode: 'СКЛ-2026-636', photos: [] };
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item] });
  const verify = async name => {
    await page.getByRole('heading', { name: item.name, exact: true }).waitFor();
    const overview = page.locator('.k-card-summary');
    await overview.getByText('Фото товара не добавлено', { exact: true }).waitFor();
    await overview.getByText('Остаток', { exact: true }).waitFor();
    assert.equal(await overview.locator('img').count(), 0);
    await page.getByText('Открытых заявок нет.', { exact: false }).waitFor({ state: 'attached' });
    await shot(page, name);
  };
  await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
  await page.getByRole('button', { name: /^Крепёж/ }).click();
  await btn(page, 'Все позиции категории').click();
  await btn(page, item.name).click();
  await page.getByRole('link', { name: 'Открыть товар', exact: true }).click();
  await verify('c321-empty-catalog');
  await page.keyboard.press('Escape');
  await page.goto(origin + '/app/#stock?open=' + item.id);
  await verify('c321-empty-stock');
  assert.deepEqual(errors, []);
});

test('C309: обычная строка каталога показывает фото точного товара после reload', async t => {
  const item = { ...material(8, 'Коуш контрольный', 'шт', 'С13-16СС', 'Крепёж'),
    photo: { url: '/uploads/catalog-exact.svg', thumb: '/uploads/catalog-exact.svg' }, color: 'Серый' };
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock', 'suppliercatalog'], catalog: [item] });
  await page.route('**/uploads/catalog-exact.svg', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"></svg>',
  }));
  await page.getByRole('link', { name: 'Каталог номенклатуры', exact: true }).click();
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByRole('button', { name: /^Крепёж/ }).click();
    await btn(page, 'Все позиции категории').click();
    const row = page.getByRole('row').filter({ has: btn(page, item.name) });
    await row.locator('img').waitFor();
    await row.locator('img').evaluate(img => img.decode());
    assert.match(await row.locator('img').getAttribute('src'), /catalog-exact[.]svg$/);
    if (!attempt) await page.reload();
  }
  await btn(page, item.name).click();
  await page.getByRole('link', { name: 'Открыть товар' }).click();
  await page.getByRole('heading', { name: item.name, exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C309: одна строка корзины показывает точные фото, цвет и артикул без поштучной загрузки — ' + theme, async t => {
  const img = (name) => '/uploads/c309-line-' + name + '.svg';
  const picture = (name, thumb = name) => ({ url: img(name), thumb: img(thumb) });
  const a = { ...material(1, 'Товар каталога', 'шт', '001245', 'Комплектующие'), color: 'Синий', photo: picture('catalog') };
  const b = { ...material(2, 'Материал заявки', 'шт', 'КЧ38СК', 'Комплектующие'), color: 'Серый', photo: picture('wrong') };
  const c = { ...material(3, 'Материал старой заявки', 'шт', 'КЧ28СС', 'Комплектующие'), photo: picture('stock') };
  const localRow = { name: a.name, materialId: a.id, qty: 2, unit: a.unit };
  const own = { id: 'existing-1150', num: 1150, materialId: b.id, title: 'Колпачок по заявке', qty: 10, unit: 'шт', status: 'requested',
    article: 'КЧ38ЧК', color: 'Чёрный', photo: picture('own', 'broken-thumb') };
  const fallback = { id: 'existing-1148', num: 1148, materialId: c.id, title: 'Строка без своих реквизитов', qty: 1, unit: 'шт', status: 'requested',
    article: c.article, photo: picture('first-missing', 'thumb-missing'), photos: [picture('stock')] };
  const none = { id: 'existing-1147', num: 1147, title: 'Без материала и фотографии', qty: 1, unit: 'шт', status: 'requested' };
  const missing = { id: 'existing-1151', num: 1151, title: 'Битое вложение', qty: 1, unit: 'шт', status: 'requested', photo: picture('total-missing') };
  const basket = { ...boardBasket([{ ...localRow, article: a.article, color: a.color, photo: a.photo }]),
    linkedRequests: [own, fallback, none, missing] };
  const { page, errors } = await fixture(t, { sections: ['requests', 'stock'], theme, catalog: [a, b, c],
    shared: new Map([[basket.id, basket]]) });
  const fetched = [], photos = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) fetched.push(url);
    if (url.pathname.startsWith('/uploads/')) photos.push(url.pathname);
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="#087e8b"/></svg>';
  await page.route('**/uploads/c309-line-*.svg', route => /missing|broken/.test(new URL(route.request().url()).pathname)
    ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: 'image/svg+xml', body: svg }));
  await page.evaluate(row => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify({ rows: [row], pending: null })), localRow);
  const local = await enter(page);
  await local.getByText('Арт. 001245 · Цвет: Синий', { exact: true }).waitFor();
  await local.locator('img[src="' + img('catalog') + '"]').waitFor();
  await btn(local, a.name).click();
  const localDetails = local.getByRole('region', { name: 'Подробности: ' + a.name });
  await localDetails.getByText('Артикул', { exact: true }).waitFor();
  await localDetails.getByText('Синий', { exact: true }).waitFor();
  await local.getByRole('button', { name: 'Закрыть', exact: true }).click();

  await btn(page, 'Открыть и редактировать корзину').click();
  const panel = page.getByRole('dialog');
  const ownName = '№1150 · ' + own.title;
  const fallbackName = '№1148 · ' + fallback.title;
  await panel.getByText('Арт. КЧ38ЧК · Цвет: Чёрный', { exact: true }).waitFor();
  await panel.locator('img[src="' + img('own') + '"]').waitFor();
  await panel.locator('img[src="' + img('stock') + '"]').waitFor();
  assert.ok(photos.includes(img('broken-thumb')));
  assert.ok(photos.includes(img('first-missing')));
  assert.equal(photos.includes(img('wrong')), false);
  assert.equal(fetched.filter(url => url.pathname === '/api/materials/' + b.id + '/prices').length, 0);
  await btn(panel, ownName).click();
  const details = panel.getByRole('region', { name: 'Подробности: ' + ownName });
  await details.getByText('КЧ38ЧК', { exact: true }).waitFor();
  await details.getByText('Чёрный', { exact: true }).waitFor();
  await details.getByRole('link', { name: 'Открыть заявку', exact: true }).waitFor();
  assert.equal(fetched.filter(url => url.pathname === '/api/materials/' + b.id + '/prices').length, 1);
  await shot(page, 'basket-details-editor-' + theme);
  await btn(panel, '№1151 · ' + missing.title).click();
  const broken = panel.getByRole('region', { name: 'Подробности: №1151 · ' + missing.title });
  await broken.getByText('нет фото', { exact: true }).waitFor();
  await broken.getByRole('link', { name: 'Открыть заявку', exact: true }).waitFor();
  await btn(panel, '№1147 · ' + none.title).click();
  const empty = panel.getByRole('region', { name: 'Подробности: №1147 · ' + none.title });
  await empty.getByText('Позиция без связи с номенклатурой', { exact: true }).waitFor();
  assert.equal(await empty.locator('img').count(), 0);
  const download = page.waitForEvent('download');
  await btn(panel, 'Скачать Excel').click();
  const xml = await sheetFrom(await download);
  assert.match(xml, /КЧ38ЧК/);
  assert.doesNotMatch(xml, /КЧ38СК/);

  await page.goto(origin + '/app/#requests?of=requestcart&open=' + basket.id);
  const readonly = page.getByRole('dialog');
  await readonly.getByText(/Арт\. КЧ38ЧК · Цвет: Чёрный/).waitFor();
  await btn(readonly, fallbackName).click();
  const viewed = readonly.getByRole('region', { name: 'Подробности: ' + fallbackName });
  await viewed.getByText('КЧ28СС', { exact: true }).waitFor();
  await viewed.locator('img[src="' + img('stock') + '"]').waitFor();
  await viewed.getByRole('link', { name: 'Открыть заявку', exact: true }).waitFor();
  await shot(page, 'basket-details-readonly-' + theme);
  await page.reload();
  await readonly.getByText(/Арт\. КЧ38ЧК · Цвет: Чёрный/).waitFor();
  await btn(readonly, ownName).click();
  await readonly.getByRole('region', { name: 'Подробности: ' + ownName }).locator('img[src="' + img('own') + '"]').waitFor();
  assert.equal(fetched.filter(url => url.pathname.startsWith('/api/stock/items/')).length, 0);
  assert.deepEqual(errors, []);
});

test('C309: повторное открытие корзины после смены фото не берёт уже начатый ответ', async t => {
  const img = name => '/uploads/c309-fresh-' + name + '.svg';
  const picture = name => ({ url: img(name), thumb: img(name) });
  const item = { ...material(3, 'Позиция с новым фото', 'шт', '001245', 'Комплектующие'), photo: picture('before') };
  const draft = { rows: [{ name: item.name, materialId: item.id, qty: 1, unit: 'шт', article: item.article, photo: item.photo }], pending: null };
  const { page } = await fixture(t, { sections: ['requests', 'stock'], catalog: [item] });
  let holdNext = false;
  let observed, release;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { observed = resolve; });
  t.after(() => release());
  await page.route('**/api/stock/lookup?*', async route => {
    if (new URL(route.request().url()).searchParams.get('catalog') !== '1') return route.fallback();
    const snapshot = structuredClone(item);
    if (holdNext) {
      holdNext = false;
      observed();
      await held;
    }
    await route.fulfill({ json: items([snapshot]) });
  });
  await page.route('**/api/stock/items/' + item.id + '/photos/*/main', route => {
    assert.equal(route.request().method(), 'PUT');
    item.photo = picture('after');
    return route.fulfill({ json: item });
  });
  await page.route('**/uploads/c309-fresh-*.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"/>' }));
  await page.evaluate(draft => localStorage.setItem('dc-requestcart:c280-user', JSON.stringify(draft)), draft);
  const old = await enter(page);
  await old.locator('img[src="' + img('before') + '"]').waitFor();
  await old.getByRole('button', { name: 'Закрыть', exact: true }).click();
  holdNext = true;
  await page.evaluate(async () => {
    const { api } = await import('/app/core/api.js');
    void api('/stock/lookup', { query: { catalog: '1' } });
  });
  await started;
  await page.evaluate(async id => {
    const { api } = await import('/app/core/api.js');
    await api('/stock/items/' + id + '/photos/test-photo/main', { method: 'PUT' });
  }, item.id);
  try {
    const reopened = await enter(page);
    await reopened.locator('img[src="' + img('after') + '"]').waitFor();
    assert.equal(await reopened.locator('img[src="' + img('before') + '"]').count(), 0);
  } finally { release(); }
});

for (const width of [1155, 1440]) test('C309: стрелка корзины в счёте сохраняет место при исчезновении прокрутки · ' + width, async t => {
  const foldingBrowser = await chromium.launch({ executablePath: findBrowser(),
    headless: process.env.C309_MONITOR_TEST !== '1', ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => foldingBrowser.close());
  const origin = { id: 'basket-BE7D1E', operationId: c307Op.active, name: 'Заглушки', requestCount: 7, canReturn: true };
  const rows = Array.from({ length: 7 }, (_, index) => ({
    ...purchasedRow(1190 + index, index + 1, 'ordered', 0, origin, 'fold'), invoiceNo: '', invoiceStatus: 'draft', invoiceCanAttach: true,
  }));
  const invoiceMock = { id: 'inv-fold', status: 'draft', no: '', supplierId: rows[0].supplierId, supplierName: rows[0].supplierName,
    requests: rows, basketContext: { kind: 'order', basketId: origin.id, operationId: origin.operationId } };
  const { page, returns, posts, errors } = await fixture(t, { canMoney: true, initialRequests: rows,
    testBrowser: foldingBrowser, invoiceMocks: new Map([[invoiceMock.id, invoiceMock]]) });
  await page.setViewportSize({ width, height: 720 });
  const col = page.getByRole('region', { name: 'Заказать', exact: true });
  const outer = col.locator('[data-ordered-invoice="inv-fold"]');
  const basket = outer;
  const arrow = basket.locator(':scope > .k-headbar .request-basket-fold');
  const supplier = outer.locator('details.request-basket-group');
  const scroller = col.locator('.col-body');
  await page.route('**/api/supply/baskets/' + origin.id + '/orders/' + origin.operationId, route => {
    assert.equal(route.request().method(), 'GET');
    return route.fulfill({ json: { ...origin, requests: rows } });
  });
  await arrow.waitFor();
  const heading = outer.locator(':scope > .k-headbar .t-title');
  assert.ok((await heading.boundingBox()).width >= 100, 'в заголовке виден счёт без номера');
  await scroller.evaluate(el => { el.style.maxHeight = '290px'; });
  const scrollSizes = () => scroller.evaluate(el => ({ height: el.clientHeight, content: el.scrollHeight, width: el.clientWidth }));
  const opened = await scrollSizes();
  assert.ok(opened.content > opened.height, 'развёрнутая корзина прокручивается');
  const start = await arrow.boundingBox();
  await shot(page, 'basket-fold-monitor-open-' + width);
  await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
  assert.equal(await arrow.getAttribute('aria-expanded'), 'false');
  assert.equal(await supplier.evaluate(el => el.open), true);
  await basket.getByRole('link', { name: '№1190', exact: true }).waitFor({ state: 'hidden' });
  const folded = await scrollSizes();
  assert.equal(folded.content, folded.height, 'в компактной колонке прокрутки нет');
  assert.equal(folded.width, opened.width, 'ширина колонки сохраняется');
  const collapsed = await arrow.boundingBox();
  assert.ok(Math.abs(start.x - collapsed.x) < 1);
  assert.ok(Math.abs(start.y - collapsed.y) < 1);
  await shot(page, 'basket-fold-monitor-closed-' + width);
  await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
  assert.equal(await arrow.getAttribute('aria-expanded'), 'true');
  await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
  assert.equal(await arrow.getAttribute('aria-expanded'), 'false');
  await btn(outer, 'Открыть в редакторе корзины').click();
  const drawer = page.getByRole('dialog');
  await page.waitForURL(/of=requestcart/);
  await drawer.getByRole('row').filter({ hasText: 'Позиция 1190' }).waitFor();
  assert.equal(await supplier.evaluate(el => el.open), true);
  assert.equal(await arrow.getAttribute('aria-expanded'), 'false');
  await btn(drawer, 'Отмена').click();
  await btn(drawer, 'Закрыть').click();
  assert.equal(await arrow.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(returns, []);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

for (const width of [1155, 1440]) test('C309: стрелка поставщика сохраняет место в прокрученной колонке · ' + width, async t => {
  const foldingBrowser = await chromium.launch({ executablePath: findBrowser(),
    headless: process.env.C309_MONITOR_TEST !== '1', ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => foldingBrowser.close());
  const origin = { id: 'basket-BE7D1E', operationId: c307Op.active, name: 'Заглушки', requestCount: 7, canReturn: true };
  const rows = Array.from({ length: 7 }, (_, index) => ({
    ...purchasedRow(1190 + index, index + 1, 'ordered', 0, origin, 'fold'), invoiceNo: '', invoiceStatus: 'draft', invoiceCanAttach: true,
    materialId: stock[0].materialId,
    photo: { url: '/uploads/fold.svg', thumb: '/uploads/fold.svg' },
  }));
  const invoiceMock = { id: 'inv-fold', status: 'draft', no: '', supplierId: rows[0].supplierId, supplierName: rows[0].supplierName,
    requests: rows, basketContext: { kind: 'order', basketId: origin.id, operationId: origin.operationId } };
  const { page, returns, posts, errors } = await fixture(t, { canMoney: true, initialRequests: rows, sections: ['requests', 'stock'],
    theme: width === 1155 ? 'dark' : 'light', testBrowser: foldingBrowser, invoiceMocks: new Map([[invoiceMock.id, invoiceMock]]) });
  await page.setViewportSize({ width, height: 720 });
  const col = page.getByRole('region', { name: 'Заказать', exact: true });
  const outer = col.locator('[data-ordered-invoice="inv-fold"]');
  const basket = outer;
  const group = basket.locator('details.request-basket-group');
  const arrow = group.locator('summary .form-sec-chev');
  const outerArrow = outer.locator(':scope > .k-headbar .request-basket-fold');
  const scroller = col.locator('.col-body');
  await page.route('**/api/supply/baskets/' + origin.id + '/orders/' + origin.operationId, route => {
    assert.equal(route.request().method(), 'GET');
    return route.fulfill({ json: { ...origin, requests: rows } });
  });
  await page.route('**/uploads/fold.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="green"/></svg>' }));
  await page.route('**/api/supply/baskets/' + origin.id + '/orders/' + origin.operationId, route => {
    assert.equal(route.request().method(), 'GET');
    return route.fulfill({ json: { ...origin, requests: rows } });
  });
  await arrow.waitFor();
  await group.locator('img').last().waitFor({ state: 'attached' });
  assert.equal(await group.locator('img').count(), 7);
  await group.locator('img').evaluateAll(async photos => {
    photos.forEach(photo => { photo.loading = 'eager'; });
    await Promise.all(photos.map(photo => photo.decode()));
  });
  const position = group.getByRole('link', { name: '№1190', exact: true });
  const material = group.getByRole('link', { name: 'Позиция 1190', exact: true });
  assert.equal(await material.getAttribute('href'), '#stock?open=' + stock[0].materialId);
  assert.match(await position.getAttribute('href'), /#requests\?.*open=existing-1190/);
  assert.equal(await group.getByRole('button', { name: /Подробности: Позиция 1190/ }).count(), 0);
  await scroller.evaluate(el => { el.style.maxHeight = '540px'; el.scrollTop = 42; });
  const start = await arrow.boundingBox();
  assert.equal(await scroller.evaluate(el => el.scrollTop), 42);
  await shot(page, 'supplier-fold-open-' + width);
  const x = start.x + start.width / 2, y = start.y + start.height / 2;
  for (const isOpen of [false, true, false]) {
    await page.mouse.click(x, y);
    await position.waitFor({ state: isOpen ? 'visible' : 'hidden' });
    assert.equal(await group.evaluate(el => el.open), isOpen);
    assert.equal(await outerArrow.getAttribute('aria-expanded'), 'true');
    assert.equal(await outer.locator('[data-basket-order]').count(), 0);
    assert.equal(await scroller.evaluate(el => el.scrollTop), 42);
    const current = await arrow.boundingBox();
    assert.ok(Math.abs(current.x + current.width / 2 - x) < 1 &&
      Math.abs(current.y + current.height / 2 - y) < 1);
  }
  await shot(page, 'supplier-fold-closed-' + width);
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await scroller.evaluate(el => new Promise(resolve => requestAnimationFrame(() => resolve(el.scrollTop))));
  assert.equal(await scroller.evaluate(el => el.classList.contains('request-basket-scroll-held')), false);
  await group.locator('summary').press('Enter');
  await position.waitFor();
  await btn(outer, 'Открыть в редакторе корзины').click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('heading', { name: 'Заглушки', exact: true }).waitFor();
  await drawer.getByRole('row').filter({ hasText: 'Позиция 1190' }).waitFor();
  await btn(drawer, 'Отмена').click();
  await btn(drawer, 'Закрыть').click();
  const invoiceURL = new URL(page.url());
  invoiceURL.hash = '#requests?of=invoicecard&open=inv-fold';
  await page.goto(invoiceURL.href);
  await drawer.getByRole('heading', { name: 'Запрос поставщику', exact: true }).waitFor();
  assert.equal(await drawer.getByRole('heading', { name: 'Заглушки', exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => getSelection().toString()), '');
  assert.equal(await page.locator('.drag-ghost').count(), 0);
  assert.deepEqual(returns, []);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C287: конфликт количества сохраняет ввод до перечитывания · ' + theme, async t => {
  const row = { id: '5f0000000000000000001287', num: 1287, title: 'Профиль C287', article: 'C287-A',
    qty: 7, unit: 'м', status: 'requested', notes: 'Исходная заметка' };
  const sibling = { ...row, id: '5f0000000000000000001288', num: 1288, article: 'C287-B', qty: 91 };
  const siblingBefore = structuredClone(sibling);
  const { page, requests, errors } = await fixture(t, { theme, initialRequests: [row, sibling] });
  const commands = [];
  let reads = 0;
  await page.route('**/api/supply/requests/' + row.id, async route => {
    const req = route.request();
    const current = requests.get(row.id);
    if (req.method() === 'GET') {
      reads++;
      return route.fulfill({ json: current });
    }
    const body = req.postDataJSON();
    commands.push(body);
    if (body.expectedQty !== current.qty) {
      return route.fulfill({ status: 409, json: { code: 'STALE', message: 'Количество заявки изменилось. Перечитайте карточку.' } });
    }
    const { expectedQty, ...fields } = body;
    Object.assign(current, fields);
    return route.fulfill({ json: current });
  });
  const address = origin + '/app/#requests?open=' + row.id;
  await page.goto(address);
  const panel = page.locator('.drawer');
  const edit = async () => {
    await btn(panel, 'Ещё действия').click();
    await panel.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
  };
  await edit();
  const qty = panel.locator('[name=qty]');
  const note = panel.locator('[name=notes]');
  const save = btn(panel, 'Сохранить');
  assert.equal(await qty.inputValue(), '7');
  const openedReads = reads;
  requests.get(row.id).qty = 11;
  await qty.fill('22,125');
  await note.fill('Моя несохранённая заметка');
  await save.click();
  const error = panel.getByRole('alert');
  await error.getByText(/Количество заявки изменилось/).waitFor();
  assert.equal(await qty.inputValue(), '22,125');
  assert.equal(await note.inputValue(), 'Моя несохранённая заметка');
  assert.equal(await save.isDisabled(), true);
  assert.equal(reads, openedReads);
  assert.deepEqual(commands, [{ qty: 22.125, expectedQty: 7, notes: 'Моя несохранённая заметка' }]);
  assert.equal(requests.get(row.id).notes, 'Исходная заметка');
  assert.equal(await page.getByText('Сохранено', { exact: true }).count(), 0);
  await shot(page, 'request-qty-conflict-' + theme);

  const reload = btn(error, 'Перечитать карточку');
  await reload.click();
  const prompt = page.locator('.modal');
  await btn(prompt, 'Отмена').click();
  assert.equal(await note.inputValue(), 'Моя несохранённая заметка');
  assert.equal(await save.isDisabled(), true);
  assert.equal(reads, openedReads);

  await reload.click();
  await btn(prompt, 'Выйти').click();
  await qty.waitFor({ state: 'hidden' });
  assert.equal(reads, openedReads + 1);
  assert.equal(commands.length, 1);
  await edit();
  assert.equal(await qty.inputValue(), '11');
  assert.equal(await note.inputValue(), 'Исходная заметка');
  await qty.fill('33,25');
  await save.click();
  await qty.waitFor({ state: 'hidden' });
  assert.deepEqual(commands[1], { qty: 33.25, expectedQty: 11 });
  assert.deepEqual(requests.get(sibling.id), siblingBefore);

  await page.reload();
  await edit();
  assert.equal((await qty.inputValue()).replace(',', '.'), '33.25');
  assert.deepEqual(errors, []);
});

test('C287: условие количества только у фактической правки несвязанной заявки', async t => {
  const { page } = await fixture(t);
  await page.goto(origin + '/app/#requests');
  const measured = await page.evaluate(async () => {
    const { requestBody, requestPatch } = await import('/app/sections/request-form-payload.js');
    const changed = (qty, old, extra = {}) => {
      const row = { qty: old, ...extra };
      const values = { qty, notes: 'Как было' };
      const patch = requestPatch(values, { ...row, notes: values.notes }, requestBody(values, row));
      return ['qty', 'expectedQty'].reduce((out, key) => {
        if (Object.hasOwn(patch, key)) out[key] = patch[key];
        return out;
      }, {});
    };
    return [changed(1, undefined), changed(1, null), changed(1, ''), changed(1.125, 0), changed(0, 7.75),
      changed(7.75, 7.75), changed(3, 2, { invoiceId: 'invoice' }), Object.hasOwn(requestBody({ qty: 1 }), 'expectedQty'),
      requestPatch({ qty: 7, notes: 'Новая заметка' }, { qty: 7, notes: 'Исходная' }, { qty: 7, notes: 'Новая заметка' })];
  });
  assert.deepEqual(measured, [{ qty: 1, expectedQty: null }, { qty: 1, expectedQty: null },
    { qty: 1, expectedQty: null }, { qty: 1.125, expectedQty: 0 }, { qty: 0, expectedQty: 7.75 }, {}, { qty: 3 }, false, { notes: 'Новая заметка' }]);
});
test('C335 меню: кнопка и чекбокс не перекрывают действие', async t => {
  for (const [theme, width] of [['light', 320], ['soft', 350], ['dark', 410]]) {
    const row = { ...purchasedRow(1166, 2, 'requested', 0), title: 'Силиконовая смазка для сборки и обслуживания длинных соединений' };
    const nearby = { ...purchasedRow(1167, 1, 'requested', 0), title: 'Прокладка' };
    if (theme === 'light') row.photo = { url: '/uploads/c335-menu.png', thumb: '/uploads/c335-menu.png' };
    const writes = [];
    const { page, requestPatches, orders } = await fixture(t, { theme, initialRequests: [row, nearby], canMoney: true, invoiceMerge: {
      match: path => path === '/api/supply/invoices',
      run: ({ route, req }) => {
        if (req.method() === 'POST') writes.push(req.postDataJSON());
        return route.fulfill({ json: { items: [] } });
      },
    } });
    if (row.photo) await page.route('**/c335-menu.png', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect x="34" y="12" width="52" height="66" rx="8" fill="#466959"/></svg>' }));
    await page.reload();
    const card = page.locator('.tcard').filter({ hasText: 'Силиконовая смазка' });
    await card.waitFor();
    await card.evaluate((el, width) => {
      el.closest('.board').style.gridAutoColumns = width + 48 + 'px';
      el.style.width = width + 'px';
    }, width);
    const order = card.getByRole('button', { name: 'В «Заказать»', exact: true });
    const menu = card.getByRole('button', { name: 'Действия', exact: true });
    const pick = card.getByRole('checkbox', { name: 'Выбрать заявку' });
    assert.equal(await order.count(), 0);
    await menu.waitFor();
    const hits = await card.evaluate(el => {
      const menu = el.querySelector('.k-menu-btn'), pick = el.querySelector('.t-pick');
      const title = el.querySelector('.t-title');
      const toolbar = el.querySelector('.t-card-tools');
      const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
      const hit = (r, x) => document.elementFromPoint(x, r.y + r.h / 2);
      const [m, p, a] = [menu, pick, title].map(rect);
      const overlap = (s, t) => s.x < t.x + t.w && t.x < s.x + s.w && s.y < t.y + t.h && t.y < s.y + s.h;
      return { m, p, a, overlaps: [overlap(m, p), overlap(m, a), overlap(p, a)],
        ownHeader: toolbar.parentElement === el, menuHit: menu.contains(hit(m, m.x + m.w / 2)),
        pickHit: pick.contains(hit(p, p.x + p.w / 2)) };
    });
    t.diagnostic(theme + ' ' + width + ' ' + JSON.stringify(hits));
    await shot(page, 'C335-compact-controls-' + theme);
    assert.deepEqual(hits.overlaps, [false, false, false]);
    assert.ok(hits.ownHeader && hits.menuHit && hits.pickHit);
    const group = card.locator('xpath=ancestor::article[@data-group-key][1]');
    const collect = group.locator(':scope > .db-oh').getByRole('button', { name: 'Собрать в корзину (2)', exact: true });
    await collect.waitFor();
    assert.equal(await collect.textContent(), '⊞');
    await page.mouse.click(hits.m.x + hits.m.w / 2, hits.m.y + hits.m.h / 2);
    const popup = page.getByRole('menu');
    await popup.getByRole('menuitem', { name: 'Поместить в корзину' }).waitFor();
    assert.equal(await pick.isChecked(), false);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.equal(await menu.evaluate(button => button === document.activeElement), true);
    await page.keyboard.press('Enter');
    await popup.waitFor();
    await page.keyboard.press('Escape');
    await page.mouse.click(hits.p.x + hits.p.w / 2, hits.p.y + hits.p.h / 2);
    assert.equal(await pick.isChecked(), true);
    assert.equal(await popup.count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(requestPatches.length + orders.length + writes.length, 0);
    const ordered = page.waitForResponse(response => response.url().endsWith('/api/supply/invoices') && response.request().method() === 'POST');
    await menu.focus();
    await page.keyboard.press('Enter');
    const transfer = popup.getByRole('menuitem', { name: 'В «Заказать»', exact: true });
    await transfer.waitFor();
    await transfer.press('Enter');
    await ordered;
    assert.deepEqual(writes, [{ requestIds: [row.id] }]);
    assert.equal(await popup.count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await pick.isChecked(), true);
  }
});
test('C335 меню: общая карточка сохраняет варианты управления', async t => {
  const { page } = await fixture(t);
  await page.evaluate(async () => {
    const { mountBoard } = await import('/app/ui/kit/board.js');
    const rows = [
      { id: 'plain', title: 'Без действий' }, { id: 'pick', title: 'Только выбор', pick: true },
      { id: 'menu', title: 'Только меню', menu: true }, { id: 'both', title: 'Два действия', pick: true, menu: true },
    ];
    const config = {
      columns: [{ key: 'demo', label: 'Общий компонент', compact: true, query: {},
        multi: { can: row => row.pick, actions: [{ label: 'Выбрать', run: () => false }] } }],
      card: row => ({ title: row.title }),
      cardMenu: row => row.menu ? [{ label: 'Учебная команда', run: () => false }] : null,
    };
    const board = mountBoard(config, '/fixture', {}, {
      loadRows: async () => ({ items: rows, total: rows.length }),
      onOpen: () => { document.body.dataset.cardOpened = 'true'; }, onChanged: () => {}, onTotal: () => {},
    });
    document.body.append(board.el);
    board.el.dataset.c335MenuFixture = '1';
  });
  const fixtures = page.locator('[data-c335-menu-fixture]');
  for (const [label, pick, menu] of [['Без действий', 0, 0], ['Только выбор', 1, 0], ['Только меню', 0, 1], ['Два действия', 1, 1]]) {
    const card = fixtures.getByRole('group', { name: 'Открыть: ' + label, exact: true });
    await card.waitFor();
    assert.equal(await card.getByRole('checkbox').count(), pick);
    assert.equal(await card.getByRole('button', { name: 'Действия', exact: true }).count(), menu);
    assert.equal(await card.locator(':scope > .t-card-tools').count(), Number(Boolean(pick || menu)));
  }
  const compact = fixtures.getByRole('group', { name: 'Открыть: Только меню', exact: true });
  await compact.getByRole('button', { name: 'Действия', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Учебная команда' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await compact.getByRole('button', { name: 'Действия' }).evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator('body').getAttribute('data-card-opened'), null);
});
for (const [theme, type, count] of [['light', 'single', 5], ['soft', 'standalone', 1], ['dark', 'mixed', 6]]) {
  test('C335 действия: одна шапка черновика · ' + type, async t => {
    const id = { single: '1', standalone: '2', mixed: '3' }[type].padStart(24, '0');
    const originA = { id: 'basket-A2245A', name: 'Метизы', operationId: c307Op.active, requestCount: count, canReturn: false };
    const originB = { ...originA, id: 'basket-B2245B', operationId: c307Op.split };
    const rows = Array.from({ length: count }, (_, n) => ({
      ...purchasedRow(1166 + n, n + 1, 'ordered', 0,
        type === 'standalone' ? undefined : type === 'mixed' && n >= 3 ? originB : originA),
      invoiceId: id, invoiceStatus: 'draft', invoiceCanAttach: true,
    }));
    const basketContext = type === 'single'
      ? { kind: 'order', basketId: originA.id, operationId: originA.operationId }
      : { kind: 'invoice' };
    const invoice = { id, status: 'draft', supplierId: rows[0].supplierId, requests: rows, version: 3, basketContext };
    const { page, invoiceWrites, errors } = await fixture(t, { theme, canMoney: true, invoiceMocks: new Map([[id, invoice]]), initialRequests: rows });
    const card = page.locator('[data-ordered-invoice="' + id + '"]');
    const header = card.locator(':scope > .k-headbar');
    const names = ['Открыть в редакторе корзины', 'Привязать счёт', 'Свернуть счёт'];
    await btn(header, names[0]).waitFor();
    assert.deepEqual(await header.getByRole('button').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))), names);
    for (const name of names.slice(0, 2)) {
      assert.equal(await btn(card, name).count(), 1);
      assert.equal(await btn(header, name).getAttribute('title'), name);
    }
    assert.equal(await card.getByRole('button', { name: /^(Изменить позиции счёта|Открыть в корзине)$/ }).count(), 0);
    const centers = await header.getByRole('button').evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, hit: node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
    }));
    assert.ok(centers.every((center, i) => center.hit && (!i || center.x > centers[i - 1].x && Math.abs(center.y - centers[0].y) < 1)));
    await page.mouse.click(centers[2].x, centers[2].y);
    await btn(header, 'Раскрыть счёт').waitFor();
    await shot(page, 'C335-actions-' + theme);
    await btn(header, names[0]).focus();
    await page.keyboard.press('Enter');
    const expected = type === 'single' ? 'order:basket-A2245A:' + originA.operationId + ':' + id : 'invoice-draft:' + id;
    await page.waitForURL(url => {
      const params = new URLSearchParams(url.hash.split('?')[1]);
      return params.get('of') === 'requestcart' && params.get('open') === expected && params.get('fill') === 'edit';
    });
    await page.goBack();
    await btn(header, 'Раскрыть счёт').waitFor();
    await page.mouse.click(centers[1].x, centers[1].y);
    await page.locator('[data-invoice-operation=attach]').waitFor();
    assert.deepEqual(invoiceWrites, []);
    assert.deepEqual(errors, []);
  });
}
test('C335 действия: поставщик меняется отдельно, читатель не видит команд', async t => {
  const part = { ...purchasedRow(1166, 2, 'requested', 0), title: 'Силиконовая смазка' };
  const without = { ...purchasedRow(1167, 1, 'requested', undefined), title: 'Уплотнение', supplierId: undefined, supplierName: undefined };
  const { page, requestPatches } = await fixture(t, { canMoney: true, initialRequests: [part, without],
    suppliers: [{ id: part.supplierId, name: part.supplierName }, { id: orderSuppliers[1].supplierId, name: 'Бета' }] });
  const locate = (page, line) => page.locator('.tcard').filter({ hasText: line.title });
  const current = locate(page, part);
  await btn(current, 'Сменить поставщика').click();
  const dialog = page.getByRole('dialog');
  const field = dialog.getByRole('combobox', { name: 'Поставщик' });
  await field.fill('Бета');
  await page.getByRole('option', { name: /Бета/ }).click();
  await btn(dialog, 'Назначить').click();
  await locate(page, part).getByText(/Бета/).waitFor();
  assert.deepEqual(requestPatches, [{ id: part.id, body: { supplierId: orderSuppliers[1].supplierId } }]);
  assert.equal(await btn(locate(page, without), 'В «Заказать»').count(), 0);
  await btn(locate(page, without), 'Выбрать поставщика').click();
  await dialog.getByRole('combobox', { name: 'Поставщик' }).waitFor();
  await btn(dialog, 'Отмена').click();
  const viewer = await fixture(t, { role: 'user', requestCartCreate: false, initialRequests: [part] });
  const own = locate(viewer.page, part);
  await own.waitFor();
  assert.equal(await own.locator('.t-card-tools').count(), 0);
});

for (const theme of ['light', 'dark']) test('C335: смена поставщика всего черновика из корзины без изменения строк · ' + theme, async t => {
  const id = '987'.padStart(24, '0');
  const next = { id: orderSuppliers[1].supplierId, name: 'Бета' };
  const rows = [1177, 1178].map((num, i) => ({
    ...purchasedRow(num, 500 - i, 'ordered', 0), supplierName: 'ПРОМТРЕЙД',
    photo: { url: '/uploads/c335-line-' + num + '.svg' },
    invoiceId: id, invoiceStatus: 'draft', invoiceCanAttach: true, priceHint: 125 + i,
  }));
  const invoice = { id, status: 'draft', supplierId: rows[0].supplierId, supplierName: 'ПРОМТРЕЙД',
    requests: rows, version: 3, basketContext: { kind: 'invoice' } };
  const { page, errors, requests, requestPatches } = await fixture(t, { theme, canMoney: true, suppliers: [next],
    invoiceMocks: new Map([[id, invoice]]), initialRequests: rows });
  await page.route('**/uploads/c335-line-*.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><path d="M12 57L48 21L42 11L60 29L51 25Z" fill="#627d98"/></svg>' }));
  const writes = [];
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  await page.route('**/api/supply/invoices/' + id, async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes.push(route.request().postDataJSON());
    await pending;
    const change = { supplierId: next.id, supplierName: next.name };
    Object.assign(invoice, change, { version: invoice.version + 1 });
    for (const row of rows) {
      Object.assign(row, change);
      Object.assign(requests.get(row.id), change);
    }
    return route.fulfill({ json: invoice });
  });
  const enterEditor = () => btn(page, 'Открыть в редакторе корзины').click();
  await enterEditor();
  const group = page.locator('.k-cart-supplier');
  const change = btn(group, 'Сменить');
  await change.waitFor();
  await shot(page, 'c335-supplier-start-' + theme);
  await change.click();
  const field = page.getByRole('combobox', { name: 'Поставщик' });
  await field.waitFor();
  await btn(page.locator('.modal'), 'Отмена').click();
  assert.deepEqual(writes, []);
  await change.click();
  await field.fill('Бета');
  await page.getByRole('option', { name: /Бета/ }).click();
  await shot(page, 'c335-supplier-select-' + theme);
  invoice.version++;
  await btn(page.locator('.modal'), 'Сменить').click();
  await page.getByText(/Черновик изменился или недоступен/).waitFor();
  assert.deepEqual(writes, []);
  await btn(page.getByRole('dialog'), 'Закрыть').click();
  await enterEditor();
  await change.click();
  await field.fill('Бета');
  await page.getByRole('option', { name: /Бета/ }).click();
  const patch = page.waitForRequest(r => r.method() === 'PATCH' && r.url().endsWith('/invoices/' + id));
  await btn(page.locator('.modal'), 'Сменить').click();
  await patch;
  assert.ok(await group.evaluate(node => !!node.closest('[inert]')));
  release();
  await group.getByText('Бета', { exact: true }).waitFor();
  const board = page.locator('[data-ordered-invoice="' + id + '"]');
  await board.getByText('Бета', { exact: false }).first().waitFor({ state: 'attached' });
  await shot(page, 'c335-supplier-after-' + theme);
  await btn(page.getByRole('dialog'), 'Закрыть').click();
  assert.doesNotMatch(await board.innerText(), /ПРОМТРЕЙД/);
  await enterEditor();
  await group.getByText('Бета', { exact: true }).waitFor();
  for (const row of rows) await group.locator('img[src="/uploads/c335-line-' + row.num + '.svg"]').evaluate(img => img.decode());
  assert.deepEqual(writes, [{ supplierId: next.id, draftVersion: 4 }]);
  assert.deepEqual(rows.map(row => [row.num, row.qty, row.priceHint]), [[1177, 500, 125], [1178, 499, 126]]);
  assert.deepEqual(requestPatches, []);
  assert.deepEqual(errors, []);
});

for (const [theme, grip] of [['soft', 'summary'], ['dark', 'line'], ['light', 'header']]) test('C335 заказано без счёта → смешанный черновик · ' + grip, async t => {
  const origin = { id: 'basket-DE2484', operationId: c307Op.active, name: 'Корзина', requestCount: 1, canReturn: false };
  const draft = { invoiceId: '000000000000000000000335', invoiceStatus: 'draft', invoiceCanAttach: true };
  const supplier = { ...orderSuppliers[0], supplierName: 'Все инструменты.ру' };
  const source = { ...purchasedRow(1210, 3, 'ordered', 0, origin), ...supplier, title: 'Термометр-часы', priceHint: null };
  const start = [{ ...purchasedRow(1209, 1, 'ordered', 0), ...supplier, ...draft, title: 'Весы', priceHint: 5817, freeDraftOrigin: true },
    { ...purchasedRow(1169, 2, 'ordered', 0, { ...origin, id: 'basket-DE0DB4', operationId: c307Op.split }), ...supplier, ...draft }];
  const other = { ...start[0], id: 'other', num: 1222, invoiceId: 'other-invoice', ...orderSuppliers[1] };
  const invoice = { id: draft.invoiceId, status: 'draft', version: 3, ...supplier, requests: [...start] };
  const writes = [];
  const { page, requests, errors, returns } = await fixture(t, { theme, canMoney: true, invoiceMocks: new Map([[invoice.id, invoice]]),
    initialRequests: [source, ...start, other], invoiceMerge: {
      match: path => path.endsWith('/attach-free-draft'),
      run: ({ route, req, path, requests }) => {
        writes.push({ path, ...req.postDataJSON() });
        const moved = { ...source, ...draft };
        requests.set(source.id, moved);
        invoice.requests.push(moved);
        return route.fulfill({ json: { targetInvoiceId: invoice.id, requestIds: [source.id], version: ++invoice.version } });
      } } });
  await page.setViewportSize({ width: 1700, height: 1260 });
  const from = page.locator('[data-basket-order="' + origin.operationId + '"]');
  const to = page.locator('[data-ordered-invoice="' + invoice.id + '"]');
  const summary = from.locator('.request-basket-group summary');
  const line = from.getByRole('link', {name:'№1210', exact:true});
  await summary.waitFor();
  if ((await line.isVisible()) !== (grip === 'line')) await summary.click();
  const grab = grip === 'line' ? line : grip === 'header' ? from.locator(':scope > .k-headbar') : summary;
  assert.ok(await grab.evaluate(e => !!e.closest('[data-basket-drag]')), 'Нет обработчика переноса');
  await dragBetween(page, grab, to.locator('.request-basket-group summary'), { during: async () => {
    assert.equal(await page.locator('[data-drag-frame-source]').count(), 1);
    assert.equal(await page.evaluate(() => getSelection().toString()), '');
    if (process.env.C335_HANDOFF) await page.screenshot({path:process.env.C335_HANDOFF + '/' + grip + '.png'});
  } });
  await to.getByRole('link', {name:'№1210',exact:true}).waitFor({ timeout: 5000 });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], { path: '/api/supply/invoices/' + invoice.id + '/attach-free-draft', version: 3,
    requestIds: [source.id], targetRequestIds: writes[0].targetRequestIds, sourceBasketId: origin.id, sourceOperationId: origin.operationId, operationId: writes[0].operationId });
  assert.deepEqual([...writes[0].targetRequestIds].sort(), start.map(r => r.id).sort());
  assert.equal(returns.length, 0);
  assert.equal(requests.get(other.id).invoiceId, other.invoiceId);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.reload();
  await to.getByRole('link', {name:'№1210',exact:true}).waitFor({ timeout: 5000 });
  assert.equal(await to.locator('.request-basket-group').count(), 1);
  assert.equal(await to.getByRole('link', {name:/^№[0-9]+$/}).count(), 3);
  assert.equal(await from.count(), 0);
  if (process.env.C335_HANDOFF) await page.screenshot({path:process.env.C335_HANDOFF + '/result-' + grip + '.png'});
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C335: один выставленный счёт в работе без истории перемещений · ' + theme, async t => {
  const invoiceId = '000000000000000000001355', invoiceNo = '2612-180013-13552';
  const origins = [
    { id: 'basket-DE2484', operationId: c307Op.active, requestCount: 1, canReturn: false },
    undefined,
    { id: 'basket-DE0DB4', operationId: c307Op.split, requestCount: 5, canReturn: false,
      name: 'Метизы', productSku: '6108', productName: 'Геометрия' },
  ];
  const rows = Array.from({ length: 7 }, (_, i) => ({
    ...purchasedRow(1204 + i, 1, 'ordered', 0, origins[Math.min(i, 2)]),
    supplierName: 'Все инструменты.ру', orderInWork: true, invoiceStatus: 'issued', invoiceId, invoiceNo,
    invoiceDate: '2026-12-16', invoiceCanReceive: true, priceHint: i ? 2000 : 5193,
  }));
  const { page, posts, returns, errors } = await fixture(t, { canMoney: true, initialRequests: rows, theme });
  const shell = page.locator('[data-ordered-invoice="' + invoiceId + '"]');
  await shell.getByRole('link', { name: 'Счёт № ' + invoiceNo }).waitFor();
  assert.equal(await shell.locator('details.request-basket-group').count(), 1);
  assert.equal(await shell.locator('.request-basket-position-head').count(), 7);
  assert.equal(await shell.getByText('Все инструменты.ру', { exact: true }).count(), 1);
  assert.doesNotMatch(await shell.innerText(), /DE2484|DE0DB4|исходн|Метизы|Вернуть всю|открыть счёт/iu);
  assert.match(await shell.innerText(), /17\s*193,00/u);
  for (const action of ['Принять', 'Добавить оплату']) assert.equal(await btn(shell.locator(':scope > .k-headbar'), action).count(), 1);
  await shot(page, 'C335-issued-' + theme);
  await btn(shell, 'Свернуть счёт').click();
  await page.reload();
  await btn(shell, 'Раскрыть счёт').click();
  assert.equal(await shell.locator('.request-basket-position-head').count(), 7);
  assert.deepEqual([errors, posts, returns], [[], [], []]);
});
