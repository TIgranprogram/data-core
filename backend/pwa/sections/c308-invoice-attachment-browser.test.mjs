import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4308';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const titles = ['Болт М10 × 80 оцинкованный', 'Гайка самоконтрящаяся М10', 'Шайба увеличенная М10', 'Анкер клиновой М12 × 150 для крепления опор к бетонному основанию', 'Диск отрезной 125 мм', 'Втулка распорная 20 × 35'];
const types = ['bolt', 'nut', null, 'boltAnchor', 'disc', null];
const sums = ['1200.75', '480.25', '145', '1500', '290', '0'];
const oid = value => String(value).padStart(24, '0');
const invoiceId = oid(101), otherId = oid(102);
const first = { id: oid(301), name: 'Промметиз' }, second = { id: oid(302), name: 'Металлснаб' };
const payer = { id: oid(401), name: 'Спортин' };
const basketOrder = { id: oid(500), operationId: '01234567-abcd-4971-8953-000000000308', name: 'Комплектующие для монтажа', requestCount: 7, canReturn: true };
function row(index, supplier, id) {
  const title = titles[index] || 'Профиль 60 × 40', type = types[index];
  const photo = type ? '/app/ui/catalog-art/types/' + type + '.webp' : null;
  return { id: oid(index + 1), num: 801 + index, title, qty: [12, 12, 24, 6, 2, 4, 3][index], unit: 'шт', status: 'ordered',
    materialId: oid(220 + index), supplierId: supplier.id, supplierName: supplier.name, invoiceId: id, invoiceNo: null, basketOrder,
    photo: photo ? { id: oid(620 + index), thumb: photo, url: photo } : null, priceHint: null };
}
function draft(supplier, id, lines) {
  return { id, status: 'draft', version: 3, supplierId: supplier.id, supplierName: supplier.name, no: '', date: null, currency: 'RUB',
    contractId: oid(610), contractNo: 'Д-16', vatMode: 'included', vatRate: 22, payerCompanyId: null,
    fileIds: [oid(620)], files: [], requests: lines, amount: 0 };
}

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { theme = 'light', rejectFirst = 0, canMoney = true, role = 'manager', numbered = false, storedTypes = [], single = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(5200);
  const firstRows = titles.map((_, i) => row(i, first, invoiceId));
  if (single) {
    firstRows.splice(1);
    Object.assign(firstRows[0], { title: 'Трещотка для торцовых головок KRAFTOOL Expert Cr-V сталь, 72 зубца, 1/4″ 27791-1/4_z02', qty: 1, photo: null });
  }
  const rows = [...firstRows, row(6, second, otherId)];
  const invoices = new Map([[invoiceId, draft(first, invoiceId, firstRows)], [otherId, draft(second, otherId, rows.slice(firstRows.length))]]);
  if (numbered) {
    invoices.get(invoiceId).no = 'А-160';
    for (const line of invoices.get(invoiceId).requests) {
      line.invoiceNo = 'А-160';
      line.invoiceCanAttach = true;
    }
  }
  rows.slice(0, 6).forEach((line, i) => { if (storedTypes[i]) line.invoiceType = storedTypes[i]; });
  const originalOther = structuredClone(invoices.get(otherId));
  const writes = [], errors = [];
  const user = { id: 'manager', role, baseRole: role === 'r-sklad1' ? 'user' : role, sections: ['requests'], displayName: 'Менеджер снабжения', canMoney, requestCartCreate: true };
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c308-test' } });
    if (path === '/api/photos/upload') {
      assert.equal(req.method(), 'POST');
      return route.fulfill({ json: { id: oid(621), mimeType: 'application/pdf', originalFilename: 'Счёт-308.pdf', storageUrl: '/uploads/c308-test.pdf' } });
    }
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    const invoice = invoices.get(path.slice('/api/supply/invoices/'.length));
    if (path.startsWith('/api/supply/invoices/') && invoice) {
      if (req.method() === 'GET') return route.fulfill({ json: invoice });
      assert.equal(req.method(), 'PATCH');
      const body = req.postDataJSON();
      writes.push({ id: invoice.id, body });
      if (rejectFirst === 'duplicate' && writes.length === 1) return route.fulfill({ status: 409, json: {
        message: 'У этого поставщика уже есть счёт с таким номером', existingInvoiceId: oid(700), existingStatus: 'issued',
      } });
      if (rejectFirst === 409 && writes.length === 1) return route.fulfill({ status: 409, json: { message: 'Счёт изменился' } });
      if (invoice.status === 'draft') {
        Object.assign(invoice, { no: body.no, date: body.date, note: body.note, deliveryDate: body.deliveryDate, payerCompanyId: body.payerCompanyId,
          status: 'issued', version: invoice.version + 1 });
        for (const change of body.attachment.lines) {
          const line = invoice.requests.find(row => row.id === change.id);
          assert.ok(line);
          if (change.amount !== undefined) line.priceHint = line.lineAmount = change.amount;
          if (body.attachment.invoiceType) line.invoiceType = body.attachment.invoiceType;
          line.invoiceNo = invoice.no;
          line.invoiceCanAttach = false;
        }
        if (body.attachment.deliveryAmount != null) invoice.deliveryAmount = body.attachment.deliveryAmount;
        if (body.attachment.extraFields) invoice.extraFields = body.attachment.extraFields;
        invoice.amount = invoice.requests.reduce((sum, line) => sum + (line.priceHint || 0), Number(invoice.deliveryAmount) || 0);
      }
      if (rejectFirst === 504 && writes.length === 1) return route.fulfill({ status: 504, json: { message: 'Ответ о записи потерян' } });
      return route.fulfill({ json: invoice });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/incomes/lookups') return route.fulfill({ json: { companies: [payer] } });
    if (path === '/api/partners') return route.fulfill({ json: items([first, second]) });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { invoiceTypes: ['Счет-договор', 'УПД'], suppliers: [], categories: [], requestedBy: [], companies: [] } });
    if (path === '/api/supply/requests') {
      const status = url.searchParams.get('status');
      return route.fulfill({ json: items(rows.filter(r => !status || status.split(',').includes(r.status))) });
    }
    if (path === '/api/supply/contracts') return route.fulfill({ json: items([{ id: oid(610), no: 'Д-16', date: '2026-10-12' }]) });
    return route.fulfill({ json: items([]) });
  });
  const board = () => page.goto(origin + '/app/#requests?view=board');
  const invoiceHeader = id => page.locator('[data-ordered-invoice="' + id + '"] > .k-headbar');
  async function open() {
    await invoiceHeader(invoiceId).getByRole('button', { name: 'Привязать счёт', exact: true }).click();
    return page.getByRole('dialog');
  }
  await board();
  return { page, open, board, invoiceHeader, invoices, originalOther, writes, errors };
}

async function fill(panel, page) {
  await panel.getByLabel('№ счёта', { exact: true }).fill('СЧ-308');
  await panel.getByLabel('Дата счёта', { exact: true }).fill('2026-12-10');
  await panel.getByLabel(/^На кого счёт/).selectOption(payer.id);
  await panel.getByLabel('Дата поставки', { exact: true }).fill('2026-12-14');
  await panel.getByLabel('Комментарий', { exact: true }).fill('Доставка в цех утром');
  const table = panel.getByRole('table', { name: 'Товары счёта' });
  assert.equal(await table.getByRole('row').count() >= 7, true);
  assert.equal(await table.getByText('Профиль 60 × 40').count(), 0);
  const inputs = table.getByLabel(/^Сумма строки:/);
  assert.equal(await inputs.count(), 6);
  await inputs.first().focus();
  for (const [i, amount] of sums.entries()) {
    assert.equal(await inputs.nth(i).evaluate(input => input === document.activeElement), true, 'Tab в строку ' + (i + 1));
    await inputs.nth(i).fill(amount);
    if (i !== sums.length - 1) {
      await page.keyboard.press('Tab');
      assert.equal(await table.getByLabel(/^Количество:/).nth(i + 1).evaluate(input => input === document.activeElement), true);
      await page.keyboard.press('Tab');
      assert.equal(await table.getByLabel(/^Цена за единицу:/).nth(i + 1).evaluate(input => input === document.activeElement), true);
      await page.keyboard.press('Tab');
    }
  }
  return table;
}

const save = panel => panel.getByRole('button', { name: 'Привязать счёт', exact: true });
async function screenshot(page, name) {
  if (!process.env.C308_EVIDENCE) return;
  await mkdir(process.env.C308_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.C308_EVIDENCE, name + '.png'), animations: 'disabled' });
}

for (const theme of ['light', 'dark']) test('C308: корзина, шесть сумм, один счёт и второй поставщик — ' + theme, async t => {
  const { page, open, invoices, originalOther, writes, errors } = await fixture(t, { theme });
  const panel = await open();
  await save(panel).click();
  assert.equal(writes.length, 0);
  const table = await fill(panel, page);
  assert.equal(await table.locator('img').count(), 4);
  await table.locator('img').first().waitFor();
  assert.ok(await table.locator('img').evaluateAll(imgs => imgs.every(img => img.complete && img.naturalWidth > 0)));
  await panel.getByText(/3\s?616(?:[.,]00)?\s*₽/u).last().waitFor();
  await panel.getByLabel('№ счёта', { exact: true }).focus();
  const firstLine = await table.getByText(titles[0], { exact: true }).boundingBox();
  assert.ok(firstLine && firstLine.y >= 0 && firstLine.y + firstLine.height < 870);
  assert.equal(await panel.locator('.drawer-head').getByText(/0,00\s*₽/).isVisible(), false);
  await panel.getByLabel('Вид счёта', { exact: true }).selectOption('Счет-договор');
  await table.getByRole('button', { name: 'Добавить доставку' }).click();
  await table.getByLabel('Стоимость доставки').fill('150');
  await panel.getByText(/3\s?766,00\s*₽/u).waitFor();
  await panel.getByRole('button', { name: 'Добавить поле' }).click();
  await panel.getByLabel('Название поля').fill('Контакт на объекте');
  await panel.getByLabel('Значение поля').fill('Учебный контакт');
  await screenshot(page, 'attachment-details-' + theme);
  await panel.getByLabel('№ счёта', { exact: true }).focus();
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const dimensions = await panel.evaluate(el => {
      const table = el.querySelector('table');
      return { panel: el.getBoundingClientRect().width, title: table.rows[1].cells[1].clientWidth,
        clipped: table.parentElement.scrollWidth > table.parentElement.clientWidth + 1 };
    });
    assert.ok(dimensions.panel >= 750 && dimensions.title >= 250 && !dimensions.clipped, JSON.stringify(dimensions));
    assert.equal(await panel.getByRole('img', { name: 'Нет фото' }).count(), 2);
    if (width === 1280) await screenshot(page, 'attachment-1280-' + theme);
  }
  await screenshot(page, 'attachment-' + theme);
  await panel.locator('summary').filter({ hasText: 'Файл счёта' }).click();
  await panel.locator('input[type="file"]').setInputFiles({ name: 'Счёт-308.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
  await panel.getByRole('link', { name: /Счёт-308.pdf/ }).waitFor();
  await save(panel).click();
  await page.waitForFunction(() => !document.querySelector('[data-invoice-operation="attach"]'));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, invoiceId);
  const body = writes[0].body;
  assert.equal(body.issue, true);
  assert.equal(body.attachment.invoiceType, 'Счет-договор');
  assert.equal(body.attachment.version, 3);
  assert.deepEqual(body.attachment.lines.map(x => x.amount), sums.map(Number));
  assert.equal(body.no, 'СЧ-308');
  assert.equal(body.payerCompanyId, payer.id);
  assert.equal(body.date, '2026-12-10');
  assert.equal(body.deliveryDate, '2026-12-14');
  assert.equal(body.note, 'Доставка в цех утром');
  assert.deepEqual(body.fileIds, [oid(620), oid(621)]);
  assert.equal(body.attachment.lines.length, 6);
  assert.deepEqual(body.attachment.lines.map(x => x.id), invoices.get(invoiceId).requests.map(r => r.id));
  assert.match(body.attachment.clientUid, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
  if (body.vatMode !== undefined) assert.equal(body.vatMode, 'included');
  if (body.vatRate !== undefined) assert.equal(body.vatRate, 22);
  if (body.contractId !== undefined) assert.equal(body.contractId, oid(610));
  assert.equal(invoices.get(invoiceId).amount, 3766);
  assert.equal(body.attachment.deliveryAmount, 150);
  assert.deepEqual(body.attachment.extraFields, [{ name: 'Контакт на объекте', value: 'Учебный контакт' }]);
  assert.deepEqual(invoices.get(otherId), originalOther);
  await page.goto(origin + '/app/#requests?of=invoicecard&open=' + invoiceId);
  await page.getByRole('dialog').getByText(/СЧ-308/).first().waitFor();
  await page.getByRole('dialog').locator('summary').filter({ hasText: 'Реквизиты' }).click();
  await page.getByRole('dialog').getByText('Счет-договор', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('C308: потерянный ответ повторяет тот же документ и ключ', async t => {
  const { page, open, writes, invoices } = await fixture(t, { rejectFirst: 504 });
  const panel = await open();
  await fill(panel, page);
  await panel.locator('summary').filter({ hasText: 'Файл счёта' }).click();
  await panel.locator('input[type="file"]').setInputFiles({ name: 'Счёт-308.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
  await panel.getByRole('link', { name: /Счёт-308.pdf/ }).waitFor();
  const response = status => page.waitForResponse(r => r.url() === `${origin}/api/supply/invoices/${invoiceId}` && r.request().method() === 'PATCH' && r.status() === status);
  await Promise.all([response(504), save(panel).click()]);
  await panel.getByText('Ответ не получен. Нажмите «Привязать счёт» повторно, чтобы проверить ту же операцию.', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  await Promise.all([response(200), save(panel).click()]);
  await page.locator('[data-invoice-operation="attach"]').waitFor({ state: 'hidden' });
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.match(writes[0].body.attachment.clientUid, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
  assert.deepEqual(writes[0].body.fileIds, [oid(620), oid(621)]);
  assert.equal(invoices.get(invoiceId).version, 4);
});

test('C308: отмена и конфликт сохраняют исходный документ', async t => {
  const { page, open, writes, invoices, board } = await fixture(t, { rejectFirst: 409 });
  let panel = await open();
  await panel.getByLabel('№ счёта', { exact: true }).fill('Отменённый черновик');
  await panel.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Да, отменить', exact: true }).click();
  assert.equal(writes.length, 0);
  await board();
  panel = await open();
  await fill(panel, page);
  await save(panel).click();
  await panel.getByText(/изменил(ся|ся другим)|обновите счёт/i).first().waitFor();
  assert.equal(writes.length, 1);
  assert.equal(invoices.get(invoiceId).status, 'draft');
  assert.equal(await panel.locator('[name="no"]').inputValue(), 'СЧ-308');
  assert.ok(await save(panel).isDisabled());
});

test('C308: причина отдельного счёта появляется при фактическом совпадении', async t => {
  const { page, open, writes } = await fixture(t, { rejectFirst: 'duplicate' });
  const panel = await open();
  const reason = panel.locator('[name="duplicateReason"]');
  assert.equal(await reason.isVisible(), false);
  await fill(panel, page);
  await save(panel).click();
  await reason.waitFor();
  await reason.fill('Отдельная поставка по договору');
  await save(panel).click();
  await page.waitForFunction(() => !document.querySelector('[data-invoice-operation="attach"]'));
  assert.equal(writes.length, 2);
  assert.equal(writes[1].body.duplicateReason, 'Отдельная поставка по договору');
});

test('C308: суммы в валюте документа и возврат к введённым рублям', async t => {
  const { page, open, writes } = await fixture(t);
  const panel = await open();
  const table = await fill(panel, page);
  await panel.locator('summary').filter({ hasText: 'Валюта и НДС' }).click();
  const currency = panel.locator('[name="currency"]');
  await currency.selectOption('USD');
  assert.equal(await table.getByLabel(/^Сумма строки:/).first().inputValue(), '');
  await table.getByRole('columnheader', { name: /Сумма строки, USD/ }).waitFor();
  await save(panel).click();
  assert.equal(writes.length, 0);
  assert.equal(await table.locator('input[aria-invalid="true"]').count(), 1);
  await currency.selectOption('RUB');
  assert.deepEqual(await table.getByLabel(/^Сумма строки:/).evaluateAll(inputs => inputs.map(i => i.value)), sums);
  await save(panel).click();
  await page.waitForFunction(() => !document.querySelector('[data-invoice-operation="attach"]'));
  assert.equal(writes[0].body.currency, undefined);
});

test('C308: черновик с ранее заполненным номером открывает форму из корзины', async t => {
  const { open, writes } = await fixture(t, { numbered: true });
  const panel = await open();
  assert.equal(await panel.locator('[name="no"]').inputValue(), 'А-160');
  await panel.getByRole('table', { name: 'Товары счёта' }).waitFor();
  assert.equal(writes.length, 0);
});

for (const role of ['manager', 'r-sklad1']) test('C308: финансовый ввод закрыт без доступа к деньгам — ' + role, async t => {
  const { invoiceHeader, page, writes } = await fixture(t, { canMoney: false, role });
  const firstGroup = invoiceHeader(invoiceId);
  await firstGroup.waitFor();
  const attach = firstGroup.getByRole('button', { name: 'Привязать счёт', exact: true });
  if (await attach.isVisible()) {
    await attach.click();
    await page.getByRole('dialog').waitFor();
  }
  assert.equal(await page.locator('[data-invoice-operation="attach"]').count(), 0);
  assert.deepEqual(writes, []);
});





for (const mixed of [false, true]) test('C308: прежний вид счёта сохраняется без выбора, смешанные значения ' + mixed, async t => {
  const storedTypes = Array(6).fill('Архивный вид');
  if (mixed) storedTypes[5] = 'УПД';
  const { page, open, writes, invoices } = await fixture(t, { storedTypes });
  const panel = await open();
  const select = panel.getByLabel('Вид счёта', { exact: true });
  assert.equal(await select.inputValue(), mixed ? '' : 'Архивный вид');
  assert.equal(await select.locator('option:checked').innerText(), mixed ? 'Разные по позициям' : 'Архивный вид');
  await fill(panel, page);
  await save(panel).click();
  await page.waitForFunction(() => !document.querySelector('[data-invoice-operation="attach"]'));
  assert.equal(Object.hasOwn(writes[0].body.attachment, 'invoiceType'), false);
  assert.deepEqual(invoices.get(invoiceId).requests.map(r => r.invoiceType), storedTypes);
});

for (const theme of ['light', 'dark']) test('C308: одна длинная позиция, пустые реквизиты — ' + theme, async t => {
  const { page, open } = await fixture(t, { theme, single: true });
  const panel = await open();
  const lines = panel.getByRole('table', { name: 'Товары счёта' });
  await lines.waitFor();
  await page.getByRole('dialog', { name: 'Привязка счёта', exact: true }).waitFor();
  assert.equal(await panel.locator('.drawer-kind').isVisible(), false);
  const positions = await panel.evaluate(el => {
    const rect = selector => el.querySelector(selector).getBoundingClientRect();
    return { titleX: rect('.drawer-head h2').x, fieldX: rect('[name="supplierId"]').x,
      filesY: rect('.invoice-attach-options details:first-child').y,
      financeY: rect('.invoice-attach-options details:last-child').y };
  });
  assert.ok(Math.abs(positions.titleX - positions.fieldX) <= 1, JSON.stringify(positions));
  assert.ok(Math.abs(positions.filesY - positions.financeY) <= 1, JSON.stringify(positions));
  assert.equal(await lines.locator('tbody tr').count(), 1);
  const title = lines.getByRole('cell').filter({ hasText: '27791-1/4_z02' });
  await title.waitFor();
  assert.ok(await title.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await lines.locator('tfoot tr').filter({ hasText: 'Итого' }).getByRole('button').count() === 0);
  assert.ok(await lines.getByRole('button', { name: 'Добавить доставку' }).isVisible());
  await screenshot(page, 'attachment-single-' + theme);
});
