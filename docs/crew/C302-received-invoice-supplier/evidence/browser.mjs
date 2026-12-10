import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from '../design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../browser-path.mjs';

const origin = 'http://localhost:3102';
const label = 'Исправить поставщика';
const reason = 'Исправление по учебному первичному документу';
const dir = fileURLToPath(new URL('../../docs/crew/C302-received-invoice-supplier/evidence', import.meta.url));
const fixtureFile = fileURLToPath(new URL('./c302-browser-fixture.json', import.meta.url));
const stdin = [];
for await (const chunk of process.stdin) stdin.push(chunk);
const session = JSON.parse(Buffer.concat(stdin).toString('utf8'));
assert.ok(session.access && session.refresh);
const admin = session.user.role === 'admin';
assert.ok(admin || session.user.role === 'manager');

const call = async (path, method = 'GET', body, status = 200) => {
  assert.ok(path.startsWith('/'));
  const r = await fetch(origin + '/api' + path, { method, redirect: 'error',
    headers: { Authorization: 'Bearer ' + session.access, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await r.json();
  assert.equal(r.status, status, method + ' ' + path + ' · ' + (result.code || result.message || ''));
  return result;
};
const collectionDoc = async (collection, id) => {
  assert.match(id, /^[0-9a-f]{24}$/);
  const { items } = await call('/admin/collections/' + collection + '/docs?q=' + id + '&limit=1');
  assert.equal(items.length, 1, collection);
  return items[0];
};
const pick = (obj, keys) => Object.fromEntries(keys.map(key => [key, obj[key]]));
const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
const beforePersistent = (line) => pick(line, ['status', 'qty', 'priceHint', 'paid', 'paidAt', 'receivedAt', 'receivedTo', 'receivedQty', 'warehouseId', 'storageItemId', 'stockItemId', 'materialId', 'costCenter', 'costObject']);
const beforeFinance = (inv) => pick(inv, ['amount', 'sourceAmount', 'paidAt', 'paidAmount', 'balanceDue', 'paymentState', 'paymentAccountingVersion', 'receiptBoundaryAt', 'vatAmount', 'payerCompanyId']);
const newPage = async (theme) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(({ session, theme, origin }) => {
    if (location.origin !== origin || sessionStorage.getItem('c302-initialized')) return;
    localStorage.setItem('dca_access', session.access);
    localStorage.setItem('dca_refresh', session.refresh);
    localStorage.setItem('dca_user', JSON.stringify(session.user));
    localStorage.setItem('dc-theme', theme);
    sessionStorage.setItem('c302-initialized', '1');
  }, { session, theme, origin });
  return page;
};
const openFromReceived = async (page, no) => {
  await page.goto(origin + '/app/#requests?view=list&status=received&q=' + encodeURIComponent(no));
  await page.getByRole('link', { name: '№ ' + no, exact: true }).first().click();
  await page.locator('.drawer-head').getByText('Счёт № ' + no, { exact: true }).waitFor();
};
const form = page => page.locator('[data-invoice-operation=correctSupplier]');
const save = page => page.locator('.drawer-foot').getByRole('button', { name: label, exact: true });
const openForm = async page => {
  await page.getByRole('button', { name: 'Ещё действия', exact: true }).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
  await form(page).waitFor();
};
const choose = async (page, supplier, picture) => {
  const select = form(page).locator('select[name=supplierId]');
  assert.ok(await select.locator('option[value="' + supplier.id + '"]').count(), 'Учебный поставщик отсутствует среди вариантов формы');
  const [mark, discriminator] = supplier.name.split(' ');
  await form(page).locator('input[role=combobox]').fill(mark + ' ' + discriminator);
  const option = page.getByRole('option').filter({ hasText: supplier.name });
  await option.waitFor();
  if (picture) await page.locator('.drawer').screenshot({ path: dir + '/' + picture });
  await option.click();
  assert.equal(await select.inputValue(), supplier.id);
  await form(page).getByLabel('Причина исправления').fill(reason);
};
const submit = async (page, path, status, code) => {
  const response = page.waitForResponse(r => r.url() === origin + '/api' + path + '/correct-supplier' && r.request().method() === 'POST');
  await save(page).click();
  const r = await response;
  const body = await r.json();
  assert.equal(r.status(), status, body.code || body.message);
  if (code) assert.equal(body.code, code);
  return body;
};

try {
  await mkdir(dir, { recursive: true });
  if (!admin) {
    const { invoice, no, replacement, version } = JSON.parse(await readFile(fixtureFile, 'utf8'));
    assert.match(no, /^C302-QA-[a-f0-9]+$/);
    for (const id of [invoice, replacement]) assert.match(id, /^[0-9a-f]{24}$/);
    const page = await newPage('dark');
    await openFromReceived(page, no);
    await page.getByRole('button', { name: 'Ещё действия', exact: true }).click();
    assert.equal(await page.getByRole('menuitem', { name: label, exact: true }).count(), 0);
    assert.equal(await page.locator('.drawer-body').getByRole('button', { name: label, exact: true }).count(), 0);
    await call('/supply/invoices/' + invoice + '/correct-supplier', 'POST',
      { supplierId: replacement, reason, version, confirmed: true }, 403);
    console.log('manager: в меню и карточке команды нет, сервер вернул 403');
  } else {
    const mark = 'C302-QA-' + randomBytes(5).toString('hex');
    const day = '2026-12-10';
    const partner = (kind, name) => call('/partners', 'POST', { kind, name: mark + ' ' + name }, 201);
    const old = await partner('supplier', 'Прежний поставщик');
    const next = await partner('supplier', 'Новый поставщик для учебного исправления');
    const third = await partner('supplier', 'Другой поставщик');
    const payer = await partner('our', 'Учебная компания');
    const contract = await call('/supply/contracts', 'POST', { supplierId: old.id, no: mark + '-Д', date: day }, 201);
    const make = async (supplier, no, amounts, attachedContract) => {
      const lines = [];
      for (const [index, priceHint] of amounts.entries()) {
        const line = await call('/supply/requests', 'POST',
          { supplierId: supplier.id, title: no + ' позиция ' + (index + 1), unit: 'шт', qty: 2, priceHint }, 201);
        lines.push(line.id);
      }
      const { items } = await call('/supply/invoices', 'POST', { requestIds: lines }, 201);
      assert.equal(items.length, 1);
      const id = items[0].id;
      const path = '/supply/invoices/' + id;
      const issued = await call(path, 'PATCH', { no, date: day, payerCompanyId: payer.id, issue: true, ...(attachedContract && { contractId: attachedContract.id }) });
      return { id, path, lines, issued };
    };
    const f = await make(old, mark, [100, 150], contract);
    await call(f.path + '/payments', 'POST', { clientUid: mark + '-pay', date: day, amount: 250, version: f.issued.version });
    // Первая строка приходуется на склад, вторая проходит прямой поставкой.
    await call(f.path + '/receive', 'POST', { requestIds: [f.lines[0]] });
    await call(f.path + '/receive', 'POST', { requestIds: [f.lines[1]], directCostCenter: 'smr', directCostObject: 'Учебная площадка' });
    const before = await call(f.path);
    assert.equal(before.contractNo, mark + '-Д');
    assert.equal(before.paidAmount, 250);
    assert.equal(before.balanceDue, 0);
    assert.equal(before.requests.length, 2);
    assert.ok(before.requests.every(line => line.status === 'received' && line.receivedQty === 2));
    const readLines = () => Promise.all(f.lines.map(id => collectionDoc('supplyrequests', id)));
    const linesBefore = await readLines();
    const ledger = await call(f.path + '/payments');
    const summaryPath = '/materials/' + linesBefore[0].materialId + '/summary';
    const prices = (await call(summaryPath)).prices;
    const dup = await make(third, mark, [40]);
    assert.notEqual(dup.id, f.id);
    const errors = [];
    const page = await newPage('light');
    page.on('pageerror', err => errors.push(err.name));
    await openFromReceived(page, mark);
    await page.locator('.drawer-head').getByText(old.name, { exact: false }).waitFor();
    await openForm(page);
    let writes = 0;
    page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/correct-supplier')) writes++; });
    await save(page).click();
    assert.equal(writes, 0);
    await choose(page, third);
    await submit(page, f.path, 409, 'INVOICE_NUMBER_EXISTS');
    await page.getByText('Счёт с таким номером у нового поставщика уже есть', { exact: false }).waitFor();
    await choose(page, next, '00-supplier-list.png');
    await page.locator('.drawer').screenshot({ path: dir + '/01-light-filled.png' });
    const saved = await submit(page, f.path, 200);
    assert.equal(saved.supplierName, next.name);
    await page.reload();
    await page.locator('.drawer-head').getByText(next.name, { exact: false }).waitFor();
    await page.locator('.drawer').screenshot({ path: dir + '/02-light-reopened.png' });
    const after = await call(f.path);
    assert.equal(after.supplierId, next.id);
    assert.equal(after.contractNo, null);
    assert.equal((await collectionDoc('supplyinvoices', f.id)).contractId, undefined);
    assert.deepEqual(beforeFinance(after), beforeFinance(before));
    assert.deepEqual(await call(f.path + '/payments'), ledger);
    assert.deepEqual((await call(summaryPath)).prices, prices);
    const linesAfter = await readLines();
    for (const [index, line] of linesAfter.entries()) {
      assert.equal(line.supplierId, next.id);
      assert.equal(line.supplierName, next.name);
      assert.deepEqual(beforePersistent(line), beforePersistent(linesBefore[index]));
      assert.equal(line.receiptSupplier?.supplierId, old.id);
      const apiLine = await call('/supply/requests/' + f.lines[index]);
      assert.equal(apiLine.supplierId, next.id);
      assert.equal(apiLine.supplierName, next.name);
    }
    const auditPath = '/audit-logs?entityId=' + f.id + '&action=supply.invoice.supplier_corrected';
    const audit = await call(auditPath);
    assert.equal(audit.total, 1);
    assert.equal(audit.items[0].details.before.supplierId, old.id);
    assert.equal(audit.items[0].details.after.supplierId, next.id);
    assert.equal(audit.items[0].details.meta.reason, reason);
    console.log('Полученные → форма → POST 200 → reload: 2 заявки, старый договор снят, суммы/платёж/приёмка/складские цены совпали, аудит 1; дубль 409');

    const dark = page;
    await dark.setViewportSize({ width: 1024, height: 900 });
    await dark.evaluate(() => localStorage.setItem('dc-theme', 'dark'));
    await dark.reload();
    await dark.locator('.drawer-head').getByText(next.name, { exact: false }).waitFor();
    assert.equal(await dark.locator('html').getAttribute('data-theme'), 'dark');
    await openForm(dark);
    await choose(dark, old);
    assert.ok(await form(dark).evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await dark.locator('.drawer').screenshot({ path: dir + '/03-dark-filled.png' });
    await call(f.path, 'PATCH', { note: 'Учебное параллельное изменение' });
    await submit(dark, f.path, 409, 'INVOICE_VERSION_CONFLICT');
    await form(dark).getByRole('button', { name: 'Обновить счёт', exact: true }).waitFor();
    assert.equal(await form(dark).getByLabel('Причина исправления').inputValue(), reason);
    assert.equal(await save(dark).isDisabled(), true);
    await dark.locator('.drawer').screenshot({ path: dir + '/04-dark-conflict.png' });
    assert.equal((await call(auditPath)).total, 1);
    console.log('устаревшая форма: 409, причина сохранена, повторная запись отключена, аудит прежний');

    await form(dark).getByRole('button', { name: 'Обновить счёт', exact: true }).click();
    const leave = dark.getByRole('button', { name: 'Выйти', exact: true });
    if (await leave.isVisible()) await leave.click();
    await form(dark).waitFor({ state: 'hidden' });

    const partial = await make(old, mark + '-PART', [80]);
    await call('/supply/requests/' + partial.lines[0] + '/receive', 'POST', { partial: true, qty: 1 });
    const partialBefore = await call(partial.path);
    assert.equal(partialBefore.requests[0].receivedQty, 1);
    assert.equal(partialBefore.requests[0].qty, 1);
    assert.notEqual(partialBefore.requests[0].status, 'received');
    await page.goto(origin + '/app/#requests?tab=invoices&of=invoicecard&open=' + partial.id);
    await page.locator('.drawer-body').getByText('Завершите приёмку частично принятой позиции', { exact: false }).waitFor();
    assert.equal(await page.locator('.drawer-body').getByRole('button', { name: label, exact: true }).count(), 0);
    const rejected = await call(partial.path + '/correct-supplier', 'POST', { supplierId: next.id, reason, version: partialBefore.version, confirmed: true }, 409);
    assert.equal(rejected.code, 'INVOICE_SUPPLIER_CORRECTION_PARTIAL_RECEIPT');
    assert.equal((await call(partial.path)).version, partialBefore.version);
    assert.equal((await call(partial.path)).supplierId, old.id);
    assert.deepEqual(errors, []);
    const latest = await call(f.path);
    await writeFile(fixtureFile, JSON.stringify({ invoice: f.id, no: mark, replacement: old.id, version: latest.version }));
    console.log('частичная приёмка с остатком: подсказка без действия в UI, 409 API, поставщик и версия сохранены; pageerror 0');
  }
} finally {
  await browser.close();
}
