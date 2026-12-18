import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c323.test';
const assets = process.env.C323_BASELINE_ASSETS
  ? pathToFileURL(resolve(process.env.C323_BASELINE_ASSETS) + sep)
  : new URL('../', import.meta.url);
const proof = process.env.C323_PROOF_DIR;
const axes = ['family', 'type', 'thread', 'length', 'pitch', 'standard'];
const labels = { bolt: 'Болты и анкеры', nut: 'Гайки', washer: 'Шайбы', rig: 'Такелаж и цепи' };
const category = { id: 'fasteners', name: 'Метизы' };
const extraCategories = [{ id: 'tool', name: 'Инструменты' }, { id: 'sheet', name: 'Металлопрокат' }];
const extraNames = ['Саморезы и шурупы', 'Винты и шпильки', 'Заклёпки', 'Прочее'];
const extraType = 'карабин с учебным многострочным обозначением усиленного крепления';
const zone = { id: 'main', name: 'Основной', isDefault: true };
const sameTitle = 'Гайка учебная М10, DIN 934';
const sample = (id, name, article, axes, fields = {}) => ({
  id, materialId: id, name, article, axes, categoryId: category.id, categoryName: category.name,
  quantity: 3, reservedQty: 0, unit: 'шт', status: 'ok', ...fields,
});
const rows = [
  sample('nut-a', sameTitle, 'QA-001', { family: 'nut', thread: 'M10', type: 'гайка шестигранная', standard: 'DIN 934' },
    { internalCode: 'QA-001 · PDM-001' }),
  sample('nut-b', sameTitle, 'QA-002', { family: 'nut', thread: 'M10', type: 'гайка шестигранная', standard: 'DIN 934' },
    { supplierArticle: 'SUP-002' }),
  sample('nut-c', 'Гайка самоконтрящаяся с удлинённым учебным обозначением М10, DIN 985', 'QA-003',
    { family: 'nut', thread: 'M10', type: 'гайка самоконтрящаяся с удлинённым учебным обозначением', standard: 'DIN 985' }),
  sample('nut-d', 'Гайка М12, DIN 934', 'QA-004', { family: 'nut', thread: 'M12', type: 'гайка шестигранная', standard: 'DIN 934' }),
  sample('nut-e', 'Гайка М100, DIN 934', 'QA-005', { family: 'nut', thread: 'M100', type: 'гайка шестигранная', standard: 'DIN 934' }),
  ...Array.from({ length: 10 }, (_, n) => sample('bolt-' + n, 'Болт учётный М10×' + (30 + n) + ', DIN 933', 'QAB-' + n,
    { family: 'bolt', thread: 'M10', length: String(30 + n), type: 'болт', standard: 'DIN 933' })),
  sample('washer', 'Шайба плоская М10, DIN 125', 'QAW', { family: 'washer', thread: 'M10', standard: 'DIN 125' }),
  sample('rig-a', 'Цепь учебная', 'QAR-1', { family: 'rig', type: 'цепь' }),
  sample('rig-b', 'Карабин учебный', 'QAR-2', { family: 'rig', type: 'карабин' }),
];
const wideGroupRows = [
  ...['screw', 'vint', 'rivet', 'other'].map((family, i) =>
    sample('extra-' + family, extraNames[i], 'QAE-' + i, { family })),
  sample('rig-long', 'Карабин с длинным обозначением', 'QAR-3', { family: 'rig', type: extraType }),
  ...extraCategories.map(c => sample('cat-' + c.id, c.name, 'QAC-' + c.id, {}, { categoryId: c.id, categoryName: c.name })),
];
Object.assign(labels, { screw: extraNames[0], vint: extraNames[1], rivet: extraNames[2], other: extraNames[3] });

const normalized = text => String(text ?? '').toLowerCase().replace(/м(?=\d)/gu, 'm');
const param = axis => 'catalog' + axis[0].toUpperCase() + axis.slice(1);
const matchesQuery = (item, query) => {
  const tokens = normalized(query.get('search')).trim().split(/\s+/u).filter(Boolean);
  return tokens.every(token => token === 'm10' ? item.axes.thread === 'M10'
    : normalized([item.name, item.article, item.supplierArticle].join(' ')).includes(token));
};

function stockResponse(query, availableRows) {
  const relevant = availableRows.filter(item => (!query.has('categoryId') || query.get('categoryId') === item.categoryId) && matchesQuery(item, query));
  const matches = (item, axis) => !query.has(param(axis)) || query.get(param(axis)) === item.axes[axis];
  const items = relevant.filter(item => axes.every(axis => matches(item, axis)));
  const catalogFacets = Object.fromEntries(axes.map(axis => {
    const choices = relevant.filter(item => (axis === 'family' ? ['thread'] : axes.filter(k => k !== axis)).every(k => matches(item, k)));
    const ids = [...new Set(choices.map(item => item.axes[axis]).filter(Boolean))];
    return [axis, ids.map(id => ({
      id, label: labels[id] || id, count: choices.filter(item => item.axes[axis] === id).length,
      ...(axis === 'family' ? { keep: ['thread'].filter(k => query.has(param(k))) } : {}),
    }))];
  }));
  const total = items.length, page = Number(query.get('page')) || 1, limit = Number(query.get('limit')) || 25;
  return { items: items.slice((page - 1) * limit, page * limit), total, page, limit, counts: { all: total, ok: total },
    ...(query.has('catalogFacets') ? { catalogFacets } : {}) };
}

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { width = 1440, height = 900, theme = 'light', zoom = 1, allGroups = false } = {}) {
  // Меньшая CSS-область при том же физическом размере проверяет reflow 125%.
  const page = await browser.newPage({ viewport: { width: Math.floor(width / zoom), height: Math.floor(height / zoom) },
    deviceScaleFactor: zoom, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const session = { id: 'c323-qa-user', role: 'admin', displayName: 'Учебная проверка' };
  const faults = [], calls = [];
  const availableRows = allGroups ? [...rows, ...wideGroupRows] : rows;
  let delay;
  await page.addInitScript(({ session, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(session));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-stock-zone-' + session.id, 'main');
    localStorage.setItem('dc-theme', theme);
  }, { session, theme });
  page.on('pageerror', err => faults.push(err.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET' && url.pathname.startsWith('/api/')) {
      faults.push('Неожиданный ' + req.method() + ' ' + url.pathname);
      return route.fulfill({ status: 405 });
    }
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: session });
    if (url.pathname === '/api/stock/zones') return route.fulfill({ json: { items: [zone] } });
    if (url.pathname === '/api/stock/categories') return route.fulfill({ json: {
      items: [category, ...(allGroups ? extraCategories : [])].map(c =>
        ({ ...c, total: availableRows.filter(row => row.categoryId === c.id).length })),
    } });
    if (url.pathname === '/api/stock/items') {
      calls.push(Object.fromEntries(url.searchParams));
      if (delay?.needle === url.searchParams.get('search')) await delay.until;
      return route.fulfill({ json: stockResponse(url.searchParams, availableRows) });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { items: [], counts: {}, metrics: {}, feed: [], week: [] } });
    if (url.pathname === '/app/version.json') return route.fulfill({ json: { v: 'fixture-c323' } });
    if (!url.pathname.startsWith('/app/')) return route.fulfill({ status: 404 });
    const file = url.pathname.slice('/app/'.length) || 'index.html';
    const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', woff2: 'font/woff2' };
    try { return await route.fulfill({ contentType: types[file.split('.').at(-1)] || 'application/octet-stream',
      body: await readFile(new URL(file, assets)) }); } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(origin + '/app/#stock?view=table&all=1');
  const filter = page.locator('.filter-tools').getByRole('button', { name: /^Фильтры/u });
  const panel = page.getByRole('complementary', { name: 'Фильтры', exact: true });
  const search = page.locator('.filter-tools').getByRole('textbox', { name: 'Поиск', exact: true });
  const group = name => page.getByRole('group', { name, exact: true });
  const scope = page.locator('.ls-main table.list');
  await scope.getByText(sameTitle, { exact: true }).first().waitFor({ state: width <= 720 ? 'attached' : 'visible' });
  const selectCategory = async () => {
    await filter.click();
    await panel.getByRole('button', { name: /^Метизы/u }).click();
    await group('Группа товаров').getByRole('button', { name: /^Гайки,/u }).waitFor();
  };
  const shot = name => proof && page.screenshot({ path: resolve(proof, name + '.png') });
  const waitSearch = async value => {
    await search.fill(value);
    await search.press('Enter');
    await page.waitForURL(u => new URLSearchParams(u.hash.split('?')[1]).get('q') === value);
  };
  return { page, filter, panel, group, scope, search, shot, waitSearch, selectCategory, calls, faults,
    holdSearch(needle) {
      let release;
      const until = new Promise(done => { release = done; });
      delay = { needle, until };
      t.after(release);
      return release;
    } };
}

async function visibleBeforeScroll(locator) {
  return locator.evaluate(el => {
    const rect = el.getBoundingClientRect();
    let left = 0, right = innerWidth, top = 0, bottom = innerHeight;
    for (let box = el.parentElement; box; box = box.parentElement) {
      const css = getComputedStyle(box), edge = box.getBoundingClientRect();
      if (/^(auto|scroll|hidden|clip)$/u.test(css.overflowX)) {
        left = Math.max(left, edge.left + box.clientLeft);
        right = Math.min(right, edge.left + box.clientLeft + box.clientWidth);
      }
      if (/^(auto|scroll|hidden|clip)$/u.test(css.overflowY)) {
        top = Math.max(top, edge.top + box.clientTop);
        bottom = Math.min(bottom, edge.top + box.clientTop + box.clientHeight);
      }
    }
    return rect.width > 0 && rect.height > 0 && rect.left >= left - 1 && rect.right <= right + 1
      && rect.top >= top - 1 && rect.bottom <= bottom + 1;
  });
}

async function revealInPanel(item, maxScroll = Infinity) {
  const change = await item.evaluate(el => {
    const list = el.closest('.ls-body');
    const table = document.querySelector('.ls-main .table-wrap');
    const before = { y: window.scrollY, table: table?.scrollTop, side: list.scrollTop };
    const bottom = list.getBoundingClientRect().top + list.clientHeight;
    list.scrollTop += Math.max(0, Math.ceil(el.getBoundingClientRect().bottom - bottom) + 4);
    return { side: list.scrollTop - before.side, movedPage: window.scrollY !== before.y,
      movedTable: table?.scrollTop !== before.table };
  });
  assert.equal(await visibleBeforeScroll(item), true, 'вариант доступен после прокрутки левой панели');
  assert.ok(change.side <= maxScroll, 'потребовалась только короткая прокрутка панели');
  assert.equal(change.movedPage, false);
  assert.equal(change.movedTable, false);
}

const layouts = [
  { width: 2560, height: 1320, theme: 'dark', zoom: 1 },
  { width: 1440, height: 900, theme: 'light', zoom: 1 },
  { width: 1024, height: 768, theme: 'dark', zoom: 1.25 },
  { width: 700, height: 850, theme: 'light', zoom: 1 },
];

for (const opts of layouts) test('C323: одна группа в открытой панели и доступный свёрнутый вид · ' +
  opts.width + '×' + opts.height + ' ' + opts.theme + ' ' + (opts.zoom * 100) + '%', async t => {
  const { page, filter, panel, group, selectCategory, shot, faults } = await fixture(t, opts);
  const slug = [opts.width, opts.height, opts.theme, opts.zoom * 100].join('-');
  await selectCategory();
  const families = group('Группа товаров');
  const choice = families.getByRole('button', { name: 'Гайки, позиций: 5', exact: true });
  await shot('group-' + slug);
  assert.equal(await families.count(), 1);
  assert.equal(await panel.locator('[aria-label="Группа товаров"]').count(), 1, 'при открытой панели группа находится слева');
  assert.equal(await page.getByRole('textbox', { name: 'Найти: Группа товаров', exact: true }).count(), 0);
  assert.equal(await visibleBeforeScroll(choice), true, 'Гайки целиком видны до автопрокрутки');
  await panel.getByText('Выберите группу', { exact: true }).waitFor();
  await choice.click();
  await group('Резьба').getByRole('button', { name: /[MМ]10, позиций: 3$/u }).waitFor();
  assert.equal(await choice.getAttribute('aria-pressed'), 'true');
  await choice.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await choice.evaluate(el => document.activeElement === el), true);
  await choice.waitFor({ state: 'visible' });
  assert.equal(await families.count(), 1);
  assert.equal(await choice.getAttribute('aria-pressed'), 'true');
  await shot('closed-' + slug);
  await filter.press('Enter');
  await panel.waitFor();
  await group('Резьба').getByRole('button', { name: /[MМ]10, позиций: 3$/u }).press('Enter');
  const standard = group('Стандарт').getByRole('button', { name: /DIN 934, позиций: 2/u });
  await standard.waitFor();
  await shot('next-standard-' + slug);
  assert.equal(await panel.locator('[aria-label="Стандарт"]').count(), 1);
  if (opts.zoom > 1) {
    const header = panel.getByText('Выберите стандарт', { exact: true });
    const second = group('Стандарт').getByRole('button', { name: 'DIN 985, позиций: 1', exact: true });
    assert.equal(await visibleBeforeScroll(header), true);
    assert.equal(await visibleBeforeScroll(standard), true);
    await revealInPanel(second, 96);
    await shot('next-standard-scroll-' + slug);
  }
  assert.deepEqual(faults, []);
});

test('C323: одинаковый код один раз, различные коды и одноимённые строки сохранены', async t => {
  const { scope, selectCategory, group, shot } = await fixture(t);
  await selectCategory();
  await group('Группа товаров').getByRole('button', { name: /^Гайки,/u }).click();
  await group('Резьба').getByRole('button', { name: /^[MМ]10, позиций: 3$/u }).click();
  await group('Стандарт').getByRole('button', { name: 'DIN 934, позиций: 2', exact: true }).click();
  const nuts = scope.locator('tbody tr[data-i]').filter({ hasText: sameTitle });
  await scope.getByText('SUP-002', { exact: false }).waitFor();
  await shot('article-duplicates');
  assert.equal(await nuts.count(), 2);
  const duplicate = await nuts.filter({ hasText: 'QA-001' }).locator('td.name-2 .muted').textContent();
  const distinct = await nuts.filter({ hasText: 'QA-002' }).locator('td.name-2 .muted').textContent();
  assert.deepEqual(duplicate.split(' · '), ['QA-001', 'PDM-001']);
  assert.deepEqual(distinct.split(' · '), ['QA-002', 'SUP-002']);
});

test('C323: пути через М10, совместимые группы, ноль, галерея и общий сброс', async t => {
  const { page, scope, group, search, waitSearch, selectCategory, calls, faults, holdSearch } = await fixture(t);
  const nut = count => group('Группа товаров').getByRole('button', { name: 'Гайки, позиций: ' + count, exact: true });
  const waitResults = expected => page.waitForFunction(count =>
    document.querySelectorAll('.ls-main table.list tbody tr[data-i]').length === count, expected);
  await selectCategory();
  const pending = page.waitForRequest(req => new URL(req.url()).searchParams.get('search') === 'M10');
  const release = holdSearch('M10');
  await waitSearch('M10');
  await pending;
  assert.equal(await search.evaluate(el => document.activeElement === el), true);
  release();
  await nut(3).waitFor();
  assert.equal(await search.evaluate(el => document.activeElement === el), true, 'при ответе сервер не меняет фокус поиска');
  await nut(3).click();
  await waitResults(3);
  assert.ok(calls.some(q => q.search === 'M10' && q.catalogFamily === 'nut'));
  await page.getByRole('button', { name: 'Галерея', exact: true }).click();
  await page.locator('.gcard[data-id="nut-c"]').waitFor();
  assert.deepEqual(await page.locator('.gcard').evaluateAll(cards => cards.map(c => c.dataset.id).sort()), ['nut-a', 'nut-b', 'nut-c']);
  await page.getByRole('button', { name: 'Таблица', exact: true }).click();
  await waitResults(3);
  await waitSearch('М10');
  await nut(3).waitFor();
  await waitResults(3);
  await group('Группа товаров').getByRole('button', { name: 'Болты и анкеры, позиций: 10', exact: true }).click();
  await waitResults(10);
  await waitSearch('неизвестный материал');
  const emptyBolt = group('Группа товаров').getByRole('button', { name: 'Болты и анкеры, позиций: 0', exact: true });
  await emptyBolt.waitFor();
  await waitResults(0);
  assert.equal(await emptyBolt.getAttribute('aria-pressed'), 'true');
  await emptyBolt.press('Enter');
  await page.waitForFunction(() => !location.hash.includes('family'));
  await page.locator('.filter-tools').getByRole('button', { name: 'Сбросить всё', exact: true }).click();
  assert.equal(await search.inputValue(), '');
  await scope.getByText(sameTitle, { exact: true }).first().waitFor();
  assert.equal(await scope.locator('tbody tr[data-i]').count(), rows.length);
  assert.ok(calls.some(q => q.search === 'М10' && q.catalogFamily === 'nut'));
  assert.ok(calls.every(q => !q.ids));
  assert.deepEqual(faults, []);
});

test('C323: поиск по длинным значениям, возврат фокуса и тип без размеров', async t => {
  const { page, panel, group, selectCategory, scope, shot } = await fixture(t, { width: 1440, height: 900, theme: 'dark' });
  await selectCategory();
  const families = group('Группа товаров');
  await families.getByRole('button', { name: /^Болты и анкеры,/u }).click();
  const lengths = group('Длина, мм');
  const first = lengths.getByRole('button', { name: '30, позиций: 1', exact: true });
  await first.waitFor();
  assert.equal(await lengths.getByRole('button').count(), 7);
  const more = page.getByRole('button', { name: 'Ещё 3', exact: true });
  const search = page.getByRole('textbox', { name: 'Найти: Длина, мм', exact: true });
  assert.equal(await search.count(), 0);
  await more.press('Enter');
  assert.equal(await search.evaluate(el => document.activeElement === el), true);
  await shot('long-lengths-search');
  await search.fill('неизвестно');
  await page.getByText('Значений не найдено', { exact: true }).waitFor();
  await search.fill('39');
  const size = lengths.getByRole('button', { name: '39, позиций: 1', exact: true });
  await size.waitFor();
  for (let i = 0; i < 4 && !(await size.evaluate(el => document.activeElement === el)); i++) await page.keyboard.press('Tab');
  assert.equal(await size.evaluate(el => document.activeElement === el && el.matches(':focus-visible')), true);
  assert.equal(await size.evaluate(el => {
    const css = getComputedStyle(el);
    return css.outlineColor !== css.borderTopColor && parseFloat(css.outlineOffset) > 0;
  }), true, 'клавиатурный фокус визуально различим с обводкой следующего шага');
  await shot('keyboard-focus');
  await page.keyboard.press('Enter');
  // Искомый болт есть и в исходных десяти строках. Ждём обновления самой выборки.
  await scope.locator('tbody tr[data-i]:only-child').getByText('Болт учётный М10×39, DIN 933', { exact: true }).waitFor();
  assert.equal(await scope.locator('tbody tr[data-i]').count(), 1);
  await group('Выбранные признаки').getByRole('button', { name: /Длина, мм: 39/u }).press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('tbody tr[data-i]').length === 10);
  await page.getByRole('button', { name: 'Свернуть', exact: true }).click();
  await first.waitFor();
  await families.getByRole('button', { name: /^Такелаж и цепи,/u }).press('Enter');
  const type = group('Тип').getByRole('button', { name: 'карабин, позиций: 1', exact: true });
  await type.waitFor();
  assert.equal(await group('Резьба').count(), 0);
  assert.equal(await group('Длина, мм').count(), 0);
  assert.equal(await page.getByRole('textbox', { name: 'Найти: Тип', exact: true }).count(), 0);
  await type.click();
  await scope.getByText('Карабин учебный', { exact: true }).waitFor();
  assert.equal(await scope.locator('tbody tr[data-i]').count(), 1);
  assert.equal(await panel.getByRole('button', { name: /Тип: карабин/u }).count(), 1);
});

test('C323: одна группа, счётчики и фокус после закрытия и повторного открытия', async t => {
  const { page, panel, group, scope, selectCategory, filter, faults, shot } = await fixture(t);
  await selectCategory();
  const nut = group('Группа товаров').getByRole('button', { name: /^Гайки,/u });
  await nut.press('Enter');
  await group('Резьба').getByRole('button', { name: /^[MМ]10, позиций: 3$/u }).press('Enter');
  const standard = group('Стандарт').getByRole('button', { name: 'DIN 934, позиций: 2', exact: true });
  await standard.waitFor();
  await scope.getByText(sameTitle, { exact: true }).first().waitFor();
  const original = await nut.elementHandle();
  const selectedThread = group('Выбранные признаки').getByRole('button', { name: /Резьба: [MМ]10/u });
  const initialUrl = page.url();
  const checkSelected = async () => {
    assert.equal(page.url(), initialUrl);
    assert.equal(await nut.getAttribute('aria-pressed'), 'true');
    assert.equal(await nut.evaluate((btn, saved) => btn === saved, original), true);
    assert.equal(await group('Группа товаров').count(), 1);
    assert.equal(await selectedThread.count(), 1);
    assert.equal(await standard.getAttribute('aria-label'), 'DIN 934, позиций: 2');
    assert.equal(await scope.locator('tbody tr[data-i]').count(), 3);
    assert.equal(await page.getByRole('button', { name: /^Метизы\s*×$/u }).count(), 1);
    assert.deepEqual(faults, []);
  };
  await checkSelected();
  await standard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await standard.evaluate(btn => document.activeElement === btn), true);
  await nut.waitFor();
  await checkSelected();
  await shot('selected-collapsed');
  await filter.press('Enter');
  await panel.waitFor();
  await checkSelected();
  await shot('selected-reopened');
});


for (const opts of [{ ...layouts[1], theme: 'dark' }, layouts[2]]) test(
  'C323: восемь групп в общей сетке и длинный тип в границах панели · ' + opts.width, async t => {
  const { page, panel, group, selectCategory, shot } = await fixture(t, { ...opts, allGroups: true });
  await selectCategory();
  for (const cat of extraCategories) {
    await panel.getByRole('button', { name: new RegExp('^' + cat.name, 'u') }).waitFor();
  }
  const family = group('Группа товаров');
  const buttons = family.getByRole('button');
  const target = family.getByRole('button', { name: 'Такелаж и цепи, позиций: 3', exact: true });
  const unselectedBox = await target.boundingBox();
  assert.equal(await buttons.count(), 8);
  const positions = await buttons.evaluateAll(items => items.map(button => {
    const { left, right, top, bottom } = button.getBoundingClientRect();
    return { left, right, top, bottom, counterRight: button.querySelector('b').getBoundingClientRect().right };
  }));
  for (const [index, box] of positions.entries()) {
    assert.ok(Math.abs(box.left - positions[0].left) < 1 && Math.abs(box.right - positions[0].right) < 1,
      'вариант ' + (index + 1) + ' занимает всю ширину ряда');
    assert.ok(Math.abs(box.counterRight - positions[0].counterRight) < 1, 'счётчики выровнены справа');
    if (index > 0) assert.ok(box.top >= positions[index - 1].bottom - 1, 'строки групп не пересекаются');
  }
  await panel.getByText('Выберите группу', { exact: true }).waitFor();
  assert.equal(await visibleBeforeScroll(buttons.first()), true);
  await shot('eight-groups-' + opts.width + '-dark');
  if (opts.zoom > 1) {
    await revealInPanel(buttons.last());
    await shot('eight-groups-scroll-' + opts.width + '-dark');
  }
  await target.click();
  const longType = group('Тип').getByRole('button', { name: extraType + ', позиций: 1', exact: true });
  await longType.waitFor();
  const selectedBox = await target.boundingBox();
  assert.ok(Math.abs(unselectedBox.x - selectedBox.x) < 1 && Math.abs(unselectedBox.width - selectedBox.width) < 1,
    'отметка выбора не сдвигает ряд');
  assert.ok(await longType.evaluate(button => button.scrollWidth <= button.clientWidth + 1), 'длинный тип переносится без горизонтального переполнения');
  await longType.scrollIntoViewIfNeeded();
  await shot('long-type-' + opts.width + '-dark');
  assert.equal(await page.locator('.filter-tools').getByText('Выберите тип', { exact: true }).count(), 0);
});
