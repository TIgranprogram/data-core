import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://127.0.0.1:4286';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const supplier = { supplierId: '5f0000000000000000000001', supplierName: 'Учебный поставщик' };
const photo = { url: '/uploads/fixture.svg' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100 });

async function fixture(t, theme, stockAccess = true, frames = false) {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true,
    ...(frames ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const errors = [], moves = [], reads = [];
  page.on('pageerror', error => errors.push(error.message));
  const user = { id: 'mouse-fixture', role: 'manager', sections: stockAccess ? ['requests', 'stock'] : ['requests'], canMoney: true, requestCartCreate: true };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  const linked = { ...supplier, photo, id: 'linked-111', num: 111, title: 'Учебная заявка', materialId: '000000000000000000000003', status: 'requested', qty: 3, unit: 'шт' };
  const ordered = { ...supplier, photo, id: 'ordered-112', num: 112, title: 'Учебная заказанная', status: 'ordered', qty: 4, unit: 'шт',
    basketOrder: { id: 'ordered-123456', operationId: 'aaaaaaaa-bbbb-4444-8888-cccccccccccc', requestCount: 1 } };
  const source = { id: 'basket-123456', name: 'Корзина', revision: 1,
    rows: [{ ...supplier, photo, materialId: '000000000000000000000001', name: 'Учебный каталог', article: '00073', qty: 2, unit: 'шт' }],
    linkedRequests: [linked] };
  const target = { id: 'basket-654321', name: 'Метизы', revision: 1,
    rows: [{ ...supplier, supplierId: '5f0000000000000000000002', supplierName: 'ООО СТИЛМАН', photo, materialId: '000000000000000000000002', name: 'Соседняя позиция', article: '00094', qty: 5, unit: 'шт' }],
    linkedRequests: [] };
  const free = { ...supplier, ...linked, id: 'free-114', num: 114,
    title: 'Длинная учебная заявка на комплект крепежа для разборной испытательной конструкции' };
  const draft = { ...supplier, invoiceId: 'draft-1', invoiceStatus: 'draft', invoiceCanAttach: true };
  const draftRows = [
    { ...linked, ...draft, status: 'ordered', id: 'draft-linked', num: 115, basketOrder: {
      id: 'basket-A2245A', operationId: 'aaaaaaaa-bbbb-4444-8888-cccccccccccc', requestCount: 1,
    } },
    { ...linked, ...draft, status: 'ordered', id: 'draft-free', num: 116 },
    { ...linked, ...draft, status: 'ordered', id: 'draft-other', num: 117, invoiceId: 'draft-2', supplierId: '5f0000000000000000000002' },
  ];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path.startsWith('/api/') || path.startsWith('/uploads/')) reads.push(path);
    if (path === photo.url) return route.fulfill({ contentType: mime['.svg'], body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="13" fill="#6d38ae"/></svg>' });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/baskets') return route.fulfill({ json: items([source, target]) });
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      const visible = frames ? [free, ...draftRows] : [ordered];
      const rows = url.searchParams.get('excludeBaskets') === '1' ? visible : [linked, ...visible];
      return route.fulfill({ json: items(rows.filter(row => !status || status.split(',').includes(row.status))) });
    }
    if (path === '/api/supply/baskets/request-move') {
      const body = route.request().postDataJSON();
      moves.push(body);
      const from = body.source.id === source.id ? source : target;
      const to = from === source ? target : source;
      const indexes = body.rowIndexes || [], ids = body.requestIds || [];
      to.rows.push(...from.rows.filter((_, n) => indexes.includes(n)));
      to.linkedRequests.push(...from.linkedRequests.filter(row => ids.includes(row.id)));
      from.rows = from.rows.filter((_, n) => !indexes.includes(n));
      from.linkedRequests = from.linkedRequests.filter(row => !ids.includes(row.id));
      from.revision++;
      to.revision++;
      return route.fulfill({ json: { rowIndexes: indexes, requestIds: ids } });
    }
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests');
  const box = basket => page.locator('[data-supply-basket="' + basket.id + '"]');
  return { page, from: box(source), to: box(target), ordered, moves, errors, reads };
}

const css = locator => locator.evaluate(el => {
  const style = getComputedStyle(el);
  return [style.borderColor, style.boxShadow, style.filter, style.transform];
});
const header = card => card.locator(':scope > .k-headbar');
const row = (basket, title) => basket.locator('.request-basket-group .tcard').filter({ hasText: title });
async function point(locator, left = 0.75) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  return { x: box.x + box.width * left, y: box.y + box.height * 0.5 };
}
const colScroll = basket => basket.evaluate(el => el.closest('.col-body').scrollTop);
const sourceAttr = 'data-drag-frame-source', targetAttr = 'data-drag-frame-target';
const preview = page => page.locator('.drag-ghost[data-drag-frame-preview]');
const marked = (locator, attribute) => locator.getAttribute(attribute).then(value => value !== null);
async function expectFrame(page, source, receiver, cursor, caption) {
  const ghost = preview(page);
  await ghost.waitFor();
  assert.equal(await ghost.locator('*').count(), 0);
  assert.match(await ghost.textContent(), caption);
  assert.equal(await page.locator('[' + sourceAttr + ']').count(), 1);
  assert.equal(await marked(source, sourceAttr), true);
  assert.equal(await page.locator('[' + targetAttr + ']').count(), receiver ? 1 : 0);
  if (receiver) {
    assert.equal(await marked(receiver, targetAttr), true);
    assert.equal(await receiver.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), cursor), true);
  }
  const sourceOutline = await source.evaluate(el => [getComputedStyle(el).outlineWidth, getComputedStyle(el).outlineColor, getComputedStyle(el).boxShadow]);
  const fit = await ghost.evaluate((el, cursor) => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return { clear: !((rect.left <= cursor.x && cursor.x <= rect.right) && (rect.top <= cursor.y && cursor.y <= rect.bottom)),
      noHit: style.pointerEvents === 'none',
      inset: rect.left >= 0 && rect.right <= document.documentElement.clientWidth &&
        rect.top >= 0 && rect.bottom <= document.documentElement.clientHeight,
      width: rect.width, height: rect.height, border: style.borderTopWidth, sides: [style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      color: style.borderTopColor, transform: new DOMMatrixReadOnly(style.transform).b, clipped: el.scrollWidth > el.clientWidth };
  }, cursor);
  assert.ok(fit.clear && fit.noHit && fit.inset);
  assert.ok(fit.width < 310 && fit.height < 50);
  assert.equal(fit.transform, 0);
  assert.equal(fit.border, '2px');
  assert.deepEqual(fit.sides, ['2px', '2px', '2px']);
  assert.deepEqual(sourceOutline.slice(0, 2), ['2px', fit.color]);
  assert.notEqual(sourceOutline[2], 'none');
  if (receiver) {
    const [color, shadow] = await receiver.evaluate(el => [getComputedStyle(el).outlineColor, getComputedStyle(el).boxShadow]);
    assert.notEqual(color, fit.color);
    assert.match(shadow, /inset/u);
  }
  return fit;
}

async function startDrag(page, from, to) {
  const target = await point(to);
  const start = await point(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 2, start.y);
  assert.equal(await preview(page).count(), 0);
  await page.mouse.move(target.x, target.y, { steps: 10 });
  return target;
}

async function noFrames(page) {
  await page.locator('.drag-ghost').waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-drag-frame-source], [data-drag-frame-target], body.dragging').count(), 0);
}

async function drag(page, from, to, source, receiver, caption, shot) {
  if (shot) await clearEvidenceToast(page);
  const before = await source.boundingBox();
  const cursor = await startDrag(page, from, to);
  await expectFrame(page, source, receiver, cursor, caption);
  const after = await source.boundingBox();
  assert.ok(Math.abs(before.width - after.width) < 1 && Math.abs(before.height - after.height) < 1);
  if (shot) await evidence(page, shot);
  await page.mouse.up();
  await noFrames(page);
}

async function evidence(page, name) {
  const dir = process.env.C335_MOUSE_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png') });
}

async function clearEvidenceToast(page) {
  if (process.env.C335_MOUSE_EVIDENCE) await page.locator('.toasts .toast').first().waitFor({ state: 'hidden' });
}

for (const theme of ['light', 'soft', 'dark']) test('C335: отдельные жесты строки, группы и корзины · ' + theme, async t => {
  const { page, from, to, moves, errors, reads } = await fixture(t, theme);
  const catalog = row(from, 'Учебный каталог'), linked = row(from, 'Учебная заявка');
  const line = card => card.locator('.request-basket-position-head').first();
  await catalog.waitFor();
  assert.equal(await header(from).locator('.t-title').innerText(), supplier.supplierName);
  assert.equal(await header(to).locator('.t-title').innerText(), 'Метизы · ООО СТИЛМАН');
  await page.mouse.move(2, 2);
  const outerIdle = await css(from), rowIdle = await css(catalog);
  const at = await point(line(catalog));
  await page.mouse.move(at.x, at.y);
  assert.deepEqual(await css(from), outerIdle);
  assert.notDeepEqual(await css(catalog), rowIdle);
  await page.mouse.down();
  assert.deepEqual(await css(from), outerIdle);
  assert.notEqual((await css(catalog))[2], rowIdle[2]);
  const scroll = await colScroll(from);
  const img = line(catalog).locator('img');
  await img.evaluate(image => image.decode());
  const requestCount = reads.length;
  await page.mouse.up();
  assert.equal(await catalog.locator('img').count(), 1);
  assert.equal(await catalog.locator('[aria-controls], [role="region"]').count(), 0);
  assert.equal(await linked.locator('[aria-controls], [role="region"]').count(), 0);
  assert.equal(await from.locator('.request-basket-fold').getAttribute('aria-expanded'), 'true');
  assert.equal(await colScroll(from), scroll);
  assert.deepEqual(reads.slice(requestCount).filter(path => !path.endsWith('.svg') || path.includes('history')), []);
  const catalogLink = line(catalog).getByRole('link', { name: 'Учебный каталог' });
  assert.match(await catalogLink.getAttribute('href'), /^#stock\?open=/);

  const linkedLink = line(linked).getByRole('link', { name: /№111/ });
  await linkedLink.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/open=linked-111/);
  await page.goBack();
  await linked.waitFor();

  await drag(page, catalogLink, line(row(to, 'Соседняя позиция')), catalog, to, /1 поз. · Учебный каталог/u, 'C335-drag-frame-row-' + theme);
  await row(to, 'Учебный каталог').waitFor();
  assert.deepEqual(moves[0].rowIndexes, [0]);
  assert.match(await header(to).locator('.t-title').innerText(), /^Метизы · ООО СТИЛМАН, Учебный поставщик$/);
  assert.deepEqual(moves[0].requestIds, []);
  assert.equal(await row(to, 'Соседняя позиция').locator('[aria-controls]').count(), 0);
  assert.match(page.url(), /#requests/);
  await line(row(to, 'Учебный каталог')).locator('img').evaluate(image => image.decode());
  const linkedName = line(linked).getByRole('link', { name: 'Учебная заявка' });
  await drag(page, linkedName, header(to), linked, to, /1 поз. · Заявка №111/u);
  const movedLinked = row(to, 'Учебная заявка');
  await movedLinked.waitFor();
  assert.deepEqual(moves[1].requestIds, ['linked-111']);
  await drag(page, line(movedLinked).getByRole('link', { name: 'Учебная заявка' }), header(from), movedLinked, from, /1 поз. · Заявка №111/u);
  await linked.waitFor();
  assert.deepEqual(moves[2].requestIds, ['linked-111']);
  const group = from.locator('.request-basket-group > summary');
  await group.click();
  assert.equal(await group.evaluate(el => el.parentElement.open), false);
  await drag(page, group, header(to), group, to, /1 поз. · Учебный поставщик/u, 'C335-drag-frame-supplier-' + theme);
  assert.deepEqual(moves[3].requestIds, ['linked-111']);
  assert.equal(moves[3].rowIndexes, undefined);
  assert.equal(moves.length, 4);
  await header(from).getByText('Корзина', { exact: true }).waitFor();
  assert.equal(await header(to).locator('.t-title').innerText(), 'Метизы · ООО СТИЛМАН, Учебный поставщик');
  await row(to, 'Учебная заявка').waitFor();
  const orderedCard = page.locator('[data-basket-order]').filter({ hasText: 'Учебная заказанная' });
  const orderedLine = line(row(orderedCard, 'Учебная заказанная'));
  await orderedLine.waitFor();
  const orderedPoint = await point(orderedLine);
  await page.mouse.click(orderedPoint.x, orderedPoint.y);
  assert.equal(await orderedLine.locator('img').count(), 1);
  assert.equal(await row(orderedCard, 'Учебная заказанная').locator('[aria-controls], [role="region"]').count(), 0);
  assert.equal(await orderedCard.locator('.request-basket-fold').getAttribute('aria-expanded'), 'true');
  await clearEvidenceToast(page);
  await page.mouse.move(2, 2);
  await evidence(page, 'compact-' + theme);
  const ready = page.locator('.col[data-key="ordered"]');
  const cursor = await startDrag(page, header(to).locator('.t-title'), ready.locator(':scope > .col-head'));
  await expectFrame(page, to, ready, cursor, /3 поз. · Корзина №654321/u);
  await evidence(page, 'C335-drag-frame-cart-' + theme);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await noFrames(page);
  assert.equal(moves.length, 4);
  await header(to).click({ position: { x: 10, y: 10 } });
  assert.equal(await to.locator('.request-basket-fold').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(errors, []);
});

test('C335: название остаётся текстом без доступа к складу, номер заявки открывается с клавиатуры', async t => {
  const { page, from, moves } = await fixture(t, 'light', false);
  const catalog = row(from, 'Учебный каталог'), linked = row(from, 'Учебная заявка');
  assert.equal(await catalog.getByText('Учебный каталог', { exact: true }).evaluate(el => el.tagName), 'STRONG');
  assert.equal(await linked.getByText('Учебная заявка', { exact: true }).evaluate(el => el.tagName), 'STRONG');
  await linked.getByRole('link', { name: '№111', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/open=linked-111/);
  assert.deepEqual(moves, []);
});

for (const theme of ['light', 'soft', 'dark']) test('C335: рамки заявки, счёта и строки сборного черновика · ' + theme, async t => {
  const { page, moves, errors } = await fixture(t, theme, true, true);
  if (theme === 'soft') await page.setViewportSize({ width: 1024, height: 900 });
  await page.evaluate(() => { document.documentElement.style.overflowY = 'scroll'; });
  const formation = page.locator('.col[data-key="requested"]');
  const paid = page.locator('.col[data-key="paid"]');
  const colHead = col => col.locator(':scope > .col-head');
  const free = formation.locator('.tcard').filter({ hasText: 'Длинная учебная заявка' });
  const invoice = page.locator('[data-ordered-invoice="draft-1"]');
  const bad = page.locator('[data-ordered-invoice="draft-2"]');
  const handle = row(invoice, '№115');
  assert.doesNotMatch(await invoice.innerText(), /A2245A|Отдельные заявки/u);

  const validPoint = await startDrag(page, free, header(invoice).locator('.t-title'));
  const fit = await expectFrame(page, free, invoice, validPoint, /1 поз. · Заявка №114/u);
  assert.equal(fit.clipped, true);
  await evidence(page, 'C335-drag-frame-request-' + theme);
  const invalid = await point(header(bad).locator('.t-title'));
  await page.mouse.move(invalid.x, invalid.y, { steps: 8 });
  await expectFrame(page, free, null, invalid, /Заявка №114/u);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await noFrames(page);

  const backPoint = await startDrag(page, handle, colHead(formation));
  await expectFrame(page, handle, formation, backPoint, /1 поз. · Заявка №115/u);
  await evidence(page, 'C335-drag-frame-source-' + theme);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await noFrames(page);

  const toPay = await startDrag(page, header(invoice).locator('.t-title'), colHead(paid));
  await expectFrame(page, invoice, paid, toPay, /2 поз. · Счёт без номера/u);
  await evidence(page, 'C335-drag-frame-invoice-' + theme);
  const viewport = await page.evaluate(() => ({ x: document.documentElement.clientWidth - 3,
    y: document.documentElement.clientHeight - 3, scrollbar: innerWidth - document.documentElement.clientWidth }));
  assert.ok(viewport.scrollbar > 0);
  await page.mouse.move(viewport.x, viewport.y, { steps: 4 });
  await expectFrame(page, invoice, null, viewport, /2 поз. · Счёт без номера/u);
  await evidence(page, 'C335-drag-frame-edge-' + theme);
  await page.mouse.move(-5, toPay.y);
  await noFrames(page);
  await page.mouse.up();
  assert.deepEqual(moves, []);
  assert.deepEqual(errors, []);
});

test('C335: доска без опции рамки сохраняет штатные копию и цель', async t => {
  const { page } = await fixture(t, 'light');
  await page.evaluate(async () => {
    const { draggable } = await import('/app/ui/kit/drag.js');
    const node = (id, x) => {
      const el = document.createElement('article');
      el.className = 'tcard';
      el.id = id;
      el.innerHTML = '<strong>Учебная карточка</strong>';
      Object.assign(el.style, { position: 'fixed', inset: '200px auto auto ' + x + 'px', zIndex: 50, width: '160px', height: '90px' });
      document.body.append(el);
      return el;
    };
    const from = node('plain-drag-source', 200);
    const to = node('plain-drag-target', 410);
    draggable(from, { targetSel: '#plain-drag-target', onDrop: () => { to.dataset.received = '1'; } });
  });
  const from = page.locator('#plain-drag-source:not(.drag-ghost)'), to = page.locator('#plain-drag-target');
  await from.evaluate(el => {
    const img = document.createElement('img');
    img.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>';
    el.append(img, document.createElement('input'));
  });
  const input = from.locator('input');
  await input.fill('Описание');
  await input.selectText();
  assert.equal(await input.evaluate(el => el.selectionEnd - el.selectionStart), 8);
  await startDrag(page, from.locator('strong'), to);
  assert.equal(await page.evaluate(() => getSelection().toString()), '');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await noFrames(page);
  assert.equal(await to.getAttribute('data-received'), null);
  await startDrag(page, from.locator('img'), to);
  assert.equal(await page.locator('.drag-ghost.tcard strong').textContent(), 'Учебная карточка');
  assert.equal(await from.evaluate(el => el.classList.contains('placeholder')), true);
  assert.equal(await to.evaluate(el => el.classList.contains('drop')), true);
  assert.equal(await preview(page).count(), 0);
  await page.mouse.up();
  await noFrames(page);
  assert.equal(await to.getAttribute('data-received'), '1');
  assert.equal(await to.evaluate(el => el.classList.contains('drop')), false);
});
