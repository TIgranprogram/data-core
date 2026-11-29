import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

const sharp = createRequire(new URL('../../../../backend/package.json', import.meta.url))('sharp');
const python = process.argv[3] || 'python';
const regular = 'СпортИН-ЮГ';
const excluded = 'Приват-деал';
const majority = { writeConcern: { w: 'majority' } };
const extractText = [
  'import io,sys',
  'from pypdf import PdfReader',
  'pages = PdfReader(io.BytesIO(sys.stdin.buffer.read())).pages',
  'sys.stdout.buffer.write("\\n".join(p.extract_text() for p in pages).encode("utf-8"))',
].join('\n');

async function open(page, origin, route) {
  await page.goto(origin + '/app/#' + route);
  await page.reload();
}

function responseFor(page, path, method) {
  return page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api' + path && response.request().method() === method,
  );
}

async function checkOrder(page, origin, api) {
  const order = await api('POST', '/salesorders', 201, {
    orderNo: 'РУ9-C283', customer: 'Заказчик C283', productionNo: '917-26', stage: 'production',
  });
  await api('POST', '/incomes', 201, { orderId: order.id, title: 'Лавка', qty: 1, unit: 'шт' });
  await open(page, origin, 'salesorders?filter=active');
  await page.getByText('Таблица', { exact: true }).first().click();
  const row = page.locator('tr').filter({ hasText: '917-26' }).first();
  const changed = responseFor(page, '/production-orders/917-26/stage', 'POST');
  await row.getByRole('button', { name: 'Готово к отгрузке' }).click();
  assert.equal((await changed).status(), 200);
  assert.equal((await api('GET', '/salesorders/' + order.id, 200)).stage, 'ready');
  await page.reload();
  await row.filter({ hasText: 'Готов' }).waitFor();
  console.log('PASS РУ-9. Этап сохранился после обновления.');
}

async function checkRequests(page, origin, api) {
  await open(page, origin, 'requests');
  await page.getByText('Таблица', { exact: true }).first().click();
  const form = page.locator('form.quick:visible').first();
  const title = 'Тестовая опора C283';
  await form.locator('input.q-title').fill(title);
  await form.locator('input.q-qty').fill('3');
  const quickSave = responseFor(page, '/supply/requests', 'POST');
  await form.locator('input.q-title').press('Enter');
  const quickResponse = await quickSave;
  assert.equal(quickResponse.status(), 201);
  const quick = await quickResponse.json();
  const stored = await api('GET', '/supply/requests/' + quick.id, 200);
  assert.equal(stored.title, title);
  assert.equal(stored.qty, 3);
  assert.equal(stored.unit, 'шт');
  console.log('PASS РУ-7. Сохранена быстрая заявка с количеством и единицей.');

  const name = 'Учебный поставщик РУ10';
  await open(page, origin, 'requests?new=1');
  await page.locator('input[name=title]').fill('Учебная заявка РУ10');
  await page.locator('input[name=qty]').fill('2');
  const supplier = page.locator('input[name=supplierName]');
  if (!(await supplier.isVisible())) await page.getByText('Поставщик и счёт', { exact: true }).first().click();
  await supplier.fill(name);
  const partnerSave = responseFor(page, '/partners', 'POST');
  await page.getByText('Создать «' + name + '»', { exact: true }).click();
  assert.equal((await partnerSave).status(), 201);
  assert.equal(await supplier.inputValue(), name);
  const requestSave = responseFor(page, '/supply/requests', 'POST');
  await page.getByRole('button', { name: /^Создать( заявку)?$/ }).last().click();
  const requestResponse = await requestSave;
  assert.equal(requestResponse.status(), 201);
  const request = await requestResponse.json();
  await open(page, origin, 'requests?open=' + request.id);
  assert.equal((await api('GET', '/supply/requests/' + request.id, 200)).supplierName, name);
  const partners = await api('GET', '/partners?search=' + encodeURIComponent(name), 200);
  assert.equal(partners.items.filter(item => item.name === name).length, 1);
  console.log('PASS РУ-10. Заявка и карточка нового поставщика повторно прочитаны.');
}

async function checkCompanies(page, origin) {
  async function selectWithCompany(allowExcluded = false) {
    const required = allowExcluded ? excluded : regular;
    const select = page.locator('select').filter({ has: page.locator('option', { hasText: required }) }).first();
    await select.waitFor({ state: 'attached' });
    const names = (await select.locator('option').allTextContents()).map(text => text.trim());
    assert.ok(names.includes(regular), JSON.stringify(names));
    assert.equal(names.includes(excluded), allowExcluded, JSON.stringify(names));
  }
  for (const route of ['offers?new=1', 'orders?new=1', 'expenses?new=1',
    'money?tab=articles&view=articles', 'money?tab=articles&view=operations']) {
    await open(page, origin, route);
    await selectWithCompany(route.startsWith('offers?'));
    console.log('PASS ДМ.8. Выбор фирмы в ' + route);
  }
  for (const tab of ['calendar', 'summary', 'forecast']) {
    await open(page, origin, 'money?tab=' + tab);
    const companies = page.locator('[aria-label="Компания"]').first();
    await companies.waitFor({ state: 'visible' });
    if (tab === 'calendar') await page.getByText('Платежи по дням', { exact: true }).first().waitFor({ state: 'attached' });
    const names = await companies.innerText();
    assert.match(names, /СИЮ|СпортИН-ЮГ/);
    assert.ok(!names.includes(excluded), names);
    console.log('PASS ДМ.8. Переключатель фирмы в ' + tab);
  }
  await open(page, origin, 'payroll');
  await page.getByText('компания не указана — выбрать', { exact: true }).click();
  await selectWithCompany();
  await open(page, origin, 'payroll');
  await page.locator('tr').filter({ hasText: 'Работник C283' }).getByRole('button').last().click();
  await selectWithCompany();
  console.log('PASS ДМ.8. Фирма сотрудника и выплата ФОТ.');
}

async function checkOffer(page, origin, api, db, token, companyId) {
  const form = new FormData();
  form.set('name', 'Бланк C283');
  form.set('page', '1');
  form.set('companyId', companyId);
  form.set('isDefault', 'true');
  form.set('defaultTerms', 'Первые условия шаблона.');
  const png = await sharp({ create: { width: 210, height: 297, channels: 3, background: '#fff' } }).png().toBuffer();
  form.set('file', new Blob([png], { type: 'image/png' }), 'test.png');
  const headers = { authorization: 'Bearer ' + token };
  const upload = await fetch(origin + '/api/offers/backgrounds', { method: 'POST', headers, body: form });
  assert.equal(upload.status, 201);
  const background = await upload.json();

  // Форма записи до КП-2. Нужна для проверки старого документа после правки бланка.
  const saved = await db.collection('commercialoffers').insertOne({
    number: 'КП-2026-900', status: 'draft', companyId, companyName: regular, customer: 'Учебный Петров',
    date: new Date('2026-10-24'), validUntil: null, deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
    items: [{ productName: 'Урна', quantity: 1, unit: 'шт', unitPrice: 100, total: 100 }], total: 100,
  }, majority);
  const pdfText = async () => {
    const response = await fetch(origin + '/api/offers/' + saved.insertedId + '/pdf', { headers });
    assert.equal(response.status, 200);
    return execFileSync(python, ['-c', extractText], { input: Buffer.from(await response.arrayBuffer()), encoding: 'utf8' });
  };
  const before = await pdfText();
  assert.match(before, /Петров/);
  assert.match(before, /Урна/);
  const defaultTerms = 'Новые условия только для нового КП.';
  await api('PATCH', '/offers/backgrounds/' + background.id, 200, { defaultTerms });
  assert.equal((await api('GET', '/offers/defaults?companyId=' + companyId, 200)).terms, defaultTerms);
  await open(page, origin, 'offers?open=' + saved.insertedId);
  await page.getByText('Учебный Петров', { exact: true }).first().waitFor({ state: 'attached' });
  const after = await pdfText();
  assert.equal(after, before);
  assert.ok(!after.includes(defaultTerms));
  console.log('PASS ДМ.8. Сохранённый текст PDF совпал после смены бланка, символов ' + after.length);
}

await withTestApp(async (origin, db, credentials) => {
  let token;
  const api = async (method, path, status, data) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const response = await fetch(origin + '/api' + path, { method, headers, body: JSON.stringify(data) });
    assert.equal(response.status, status, method + ' ' + path);
    return response.json();
  };
  const login = { username: credentials.TEST_ADMIN_USERNAME, password: credentials.TEST_ADMIN_PASSWORD };
  token = (await api('POST', '/auth/login', 200, login)).access;
  const company = async (name, inn) => String((await db.collection('organizations')
    .insertOne({ name, inn, isOurCompany: true, deletedAt: null }, majority)).insertedId);
  const companyId = await company(regular, '2310000001');
  const excludedId = await company(excluded, '2308066456');
  await api('PATCH', '/offers/companies/' + excludedId, 200, { offersOnly: true });
  await db.collection('persons').insertOne({
    lastName: 'Работник', firstName: 'C283', salaryKind: 'hour', salaryRate: 100, deletedAt: null,
  }, majority);
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    page.setDefaultTimeout(15000);
    await page.goto(origin + '/app/');
    await page.locator('[name=username]').fill(login.username);
    await page.locator('[name=password]').fill(login.password);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    await checkOrder(page, origin, api);
    await checkRequests(page, origin, api);
    await checkCompanies(page, origin);
    await checkOffer(page, origin, api, db, token, companyId);
  } finally {
    await browser.close();
  }
});
