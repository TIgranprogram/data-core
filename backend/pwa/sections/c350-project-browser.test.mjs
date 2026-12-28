import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4392';
const assets = new URL('../', import.meta.url);
const log = new URL('../../../tools/logs/c361/ui/', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const id = '1'.repeat(24);
const names = ['Скамья со спинкой', 'Скамья без спинки', 'Скамья парковая', 'Урна', 'Навес'];
const initial = {
  id, version: 7, revision: 1, title: 'Парк у реки', customer: 'Дирекция парка', companies: [], documents: [],
  issues: ['Проверьте позиции'], lines: names.map((name, i) => ({ name, sourceKey: 'key-' + i, sourceNo: ['9', '9', '10', '11', '33'][i],
    productId: i === 3 ? '4'.repeat(24) : null, article: i === 3 ? 'УР-0001' : '', description: 'Длина ' + (1800 + i * 100) + ' мм',
    review: i === 4 ? 'АНАЛОГ · Размеры расходятся. В оригинале 2200 мм, у аналога 3000 мм.' : '',
    quantity: 1, unit: 'шт', issues: ['Цена'] })),
};

test('Свободное КП · разные №9, прежние связи, скачивание, права и фото', async t => {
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
  let project = structuredClone(initial);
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
    if (path.endsWith('/product-drafts') || (path.startsWith(base) && req.method() !== 'GET')) writes.push(path);
    if (path === base) return route.fulfill({ json: project });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 100, counts: {}, facets: {} } });
  });
  await mkdir(log, { recursive: true });
  const btn = name => page.getByRole('button', { name, exact: true });
  const preview = btn('Проверить позиции для каталога');
  const href = origin + '/app/#offers?of=offerproject&open=' + id;
  project.lines.slice(0, 4).forEach(line => { line.basePrice = 12000; line.issues = []; });
  await page.goto(href);
  const first = page.getByText(names[0], { exact: true }).first();
  await first.waitFor();
  assert.match(await first.evaluate(el => el.closest('tr').innerText), /Готово/);
  assert.equal(await preview.count(), 0);
  assert.equal(await page.getByText('Без кода').count(), 0);
  await page.getByText('УР-0001', { exact: true }).first().waitFor();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await first.evaluate(el => el.closest('table').scrollIntoView());
    await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL('free-' + theme + '.png', log)) });
  }
  await first.click();
  await page.getByLabel('Характеристики').first().waitFor();
  assert.equal(await btn('Снять привязку').count(), 0);
  await page.getByText(names[3], { exact: true }).first().click();
  await btn('Снять привязку').click();
  await btn('Вернуть привязку').click();
  await btn('Снять привязку').waitFor();
  assert.deepEqual(writes, []);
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
  await btn('Изменить черновик').click();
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
  await page.getByText(/До согласования · Проверьте позиции/).waitFor();
  assert.equal(await preview.count(), 0);
  project.companies = [];
  for (const denial of [{ organizationId: id }, { organizationId: null, sections: ['offers'] }]) {
    Object.assign(user, denial);
    await page.evaluate(user => localStorage.setItem('dca_user', JSON.stringify(user)), user);
    await page.reload();
    await page.getByText(/До согласования · Проверьте позиции/).waitFor();
    assert.equal(await preview.count(), 0);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);

  await t.test('C355 · прежняя подпись, изменение количества и повторное согласование', async () => {
    user.role = 'admin';
    await page.evaluate(user => localStorage.setItem('dca_user', JSON.stringify(user)), user);
    await checkComposition(page, btn, companies[0]);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
});

async function checkComposition(page, btn, firm) {
  const changed = 'Строка 11 (позиция 4) — изменилось количество элемента (2 → 4). Согласуйте состав КП заново';
  const legacy = 'Строка 11 (позиция 4) — состав ранее не зафиксирован. Согласуйте состав КП заново';
  const warning = page.getByText(changed, { exact: true });
  const approve = btn('Согласовать цены');
  const issue = btn('Создать КП с номерами');
  const evidence = new URL('../../../tools/logs/c355/ui/', import.meta.url);
  await mkdir(evidence, { recursive: true });
  const project = { ...structuredClone(initial), ready: true, companies: [firm], issues: [] };
  project.lines.forEach(line => { line.basePrice = 100; line.issues = []; });
  const url = origin + '/api/offers/projects/' + id;
  await page.route(url, route => route.request().method() === 'GET' ? route.fulfill({ json: project }) : route.fallback());
  await page.reload();
  await page.getByText(/Согласуйте цены каждой фирмы/).waitFor();
  assert.equal(await warning.count(), 0);
  for (const [message, state, width] of [[legacy, 'legacy', 1280], [changed, 'changed', 1440]]) {
    await page.setViewportSize({ width, height: 900 });
    project.issues = [message];
    await page.reload();
    await approve.waitFor();
    const notice = page.getByText(message, { exact: true });
    assert.equal(await notice.count(), 1);
    assert.equal(await issue.count(), 0);
    assert.equal(await btn('Скачать PDF').count(), 1);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      assert.ok(await notice.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
      }));
      await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL(state + '-' + theme + '.png', evidence)) });
    }
  }
  const attempts = [];
  await page.route(url + '/approve/' + firm.companyId, route => {
    const req = route.request();
    attempts.push([req.method(), req.postDataJSON()]);
    if (attempts.length === 1) return route.fulfill({ status: 409, json: { message: 'Согласование отклонено' } });
    Object.assign(project, { version: 8, issues: [], companies: [{ ...firm, approved: true, canApprove: false }] });
    return route.fulfill({ json: project });
  });
  await approve.click();
  await btn('Согласовать').click();
  await btn('Обновить черновик').waitFor();
  assert.equal(await warning.count(), 1);
  assert.equal(await issue.count(), 0);
  await approve.click();
  await btn('Согласовать').click();
  await issue.waitFor();
  await page.reload();
  await issue.waitFor();
  assert.equal(await warning.count(), 0);
  assert.equal(await approve.count(), 0);
  assert.deepEqual(attempts, [['POST', { version: 7 }], ['POST', { version: 7 }]]);
}
