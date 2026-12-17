import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = process.env.C318_BASELINE_ASSETS ? pathToFileURL(path.resolve(process.env.C318_BASELINE_ASSETS) + path.sep) : new URL('../', import.meta.url);
const origin = 'http://c242.test';
const zones = [{ id: 'main', name: 'Основной', isDefault: true }, { id: 'pipe', name: 'Трубы' }, { id: 'sheet', name: 'Листовой материал' }, { id: 'wood', name: 'Деревообработка', categoryIds: ['wood-cat'] }];
const pipe = (id, w, h, wall, quantity, extra = {}) => ({ id, materialId: id, metal: 'pipe', name: `Труба ${w}×${h}×${wall}, ${id}`, assortment: `Труба ${w}×${h}×${wall}`, categoryName: 'Профильная труба', unit: 'м', quantity, reservedQty: 0, materialGrade: 'Ст3', washed: false,
  dims: { width: w, height: h, thickness: wall, length: 6000 }, sectionProfile: { shape: 'rect', widthMm: w, heightMm: h, wallMm: wall, label: `${w}×${h}×${wall}`, state: 'complete', source: 'dimensions' }, ...extra });
const samples = {
  main: [{ id: 'tool', name: 'Киянка резиновая', categoryName: 'Инструмент', unit: 'шт', quantity: 2, reservedQty: 1 }, { id: 'zero-tool', name: 'Сетка для площадки', categoryName: 'Сетка', unit: 'м²', quantity: 0 }],
  pipe: [pipe('fully-reserved', 20, 20, 2, 4, { reservedQty: 4 }), pipe('mixed-lengths', 40, 40, 2, 20), pipe('zero-80', 80, 60, 3, 0), pipe('same-section-other-grade', 80, 60, 3, 6, { materialGrade: 'AISI 304', washed: null }),
    { id: 'pieces', materialId: 'pieces', metal: 'pipe', name: 'Куски трубы, длины не определены', assortment: 'Труба 50×50×2', unit: 'м', quantity: 2, dims: {}, sectionProfile: { shape: 'rect', label: '50×50×2', state: 'complete', widthMm: 50, heightMm: 50, wallMm: 2 } }],
  sheet: [{ id: 'sheet-one', name: 'Лист Ст3', metal: 'sheet', materialGrade: 'Ст3', unit: 'лист', quantity: 4, reservedQty: 1, dims: { thickness: 3, width: 1250, length: 2500 } },
    { id: 'offcut', name: 'Обрезок AISI304', metal: 'sheet', materialGrade: 'AISI 304', offcutOf: 'sheet-one', unit: 'шт', quantity: 1, dims: { thickness: 6, width: 500, length: 640 } },
    { id: 'unknown-sheet', name: 'Лист без формата', metal: 'sheet', unit: 'лист', quantity: 0, dims: {} }],
  wood: [{ id: 'beam', name: 'Брус сосновый', categoryId: 'wood-cat', categoryName: 'Дерево', unit: 'м', quantity: 12, dims: { width: 100, height: 50, length: 3000 } },
    { id: 'ply', name: 'Фанера берёзовая', categoryId: 'wood-cat', categoryName: 'Фанера', unit: 'м²', quantity: 4, dims: { width: 1525, length: 1525, thickness: 15 } },
    { id: 'glue', name: 'Клей столярный', categoryId: 'wood-cat', categoryName: 'Расходники', unit: 'шт', quantity: 0, dims: {} }],
};
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });
const normalize = value => String(value || '').toLowerCase().replace(/[xх*]/g, '×').replace(/\s*×\s*/g, '×');
const catalogSamples = [
  ...Array.from({ length: 45 }, (_, i) => ({ id: 'm10-bolt-' + i, name: `Болт М10×${i + 15} DIN 933`, typeName: 'Болт, исполнение ' + (i % 8 + 1),
    axes: { family: 'bolt', thread: 'M10', type: 'болт', length: String(i + 15), standard: 'DIN 933' } })),
  { id: 'nut-934', name: 'Шестигранная гайка М10 DIN 934', axes: { family: 'nut', type: 'гайка шестигранная', thread: 'M10', standard: 'DIN 934' } },
  { id: 'nut-985', name: 'Гайка самоконтрящаяся М10 DIN 985', axes: { family: 'nut', type: 'гайка самоконтрящаяся', thread: 'M10', standard: 'DIN 985' } },
  { id: 'nut-12', name: 'Гайка М12 DIN 934', axes: { family: 'nut', type: 'гайка шестигранная', thread: 'M12', standard: 'DIN 934' } },
  { id: 'nut-100', name: 'Гайка М100 DIN 934', axes: { family: 'nut', type: 'гайка шестигранная', thread: 'M100', standard: 'DIN 934' } },
  { id: 'washer-10', name: 'Шайба М10 DIN 125', axes: { family: 'washer', type: 'шайба', thread: 'M10', standard: 'DIN 125' } },
].map(item => ({ ...item, categoryId: 'fasteners', categoryName: 'Метизы', article: item.id, quantity: 1, unit: 'шт', status: 'ok' }));

function mockCatalog(rows, query) {
  const axes = ['family', 'type', 'thread', 'length', 'pitch', 'standard', 'wheelKind', 'outerDiameter', 'wheelThickness', 'bore', 'grit'];
  const applied = Object.fromEntries(axes.map(axis => [axis, query['catalog' + axis[0].toUpperCase() + axis.slice(1)]]));
  const matches = (item, keys) => keys.every(key => !applied[key] || item.axes[key] === applied[key]);
  const found = rows.filter(item => matches(item, axes));
  const labels = { bolt: 'Болты и анкеры', nut: 'Гайки', washer: 'Шайбы', круг: 'Круг', диск: 'Диск' };
  const dependencies = ['family', 'type', 'length', 'pitch', 'standard'];
  const facets = Object.fromEntries(axes.map((axis) => {
    const values = new Map();
    const retained = axes.filter(k => axis === 'family' ? !dependencies.includes(k) : k !== axis);
    for (const item of rows.filter(item => matches(item, retained))) {
      const id = item.axes[axis];
      if (!id) continue;
      const entry = values.get(id) || { id, label: labels[id] || id, count: 0 };
      entry.count++;
      values.set(id, entry);
    }
    return [axis, [...values.values()]];
  }));
  return { found, facets };
}

async function fixture(t, { kind = 'pipe', theme = 'light', many = false, width = 2560, delayedPipe = false, mixedMain = false, unknownSize = false, excluded = false, countCase, catalog = false, manyDiameters = false, landing = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1100 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  const records = structuredClone(samples), calls = [], errors = [];
  if (catalog) records.main = catalogSamples;
  if (landing) records.main = Array.from({ length: 14 }, (_, i) => ({
    id: 'tool-' + i, name: (i === 13 ? 'Диск' : i < 10 ? 'Круг лепестковый' : 'Круг отрезной') + ' P' + (i + 1),
    categoryId: 'tools', categoryName: 'Расходники', unit: 'шт', quantity: i, status: 'ok',
  }));
  if (manyDiameters) records.main = Array.from({ length: 45 }, (_, i) => ({ id: 'd-' + i, name: `Пруток диаметром ${i + 1} мм`,
    quantity: 1, unit: 'шт', dims: { diameter: i + 1 } }));
  if (many) records.pipe = Array.from({ length: typeof many === 'number' ? many : 103 }, (_, index) => pipe('material-' + index, 20 + index, 20, 2, index));
  if (mixedMain) records.main = [...Array.from({ length: 30 }, (_, index) => ({ id: 'tool-' + index, name: 'А-инструмент-' + index, quantity: 1, unit: 'шт' })), { id: 'last-sized', name: 'Я-брус', quantity: 1, unit: 'м', categoryName: 'Дерево', dims: { width: 100, height: 50, length: 3000 } }];
  if (unknownSize) records.main.push({ id: 'missing-size', categoryId: 'missing-size', categoryName: 'Доска', name: 'Доска без размеров', unit: 'м', quantity: 0 });
  if (excluded) records.main.push({ id: 'pdm-part', materialKind: 'part', name: 'Собственная деталь PDM', quantity: 10 }, { id: 'catalogue-profile', isProfile: true, name: 'Профиль справочника', quantity: 0 });
  for (const key of Object.keys(records)) records[key] = records[key].map(item => ({ countMode: 'single', ...item }));
  if (countCase) Object.assign(records[kind][0], { quantity: 5, reservedQty: 0, countMode: countCase === 'missing' ? undefined : countCase });
  const person = { id: 'c242-user', role: 'admin', displayName: 'Складская проверка', sections: null, canMoney: false };
  await page.addInitScript(({ person, kind, theme, landing }) => {
    localStorage.setItem('dca_user', JSON.stringify(person)); localStorage.setItem('dca_access', 'fixture'); localStorage.setItem('dca_refresh', 'fixture');
    const key = 'dc-stock-zone-' + person.id;
    if (!localStorage.getItem(key)) localStorage.setItem(key, kind);
    if (landing) localStorage.setItem('dc:filters:open:stock', '1');
    localStorage.setItem('dc-theme', theme);
  }, { person, kind, theme, landing });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), method = route.request().method(), query = Object.fromEntries(url.searchParams);
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      if (/^\/api\/stock\/items\/[^/]+\/(requests|reservations)$/.test(url.pathname)) {
        return route.fulfill({ json: { items: [], total: 0, page: Number(url.searchParams.get('page')), limit: Number(url.searchParams.get('limit')) } });
      }
      const body = route.request().postDataJSON(); calls.push({ path: url.pathname, query, method, body });
      if (url.pathname === '/api/auth/me') return route.fulfill({ json: person });
      if (url.pathname === '/api/stock/zones') return route.fulfill({ json: { items: zones } });
      if (url.pathname === '/api/stock/batch' && method === 'POST') {
        for (const line of body.lines) { const item = Object.values(records).flat().find(item => item.id === line.materialId); if (item) item.quantity = line.qty; }
        return route.fulfill({ json: { ok: true } });
      }
      if (method === 'PATCH' && url.pathname.startsWith('/api/stock/items/')) {
        const item = Object.values(records).flat().find(item => item.id === decodeURIComponent(url.pathname.split('/').at(-1)));
        if (item && body.notes !== undefined) item.notes = body.notes;
        return route.fulfill({ json: item || {} });
      }
      if (url.pathname === '/api/stock/items') {
        if (delayedPipe && query.zoneId === 'pipe' && Number(query.limit) < 1000) await new Promise(resolve => setTimeout(resolve, 750));
        let found = [...(records[query.zoneId] || Object.values(records).flat())];
        if (query.withParts === '0') found = found.filter(item => item.materialKind !== 'part' && !item.isProfile);
        if (query.search && catalog) found = found.filter(item => normalize(query.search).split(/\s+/).every(token =>
          token === 'м10' ? item.axes.thread === 'M10' : normalize(item.name).includes(token)));
        else if (query.search) found = found.filter(item => normalize([item.name, item.assortment, item.materialGrade].join(' ')).includes(normalize(query.search)));
        if (query.held === '1' || query.availability === 'in') found = found.filter(item => item.quantity > 0);
        if (query.availability === 'none') found = found.filter(item => item.quantity === 0);
        if (query.ids) found = found.filter(item => query.ids.split(',').includes(item.id));
        if (query.catalogDiameter) found = found.filter(item => item.dims?.diameter === Number(query.catalogDiameter));
        if (query.categoryId) found = found.filter(item => query.categoryId.split(',').includes(item.categoryId || 'none'));
        if (landing) found = found.map(item => ({ ...item, axes: {
          family: item.name.startsWith('Диск') ? 'chem' : 'tool',
          wheelKind: item.name.includes('лепестковый') ? 'Лепестковый' : 'Отрезной',
          outerDiameter: item.id === 'tool-12' ? '230' : '125',
          ...(item.name.includes('отрезной') ? { wheelThickness: item.id === 'tool-12' ? '1.8' : '1.2' } : {}),
          type: item.name.split(' ').slice(0, query.catalogGrouping === 'gallery' ? 1 : 2).join(' ').toLowerCase(),
        } }));
        const catalogResult = catalog || landing ? mockCatalog(found, query) : null;
        if (catalogResult) found = catalogResult.found;
        const field = (query.sort || 'name').replace(/^-/, ''), desc = query.sort?.startsWith('-') ? -1 : 1;
        if (field === 'quantity') found.sort((a, b) => desc * (a.quantity - b.quantity));
        else if (field === 'sectionSize') found.sort((a, b) => desc * ((a.sectionProfile?.widthMm || 0) - (b.sectionProfile?.widthMm || 0)));
        else if (field === 'name') found.sort((a, b) => desc * a.name.localeCompare(b.name));
        else if (query.sort?.startsWith('-')) found.reverse();
        const limit = Number(query.limit || 100), number = Number(query.page || 1), total = found.length;
        return route.fulfill({ json: { items: found.slice((number - 1) * limit, number * limit), total, page: number, limit, counts: { all: total, ok: total },
          ...(catalogResult && query.catalogFacets ? { catalogFacets: catalogResult.facets } : {}) } });
      }
      if (landing && url.pathname === '/api/stock/categories') {
        const items = !query.zoneId || query.zoneId === 'main' ? [{ id: 'tools', name: 'Расходники', total: 14 }] : [];
        return route.fulfill({ json: { items, total: items.length ? 14 : 0 } });
      }
      if (url.pathname === '/api/stock/categories') return route.fulfill({ json: { items: catalog ? [{ id: 'fasteners', name: 'Метизы', total: catalogSamples.length }] : [{ id: 'wood-cat', name: 'Материалы', total: 3 }], total: catalog ? catalogSamples.length : 3 } });
      if (url.pathname === '/api/stock/lookup') return route.fulfill({ json: { items: Object.values(records).flat() } });
      if (url.pathname === '/api/supply/lookups') return route.fulfill({ json: { categories: [{ name: 'Профильная труба' }], units: ['м', 'лист', 'шт'] } });
      if (url.pathname === '/api/categories') return route.fulfill({ json: [{ id: 'wood-cat', name: 'Дерево' }] });
      return route.fulfill({ json: { items: [], counts: {}, metrics: {}, feed: [], week: [] } });
    }
    if (url.pathname === '/app/version.json') return route.fulfill({ json: { v: 'fixture' } });
    if (url.pathname === '/app/fixture.html') return route.fulfill({ contentType: 'text/html', body: '<html><body><div id="fixture"></div></body></html>' });
    const file = url.pathname.slice('/app/'.length) || 'index.html';
    const type = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', woff2: 'font/woff2' }[file.split('.').pop()];
    try { return route.fulfill({ contentType: type || 'application/octet-stream', body: await readFile(new URL(file, root)) }); } catch { return route.fulfill({ status: 404 }); }
  });
  const view = landing ? 'gallery' : kind === 'main' ? 'table&all=1' : kind;
  await page.goto(origin + '/app/#stock?view=' + view);
  return { page, calls, records, errors };
}

test('C346: от типа к подходящим признакам, снятие типа сбрасывает уточнения', async t => {
  const { page, calls, errors } = await fixture(t, { kind: 'main', landing: true, width: 1440 });
  page.setDefaultTimeout(6000);
  await page.goto(origin + '/app/#stock?view=table&categoryId=tools&ft=type:круг&galleryType=круг');
  const rows = page.locator('.ls-main table.list tr[data-i]');
  await rows.nth(12).waitFor();
  await page.locator('.filter-tools').getByRole('button', { name: /^Фильтры/u }).click();
  const panel = page.locator('aside.list-side');
  await panel.getByRole('group', { name: 'Вид', exact: true }).waitFor();
  assert.equal(await panel.locator('[aria-label="Группа товаров"]').count(), 0);
  await panel.getByRole('button', { name: 'Отрезной, позиций: 3' }).click();
  await panel.getByRole('button', { name: '125, позиций: 2', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.ls-main table.list tr[data-i]').length === 2);
  assert.equal(calls.findLast(c => c.query.catalogOuterDiameter)?.query.catalogWheelKind, 'Отрезной');
  await page.waitForSelector('[data-fk="x:outerDiameter"]');
  await panel.locator('[data-fk="x:type"]').click();
  await rows.nth(13).waitFor();
  assert.doesNotMatch(page.url(), /galleryType|wheelKind|outerDiameter/);
  assert.deepEqual(errors, []);
});

test('C340: тип из галереи сохраняет выборку при смене склада и повторном входе', async t => {
  const { page, calls, errors } = await fixture(t, { kind: 'sheet', landing: true, width: 1440 });
  page.setDefaultTimeout(5000);
  const tools = page.locator('.filter-tools');
  const panel = page.locator('aside.list-side');
  await page.getByText('Позиции склада «Листовой материал» списком', { exact: true }).waitFor();
  assert.equal(await panel.isVisible(), false);
  await page.getByText('Основной', { exact: true }).filter({ visible: true }).click();
  await page.getByText('Расходники', { exact: true }).filter({ visible: true }).click();
  await page.getByText('13 позиций', { exact: true }).click();
  const rows = page.locator('.ls-main table.list tr[data-i]');
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await rows.nth(12).waitFor();
    assert.equal(await rows.count(), 13);
    assert.ok((await rows.allTextContents()).every(text => text.includes('Круг')));
    assert.equal(await page.getByRole('button', { name: 'Основной', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await panel.isVisible(), false);
    await tools.getByText('Фильтры · 2').waitFor();
    await tools.getByText('Тип: Круг ×').waitFor();
    await tools.getByText('Расходники ×').waitFor();
    assert.equal(await page.locator('table.list thead').getByText(/Толщина/iu).count(), 0);
  }
  const queries = calls.filter(c => c.path === '/api/stock/items' && c.query.catalogGrouping).map(c => c.query);
  assert.ok(queries.length >= 3);
  for (const q of queries) {
    assert.equal(q.zoneId, 'main');
    assert.equal(q.categoryId, 'tools');
    assert.equal(q.catalogGrouping, 'gallery');
    assert.equal(q.withParts, '0');
    assert.equal(q.catalogFacets, '1');
    if (q.limit !== '1') assert.equal(q.catalogType, 'круг');
  }
  await tools.getByText('Тип: Круг ×').click();
  await rows.nth(13).waitFor();
  assert.doesNotMatch(page.url(), /galleryType/);
  assert.ok(!calls.findLast(c => c.path === '/api/stock/items').query.catalogGrouping);
  await tools.getByText('Сбросить всё').click();
  await tools.getByText('Фильтры', { exact: true }).waitFor();
  await page.goto(origin + '/app/#stock?view=table&categoryId=tools&ft=' + encodeURIComponent('type:круг отрезной'));
  await page.waitForFunction(() => document.querySelectorAll('.ls-main table.list tr[data-i]').length === 3);
  assert.ok((await rows.allTextContents()).every(text => text.includes('Круг отрезной')));
  const full = calls.findLast(c => c.query.catalogType === 'круг отрезной');
  assert.equal(full.query.catalogGrouping, undefined);
  assert.deepEqual(errors, []);
});

// C269: native pipe/sheet проверяются как специализированные сетки в c269-worker-grids.test.mjs.
for (const kind of ['main', 'wood']) for (const theme of ['light', 'dark']) {
  test(kind + ' / ' + theme + ': отдельные колонки, исходные unit и серый известный ноль', async t => {
    const { page, calls, errors } = await fixture(t, { kind, theme });
    const grid = page.locator('table.list').first(); await grid.locator('tbody tr').first().waitFor();
    await page.waitForTimeout(100);
    const rows = grid.locator('tbody tr');
    assert.equal(await rows.count(), samples[kind].length);
    assert.ok(await grid.getByText('Нет в наличии', { exact: true }).count());
    assert.ok(await grid.locator('tr.muted').count());
    const headers = await grid.locator('thead th').allTextContents();
    assert.ok(headers.some(value => value.includes('Ед. учёта')));
    if (kind === 'pipe') {
      assert.equal(headers[0], 'Сортамент / сечение, мм');
      assert.ok(headers.includes('Длина единицы, м'));
      assert.equal(await rows.filter({ hasText: '80×60×3' }).count(), 2);
      assert.ok((await grid.textContent()).includes('Не указано'));
      assert.equal(await grid.getByText('3,33', { exact: true }).count(), 0);
      assert.ok(calls.some(call => call.path === '/api/stock/items' && call.query.sort === 'sectionSize' && call.query.zoneId === 'pipe' && !call.query.held));
    }
    if (kind === 'sheet') {
      assert.ok(headers.includes('Толщина / стенка, мм') && headers.includes('Ширина, мм') && headers.includes('Длина, мм'));
      assert.ok((await grid.locator('tr[data-id="offcut"]').textContent()).includes('шт'));
    }
    if (kind === 'wood') assert.ok(headers.includes('Высота, мм') && headers.includes('Толщина, мм'));
    if (process.env.C242_PROOF_DIR) { await mkdir(process.env.C242_PROOF_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.C242_PROOF_DIR, kind + '-' + theme + '.png'), fullPage: true }); }
    assert.deepEqual(errors, []);
    assert.equal(calls.filter(call => call.method !== 'GET').length, 0);
  });
}

test('native: серверная страница2, sort, поиск нуля и availability до страницы', async t => {
  const { page, calls, errors } = await fixture(t, { many: true });
  await page.locator('table tbody tr:not(.pg-worker-detail)').first().waitFor();
  assert.equal(await page.locator('table tbody tr:not(.pg-worker-detail)').count(), 100);
  await page.getByRole('button', { name: 'Далее', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('table tbody tr:not(.pg-worker-detail)').length === 3);
  assert.deepEqual(await page.locator('.pg-worker [data-material-id]').evaluateAll(rows => rows.map(row => row.dataset.materialId)), ['material-100', 'material-101', 'material-102']);
  await page.getByRole('tab', { name: 'Нет в наличии', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('table tbody tr:not(.pg-worker-detail)').length === 1);
  assert.ok(calls.some(call => call.query.availability === 'none' && call.query.page === '1'));
  await page.getByRole('tab', { name: 'Все', exact: true }).click();
  await page.locator('select[aria-label="Сортировка"]').selectOption('-quantity', { force: true });
  await page.waitForFunction(() => document.querySelector('.pg-worker [data-material-id]')?.dataset.materialId === 'material-102');
  assert.ok(calls.some(call => call.query.sort === '-quantity' && call.query.page === '1'));
  assert.deepEqual(errors, []);
});

test('пересчёт последних строк фильтра наличия возвращает к существующей странице, без ложных штук', async t => {
  const { page, calls, errors } = await fixture(t, { many: true });
  await page.locator('table tbody tr:not(.pg-worker-detail)').first().waitFor();
  await page.getByRole('tab', { name: 'В наличии', exact: true }).click();
  await page.getByRole('button', { name: 'Далее', exact: true }).click();
  await page.locator('[data-material-id="material-101"] input.pg-in').waitFor();
  for (const id of ['material-101', 'material-102']) {
    const amount = page.locator(`[data-material-id="${id}"] input.pg-in`); await amount.fill('0'); await amount.press('Enter');
    await page.locator(`[data-material-id="${id}"]`).waitFor({ state: 'detached' });
  }
  await page.waitForFunction(() => document.querySelectorAll('table tbody tr:not(.pg-worker-detail)').length === 100);
  assert.ok(calls.some(call => call.query.availability === 'in' && call.query.page === '1'));
  assert.deepEqual(calls.filter(call => call.path === '/api/stock/batch').map(call => call.body.lines[0]), [
    { materialId: 'material-101', qty: 0, expected: 101 }, { materialId: 'material-102', qty: 0, expected: 102 },
  ]);
  assert.deepEqual(errors, []);
});

for (const kind of ['pipe', 'sheet', 'wood']) test('P2 / ' + kind + ': сумма5 multiple без inlinecount; material.notes остаётся отдельным свойством', async t => {
  const { page, calls, records, errors } = await fixture(t, { kind, theme: 'dark', countCase: 'multiple' });
  const item = records[kind][0], row = page.locator(kind === 'wood' ? `tr[data-id="${item.id}"]` : `[data-material-id="${item.id}"]`);
  await row.waitFor();
  const count = row.locator('[aria-label^="Фактически"]');
  assert.equal(await count.textContent(), kind === 'pipe' ? '—' : '5');
  assert.equal(await count.evaluate(element => element.tagName), 'SPAN');
  assert.equal(await row.locator('input.pg-in').count(), 0);
  const restriction = 'Несколько мест хранения — пересчёт общего остатка недоступен';
  if (kind === 'pipe') assert.ok((await row.getAttribute('title')).includes(restriction));
  else assert.equal(await row.getByText(restriction, { exact: true }).count(), 1);
  await count.evaluate(element => {
    element.value = '999';
    for (const type of ['input', 'change', 'focus', 'blur']) element.dispatchEvent(new Event(type, { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  if (kind === 'pipe') {
    await row.locator('xpath=..').locator('button[data-worker-row]').click();
    await page.locator(`[data-detail-material-id="${item.id}"] .stat`).filter({ hasText: 'Всего метров' }).getByText('5 м', { exact: true }).waitFor();
  }
  {
    const note = kind === 'pipe' ? page.locator(`[data-detail-material-id="${item.id}"] input.pg-note`) : row.locator('input.pg-note');
    await note.fill('Примечание общего материала');
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith('/stock/items/' + item.id));
    await note.press('Enter'); await saved;
    assert.deepEqual(calls.find(call => call.method === 'PATCH').body, { notes: 'Примечание общего материала' });
  }
  assert.equal(calls.filter(call => call.path === '/api/stock/batch').length, 0);
  assert.equal(item.quantity, 5);
  if (process.env.C242_MULTIPLE_PROOF_DIR && kind === 'pipe') {
    await mkdir(process.env.C242_MULTIPLE_PROOF_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.C242_MULTIPLE_PROOF_DIR, 'multiple-pipe-dark.png'), fullPage: true });
  }
  assert.deepEqual(errors, []);
});

test('P2: отсутствующий или неизвестный countMode failclosed, single без storageitem допускает первый пересчёт', async t => {
  for (const countCase of ['missing', 'unrecognized']) {
    const { page, calls } = await fixture(t, { countCase });
    const row = page.locator('[data-material-id="fully-reserved"]'); await row.waitFor();
    assert.equal(await row.locator('input.pg-in').count(), 0);
    assert.ok((await row.getAttribute('title')).includes('Способ пересчёта не подтверждён — общий остаток доступен только для просмотра'));
    assert.equal(calls.filter(call => call.path === '/api/stock/batch').length, 0);
  }
  const { page, calls } = await fixture(t);
  const input = page.locator('[data-material-id="zero-80"] input.pg-in'); await input.waitFor();
  const counted = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/stock/batch'));
  await input.fill('1'); await input.press('Enter'); await counted;
  assert.deepEqual(calls.find(call => call.path === '/api/stock/batch').body.lines[0], { materialId: 'zero-80', qty: 6, expected: 0 });
  assert.equal(calls.filter(call => call.method === 'POST' && call.path === '/api/stock/items').length, 0);
});

test('нулевая raw номенклатура видима, собственные PDM/профили не возвращаются в складской список', async t => {
  const { page, calls } = await fixture(t, { kind: 'main', excluded: true });
  await page.locator('table tbody tr:not(.pg-worker-detail)[data-i]').first().waitFor();
  assert.equal(await page.locator('table tbody tr:not(.pg-worker-detail)[data-i]').count(), 2);
  const grid = page.locator('table').first();
  assert.equal(await grid.getByText('Сетка для площадки', { exact: true }).count(), 1);
  assert.equal(await grid.getByText('Собственная деталь PDM', { exact: true }).count(), 0);
  assert.equal(await grid.getByText('Профиль справочника', { exact: true }).count(), 0);
  assert.ok(calls.filter(call => call.path === '/api/stock/items').every(call => call.query.withParts === '0' && !call.query.held));
  const old = await page.evaluate(async () => (await (await import('/app/core/stock-list.js')).stockList()).map(item => item.id));
  assert.ok(old.includes('pdm-part')); // Старый общий клиент не получил новый фильтр.
});

test('полная подгрузка не обрезает 10123 позиций; индекс признаков не мутирует общий кэш', async t => {
  const { page, calls } = await fixture(t, { kind: 'main', many: 10123 });
  const result = await page.evaluate(async () => {
    const { catalogueStockList } = await import('/app/core/stock-list.js');
    const items = await catalogueStockList('pipe');
    return { count: items.length, ids: new Set(items.map(item => item.id)).size, last: items.at(-1).id, mutated: items.some(item => Object.hasOwn(item, '_f')) };
  });
  assert.equal(result.count, 10123); assert.equal(result.ids, 10123); assert.equal(result.mutated, false);
  assert.equal(calls.filter(call => call.query.zoneId === 'pipe' && call.query.limit === '1000').length, 11);
});

test('C346: признаки кругов без ложной толщины, без доступа к заявкам нет кнопки поставки', async t => {
  const { page, records } = await fixture(t, { kind: 'main', width: 1024 });
  records.main = [
    { id: 'flap', name: 'Круг лепестковый', wheelSpecs: { wheelKind: 'Лепестковый', outerDiameter: '125', bore: '22,2', grit: 'P40' } },
    { id: 'cut', name: 'Круг отрезной', wheelSpecs: { wheelKind: 'Отрезной', outerDiameter: '125', wheelThickness: '1,2', bore: '22,2' } },
    { id: 'unknown', name: 'Круг без маркировки' },
  ].map(item => ({ ...item, categoryName: 'Расходники', quantity: 0, unit: 'шт', dims: { thickness: 22.2 }, ordered: 2 }));
  await page.goto(origin + '/app/#stock?view=table&ft=type:круг&galleryType=круг');
  await page.reload();
  const rows = page.locator('table.list tbody tr');
  const specs = name => rows.filter({ hasText: name }).locator('td.stock-wheel').textContent();
  assert.equal(await specs('лепестковый'), 'Лепестковый · P40\nØ 125 мм\nПосадка 22,2 мм');
  assert.equal(await specs('отрезной'), 'Отрезной\nØ 125 мм\nТолщина 1,2 мм\nПосадка 22,2 мм');
  assert.equal(await specs('без маркировки'), '—');
  if (process.env.C346_PROOF_DIR) {
    await mkdir(process.env.C346_PROOF_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.C346_PROOF_DIR, 'wheel-1024.png') });
  }
  assert.equal(await page.evaluate(async () => {
    const { stock } = await import('/app/sections/stock.js');
    const { session } = await import('/app/core/api.js');
    const original = session.user;
    try {
      session.user = { ...original, role: 'manager', sections: ['stock'] };
      return stock.list.rowAction({ ordered: 2, free: 0 }).length;
    } finally { session.user = original; }
  }), 0);
});

for (const [width, theme] of [[1024, 'light'], [1024, 'dark'], [1440, 'dark']]) test('C346: Поставка по открытой заявке, без прихода / ' + width + ' ' + theme, async t => {
  const { page, records, calls } = await fixture(t, { kind: 'main', width, theme });
  const open = [{ id: 'one', num: 25, qty: 6, unit: 'шт', statusLabel: 'В работе' }];
  const reads = [];
  await page.route('**/api/stock/items/tool/ordered*', route => {
    reads.push(route.request().method());
    return route.fulfill({ json: { open } });
  });
  Object.assign(records.main[0], { ordered: 6, name: 'Круг лепестковый торцевой для обработки металла 125×22,2 мм P40',
    dims: { thickness: 22.2 }, wheelSpecs: { wheelKind: 'Лепестковый', outerDiameter: '125', bore: '22,2', grit: 'P40' } });
  records.main.push({ id: 'spare', name: 'Резервная позиция', quantity: 3, ordered: 0 });
  await page.reload();
  const row = page.locator('table.list tbody tr', { hasText: 'Круг лепестковый' });
  const supply = row.getByRole('button', { name: 'Поставка', exact: true });
  await supply.waitFor();
  assert.equal(await page.locator('table.list .act').getByText('Поставка', { exact: true }).count(), 1);
  assert.equal(await page.locator('table.list .act').getByText(/Принять/).count(), 0);
  assert.ok(await page.getByRole('button', { name: 'Принять на склад', exact: true }).isVisible());
  assert.ok(await row.getByRole('button', { name: 'Выдать', exact: true }).isVisible());
  assert.ok(await page.locator('table.list .act').getByText('Забронировать', { exact: true }).isVisible());
  assert.match(await row.textContent(), /Посадка 22,2 мм/);
  assert.equal((await row.textContent()).match(/22,2/g).length, 2); // название + посадка, без ложной толщины
  assert.equal(await row.locator('.stock-name span').evaluate(el => getComputedStyle(el).webkitLineClamp), '4');
  for (const action of await page.locator('table.list .act button').all()) {
    assert.ok(await action.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.right - 4, r.y + r.height / 2));
    }), 'Правая граница действия должна быть видна без прокрутки');
  }
  if (process.env.C346_PROOF_DIR) {
    await mkdir(process.env.C346_PROOF_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.C346_PROOF_DIR, 'supply-' + width + '-' + theme + '.png') });
  }
  if (width === 1024) {
    open.push({ id: 'two', num: 26, qty: 2, unit: 'уп', statusLabel: 'Оплачено' });
    await supply.click();
    await page.getByRole('combobox', { name: 'Открытая заявка' }).selectOption('two');
    await page.getByRole('button', { name: 'Открыть заявку', exact: true }).click();
  } else await supply.click();
  await page.waitForURL(url => url.hash === '#requests?open=' + (width === 1024 ? 'two' : 'one'));
  assert.deepEqual(reads, ['GET']);
  assert.deepEqual(calls.filter(c => /^\/api\/(stock|supply)\//.test(c.path) && c.method !== 'GET'), []);
});

test('основные колонки выбираются по полному scope, стабильны при подгрузке; missing размеры не скрываются', async t => {
  const { page } = await fixture(t, { kind: 'main', mixedMain: true });
  await page.locator('table tbody tr:not(.pg-worker-detail)[data-i]').first().waitFor();
  const first = await page.locator('table thead th').allTextContents();
  assert.ok(first.includes('Ширина, мм')); assert.ok(first.includes('Высота, мм'));
  assert.equal(await page.getByText('Я-брус', { exact: true }).count(), 0);
  await page.locator('.table-wrap').first().evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.waitForFunction(() => document.querySelectorAll('tr[data-i]').length === 31);
  assert.deepEqual(await page.locator('table thead th').allTextContents(), first);
  const missing = await fixture(t, { kind: 'main', unknownSize: true });
  await missing.page.evaluate(async () => (await import('/app/core/router.js')).patch({ categoryId: 'missing-size' }));
  await missing.page.getByRole('columnheader', { name: 'Размеры', exact: true }).waitFor();
  const missingSize = missing.page.getByText('Размеры не указаны', { exact: true });
  await missingSize.waitFor();
  assert.equal(await missingSize.count(), 1);
});

test('форма металла хранит W/H/D отдельно; частичная смена длины не обнуляет ширину профиля', async t => {
  const { page } = await fixture(t);
  const result = await page.evaluate(async () => {
    const { metalInitial, metalBody } = await import('/app/sections/metal.js');
    const start = { categoryName: 'Профильная труба', unit: 'м', assortment: '100×50×2', dims: { length: 6000, width: 100, height: 50, thickness: 2, depth: 7 } };
    const values = { ...start, ...metalInitial(start), lengthM: 12 };
    const inferred = { ...start, dims: { thickness: 2, length: 6000 }, sectionProfile: { state: 'complete', widthMm: 100, heightMm: 50 } };
    return { pipe: metalBody(values, { wasKind: 'pipe', previous: start }), sheet: metalBody({ categoryName: 'Лист', unit: 'лист', lengthM: 2.5, widthM: 1.25, thickness: 3 }), unrelated: metalBody({ categoryName: 'Инструмент', unit: 'шт' }),
      inferred: metalBody({ ...inferred, ...metalInitial(inferred) }, { wasKind: 'pipe', previous: inferred }) };
  });
  assert.deepEqual(result.pipe.dims, { length: 12000 });
  assert.ok(!Object.hasOwn(result.pipe.dims, 'depth'));
  assert.deepEqual(result.sheet.dims, { length: 2500, width: 1250, thickness: 3 });
  assert.deepEqual(result.unrelated, {});
  assert.deepEqual(result.inferred.dims, {});
});

for (const theme of ['light', 'dark']) test('основная таблица: четыре зоны, columnsFor и default sort после query / ' + theme, async t => {
  const { page, calls, errors } = await fixture(t, { kind: 'main', theme });
  await page.locator('table tbody tr:not(.pg-worker-detail)').first().waitFor();
  assert.equal(await page.getByRole('columnheader', { name: 'Ширина, мм', exact: true }).count(), 0);
  const original = await page.evaluate(async () => (await import('/app/sections/stock.js')).stock.list.columns.map(column => column.key));
  for (const kind of ['pipe', 'sheet', 'wood']) {
    await page.getByRole('button', { name: zones.find(zone => zone.id === kind).name, exact: true }).click();
    const expected = kind === 'pipe' ? 'Сортамент / сечение, мм' : kind === 'sheet' ? 'Толщина / стенка, мм' : 'Высота, мм';
    await page.waitForFunction(label => [...document.querySelectorAll('table thead th')].some(header => header.textContent.startsWith(label)), expected);
    await page.waitForFunction(expected => document.querySelectorAll('table tbody tr:not(.pg-worker-detail)[data-i]').length === expected, samples[kind].length);
    const headers = await page.locator('table thead th').allTextContents();
    assert.ok(headers.some(label => label.startsWith(expected)));
    assert.ok(calls.some(call => call.query.zoneId === kind && call.query.sort === ({ pipe: 'sectionSize', sheet: 'sheetSize', wood: 'woodSize' }[kind]) && Number(call.query.limit) < 1000));
    if (kind === 'pipe') {
      // C266: панель фильтров может быть закрыта, труба свёрнута — открыть и раскрыть
      const filters = page.getByRole('button', { name: /^Фильтры/ });
      if (await filters.count()) await filters.click();
      await page.locator('[data-fk="g:pipe"]').click({ force: true });
      await page.waitForFunction(() => document.querySelector('.ff-inline')?.textContent.includes('80×60×3'));
      assert.equal(calls.filter(call => call.query.zoneId === 'pipe' && call.query.limit === '1000').length, 1);
    }
    if (process.env.C242_PROOF_DIR) await page.screenshot({ path: path.join(process.env.C242_PROOF_DIR, 'main-zone-' + kind + '-' + theme + '.png'), fullPage: true });
  }
  const after = await page.evaluate(async () => (await import('/app/sections/stock.js')).stock.list.columns.map(column => column.key));
  assert.deepEqual(after, original);
  assert.deepEqual(errors, []);
});

test('поздний ответ прежней зоны не возвращает старые колонки/строки; явный sort=name сохраняется', async t => {
  const { page, calls, errors } = await fixture(t, { kind: 'main', delayedPipe: true });
  await page.locator('table tbody tr:not(.pg-worker-detail)').first().waitFor();
  await page.getByRole('button', { name: 'Трубы', exact: true }).click();
  for (let attempt = 0; attempt < 50 && !calls.some(call => call.query.zoneId === 'pipe' && Number(call.query.limit) < 1000); attempt++) await page.waitForTimeout(10);
  await page.getByRole('button', { name: 'Листовой материал', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('table thead th')].some(header => header.textContent.startsWith('Толщина / стенка, мм')));
  await page.waitForTimeout(900);
  assert.equal(await page.locator('table tbody tr:not(.pg-worker-detail)[data-i]').count(), 3);
  assert.equal(await page.getByRole('columnheader', { name: 'Сортамент / сечение, мм', exact: true }).count(), 0);
  await page.evaluate(async () => { const { patch } = await import('/app/core/router.js'); patch({ sort: 'name' }); });
  await page.waitForTimeout(100);
  assert.ok(calls.some(call => call.query.zoneId === 'sheet' && call.query.sort === 'name'));
  assert.deepEqual(errors, []);
});

test('полный каталог и held имеют разные scope-кэши; нулевой lookup нормализует размеры', async t => {
  const { page, calls } = await fixture(t);
  const result = await page.evaluate(async () => {
    const { catalogueStockList, heldStockList, resetStock, stockLookup } = await import('/app/core/stock-list.js');
    const { normSearch } = await import('/app/core/facets.js');
    const { session } = await import('/app/core/api.js');
    resetStock();
    const [all, repeated, held] = await Promise.all([catalogueStockList('pipe'), catalogueStockList('pipe'), heldStockList('pipe')]);
    const lookup = await stockLookup();
    session.user = { ...session.user, warehouseIds: ['changed-scope'] };
    await catalogueStockList('pipe');
    return { all: all.length, same: all === repeated, held: held.length, zero: lookup.filter(item => normSearch(item.name).includes(normSearch('80 х 60 x 3,0'))).length };
  });
  assert.deepEqual(result, { all: 5, same: true, held: 4, zero: 2 });
  assert.ok(calls.some(call => call.query.held === '1'));
  assert.ok(calls.filter(call => call.path === '/api/stock/items' && call.query.limit === '1000' && !call.query.held).length >= 2);
});

if (process.env.C318_BASELINE_ASSETS) {
  test('C318 base: при М10 типы скрыты до раскрытия панели и группы', async t => {
    const { page } = await fixture(t, { kind: 'main', catalog: true, width: 1440 });
    const tools = page.locator('.filter-tools');
    await tools.getByRole('button', { name: /^Фильтры/u }).click();
    await page.locator('.ls-list').getByRole('button', { name: /^Метизы/u }).click();
    const search = tools.getByRole('textbox', { name: 'Поиск', exact: true });
    await search.fill('М10');
    await search.press('Enter');
    const type = page.getByRole('button', { name: /^Тип\s*(?:[7-9]|1\d)/u });
    await type.waitFor();
    assert.equal(await type.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.getByRole('group', { name: 'Группа товаров', exact: true }).count(), 0);
    if (process.env.C318_PROOF_DIR) await page.screenshot({ path: path.join(process.env.C318_PROOF_DIR, 'stock-before-1440-light.png') });
  });
}

if (!process.env.C318_BASELINE_ASSETS) {
  test('C318: старый признак диаметра сохраняет значения за прежней границей 40', async t => {
    const { page, calls } = await fixture(t, { kind: 'main', width: 1440, manyDiameters: true });
    page.setDefaultTimeout(5000);
    await page.locator('.filter-tools').getByRole('button', { name: /^Фильтры/u }).click();
    const group = page.locator('.ff-inline .ff-group').filter({ has: page.locator('[data-fk="g:diameter"]') });
    await group.locator('[data-fk="g:diameter"]').click();
    await group.getByRole('button', { name: 'Ещё 21', exact: true }).click();
    await group.getByRole('button', { name: '45 — позиций: 1', exact: true }).waitFor();
    await group.getByRole('textbox', { name: 'Найти: Диаметр, мм', exact: true }).fill('45');
    await group.getByRole('button', { name: '44 — позиций: 1', exact: true }).waitFor({ state: 'hidden' });
    await group.getByRole('button', { name: '45 — позиций: 1', exact: true }).click();
    await page.locator('.ls-main table.list td').getByText('Пруток диаметром 45 мм', { exact: true }).waitFor();
    assert.ok(calls.some(({ query }) => query.catalogDiameter === '45' && !query.ids));
  });
}

for (const [width, theme] of process.env.C318_BASELINE_ASSETS ? [] : [[1440, 'light'], [1024, 'dark']]) {
  test(`C318: каскад Метизы → Гайки и поиск М10 · ${width} ${theme}`, async t => {
    const { page, calls, errors } = await fixture(t, { kind: 'main', catalog: true, width, theme });
    page.setDefaultTimeout(5000);
    const proof = name => process.env.C318_PROOF_DIR && page.screenshot({ path: path.join(process.env.C318_PROOF_DIR, `stock-${name}-${width}-${theme}.png`) });
    const filters = page.locator('.filter-tools').getByRole('button', { name: /^Фильтры/u });
    const search = page.locator('.filter-tools').getByRole('textbox', { name: 'Поиск', exact: true });
    const families = page.getByRole('group', { name: 'Группа товаров', exact: true });
    const scope = page.locator('.ls-main table.list');
    const nut934 = scope.getByText('Шестигранная гайка М10 DIN 934', { exact: false }).first();
    const nut985 = scope.getByText('Гайка самоконтрящаяся М10 DIN 985', { exact: false }).first();
    const nut = families.getByRole('button', { name: 'Гайки, позиций: 4', exact: true });
    const category = page.locator('.ls-list').getByRole('button', { name: /^Метизы/u });
    const categoryTag = page.locator('.ls-tile-tag').getByRole('button', { name: /^Метизы\s*×$/u });
    await filters.click();
    await category.click();
    await filters.click();
    await nut.waitFor();
    assert.equal(await categoryTag.count(), 1);
    assert.equal(await page.locator('.filter-tools').getByRole('button', { name: /^Метизы\s*×$/u }).count(), 1);
    assert.equal(await page.getByRole('group', { name: 'Резьба', exact: true }).count(), 0);
    await nut.click();
    assert.equal(await nut.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-fk="x:family"]').count(), 0);
    const thread = page.getByRole('group', { name: 'Резьба', exact: true }).getByRole('button', { name: /^[MМ]10, позиций: 2$/u });
    await thread.click();
    const standard = page.getByRole('group', { name: 'Стандарт', exact: true });
    const names = async () => (await standard.getByRole('button').allTextContents()).map(text => text.replace(/✓/gu, ''));
    await standard.getByRole('button', { name: /DIN 934/u }).waitFor();
    const first = await names();
    await standard.getByRole('button', { name: /DIN 985/u }).click();
    // До ответа в таблице ещё видны обе гайки. Ждём обновления строк после выбора стандарта.
    await nut934.waitFor({ state: 'hidden' });
    await nut985.waitFor();
    assert.equal(await nut934.count(), 0);
    assert.equal(await page.getByRole('group', { name: 'Длина, мм', exact: true }).count(), 0);
    await families.getByRole('button', { name: 'Болты и анкеры, позиций: 45', exact: true }).click();
    const lengths = page.getByRole('group', { name: 'Длина, мм', exact: true });
    await lengths.getByRole('button', { name: '15, позиций: 1', exact: true }).waitFor();
    await proof('long-bolts');
    const more = page.getByRole('button', { name: 'Ещё 38', exact: true });
    const sizeSearch = page.getByRole('textbox', { name: 'Найти: Длина, мм', exact: true });
    assert.equal(await lengths.getByRole('button').count(), 7);
    assert.equal(await sizeSearch.count(), 0);
    await more.press('Enter');
    assert.ok(await sizeSearch.evaluate(el => el === document.activeElement));
    assert.equal(await lengths.getByRole('button').count(), 45);
    await sizeSearch.fill('10000');
    await page.getByRole('status').getByText('Значений не найдено').waitFor();
    await sizeSearch.fill('59');
    await lengths.getByRole('button', { name: '59, позиций: 1', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Свернуть', exact: true }).press('Enter');
    assert.ok(await more.evaluate(el => el === document.activeElement));
    assert.equal(await lengths.getByRole('button').count(), 7);
    assert.ok(calls.some(({ query }) => query.catalogFamily === 'bolt' && query.catalogThread === 'M10' && !query.catalogStandard));
    const selected = page.getByRole('group', { name: 'Выбранные признаки', exact: true });
    await families.getByRole('button', { name: 'Болты и анкеры, позиций: 45', exact: true }).press('Enter');
    await selected.getByRole('button', { name: /Резьба/u }).click();
    await search.fill('М10');
    await search.press('Enter');
    const direct = families.getByRole('button', { name: 'Гайки, позиций: 2', exact: true });
    await direct.waitFor();
    const visible = await direct.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    });
    assert.equal(visible, true);
    const gap = await page.locator('.k-filter-quick').evaluate(el =>
      el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
    assert.ok(gap > 0 && gap <= 12, `Быстрые группы стоят отдельно от поиска: ${gap}px`);
    await proof('m10');
    await direct.click();
    await standard.getByRole('button', { name: /DIN 934/u }).waitFor();
    assert.deepEqual(await names(), first);
    await proof('nuts');
    await filters.click();
    assert.equal(await categoryTag.count(), 1);
    assert.equal(await page.locator('aside.list-side').getByRole('button', { name: /^Метизы\s*×$/u }).count(), 1);
    assert.equal(await page.locator('aside.list-side .ls-list').getByRole('button', { name: /^Метизы/u }).count(), 0);
    assert.equal(await page.locator('.filter-tools').getByRole('button', { name: /^Метизы\s*×$/u }).count(), 0);
    const longType = page.locator('aside.list-side').getByRole('button', { name: /гайка самоконтрящаяся/i });
    await longType.waitFor();
    assert.ok(await longType.evaluate(el => {
      const box = el.getBoundingClientRect();
      const pane = el.closest('aside').getBoundingClientRect();
      return box.left >= pane.left && box.right <= pane.right;
    }), 'длинная кнопка типа видна вместе с рамкой');
    await proof('nuts-panel');
    await filters.click();
    await search.fill('неизвестный материал');
    await search.press('Enter');
    const emptyFamily = families.getByRole('button', { name: 'Гайки, позиций: 0', exact: true });
    await emptyFamily.waitFor();
    assert.equal(await emptyFamily.getAttribute('aria-pressed'), 'true');
    await emptyFamily.press('Enter');
    await page.waitForFunction(() => !location.hash.includes('family'));
    await search.fill('гайка м10');
    await search.press('Enter');
    await scope.waitFor();
    await nut934.waitFor();
    await nut985.waitFor();
    assert.equal(await scope.locator('tr[data-i]').count(), 2);
    await nut985.click();
    await page.locator('.drawer').waitFor();
    assert.ok(calls.some(({ path }) => path === '/api/stock/items/nut-985'));
    await page.goBack();
    await nut985.waitFor();
    await categoryTag.click();
    await page.waitForFunction(() => !location.hash.includes('categoryId='));
    assert.equal(await search.inputValue(), 'гайка м10');
    assert.equal(await categoryTag.count(), 0);
    await page.getByRole('button', { name: 'Сбросить всё', exact: true }).click();
    assert.equal(await search.inputValue(), '');
    assert.ok(calls.filter(({ path }) => path === '/api/stock/items').every(({ query }) => !query.ids));
    assert.deepEqual(errors, []);
  });
}
