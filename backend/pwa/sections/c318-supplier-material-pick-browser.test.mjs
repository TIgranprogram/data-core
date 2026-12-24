import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';

const tools = process.env.C318_DEPS_ROOT ? pathToFileURL(resolve(process.env.C318_DEPS_ROOT, 'tools') + '/') : new URL('../../../tools/', import.meta.url);
const { chromium } = await import(new URL('design-checks/node_modules/playwright-core/index.mjs', tools));
const { findBrowser } = await import(new URL('browser-path.mjs', tools));
const origin = 'http://qa-c318-supplier-picker.invalid';
const assets = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const item = (id, name, article) => ({ id, name, article, categoryName: 'Метизы', unit: 'шт', quantity: 5 });
const nuts = Array.from({ length: 44 }, (_, i) => item('nut-' + i, 'Гайка М10 DIN 934', 'NUT-' + i));
const target = nuts[38];
const bolt = item('bolt-1', 'Болт М10×30', 'BOLT-1');
const stale = item('old', 'Устаревший ответ', 'OLD-1');
const btn = (host, name) => host.getByRole('button', { name, exact: typeof name === 'string' });
const list = (items, total = items.length) => ({ items, page: 1, limit: 30, total });
const offer = { id: 'offer-1', kind: 'offer', supplierId: 'vendor', supplierName: 'Учебный поставщик',
  article: 'OFFER-1', name: 'Шестигранная гайка поставщика', unit: 'шт', note: 'Исходное примечание' };
const race = () => Promise.withResolvers();
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const user = { id: 'supplier-tester', role: 'manager', sections: ['requests', 'stock', 'suppliercatalog'], canMoney: true };
  const writes = [], errors = [], queries = [];
  const delays = new Map();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try {
        return await route.fulfill({ contentType: mime[extname(file)] || (file === 'index.html' ? 'text/html' : 'application/octet-stream'),
          body: await readFile(new URL(file, assets)) });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/catalog/items/' + offer.id) {
      if (req.method() === 'GET') return route.fulfill({ json: offer });
      const body = req.postDataJSON();
      writes.push(body);
      return route.fulfill({ json: { ...offer, ...body, materialName: target.name } });
    }
    if (path === '/api/stock/items') {
      const q = Object.fromEntries(url.searchParams);
      queries.push(q);
      const old = delays.get(q.search);
      if (old) { old.started.resolve(); await old.release.promise; }
      const candidates = old ? [stale] : q.search === 'М10' ? [...nuts, bolt] : [];
      const family = q.catalogFamily;
      const isBolt = it => it === bolt;
      const filtered = !family ? candidates : candidates.filter(it => isBolt(it) === (family === 'bolt'));
      const pageNo = Number(q.page), limit = Number(q.limit);
      const familyCounts = [{ id: 'nut', label: 'Гайки', count: candidates.filter(it => !isBolt(it)).length },
        { id: 'bolt', label: 'Болты и анкеры', count: candidates.filter(isBolt).length }].filter(v => v.count);
      await route.fulfill({ json: { ...list(filtered.slice((pageNo - 1) * limit, pageNo * limit), filtered.length),
        catalogFacets: { family: familyCounts, thread: [], type: [], length: [], pitch: [], standard: [] } } });
      old?.finished.resolve();
      return;
    }
    if (path === '/api/client-errors/events') errors.push(req.postDataJSON());
    else if (req.method() !== 'GET') writes.push({ path, method: req.method() });
    return route.fulfill({ json: list([]) });
  });
  const open = async () => {
    await page.goto(origin + '/app/#suppliercatalog?open=' + offer.id);
    const dialog = page.getByRole('dialog');
    await btn(dialog, 'Изменить предложение').click();
    await dialog.getByLabel('Поиск по складу', { exact: true }).waitFor();
    return dialog;
  };
  return { page, open, writes, queries, errors, defer: q => {
    const signals = { started: race(), release: race(), finished: race() };
    delays.set(q, signals);
    return signals;
  } };
}

async function shot(page, name) {
  const dir = process.env.C318_PICKER_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}

async function rowAppearance(option) {
  return option.evaluate(button => {
    const row = button.closest('[data-k="row"]');
    const rgb = color => color.match(/[\d.]+/g).map(Number);
    const luminance = color => rgb(color).slice(0, 3).map(n => n / 255)
      .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
      .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (foreground, background) => {
      const [dark, light] = [foreground, background].map(luminance).sort((a, b) => a - b);
      return (light + 0.05) / (dark + 0.05);
    };
    const background = node => {
      const color = getComputedStyle(node).backgroundColor;
      return rgb(color)[3] === 0 && node.parentElement ? background(node.parentElement) : color;
    };
    const { color, outlineColor, outlineWidth, outlineStyle } = getComputedStyle(button);
    return {
      article: contrast(getComputedStyle(row.querySelector('small')).color, background(row)),
      action: contrast(color, background(button)),
      focus: contrast(outlineColor, background(row)),
      outlineWidth: parseFloat(outlineWidth),
      outlineStyle,
      fullWidth: Math.abs(row.clientWidth - row.parentElement.clientWidth) <= 1,
    };
  });
}
for (const [theme, width] of [['light', 1440], ['dark', 1024]]) {
  test('C318 · привязка предложения · страницы, группы, точный ID · ' + theme, async t => {
    const { page, open, writes, queries, errors } = await fixture(t, theme, width);
    const dialog = await open();
    const search = dialog.getByLabel('Поиск по складу', { exact: true });
    const note = dialog.getByLabel('Примечание', { exact: true });
    await note.fill('Изменение не должно потеряться');
    await search.fill('М10');
    const nutFilter = btn(dialog.getByRole('group', { name: 'Группа товаров' }), /^Гайки.*44$/u);
    await nutFilter.press('Enter');
    await btn(dialog, /NUT-29(?:\s|$)/).waitFor();
    assert.equal(await btn(dialog, /NUT-38(?:\s|$)/).count(), 0);
    await btn(dialog, 'Следующие позиции').press('Enter');
    const farOption = btn(dialog, /NUT-38(?:\s|$)/);
    await farOption.waitFor();
    const focused = btn(dialog, /NUT-30(?:\s|$)/);
    assert.equal(await focused.evaluate(el => el === document.activeElement), true);
    const appearance = await rowAppearance(focused);
    assert.ok(appearance.article >= 4.5 && appearance.action >= 4.5 && appearance.focus >= 3, JSON.stringify(appearance));
    assert.ok(appearance.fullWidth && appearance.outlineWidth >= 2 && appearance.outlineStyle === 'solid', JSON.stringify(appearance));
    t.diagnostic(JSON.stringify({ theme, ...appearance }));
    await shot(page, 'c318-supplier-picker-' + theme);

    await btn(dialog, /^Болты и анкеры/).click();
    await btn(dialog, /BOLT-1/).waitFor();
    assert.equal(await farOption.count(), 0);
    await search.press('Escape');
    assert.equal(await btn(dialog, /BOLT-1/).count(), 0);
    assert.equal(await note.inputValue(), 'Изменение не должно потеряться');

    await search.fill('М10');
    await nutFilter.click();
    await btn(dialog, /NUT-29(?:\s|$)/).waitFor();
    await search.focus();
    await search.press('ArrowDown');
    const firstOption = btn(dialog, /NUT-0(?:\s|$)/);
    assert.equal(await firstOption.evaluate(el => el === document.activeElement), true);
    await firstOption.press('End');
    assert.equal(await btn(dialog, /NUT-29(?:\s|$)/).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Tab');
    assert.equal(await btn(dialog, 'Следующие позиции').evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Enter');
    await farOption.press('Enter');
    await dialog.getByText('Выбрано: ' + target.name + ' · ' + target.article, { exact: true }).waitFor();
    assert.deepEqual(writes, []);
    const patched = page.waitForResponse(response => response.request().method() === 'PATCH');
    await btn(dialog, 'Сохранить').click();
    await patched;
    assert.equal(writes.length, 1);
    assert.equal(writes[0].materialId, target.id);
    assert.equal(writes[0].note, 'Изменение не должно потеряться');
    assert.ok(queries.every(q => q.limit === '30' && q.catalogFacets === '1' && q.search === 'М10'));
    assert.ok(queries.some(q => q.catalogFamily === 'nut' && q.page === '2'));
    assert.equal(queries.filter(q => !q.catalogFamily).length, 2, 'каждый ввод запускает ровно один запрос');
    assert.deepEqual(errors, []);
  });
}

test('C318 · привязка предложения · запоздавший ответ после ввода, очистки и закрытия', async t => {
  const { page, open, defer, writes, errors } = await fixture(t, 'light', 1440);
  let dialog = await open();
  const search = dialog.getByLabel('Поиск по складу', { exact: true });
  for (const [old, action] of [
    ['старый ввод', async () => { await search.fill('М10'); await btn(dialog, /^Гайки/).waitFor(); }],
    ['старая очистка', async () => { await search.press('Escape'); }],
    ['старое закрытие', async () => { await btn(dialog, 'Закрыть').click(); }],
  ]) {
    const pending = defer(old);
    await search.fill(old);
    await pending.started.promise;
    await action();
    pending.release.resolve();
    await pending.finished.promise;
    assert.equal(await btn(page, /OLD-1/).count(), 0);
  }
  dialog = await open();
  assert.equal(await btn(dialog, /OLD-1/).count(), 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C366 · связь со складом сохраняет выбранную длину после запоздалого ответа', { timeout: 30000 }, async t => {
  const { page, open, writes, errors } = await fixture(t, 'soft', 1366);
  const materials = [30, 40].map(length => ({
    ...item('bolt-' + length, 'Болт М10', null), assortment: 'М10×' + length, dims: { length },
  }));
  const control = [
    { ...item('full', 'Болт М10x50', null), assortment: 'М10×50', dims: { length: 50 } },
    { ...item('dims', 'Болт М10', null), dims: { length: 60 } },
  ];
  const started = race(), release = race();
  await page.route('**/api/stock/items?*', async route => {
    const size = new URL(route.request().url()).searchParams.get('catalogLength');
    if (size === '30') { started.resolve(); await release.promise; }
    const rows = [...materials, ...control].filter(it => !size || String(it.dims.length) === size);
    const length = ['30', '40', '50', '60'].map(id => ({ id, label: id, count: 1 }));
    await route.fulfill({ json: { ...list(rows), catalogFacets: {
      family: [{ id: 'bolt', label: 'Болты', count: 4 }], length, thread: [], type: [], pitch: [], standard: [],
    } } });
  });
  const dialog = await open();
  const search = dialog.getByLabel('Поиск по складу', { exact: true });
  const options = btn(dialog, /^Выбрать: Болт/);
  await search.fill('Болт');
  await options.nth(3).waitFor();
  const labels = await options.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
  assert.deepEqual(labels, ['Выбрать: Болт М10×30', 'Выбрать: Болт М10×40',
    'Выбрать: Болт М10x50', 'Выбрать: Болт М10 · длина 60 мм']);
  await dialog.locator('[data-fk="v:length:30"]').click();
  await started.promise;
  assert.equal(await options.count(), 0);
  await search.fill('Бол');
  await options.nth(3).waitFor();
  await dialog.locator('[data-fk="v:length:40"]').click();
  await options.first().waitFor();
  const late = page.waitForResponse(r => new URL(r.url()).searchParams.get('catalogLength') === '30');
  release.resolve();
  await (await late).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await options.count(), 1);
  await btn(dialog, labels[1]).click();
  await dialog.getByText('Выбрано: Болт М10×40', { exact: true }).waitFor();
  const saved = page.waitForResponse(r => r.request().method() === 'PATCH');
  await btn(dialog, 'Сохранить').click();
  await saved;
  assert.equal(writes.length, 1);
  assert.equal(writes[0].materialId, 'bolt-40');
  assert.deepEqual(errors, []);
});
