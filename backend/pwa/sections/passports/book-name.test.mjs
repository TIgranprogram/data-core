import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const root = new URL('../../', import.meta.url);
const origin = 'http://localhost';
const productName = 'Спортивный комплекс, арт. 3301';
const updatedAt = '2026-11-30T12:00:00.000Z';
const position = { salesOrderId: 'order', incomeId: 'line', lineNo: 2, orderNo: '20-26', title: 'Комплекс спортивный по договору' };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function book(t, { pos, existing, role = 'manager', variant = 'short', theme = 'light' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors = [], writes = [];
  page.on('pageerror', e => errors.push(e.message));
  const template = { mode: 'template', productId: 'product', passportCategory: 'TRN', variant, defaults: {},
    document: { article: '3301', name: productName }, product: { name: productName },
    textSnapshot: { sections: [] }, readiness: { ready: true, missing: [], requiredImages: [], imageSlots: [] } };
  let instance = existing && { ...existing };
  const response = () => ({ ...template.document, updatedAt, supplierOrgId: 'firm', supplierOrg: { id: 'firm', name: 'Предприятие' }, productId: template.productId, presentationVersion: 1, variant,
    passportCategory: template.passportCategory, readiness: template.readiness, textSnapshot: template.textSnapshot, ...instance });
  await page.addInitScript(({ role, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify({ id: 'name-test', role, sections: ['docs', 'products'] }));
    localStorage.setItem('dca_access', 'fixture'); localStorage.setItem('dca_refresh', 'fixture'); localStorage.setItem('dc-theme', theme);
  }, { role, theme });
  const html = (await readFile(new URL('index.html', root), 'utf8')).replace(/<script type="module" src="main.js"><\/script>/, '');
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/fixture.html') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname.startsWith('/api/')) {
      const method = route.request().method();
      if (method !== 'GET') writes.push({ path: url.pathname, method, body: route.request().postDataJSON() });
      if (url.pathname === '/api/incomes/lookups') return route.fulfill({ json: { companies: [
        { id: 'firm-a', name: 'Фирма А' }, { id: 'firm-b', name: 'Фирма Б' },
      ] } });
      if (url.pathname === '/api/passports/preview') return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' });
      if (url.pathname === '/api/passports' && method === 'POST') {
        instance ??= { id: 'one', status: 'draft', name: writes.at(-1).body.name, manualText: ['name'] };
        return route.fulfill({ json: response() });
      }
      if (instance && url.pathname === '/api/passports/' + instance.id) {
        if (method === 'PATCH') Object.assign(instance, writes.at(-1).body);
        return route.fulfill({ json: response() });
      }
      return route.fulfill({ json: { items: [], total: 0 } });
    }
    const file = url.pathname.slice('/app/'.length);
    const type = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' }[file.split('.').pop()];
    try { return await route.fulfill({ contentType: type || 'application/octet-stream', body: await readFile(new URL(file, root)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(origin + '/app/fixture.html');
  await page.evaluate(async ({ template, pos }) => {
    const { openBookEditor } = await import('./sections/passports/book-editor.js');
    await openBookEditor(null, { template, position: pos });
  }, { template, pos });
  const rename = page.getByRole('button', { name: 'Изменить название', exact: true });
  const save = page.getByRole('button', { name: 'Сохранить в этом паспорте', exact: true });
  const input = page.locator('.bk-side-slot textarea, .bk-pname textarea');
  const cover = page.locator('.bk-pname');
  return { page, writes, errors, rename, input, save, cover };
}

async function proof(page, name) {
  const dir = process.env.C182_BOOK_PROOF_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, name + '.png') });
}

test('поз. 2, арт. 3301: открыть и отменить без записи, затем сохранить имя только в черновике позиции', async t => {
  const { page, writes, errors, rename, input, save, cover } = await book(t, { pos: position });
  await cover.click();
  await input.fill('Отменено');
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  assert.deepEqual(writes, []);
  await rename.click();
  await page.getByRole('button', { name: 'Взять из позиции заказа', exact: true }).click();
  assert.equal(await input.inputValue(), position.title);
  await input.fill('Название для этой поставки');
  await proof(page, 'name-position-edit-light');
  await save.click();
  await cover.filter({ hasText: 'Название для этой поставки' }).waitFor();
  await page.getByRole('button', { name: 'Выпустить', exact: true }).waitFor();
  assert.deepEqual(writes, [{ path: '/api/passports', method: 'POST', body: { presentationVersion: 1, variant: 'short', productId: 'product',
    salesOrderId: 'order', incomeId: 'line', name: 'Название для этой поставки', manualText: ['name'] } }]);
  await rename.click();
  await page.getByRole('button', { name: 'Взять из позиции заказа', exact: true }).click();
  await input.fill('Последняя правка');
  await save.click();
  await cover.filter({ hasText: 'Последняя правка' }).waitFor();
  assert.deepEqual(writes.at(-1), { path: '/api/passports/one', method: 'PATCH', body: { name: 'Последняя правка', manualText: ['name'], expectedUpdatedAt: updatedAt } });
  assert.deepEqual(errors, []);
});

test('полный самостоятельный паспорт получает отдельный ключ и название', async t => {
  const { page, writes, input, save, cover } = await book(t, { variant: 'full', theme: 'dark' });
  await cover.press('Enter');
  assert.equal(await page.getByRole('button', { name: 'Взять из позиции заказа' }).count(), 0);
  await input.fill('Мой паспорт'); await save.click();
  await cover.filter({ hasText: 'Мой паспорт' }).waitFor();
  assert.equal(writes.length, 1); assert.match(writes[0].body.creationKey, /^[\da-f-]{36}$/i);
  assert.equal(writes[0].body.incomeId, undefined); assert.equal(writes[0].body.variant, 'full');
  await page.getByText('Обязательные сведения заполнены.', { exact: true }).waitFor();
  await proof(page, 'name-standalone-draft-dark');
});

test('при совпадении позиции существующий паспорт открывается без перезаписи, новый текст доступен для явного сохранения', async t => {
  const { page, writes, rename, input, save } = await book(t, { pos: position, existing: { id: 'winner', status: 'issued', passportNumber: '618', name: 'Уже выпущенный' } });
  await rename.click(); await page.getByRole('button', { name: 'Взять из позиции заказа' }).click(); await save.click();
  await page.locator('.bk-pname textarea').waitFor();
  assert.equal(await input.inputValue(), position.title);
  assert.deepEqual(writes.map(r => r.method), ['POST']);
  assert.equal(writes[0].body.nameSource, 'orderLine');
  await save.click(); await input.waitFor({ state: 'hidden' });
  assert.deepEqual(writes.map(r => [r.method, r.path]), [['POST', '/api/passports'], ['PATCH', '/api/passports/winner']]);
  assert.deepEqual(writes[1].body, { name: position.title, manualText: ['name'], nameSource: 'orderLine', expectedUpdatedAt: updatedAt });
});

test('из шаблона существующей позиции открывается имя экземпляра; просмотрщик не редактирует название', async t => {
  const pos = { ...position, passportId: 'existing' };
  const existing = { id: 'existing', status: 'draft', name: 'Сохранённое имя позиции' };
  const editor = await book(t, { pos, existing });
  await editor.rename.click();
  assert.equal(await editor.input.inputValue(), existing.name);
  assert.deepEqual(editor.writes, []);
  const viewer = await book(t, { pos, existing, role: 'viewer' });
  assert.equal(await viewer.rename.count(), 0);
  await viewer.cover.click();
  assert.equal(await viewer.input.count(), 0); assert.deepEqual(viewer.writes, []);
});

test('прикреплённый PDF позиции с открытой обложкой допускает только просмотр', async t => {
  const pos = { ...position, passportId: 'file' };
  const existing = { id: 'file', status: 'issued', name: 'Паспорт поставщика', printFile: { hasFile: true } };
  const { rename, input, cover, writes } = await book(t, { pos, existing });
  await rename.click();
  await cover.filter({ hasText: existing.name }).waitFor();
  assert.equal(await rename.count(), 0);
  await cover.click();
  assert.equal(await input.count(), 0); assert.deepEqual(writes, []);
});

test('полный шаблон: PDF для согласования от выбранной фирмы не создаёт и не выпускает паспорт', async t => {
  const { page, writes, errors } = await book(t, { variant: 'full' });
  const button = name => page.getByRole('button', { name, exact: true });
  const review = button('Для согласования');
  await proof(page, 'review-full');
  await review.click();
  const firms = page.getByRole('combobox', { name: 'Наша фирма' });
  assert.equal(await firms.inputValue(), '');
  await button('Отмена').click();
  assert.deepEqual(writes, []);
  await review.click();
  await firms.selectOption('firm-b');
  await proof(page, 'review-firm');
  await button('Открыть PDF').click();
  await button('Скачать PDF').waitFor();
  await button('Вернуться к правке').click();
  assert.deepEqual(writes, [{ path: '/api/passports/preview', method: 'POST', body: {
    productId: 'product', presentationVersion: 1, variant: 'full', mode: 'pages', pack: 'passport', bw: true, reviewOrgId: 'firm-b',
  } }]);
  await button('Образец').click();
  await button('Скачать PDF').waitFor();
  await button('Вернуться к правке').click();
  assert.deepEqual(writes[1].body, { productId: 'product', presentationVersion: 1, variant: 'full', mode: 'pages', pack: 'passport' });
  assert.deepEqual(errors, []);
});

test('упрощённый шаблон не предлагает полный PDF для согласования', async t => {
  const { page } = await book(t);
  assert.equal(await page.getByRole('button', { name: 'Для согласования' }).count(), 0);
});
