import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://search-fill.test';
const app = new URL('../', import.meta.url);
const person = { id: 'person-fixture', name: 'Тигран Учебный', position: 'Технолог', zoneCodes: [], zones: [] };
const request = { id: 'request-fixture', title: 'Учебная заявка Тиграна', status: 'requested', qty: 1, unit: 'шт' };
const expense = { key: 'exp-cost', area: 'Аналитика расходов', title: 'Не указано, куда пошло', count: 1, section: 'requests', items: [{ id: request.id, title: 'Учебный расход' }] };
const passport = { key: 'pp-name', area: 'Паспорта', title: 'Паспорт без наименования', count: 1, section: 'passports', items: [{ id: 'passport-fixture', title: 'Учебный паспорт' }] };
const undatedInvoice = { id: 'invoice-fixture', no: 'C309-ОП', date: '2026-11-24', status: 'issued', amount: 100,
  supplierName: 'Поставщик учебного счёта', payerCompanyId: 'company-fixture', payerName: 'Учебная компания',
  paymentState: 'date_required', requiresPaymentDate: true, undatedConfirmedAmountRub: 100, requests: [] };
const rows = (items = []) => ({ items, total: items.length, page: 1, limit: 25, counts: {}, facets: {} });
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { role = 'director', route }) {
  const user = { id: role, role, sections: ['requests', 'money', 'salesorders'], canMoney: role === 'director' };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const errors = [];
  const queries = [];
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-11-29T09:00:00Z'));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  await page.route('**/*', async route => {
    const requestUrl = new URL(route.request().url());
    const { pathname, searchParams } = requestUrl;
    if (requestUrl.origin !== origin) return route.abort();
    if (pathname.startsWith('/app/')) {
      const file = pathname.slice(5) || 'index.html';
      try {
        return await route.fulfill({ body: await readFile(new URL(file, app)), contentType: mime[extname(file)] || 'application/octet-stream' });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (pathname === '/api/client-errors') return route.fulfill({ status: 204 });
    assert.equal(route.request().method(), 'GET');
    queries.push({ pathname, query: Object.fromEntries(searchParams) });
    const json = value => route.fulfill({ json: value });
    switch (pathname) {
      case '/api/auth/me': return json(user);
      case '/api/staff': return json(rows([person]));
      case '/api/staff/person-fixture': return json(person);
      case '/api/zones': return json({ items: [], unassigned: [] });
      case '/api/dicts/persons': return json(rows([person, { id: 'different-person', name: 'Другой сотрудник', position: 'Замещает Тиграна' }]));
      case '/api/supply/requests': return json(rows(searchParams.has('search') ? [request] : []));
      case '/api/finance/summary': return json({ companies: [], total: {}, months: [], expensesByCostCenter: [{ center: 'Не указано', total: 150 }] });
      case '/api/finance/needs-fill': return json({ needsPaymentDate: { total: 1, items: [
        { id: 'not-an-invoice-id', invoiceId: undatedInvoice.id, title: 'Учебная оплата без даты' },
      ] } });
      case '/api/supply/invoices': {
        if (searchParams.get('q') !== 'сиденья') return json(rows());
        const page = Number(searchParams.get('page') || 1), limit = Number(searchParams.get('limit') || 10);
        const all = Array.from({ length: 12 }, (_, i) => i
          ? { ...undatedInvoice, id: 'test-' + i, no: 'ТЕСТ-' + i } : undatedInvoice);
        return json({ items: all.slice((page - 1) * limit, page * limit), total: all.length, page, limit });
      }
      case '/api/supply/invoices/invoice-fixture': return json(undatedInvoice);
      case '/api/fill-audit': {
        const groups = searchParams.has('only') ? [expense] : [expense, passport];
        return json({ groups, total: groups.length });
      }
      default: return json(rows());
    }
  });
  await page.goto(origin + '/app/#' + route);
  return { page, queries };
}

test('глобальный поиск находит сотрудника по имени и соблюдает доступ к карточке', async t => {
  for (const role of ['director', 'user']) {
    const { page, queries } = await fixture(t, { role, route: 'requests' });
    await page.getByRole('heading', { name: 'Заявки', exact: true }).waitFor();
    const search = page.getByLabel('Поиск по всему', { exact: true });
    await search.fill('Тигран');
    await search.press('Enter');
    await page.getByText(request.title, { exact: true }).waitFor();
    const staff = page.getByRole('heading', { name: 'Сотрудники', exact: true });
    if (role === 'director') {
      await staff.waitFor();
      const hit = page.getByText(person.name, { exact: true });
      await hit.waitFor();
      assert.equal(await page.getByText('Другой сотрудник', { exact: true }).count(), 0);
      await hit.click();
      await page.locator('.drawer-head').getByRole('heading', { name: person.name, exact: true }).waitFor();
      assert.equal(new URL(page.url()).hash, '#staff?of=staffcard&open=' + person.id);
    } else {
      assert.equal(await staff.count(), 0);
      assert.equal(queries.some(call => call.pathname === '/api/dicts/persons'), false);
    }
  }
});

test('из сводки денег открывается только выбранная группа заполнения', async t => {
  const { page, queries } = await fixture(t, { route: 'money?tab=summary&month=2026-11' });
  await page.getByRole('link', { name: /Не указано.*заполнить/ }).click();
  await page.getByText('Учебный расход', { exact: true }).waitFor();
  const passportGroup = page.getByRole('button', { name: /Паспорт без наименования/ });
  assert.equal(await passportGroup.count(), 0);
  assert.ok(queries.some(call => call.pathname === '/api/fill-audit' && call.query.only === expense.key));
  await page.getByRole('link', { name: 'Все группы', exact: true }).click();
  await passportGroup.waitFor();
  await page.goto(origin + '/app/#fill?g=exp-cost');
  await page.getByText('Учебный расход', { exact: true }).waitFor();
  await passportGroup.waitFor();
});

test('C309: из «Требуют заполнения» открывается датировка оплаты правильного счёта', async t => {
  const { page, queries } = await fixture(t, { role: 'director', route: 'fill?g=invoicePaymentDate' });
  await page.getByText('Учебная оплата без даты', { exact: true }).click();
  const drawer = page.locator('.drawer').last();
  await drawer.getByText('Заполнить дату подтверждённой оплаты', { exact: true }).waitFor();
  const route = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
  assert.equal(route.get('of'), 'invoicecard');
  assert.equal(route.get('open'), undatedInvoice.id);
  assert.ok(queries.some(call => call.pathname === '/api/supply/invoices/' + undatedInvoice.id));
  await drawer.locator('.drawer-head').getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.waitForURL(url => url.hash === '#fill?g=invoicePaymentDate');
  await page.getByText('Учебная оплата без даты', { exact: true }).waitFor();
});

test('по товару можно перейти из общего поиска в счёт, открыть все результаты и снять отбор', async t => {
  const { page, queries } = await fixture(t, { role: 'user', route: 'requests' });
  await page.getByRole('heading', { name: 'Заявки', exact: true }).waitFor();
  const search = page.getByLabel('Поиск по всему', { exact: true });
  await search.fill('сиденья для трибуны');
  await search.press('Enter');
  const suggestion = page.getByText('Искать счета по «сиденья»', { exact: true });
  assert.equal(await suggestion.getAttribute('href'), '#requests?tab=invoices&q=' + encodeURIComponent('сиденья'));
  await search.fill('сиденья');
  await search.press('Enter');
  const title = 'Счёт № ' + undatedInvoice.no;
  const first = page.getByText(title, { exact: true }).first();
  await first.waitFor();
  const calls = () => queries.filter(r => r.pathname === '/api/supply/invoices');
  assert.equal(calls().at(-1).query.q, 'сиденья');
  assert.equal(calls().at(-1).query.limit, '10');
  await first.click();
  await page.waitForURL(u => u.hash.includes('of=invoicecard&open=invoice-fixture'));
  await page.locator('.drawer').waitFor();
  assert.ok(queries.some(r => r.pathname.endsWith('/invoices/invoice-fixture')));
  await page.goBack();
  await page.getByText('Все результаты в разделе «Счета» (12) →', { exact: true }).click();
  const field = page.locator('.invl-tab input[inputmode=search]');
  await field.waitFor();
  assert.equal(await field.inputValue(), 'сиденья');
  await page.locator('.invl-tab').getByText(title, { exact: true }).waitFor();
  assert.equal(calls().at(-1).query.q, 'сиденья');
  await page.locator('.invl-tab').getByText('Сбросить всё', { exact: true }).click();
  await page.waitForURL(u => u.hash === '#requests?tab=invoices');
  assert.equal(await field.inputValue(), '');
});
