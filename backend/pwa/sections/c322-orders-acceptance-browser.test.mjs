import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://127.0.0.1:4322';
const app = origin + '/db/app/';
const assets = new URL('../', import.meta.url);
const artifacts = resolve('tools/logs/c322-acceptance-a/qa', process.env.C322_ACCEPTANCE_STAGE || 'final');
const baseline = process.env.C322_ACCEPTANCE_STAGE === 'before' ? resolve('tools/logs/c322-acceptance-a/qa/baseline') : null;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const profiles = [
  { width: 1366, height: 768, zoom: 1.25, theme: 'dark', role: 'manager' },
  { width: 2560, height: 1350, zoom: 1, theme: 'light', role: 'admin' },
];
const names = ['Навес новый', 'Навес просрочен', 'Урна к отгрузке', 'Навес отгружен', 'Скамья закрыта'];
const orders = ['new', 'production', 'ready', 'shipped', 'closed'].map((stage, i) => ({
  key: 'УЧ-' + (i + 1), productionNo: 'УЧ-' + (i + 1), orderNos: ['КД-' + (i + 1)], stage,
  customers: [i === 1 ? 'Учебный заказчик с длинным официальным наименованием для проверки компоновки карточки' : 'Учебный заказчик'],
  title: names[i], lineCount: 2, amount: 14000, deadline: i === 1 ? '2021-08-03' : '2090-10-11',
}));
const suggestions = [{ productId: 'item-1', name: 'Эталонное изделие', percent: 99 }];
const queue = [
  { lineId: 'Л-1', orderId: 'Д-2', orderNo: 'КД-2', productionNo: 'УЧ-2', stage: 'production', title: 'Л-1 Навес длинное название учебной позиции с несколькими параметрами и уточнениями', suggestions, confident: true },
  { lineId: 'Л-2', orderId: 'Д-2', orderNo: 'КД-2', productionNo: 'УЧ-2', stage: 'production', title: 'Л-2 Скамья' },
  { lineId: 'Л-3', orderId: 'Д-3', orderNo: 'КД-3', productionNo: 'УЧ-3', stage: 'ready', title: 'Л-3 Навес', suggestions, confident: true },
  { lineId: 'Л-4', orderId: 'Д-6', orderNo: 'СВ-3', productionNo: null, stage: 'new', title: 'Л-4 Урна' },
].map(item => ({ ...item, qty: 2, unit: 'шт', customer: 'Учебный заказчик' }));
const unassigned = [
  { id: 'Д-7', orderNo: 'СВ-1', customer: 'Альфа', canAssign: true },
  { id: 'Д-8', orderNo: 'СВ-2', customer: 'Альфа', canAssign: true },
  { id: 'Д-6', orderNo: 'СВ-3', customer: 'Бета', canAssign: false },
].map(item => ({ ...item, lineCount: 1 }));

const lengthFor = (items, match) => items.filter(match).length;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const textHas = (value, q) => String(value).toLocaleLowerCase('ru').includes(String(q || '').toLocaleLowerCase('ru'));
const searchMatches = (item, q, keys) => keys.some(key => textHas(item[key], q));
const values = (items, key) => [...new Set(items.map(item => key(item)).filter(Boolean))].map(value => ({ value, n: lengthFor(items, item => key(item) === value) }));
const orderNo = item => item.productionNo || '-';
const isActive = item => ['new', 'production', 'ready', 'partly'].includes(item.stage);
const isFresh = item => item.stage === 'new' && !item.started;
const applicable = (item, filter) => filter === 'active' ? isActive(item) : filter === 'new' ? isFresh(item)
  : !filter || filter === 'all' || item.stage === filter;
const keys = items => items.map(item => item.key);
const allKeys = ['УЧ-1', 'УЧ-2', 'УЧ-3', 'УЧ-4', 'УЧ-5'];
const activeKeys = ['УЧ-1', 'УЧ-2', 'УЧ-3'];
const boardKeys = ['УЧ-1', 'УЧ-2', 'УЧ-3', 'УЧ-4'];

function detail(item, stage, multi = false) {
  const i = orders.indexOf(item);
  const contracts = Array.from({ length: multi ? 4 : 1 }, (_, idx) => ({
    id: 'Д-' + (i + 1) + (idx ? '-' + idx : ''), orderNo: multi ? 'ГЕО-' + (idx + 1) : item.orderNos[0],
    customer: item.customers[0], stage, productionNo: item.productionNo, shipDate: item.deadline,
    lines: [
      { id: 'position-A-' + idx, title: 'Позиция А для производства · ' + (idx + 1)
        + ' · длинное текстовое примечание об исполнении из алюминиевого профиля', qty: 2, shipped: 1, unit: 'шт', matched: true, lineNo: 1 },
      { id: 'position-B-' + idx, title: 'Позиция Б соседняя', qty: 3, unit: 'шт', matched: true, lineNo: 2 },
    ],
  }));
  return { ...item, stage, lines: contracts.flatMap(item => item.lines), orders: contracts };
}

async function fixture(t, browser, profile, hash) {
  const { width, height, zoom, theme, role, overflow, manyContracts } = profile;
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  const user = { id: 'учебный', role, canMoney: role !== 'user', canEditOrders: role !== 'user',
    sections: ['salesorders', 'matching', 'design', 'work', 'stock', 'shipments', 'docs'], displayName: 'Учебная сессия' };
  const reads = [], writes = [], errors = [], hidden = new Set();
  const localOrders = overflow ? orders.concat(Array.from({ length: 32 }, (_, i) => ({
    ...orders[0], key: 'УЧ-' + (10 + i), productionNo: 'УЧ-' + (10 + i), started: true,
  }))) : orders;
  let delayedSearch = false, writeShouldFail = true, heldOrders;
  const recordWrite = (api, req) => {
    const body = req.postDataJSON();
    writes.push({ api, method: req.method(), body });
    return body;
  };
  t.after(async () => {
    try {
      if (process.env.C322_ACCEPTANCE_STAGE) {
        await mkdir(artifacts, { recursive: true });
        const key = t.name.replace(/[^\p{L}\p{N}-]+/gu, '-');
        const state = await page.evaluate(() => ({
          hash: location.hash,
          headings: [...document.querySelectorAll('h1,h2,h3')].map(e => e.textContent.trim()).slice(0, 20),
          buttons: [...document.querySelectorAll('button')].filter(e => e.getClientRects().length).map(e => e.textContent.trim()).slice(0, 62),
          inputs: [...document.querySelectorAll('input')].filter(e => e.getClientRects().length).map(e => [e.type, e.placeholder, e.getAttribute('aria-label')]),
          visibleRows: [...document.querySelectorAll('tbody tr')].filter(e => e.getClientRects().length).map(e => e.textContent.trim()).slice(0, 16),
        }));
        await writeFile(artifacts + '/' + key + '-end.json', JSON.stringify({ state, writes, reads, errors }, null, 2));
      }
    } finally { await page.close(); }
  });
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(({ user, theme, zoom }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    if (zoom !== 1) document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.zoom = zoom; });
  }, { user, theme, zoom });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/db/app/')) {
      const file = path.slice('/db/app/'.length) || 'index.html';
      if (file.split('/').includes('..')) return route.fulfill({ status: 400 });
      try {
        const body = await readFile(baseline ? resolve(baseline, file) : new URL(file, assets));
        return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body });
      }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    const api = path.replace(/^\/db\/api/, '');
    const p = Object.fromEntries(url.searchParams);
    if (api === '/auth/me') return route.fulfill({ json: user });
    if (api === '/matching/unmatched/count') {
      const total = queue.filter(x => !hidden.has(x.lineId));
      return route.fulfill({ json: { total: total.length, inProduction: lengthFor(total, item => item.productionNo) } });
    }
    if (api === '/matching/unmatched') {
      const found = queue.filter(item => !hidden.has(item.lineId) && (!p.inProduction || item.productionNo)
        && searchMatches(item, p.q, ['title', 'customer', 'orderNo', 'productionNo']));
      const items = found.filter(item => (!p.productionNo || orderNo(item) === p.productionNo)
        && (!p.orderNo || item.orderNo === p.orderNo) && (!p.stage || item.stage === p.stage));
      reads.push({ api, p, ids: items.map(item => item.lineId) });
      return route.fulfill({ json: { items, total: items.length, facets: {
        orders: values(found, orderNo), contracts: values(found, item => item.orderNo), stages: values(found, item => item.stage),
      } } });
    }
    if (api === '/matching/suggest') {
      const items = queue.filter(item => item.orderId === p.orderId && !hidden.has(item.lineId));
      return route.fulfill({ json: { items, orderNo: items[0]?.orderNo } });
    }
    if (['/matching/confirm', '/matching/none', '/matching/bulk'].includes(api) && req.method() === 'POST') {
      const body = recordWrite(api, req);
      await sleep(350);
      if (writeShouldFail) return route.fulfill({ status: 500, json: { message: 'Учебный отказ сохранения' } });
      for (const line of body.items || [body]) hidden.add(line.lineId);
      return route.fulfill({ json: {} });
    }
    if (api === '/production-orders/unassigned') {
      const result = unassigned.filter(item => searchMatches(item, p.q, ['customer', 'orderNo']));
      reads.push({ api, p, ids: result.map(item => item.id) });
      if (delayedSearch && p.q === 'СВ-1') await sleep(850);
      return route.fulfill({ json: { items: result.slice(0, Number(p.limit) || 50), total: result.length } });
    }
    if (api === '/production-orders') {
      const searched = localOrders.filter(item => searchMatches(item, p.q ?? p.search, ['title', 'customers', 'orderNos', 'productionNo'])
        && (!p.productId || item.key === 'УЧ-2'));
      const shown = searched.filter(item => applicable(item, p.filter) && (!p.overdue || item.key === 'УЧ-2') && (!p.stage || item.stage === p.stage));
      const limit = Number(p.limit) || 50, offset = (Math.max(1, Number(p.page) || 1) - 1) * limit;
      const items = shown.slice(offset, offset + limit);
      reads.push({ api, p, ids: keys(items), total: shown.length });
      if (heldOrders?.matches(p)) await heldOrders.until;
      return route.fulfill({ json: { items, total: shown.length, counts: { fresh: lengthFor(searched, isFresh),
        active: lengthFor(searched, isActive), shipped: lengthFor(searched, item => item.stage === 'shipped'),
        closed: lengthFor(searched, item => item.stage === 'closed'), all: searched.length } } });
    }
    if (api === '/production-orders/next' || api === '/production-orders/next-no') return route.fulfill({ json: { productionNo: 'УЧ-9' } });
    if (/^\/production-orders\/[^/]+$/.test(api)) {
      const item = orders.find(item => item.key === decodeURIComponent(api.split('/').at(-1)));
      if (item) return route.fulfill({ json: detail(item, item.stage, manyContracts) });
    }
    if (/^\/salesorders\/Д-[1-5]$/u.test(decodeURIComponent(api)) && req.method() === 'GET') {
      const item = orders[Number(api.at(-1)) - 1];
      return route.fulfill({ json: detail(item, item.stage).orders[0] });
    }
    if (req.method() !== 'GET') recordWrite(api, req);
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(app + hash);
  return { page, reads, writes, errors, allowWrite: () => { writeShouldFail = false; }, delaySearch: () => { delayedSearch = true; }, hidden,
    postponeOrders(matches) {
      let release;
      const until = new Promise(resolve => { release = resolve; });
      heldOrders = { matches, until };
      return () => { heldOrders = null; release(); };
    } };
}

const geometry = el => {
  const box = el.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  const clipped = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const css = getComputedStyle(p), r = p.getBoundingClientRect();
    if ((css.overflowY !== 'visible' && (box.top < r.top - 1 || box.bottom > r.bottom + 1)) ||
        (css.overflowX !== 'visible' && (box.left < r.left - 1 || box.right > r.right + 1))) clipped.push(p.className);
  }
  return { hit: el.contains(hit), clipped, viewport: { width: innerWidth, height: innerHeight },
    box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width } };
};
async function assertIds(page, scope, pattern, expected) {
  await page.waitForFunction(({ scope, source, expected }) => {
    const reg = new RegExp(source, 'gu');
    const seen = new Set([...document.querySelectorAll(scope)].filter(el => el.getClientRects().length)
      .flatMap(el => [...el.textContent.matchAll(reg)].map(match => match[0])));
    return [...seen].sort().join() === [...expected].sort().join();
  }, { scope, source: pattern.source, expected });
}
async function select(page, scope, name, key, label) {
  const native = scope.locator('select').filter({ has: page.locator('option[value="' + key + '"]') });
  const field = native.and(scope.locator('select[aria-label="' + name + '"]')).first();
  if (await field.isVisible()) await field.selectOption(key);
  else {
    await scope.getByRole('textbox', { name, exact: true }).click();
    await page.getByRole('option', { name: label }).click();
  }
}

async function snapshot(page, name, data = {}) {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: artifacts + '/' + name + '.png' });
  await writeFile(artifacts + '/' + name + '.json', JSON.stringify(data, null, 2));
}

test('C322 · дополнительная приёмка заказов и сопоставления', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true, args: ['--disable-background-networking'] });
  t.after(() => browser.close());

  await t.test('статусы, срок, поиск, периоды, доска и возврат', async t => {
    const { page, reads, writes, errors, postponeOrders } = await fixture(t, browser, profiles[0], '#salesorders?view=table&filter=active');
    const grid = 'table.list tbody tr';
    const scopes = /УЧ-\d+/;
    const button = name => page.getByRole('button', { name });
    await assertIds(page, grid, scopes, activeKeys);
    const checks = [
      [/^Новые\s*1$/, ['УЧ-1']],
      [/^Отгруженные\s*1$/, ['УЧ-4']],
      [/^Завершённые\s*1$/, ['УЧ-5']],
      [/^Все\s*5$/, allKeys],
      [/^В работе\s*3$/, activeKeys],
    ];
    for (const [label, ids] of checks) {
      await button(label).click();
      await assertIds(page, grid, scopes, ids);
    }
    const allowOverdue = postponeOrders(query => query.overdue === '1');
    const overdue = page.waitForRequest(req => new URL(req.url()).searchParams.get('overdue') === '1');
    await button('Просрочено').click();
    try {
      await overdue;
      const count = await page.locator('h1 .count').evaluate(el => el.getClientRects().length > 0 ? el.textContent.trim() : '');
      assert.notEqual(count, '3', 'Пока новый ответ не пришёл, старое число 3 скрыто');
    } finally { allowOverdue(); }
    await assertIds(page, grid, scopes, ['УЧ-2']);
    await page.waitForFunction(() => document.querySelector('h1 .count')?.textContent.trim() === '1');
    assert.equal(await button(/^В работе\s*3$/).count(), 0, 'Число до отсечения просроченных не выдаётся за счётчик активного фильтра');
    const search = page.getByRole('textbox', { name: 'Поиск', exact: true }).first();
    await search.fill('Навес');
    await page.waitForURL(/q=/);
    await assertIds(page, grid, scopes, ['УЧ-2']);
    await search.fill('Урна');
    await page.locator('table.list').getByText(/По «Урна» ничего не найдено/).waitFor();
    await assertIds(page, grid, scopes, []);
    await button('Любой срок').click();
    await assertIds(page, grid, scopes, ['УЧ-3']);
    await button('Сбросить').first().click();
    await assertIds(page, grid, scopes, allKeys);
    const allowStage = postponeOrders(query => query.stage === 'new');
    const stage = page.waitForRequest(req => new URL(req.url()).searchParams.get('stage') === 'new');
    await page.evaluate(() => { location.hash = '#salesorders?view=table&filter=all&stage=new'; });
    try {
      await stage;
      const count = await page.locator('h1 .count').evaluate(el => el.getClientRects().length > 0 ? el.textContent.trim() : '');
      assert.notEqual(count, '5', 'Пока запрос этапа удержан, число до отбора скрыто');
    } finally { allowStage(); }
    await assertIds(page, grid, scopes, ['УЧ-1']);
    await page.waitForFunction(() => document.querySelector('h1 .count')?.textContent.trim() === '1');
    await button('Доска').click();
    await assertIds(page, '.board .tcard', scopes, boardKeys);
    await button('Просрочено').click();
    await assertIds(page, '.board .tcard', scopes, ['УЧ-2']);
    await button('Таблица').click();
    await assertIds(page, grid, scopes, ['УЧ-2']);
    await page.reload();
    await assertIds(page, grid, scopes, ['УЧ-2']);
    await page.goto(app + '#salesorders?view=table&filter=all&productId=item-1');
    await assertIds(page, grid, scopes, ['УЧ-2']);
    assert.ok(reads.some(read => read.p.productId === 'item-1' && read.ids.join() === 'УЧ-2'));
    await snapshot(page, 'orders-table-filters-dark', { reads });
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  for (const profile of profiles) await t.test('статусы открывают таблицу с доски · ' + profile.theme, async t => {
    const { page, reads, writes, errors } = await fixture(t, browser, profile, '#salesorders?view=board&filter=active');
    const scopes = /УЧ-\d+/;
    const fromBoard = page.getByRole('group', { name: 'Статусы в таблице', exact: true });
    const views = page.getByRole('group', { name: 'Вид', exact: true });
    await assertIds(page, '.board .tcard', scopes, boardKeys);
    const checked = [
      ['Новые', 'new', ['УЧ-1']],
      ['В работе', 'active', activeKeys],
      ['Отгруженные', 'shipped', ['УЧ-4']],
      ['Завершённые', 'closed', ['УЧ-5']],
      ['Все', 'all', allKeys],
    ];
    for (const [label, filter, ids] of checked) {
      assert.equal(await page.locator('.board .col').count(), 5);
      assert.equal(await page.locator('.chip.active', { hasText: /^В работе/ }).count(), 0, 'Доска не имитирует статус «В работе»');
      const chip = fromBoard.getByRole('button', { name: label, exact: true });
      assert.equal(await chip.evaluate(geometry).then(rect => rect.hit), true);
      await chip.click();
      await page.waitForURL(new RegExp('view=table.*filter=' + filter + '|filter=' + filter + '.*view=table'));
      await assertIds(page, 'table.list tbody tr', scopes, ids);
      await views.getByRole('button', { name: 'Доска', exact: true }).click();
      await assertIds(page, '.board .tcard', scopes, boardKeys);
    }
    assert.ok(reads.some(read => read.p.filter === 'new' && !read.p.linePreviews));
    assert.ok(reads.filter(read => read.p.linePreviews === '1').every(read => !read.p.filter));
    await snapshot(page, 'board-table-links-' + profile.theme, { reads });
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  await t.test('ещё списком: точный этап и сброс при смене статуса либо возвращении на доску', async t => {
    const { page, reads, writes, errors } = await fixture(t, browser, { ...profiles[1], overflow: true }, '#salesorders?view=board&filter=all');
    const more = page.getByText(/ещё \d+ — списком →/).first();
    const banner = page.getByText('Этап: Проектирование', { exact: true });
    await more.click();
    await banner.waitFor();
    await page.waitForURL(/stage=new/);
    await page.getByText('УЧ-10', { exact: true }).first().waitFor();
    assert.equal(await page.getByText('УЧ-2', { exact: true }).count(), 0, 'Таблица этапа не показывает производственный заказ');
    for (const status of ['Новые', 'В работе', 'Отгруженные', 'Завершённые', 'Все']) {
      assert.equal(await page.getByRole('button', { name: status, exact: true }).count(), 1, 'Общие числа статусов скрыты при отборе этапа');
    }
    await page.getByRole('button', { name: 'Новые', exact: true }).click();
    await banner.waitFor({ state: 'hidden' });
    await assertIds(page, 'table.list tbody tr', /УЧ-\d+/, ['УЧ-1']);
    assert.ok(reads.some(read => read.p.stage === 'new' && !read.p.linePreviews && read.total === 33 && read.ids.includes('УЧ-10')));
    assert.ok(reads.some(read => !read.p.stage && read.p.filter === 'new' && read.total === 1 && read.ids[0] === 'УЧ-1'));
    const views = page.getByRole('group', { name: 'Вид', exact: true });
    await views.getByRole('button', { name: 'Доска', exact: true }).click();
    await more.click();
    await banner.waitFor();
    await views.getByRole('button', { name: 'Доска', exact: true }).click();
    await more.waitFor();
    assert.doesNotMatch(new URL(page.url()).hash, /stage=/);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  for (const profile of profiles) await t.test('фасеты очереди и счётчики · ' + profile.theme, async t => {
    const { page, reads, writes, errors } = await fixture(t, browser, profile,
      profile.theme === 'dark' ? '#salesorders?view=board&filter=all' : '#salesorders?view=table&filter=active');
    const scope = page.locator('.ua-top').first();
    const toggle = scope.locator('summary');
    await toggle.getByText('4', { exact: true }).waitFor();
    await toggle.click();
    const rows = '.mq-body tbody tr';
    const seen = expected => assertIds(page, rows, /Л-\d/, expected);
    await seen(['Л-1', 'Л-2', 'Л-3', 'Л-4']);
    const filters = scope.getByRole('button', { name: /^Фильтры/ });
    await filters.click();
    const side = scope.getByRole('complementary', { name: 'Фильтры' });
    const order = side.locator('select[aria-label="Заказ"]');
    assert.match(await order.locator('option[value="УЧ-2"]').innerText(), /УЧ-2 · 2/);
    await select(page, side, 'Заказ', 'УЧ-2', 'УЧ-2 · 2');
    await seen(['Л-1', 'Л-2']);
    await select(page, side, 'Договор', 'КД-3', 'КД-3 · 1');
    await scope.getByText(/По этим условиям позиций нет/).waitFor();
    await seen([]);
    assert.match(await filters.innerText(), /2/);
    await select(page, side, 'Договор', '', /^Договор: все$/);
    await seen(['Л-1', 'Л-2']);
    await select(page, side, 'Этап заказа', 'ready', 'Готово к отгрузке · 1');
    await scope.getByText(/По этим условиям позиций нет/).waitFor();
    await select(page, side, 'Заказ', '', /^Заказ: все$/);
    await seen(['Л-3']);
    await side.getByRole('checkbox', { name: 'Только в производстве' }).check();
    const request = page.waitForRequest(req => new URL(req.url()).searchParams.get('q') === 'Навес');
    await scope.getByRole('textbox', { name: 'Поиск несопоставленных позиций', exact: true }).fill('Навес');
    await request;
    await seen(['Л-3']);
    assert.match(await filters.innerText(), /2/);
    const action = scope.getByRole('button', { name: 'Выбрать…', exact: true }).first();
    const rect = await action.evaluate(geometry);
    assert.equal(rect.hit, true, 'Действие видно до программной прокрутки при активных фильтрах');
    await snapshot(page, 'matching-facets-' + profile.theme, { rect, reads });
    await side.getByRole('button', { name: 'Сбросить фильтры' }).click();
    await seen(['Л-1', 'Л-2', 'Л-3', 'Л-4']);
    assert.equal(await filters.innerText(), 'Фильтры');
    await select(page, side, 'Заказ', '-', 'Без № заказа · 1');
    await seen(['Л-4']);
    await side.getByRole('checkbox', { name: 'Только в производстве' }).check();
    await scope.getByText(/По этим условиям позиций нет/).waitFor();
    await seen([]);
    assert.match(await order.locator('option[value="-"]').innerText(), /Без № заказа · 0/);
    await side.getByRole('button', { name: 'Сбросить фильтры' }).click();
    await seen(['Л-1', 'Л-2', 'Л-3', 'Л-4']);
    await filters.press('Escape');
    assert.equal(await filters.getAttribute('aria-expanded'), 'false');
    assert.equal(await filters.evaluate(el => document.activeElement === el), true);
    assert.ok(reads.some(read => read.p.orderNo === 'КД-3' && read.p.productionNo === 'УЧ-2' && !read.ids.length));
    assert.ok(reads.some(read => read.p.stage === 'ready' && read.p.inProduction === '1' && read.p.q === 'Навес' && read.ids.join() === 'Л-3'));
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  await t.test('договоры без заказа: запоздалый поиск и прежний заказчик', async t => {
    const { page, reads, writes, errors, delaySearch } = await fixture(t, browser, profiles[1], '#salesorders?view=table&filter=active');
    const scope = page.locator('.ua-top').nth(1);
    await scope.locator('summary').click();
    const seen = expected => assertIds(page, '.ua-list .ua-row', /СВ-\d/, expected);
    await seen(['СВ-1', 'СВ-2', 'СВ-3']);
    await scope.getByRole('button', { name: /^Фильтры/ }).click();
    await scope.getByRole('combobox', { name: 'Заказчик', exact: true }).click();
    await page.getByRole('option', { name: 'Альфа', exact: true }).click();
    await seen(['СВ-1', 'СВ-2']);
    await scope.getByText('Показано 2 из 3', { exact: true }).waitFor();
    await scope.getByRole('button', { name: 'Выбрать всех этого заказчика' }).click();
    await scope.getByText('Выбрано 2', { exact: true }).waitFor();
    const search = scope.getByRole('textbox', { name: 'Поиск договоров', exact: true });
    await search.fill('СВ-3');
    await page.waitForResponse(resp => new URL(resp.url()).searchParams.get('q') === 'СВ-3');
    assert.equal(await scope.getByRole('combobox', { name: 'Заказчик', exact: true }).inputValue(), 'Альфа', 'Условие остаётся видимым до явного сброса');
    await scope.getByText(/Среди договоров без заказа ничего не найдено/).waitFor();
    await seen([]);
    await scope.getByRole('button', { name: 'Сбросить фильтры' }).click();
    await seen(['СВ-1', 'СВ-2', 'СВ-3']);
    delaySearch();
    await search.fill('СВ-1');
    await page.waitForRequest(req => new URL(req.url()).searchParams.get('q') === 'СВ-1');
    const older = page.waitForResponse(resp => new URL(resp.url()).searchParams.get('q') === 'СВ-1');
    await search.fill('СВ-3');
    await seen(['СВ-3']);
    const response = await older;
    await response.finished();
    await scope.getByText('Показано 1 из 1', { exact: true }).waitFor();
    await snapshot(page, 'unassigned-search-light', { reads });
    await seen(['СВ-3']);
    assert.equal(await search.inputValue(), 'СВ-3');
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  await t.test('очередь: одна запись при повторном клике, осмысленный повтор после ошибки', async t => {
    const { page, writes, errors, allowWrite, hidden } = await fixture(t, browser, profiles[1], '#salesorders?view=table&filter=active');
    await page.locator('.ua-top summary').first().click();
    const rows = '.mq-body tbody tr';
    const seen = expected => assertIds(page, rows, /Л-\d/, expected);
    await seen(['Л-1', 'Л-2', 'Л-3', 'Л-4']);
    const target = page.locator(rows).filter({ hasText: 'Л-1 ' }).getByRole('button', { name: 'Подтвердить', exact: true });
    const failed = page.waitForResponse(resp => /\/matching\/confirm$/.test(resp.url()) && resp.status() === 500);
    await target.evaluate(el => { el.click(); el.click(); });
    const choose = page.locator(rows).filter({ hasText: 'Л-1 ' }).getByRole('button', { name: 'Выбрать…', exact: true });
    assert.equal(await choose.isDisabled(), true, 'Во время записи карточка той же строки недоступна');
    await (await failed).finished();
    await page.getByText(/сохранить сопоставление/).first().waitFor();
    await snapshot(page, 'matching-write-error-light', { writes });
    assert.deepEqual(writes, [{ api: '/matching/confirm', method: 'POST', body: { lineId: 'Л-1', productId: 'item-1' } }]);
    assert.equal(await target.isEnabled(), true);
    assert.equal(await target.evaluate(el => el.classList.contains('is-busy')), false);
    await choose.click();
    await page.waitForURL(/open=.+Л-1|open=.+%D0%9B-1/);
    await page.getByRole('dialog').last().getByRole('button', { name: 'Закрыть', exact: true }).click();
    await page.waitForURL(url => !url.hash.includes('of=matching'));
    allowWrite();
    await target.click();
    await seen(['Л-2', 'Л-3', 'Л-4']);
    assert.deepEqual([...hidden], ['Л-1']);
    assert.equal(writes.length, 2);
    const none = page.locator(rows).filter({ hasText: 'Л-2 ' }).getByRole('button', { name: 'Не изделие', exact: true });
    await none.evaluate(el => { el.click(); el.click(); });
    await seen(['Л-3', 'Л-4']);
    assert.deepEqual(writes.at(-1), { api: '/matching/none', method: 'POST', body: { lineId: 'Л-2' } });
    assert.equal(writes.length, 3);
    const bulk = page.getByRole('button', { name: 'Подтвердить все уверенные (1)', exact: true });
    await bulk.evaluate(el => { el.click(); el.click(); });
    await seen(['Л-4']);
    assert.deepEqual(writes.at(-1), { api: '/matching/bulk', method: 'POST', body: { items: [{ lineId: 'Л-3', productId: 'item-1' }] } });
    assert.equal(writes.length, 4);
    assert.deepEqual(errors, []);
  });

  await t.test('узкая карточка четырёх договоров: колонки, выбор строки и читаемые действия печати', async t => {
    const { page, writes, errors } = await fixture(t, browser, { ...profiles[0], manyContracts: true }, '#salesorders?view=table&filter=active&open=УЧ-2');
    const card = page.getByRole('dialog').last();
    const table = card.locator('[aria-label="Позиции заказа"] table').first();
    const stage = card.getByText('Производство', { exact: true }).first();
    await table.getByRole('columnheader', { name: 'Отгружено', exact: true }).waitFor();
    const bounds = await card.boundingBox();
    for (const [label, element] of [
      ['Кол-во', table.getByRole('columnheader', { name: 'Кол-во', exact: true })],
      ['Отгружено', table.getByRole('columnheader', { name: 'Отгружено', exact: true })],
      ['Производство', stage],
    ]) {
      const rect = await element.evaluate(geometry);
      assert.equal(rect.hit, true, label + ' виден сразу после открытия');
      assert.ok(rect.box.left >= bounds.x - 1 && rect.box.right <= bounds.x + bounds.width + 1, label + ' помещается по ширине панели');
    }
    const footer = card.getByRole('toolbar', { name: 'Действия со всем объектом', exact: true });
    const boxes = [];
    for (const n of [1, 2, 3, 4]) {
      const print = footer.getByRole('button', { name: 'Печать паспортов · договор ГЕО-' + n + '…', exact: true });
      assert.equal(await print.count(), 1);
      await print.scrollIntoViewIfNeeded();
      const rect = await print.evaluate(geometry);
      assert.equal(rect.hit, true);
      assert.ok(rect.box.left >= bounds.x - 1 && rect.box.right <= bounds.x + bounds.width + 1);
      const { x, y } = await footer.boundingBox();
      const stable = { left: rect.box.left - x, right: rect.box.right - x, top: rect.box.top - y, bottom: rect.box.bottom - y };
      assert.ok(boxes.every(box => Math.min(box.right, stable.right) <= Math.max(box.left, stable.left)
        || Math.min(box.bottom, stable.bottom) <= Math.max(box.top, stable.top)), 'Кнопки договоров не перекрываются');
      boxes.push(stable);
    }
    const target = table.getByRole('row').filter({ hasText: /Позиция А для производства · 1/ });
    const pick = target.getByRole('checkbox');
    await pick.check();
    assert.equal(await pick.isChecked(), true);
    assert.equal(await table.getByRole('row').filter({ hasText: 'Позиция Б соседняя' }).first().getByRole('checkbox').isChecked(), false);
    await target.getByText(/Позиция А для производства · 1/).click();
    assert.equal(await pick.isChecked(), true, 'Раскрытие не снимает галочку позиции');
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

  await t.test('наблюдатель: только чтение в обеих частях заказов', async t => {
    const { page, writes, errors } = await fixture(t, browser, { ...profiles[0], role: 'user' }, '#salesorders?view=table&filter=active');
    await assertIds(page, 'table.list tbody tr', /УЧ-\d+/, activeKeys);
    assert.equal(await page.getByRole('button', { name: '+ Заказ', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '+ Договор без заказа', exact: true }).count(), 0);
    assert.equal(await page.getByRole('columnheader', { name: 'Сумма', exact: true }).count(), 0);
    const scope = page.locator('.ua-top').first();
    await scope.locator('summary').click();
    await assertIds(page, '.mq-body tbody tr', /Л-\d/, ['Л-1', 'Л-2', 'Л-3', 'Л-4']);
    await scope.getByText(/Только просмотр/).waitFor();
    assert.equal(await scope.getByRole('button', { name: /^(?:Подтвердить|Выбрать|Не изделие)/ }).count(), 0);
    assert.equal(await page.locator('.ua-top').count(), 1);
    const grid = page.locator('table.list').filter({ has: page.getByRole('columnheader', { name: '№ заказа', exact: true }) });
    await grid.getByText('УЧ-2', { exact: true }).click();
    const preview = grid.locator('tr.registry-preview');
    await preview.waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await preview.getByRole('button', { name: 'Открыть заказ', exact: true }).click();
    const card = page.getByRole('dialog').last();
    await card.getByRole('table', { name: 'Позиции заказа' }).waitFor();
    const menu = card.getByRole('button', { name: 'Ещё действия', exact: true });
    await menu.click();
    await card.getByRole('menuitemradio', { name: /Одна колонка/ }).waitFor();
    assert.equal(await card.getByRole('menuitem', { name: /Изменить|Добавить|Перенести|Отгрузить|Архив|Удалить/ }).count(), 0);
    await menu.press('Escape');
    assert.equal(await menu.evaluate(el => document.activeElement === el), true);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
});
