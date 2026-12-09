// Запуск из корня кандидата. Требуется отдельная Mongo 4.4 rs0 :27397 с четырьмя
// восстановленными коллекциями; скрипт меняет только эту одноразовую копию.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const backend = fileURLToPath(new URL('../../../backend/', import.meta.url));
const out = fileURLToPath(new URL('./evidence/', import.meta.url));
await mkdir(out, { recursive: true });
const upload = await import('node:fs/promises').then(x => x.mkdtemp(resolve(process.env.TMPDIR, 'c297-ui-uploads-')));
process.chdir(backend);
const dbName = process.argv[2] || 'datacore-test-c297-ui';
assert.match(dbName, /^datacore-test-c297-ui(?:-[a-z0-9]+)?$/);
Object.assign(process.env, { MONGO_DB_TEST: dbName, MONGO_URI: `mongodb://127.0.0.1:27397/${dbName}?replicaSet=rs0&directConnection=true`,
  JWT_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex'), TS_NODE_FILES: 'true', UPLOAD_DIR: upload });
const require = createRequire(resolve(backend, 'package.json'));
require('ts-node/register');
const { loginAsAdmin, TEST_ADMIN_PASSWORD } = require('./test/setup/admin.fixture.ts');
process.env.ADMIN_PASSWORD = TEST_ADMIN_PASSWORD;
process.env.LOG_LEVEL = 'error';
const { createTestApp } = require('./test/setup/test-db.ts');
const { Types } = require('mongoose');
const ctx = await createTestApp({ preserveDatabase: true, strictValidation: true });
const db = ctx.connection.db;
assert.equal(db.databaseName, dbName);
assert.equal(ctx.connection.port, 27397);
assert.match((await db.admin().command({ buildInfo: 1 })).version, /^4\.4\./);
const origin = await ctx.app.getUrl();
const invoices = db.collection('supplyinvoices'), requests = db.collection('supplyrequests'), orgs = db.collection('organizations');
const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
const results = [];
try {
  const admin = await loginAsAdmin(ctx.app);
  const adminCall = (url, body) => fetch(origin + '/api/' + url, { method: 'POST', headers: { Authorization: `Bearer ${admin.access}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const username = 'c297-manager-' + randomBytes(4).toString('hex'), password = randomBytes(18).toString('hex');
  assert.equal((await adminCall('admin/users', { username, password, role: 'manager' })).status, 201);
  let invoice, lines;
  for await (const candidate of invoices.find({ status: 'paid', deletedAt: null, paymentSnapshot: { $exists: true }, receiptBoundaryAt: null, 'undatedPaymentEvidence.state': { $ne: 'pending' }, paymentAccountingVersion: { $ne: 1 }, supplierId: { $exists: true } })) {
    const rows = await requests.find({ invoiceId: candidate._id, deletedAt: null }).sort({ num: 1, _id: 1 }).toArray();
    if (rows.length >= 2 && !rows.some(x => x.status === 'received' || x.receivedQty > 0)) { invoice = candidate; lines = rows; break; }
  }
  assert.ok(invoice && lines);
  const source = invoice.supplierId, invoiceId = invoice._id, next = new Types.ObjectId(), duplicate = new Types.ObjectId();
  const supplier = 'Учебный прежний поставщик', newName = 'Учебный новый поставщик — длинное название для проверки выбора', duplicateName = 'Учебный поставщик с дублем';
  const contractId = new Types.ObjectId();
  // Обезличиваем видимые данные; финансовые значения и оригинальный снимок не переписываем.
  for (const [i, org] of (await orgs.find().sort({ _id: 1 }).toArray()).entries()) {
    const name = String(org._id) === String(source) ? supplier : `Учебная организация ${i + 1}`;
    await orgs.updateOne({ _id: org._id }, { $set: { name, shortName: name } });
  }
  await orgs.insertMany([{ _id: next, name: newName, inn: String(next), type: ['supplier'] }, { _id: duplicate, name: duplicateName, inn: String(duplicate), type: ['supplier'] }]);
  await db.collection('suppliercontracts').insertOne({ _id: contractId, supplierId: source, no: 'C297-QA-Д-' + String(contractId).slice(-4), date: new Date('2026-11-18'), status: 'active' });
  await invoices.updateOne({ _id: invoiceId }, { $set: { no: 'C297-QA', contractId, supplierName: supplier, fileIds: [], note: '' } });
  const duplicateInvoice = new Types.ObjectId();
  await invoices.insertOne({ _id: duplicateInvoice, version: 0, no: 'C297-QA', status: 'draft', supplierId: duplicate, supplierName: duplicateName });
  await requests.insertOne({ invoiceId: duplicateInvoice, supplierId: duplicate, title: 'Позиция дублирующего счёта', qty: 1, unit: 'шт', status: 'ordered' });
  for (const [i, line] of lines.entries()) await requests.updateOne({ _id: line._id }, { $set: { title: `Учебная строка ${i + 1}`, invoiceNo: 'C297-QA', note: '', photoIds: [] }, $unset: { article: '', orderLabel: '', salesOrderId: '', sheetExtra: '' } });
  const header = () => invoices.findOne({ _id: invoiceId });
  const getLines = () => requests.find({ _id: { $in: lines.map(x => x._id) } }).sort({ num: 1, _id: 1 }).toArray();
  const audit = () => db.collection('auditlogs').find({ entityId: invoiceId, action: 'supply.invoice.supplier_corrected' }).toArray();
  const before = await Promise.all([header(), getLines(), audit()]);
  const stable = async () => assert.deepEqual(await Promise.all([header(), getLines(), audit()]), before);
  const variants = [{ width: 1920, theme: 'light', panel: null }, { width: 2560, theme: 'dark', panel: 560 }, { width: 1024, theme: 'light', panel: null }];
  const captures = [];
  for (const [i, variant] of variants.entries()) {
    const { width, theme, panel } = variant;
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width, height: 1000 } });
    page.setDefaultTimeout(12000);
    const errors = [], patches = [];
    page.on('pageerror', err => errors.push(err.name));
    page.on('request', req => { if (req.method() === 'PATCH' && new URL(req.url()).pathname === `/api/supply/invoices/${invoiceId}`) patches.push(req.postDataJSON()); });
    await page.addInitScript(theme => localStorage.setItem('dc-theme', theme), theme);
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/app/')) return route.continue();
      const root = resolve(backend, 'pwa'), file = resolve(root, url.pathname.slice(5) || 'index.html');
      if (!file.startsWith(root + sep)) return route.abort();
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.webmanifest': 'application/manifest+json' };
      try { await route.fulfill({ path: file, ...(mime[extname(file)] ? { contentType: mime[extname(file)] } : {}) }); }
      catch { await route.fulfill({ status: 404 }); }
    });
    const requestUrl = j => `${origin}/app/#requests?view=list&q=C297-QA&open=${lines[j]._id}`;
    const invoiceUrl = `${origin}/app/#requests?view=list&q=C297-QA&of=invoicecard&open=${invoiceId}`;
    const menu = async name => {
      await page.getByRole('button', { name: 'Ещё действия', exact: true }).click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    };
    await page.goto(requestUrl(0));
    await page.locator('input[name=username]').fill(username);
    await page.locator('input[name=password]').fill(password);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(async () => (await import('/app/core/api.js')).session.role), 'manager');
    await page.goto(requestUrl(0));
    await menu('Изменить');
    await page.getByRole('link', { name: 'Изменить в счёте →' }).click();
    await page.waitForURL(u => u.hash.includes('of=invoicecard') && u.hash.includes(String(invoiceId)));
    await menu('Реквизиты счёта');
    const select = page.locator('select[name=supplierId]');
    await select.waitFor({ state: 'attached' });
    const chooser = page.locator('select[name=supplierId] + .sel-wrap input');
    const form = page.locator('.drawer').filter({ has: select });
    if (panel) await form.evaluate((el, width) => { el.style.setProperty('width', width + 'px', 'important'); el.style.setProperty('min-width', '0', 'important'); }, panel);
    const save = page.getByRole('button', { name: 'Сохранить', exact: true });
    const reason = page.locator('[name=reason]');
    const choose = async (label, id, byKey = false) => {
      assert.equal(await select.locator(`option[value="${id}"]`).textContent({ timeout: 2000 }), label);
      await chooser.fill(label.slice(0, -3));
      const option = page.locator('.sel-wrap .combo-opt').filter({ hasText: label });
      await option.waitFor();
      if (byKey) {
        const list = page.locator('.sel-wrap .combo-list:visible');
        const bounds = await list.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        await list.screenshot({ path: resolve(out, `supplier-open-${theme}-${width}.png`), animations: 'disabled' });
      }
      if (byKey) { await chooser.press('ArrowDown'); await chooser.press('Enter'); }
      else await option.click();
      assert.equal(await select.inputValue(), String(id));
    };
    await choose(duplicateName, duplicate, true);
    await save.click();
    await page.getByText(/Укажите причину смены поставщика/).last().waitFor();
    assert.equal(patches.length, 0);
    await stable();
    await chooser.scrollIntoViewIfNeeded();
    const actualTheme = await page.locator('html').getAttribute('data-theme');
    assert.equal(actualTheme || 'light', theme);
    const box = await form.boundingBox();
    assert.ok(box && box.width <= width && (!panel || Math.abs(box.width - panel) <= 2));
    const fields = await chooser.evaluate(el => {
      const r = el.getBoundingClientRect();
      return { x: r.x, right: r.right, screen: innerWidth, focused: el.matches(':focus') };
    });
    assert.ok(fields.x >= 0 && fields.right <= fields.screen);
    const evidence = `manager-${theme}-${width}.png`;
    await form.screenshot({ path: resolve(out, evidence), animations: 'disabled',
      mask: [form.locator('.drawer-head .k-head-row b'), form.locator('input[name=date]')], maskColor: theme === 'dark' ? '#293344' : '#cdd5d1' });
    captures.push({ width, theme, panel: Math.round(box.width), evidence });
    if (i !== variants.length - 1) { await page.close(); continue; }
    await reason.fill('Исправлена организация по первичному документу');
    const responseFor = () => page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/supply/invoices/${invoiceId}`);
    let action = responseFor(); await save.click(); assert.equal((await action).status(), 409);
    await stable();
    await page.getByText('У выбранного поставщика уже есть счёт с таким номером.', { exact: false }).waitFor();
    assert.ok(await save.isDisabled());
    // В этой же форме можно исправить выбор; введённая причина не теряется.
    await choose(newName, next);
    action = responseFor(); await save.click(); assert.equal((await action).status(), 200);
    assert.equal(patches.length, 2);
    assert.deepEqual(patches.map(p => p.supplierId), [String(duplicate), String(next)]);
    const [saved, savedLines, logs] = await Promise.all([header(), getLines(), audit()]);
    assert.equal(String(saved.supplierId), String(next));
    assert.equal(saved.contractId, undefined);
    assert.equal(saved.amount, before[0].amount);
    assert.deepEqual(saved.paymentSnapshot, before[0].paymentSnapshot);
    assert.deepEqual(savedLines.map(x => x.priceHint), before[1].map(x => x.priceHint));
    assert.ok(savedLines.every(x => String(x.supplierId) === String(next)));
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].details, { before: { supplierId: String(source), supplierName: supplier }, after: { supplierId: String(next), supplierName: newName }, meta: { reason: 'Исправлена организация по первичному документу' } });
    const api = path => page.evaluate(async path => (await import('/app/core/api.js')).api(path), path);
    await page.goto(invoiceUrl);
    await page.reload();
    await page.locator('.drawer .drawer-head').filter({ hasText: newName }).waitFor();
    const fetched = await api('/supply/invoices/' + invoiceId);
    assert.equal(fetched.supplierId, String(next));
    assert.equal(fetched.requests.length, lines.length);
    for (const [j, line] of lines.entries()) {
      await page.goto(requestUrl(j));
      await menu('Изменить');
      await page.getByRole('link', { name: 'Изменить в счёте →' }).waitFor();
      await page.locator('.drawer').getByText(newName, { exact: true }).waitFor();
      assert.equal((await api('/supply/requests/' + line._id)).supplierName, newName);
    }
    assert.deepEqual(errors, []);
    results.push({ role: 'manager', checks: ['reason:no PATCH', 'duplicate:409, no writes', 'save:200', 'reopen invoice and all requests', 'contract removed', 'stored amounts and payment snapshot equal', 'one audit: before/after/reason'], lines: lines.length, captures });
    await page.close();
  }
  await writeFile(resolve(out, 'browser-results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results));
} finally { await browser.close(); await ctx.app.close(); }
