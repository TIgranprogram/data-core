import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4392';
const assets = new URL('../', import.meta.url);
const log = new URL('../../../tools/logs/c350/ui/', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const id = '1'.repeat(24);
const planHash = 'f'.repeat(64);
const plan = [
  ['9', 'Скамья со спинкой', 'create', 'Совпадений нет'],
  ['9', 'Скамья без спинки', 'link', 'Полное совпадение', 'СК-1001'],
  ['10', 'Скамья парковая', 'review', 'Есть похожие изделия'],
  ['11', 'Урна', 'bound', 'Уже выбрано в проекте', 'УР-0001'],
  ['33', 'Навес', 'create', 'Совпадений нет'],
].map(([sourceNo, name, action, reason, sku], i) => ({ sourceKey: 'key-' + i, sourceNo, name, action, reason, sku }));
const initial = {
  id, version: 7, revision: 1, title: 'Парк у реки', customer: 'Дирекция парка', companies: [], documents: [],
  issues: ['Проверьте позиции'], lines: plan.map((line, i) => ({ ...line, description: 'Длина ' + (1800 + i * 100) + ' мм',
    review: line.sourceNo === '33' ? 'АНАЛОГ · Размеры расходятся. В оригинале 2200 мм, у аналога 3000 мм.' : '',
    quantity: 1, unit: 'шт', issues: ['Цена'] })),
};

test('Каталог из КП · разные №9, пропуски, отмена, отказ, конфликт, перечитывание и права', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(6500);
  const user = { id: '2'.repeat(24), role: 'manager', sections: ['offers', 'products'], canMoney: true };
  const product = { id: '4'.repeat(24), status: 'draft', name: 'Скамья у реки', sku: 'КП-0001', draftPhoto: true, photos: [] };
  const photos = [];
  const downloads = [];
  const companies = ['ССЮ', 'СИЮ', 'Приват-деал'].map((name, i) => ({
    companyId: String(5 + i).repeat(24), name, total: 500, markupPct: 0, canApprove: true,
    template: { layout: 'compact', photoSide: 'right', accent: '#245182', fontSize: 9 },
  }));
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    ctx.fillStyle = '#d7e6ea';
    ctx.fillRect(0, 0, 300, 150);
    ctx.fillStyle = '#984f25';
    for (const rect of [[45, 37, 210, 26], [35, 75, 230, 15], [55, 90, 14, 30], [231, 90, 14, 30]]) ctx.fillRect(...rect);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  let project = structuredClone(initial), status = 400, reads = 0;
  const writes = [], errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(user => {
    if (!localStorage.getItem('dca_user')) localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    const base = '/api/offers/projects/' + id;
    if (path === '/api/offers/companies') return route.fulfill({ json: { items: companies.map(f => ({ id: f.companyId, name: f.name })) } });
    if (['/preview-excel', '/preview-pdf', '/zip'].some(s => path === base + s)) {
      downloads.push([req.method(), path.slice(base.length), Object.fromEntries(url.searchParams)]);
      return route.fulfill({ contentType: 'application/octet-stream', body: 'fixture' });
    }
    if (path === '/api/showcase/' + product.id + '/draft-photo') {
      photos.push([url.search, req.headers().authorization === 'Bearer local-fixture']);
      if (photos.length === 1) return route.fulfill({ status: 403, json: { message: 'Фото недоступно' } });
      return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg, 'base64') });
    }
    if (path === '/api/showcase/' + product.id) return route.fulfill({ json: product });
    if (path === base + '/product-drafts') {
      if (req.method() === 'GET') {
        reads++;
        const items = plan.map((item, i) => project.lines[i].productId ? { ...item, action: 'bound' } : item);
        return route.fulfill({ json: { version: project.version, planHash, items } });
      }
      assert.equal(req.method(), 'POST');
      writes.push(req.postDataJSON());
      if (status !== 200) return route.fulfill({ status, json: { message: status === 409 ? 'Проект изменился' : 'Позиция недоступна' } });
      project.version++;
      project.lines[1].productId = '4'.repeat(24);
      project.lines[1].article = 'СК-1001';
      return route.fulfill({ json: project });
    }
    if (path === base) return route.fulfill({ json: project });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 100, counts: {}, facets: {} } });
  });
  await mkdir(log, { recursive: true });
  const btn = name => page.getByRole('button', { name, exact: true });
  const preview = btn('Проверить позиции для каталога'), submit = btn('Обработать выбранные');
  const table = page.getByRole('table', { name: 'Сверка с каталогом продукции' });
  const picks = table.getByRole('checkbox');
  const href = origin + '/app/#offers?of=offerproject&open=' + id;
  await page.goto(href);
  await preview.waitFor();
  assert.equal(reads, 0);
  await preview.click();
  await table.waitFor();
  assert.equal(await picks.count(), 3);
  assert.equal(await picks.last().isChecked(), false);
  await table.getByText('Есть замечание').click();
  const remark = table.getByText(initial.lines[4].review, { exact: true });
  await remark.scrollIntoViewIfNeeded();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL('review-' + theme + '.png', log)) });
  }
  await picks.last().check();
  assert.ok(await picks.last().isChecked());
  await picks.last().uncheck();
  await table.getByText('Есть замечание').click();
  assert.match(await table.innerText(), /Есть похожие изделия/);
  await table.getByText('Скамья без спинки').click();
  await table.getByText('Длина 1900 мм').waitFor();
  await table.getByText('Скамья без спинки').click();
  await picks.first().uncheck();
  await picks.nth(1).uncheck();
  assert.ok(await submit.isDisabled());
  await picks.nth(1).check();
  await submit.scrollIntoViewIfNeeded();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const bounds = await table.boundingBox();
    assert.ok(bounds.y > 0 && bounds.y + bounds.height < 900 && bounds.x + bounds.width < 1440);
    await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL(theme + '.png', log)) });
  }
  await submit.click();
  await btn('Отмена').click();
  assert.equal(writes.length, 0);
  for (status of [400, 409]) {
    await submit.click();
    await btn('Подтвердить').click();
    if (status === 400) {
      await page.getByText('Позиция недоступна', { exact: false }).first().waitFor();
      assert.equal(await picks.first().isChecked(), false);
      assert.ok(await picks.nth(1).isChecked());
    }
  }
  await btn('Перечитать проект').waitFor();
  assert.equal(await submit.count(), 0);
  await btn('Перечитать проект').click();
  await preview.click();
  await picks.first().uncheck();
  status = 200;
  await submit.click();
  await btn('Подтвердить').click();
  await preview.waitFor();
  assert.deepEqual(writes, Array.from({ length: 3 }, () => ({ version: 7, planHash, sourceKeys: ['key-1'] })));
  await page.reload();
  await preview.click();
  await table.waitFor();
  assert.equal(await picks.count(), 2);
  assert.equal(await picks.last().isChecked(), false);
  await btn('Закрыть проверку').click();
  assert.equal(reads, 3);
  assert.equal(writes.length, 3);
  project = { ...structuredClone(initial), customer: '', companies, ready: false };
  await page.reload();
  await page.getByText(/Не все цены заполнены/).waitFor();
  project.lines.forEach(line => { line.basePrice = 100; });
  await page.reload();
  await page.getByText(/Файлы для заказчика без внутренних пометок/).waitFor();
  assert.equal(await btn('Согласовать цены').count(), 0);
  const getFile = async control => {
    const [file] = await Promise.all([page.waitForEvent('download'), control.click()]);
    assert.equal(await file.failure(), null);
  };
  const expected = [];
  for (const [i, firm] of companies.entries()) {
    for (const [label, path] of [['Скачать PDF', '/preview-pdf'], ['Скачать Excel', '/preview-excel']]) {
      await getFile(btn(label).nth(i));
      expected.push(['GET', path, { companyId: firm.companyId, version: '7' }]);
    }
  }
  await getFile(btn('Скачать все КП'));
  expected.push(['GET', '/zip', { version: '7' }]);
  assert.deepEqual(downloads, expected);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await btn('Скачать все КП').evaluate(el => el.closest('section')?.scrollIntoView());
    await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL('download-' + theme + '.png', log)) });
  }
  await btn('Изменить проект').click();
  await page.getByLabel('Заказчик', { exact: true }).fill('Несохранённая правка');
  for (const label of ['Скачать PDF', 'Скачать Excel', 'Скачать все КП']) assert.equal(await btn(label).count(), 0);
  assert.deepEqual(downloads, expected);
  await page.reload();
  await page.goto(origin + '/app/#products?open=' + product.id);
  await btn('Загрузить фото повторно').click();
  const image = page.getByRole('dialog').locator('img[src^="data:image/jpeg"]').first();
  await image.waitFor();
  assert.equal(await image.evaluate(img => img.naturalWidth), 300);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL('photo-' + theme + '.png', log)) });
  }
  await page.evaluate(async product => {
    const { products } = await import('/app/sections/products.js');
    document.body.replaceChildren(products.list.columns.find(c => c.key === 'pic').render(product));
  }, product);
  await page.locator('img[src^="data:image/jpeg"]').waitFor();
  assert.deepEqual(photos, [['', true], ['', true], ['?thumb=1', true]]);
  project.companies = [{ companyId: id, approved: true, markupPct: 0 }];
  await page.goto(href);
  await page.reload();
  await page.getByText(/Перед выпуском КП · Проверьте позиции/).waitFor();
  assert.equal(await preview.count(), 0);
  project.companies = [];
  for (const denial of [{ organizationId: id }, { organizationId: null, sections: ['offers'] }]) {
    Object.assign(user, denial);
    await page.evaluate(user => localStorage.setItem('dca_user', JSON.stringify(user)), user);
    await page.reload();
    await page.getByText(/Перед выпуском КП · Проверьте позиции/).waitFor();
    assert.equal(await preview.count(), 0);
  }
  assert.deepEqual(errors, []);
});
