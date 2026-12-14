import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { findBrowser } from '../../tools/browser-path.mjs';

const bridge = process.env.C329_PLAYWRIGHT;
const playwright = bridge ? await import(pathToFileURL(bridge).href) :
  await import('../../tools/design-checks/node_modules/playwright-core/index.mjs').catch(() => null);
const executablePath = findBrowser();
const origin = 'http://127.0.0.1:41749';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const rows = [
  { ip: '2001:db8::17', requests: 35, total: 8, loginFail: 5, credentialRefusals: 5, loginLimited: 2, c401: 5, c429: 2, lastFailureAt: '2026-12-14T11:57:02.201Z' },
  { ip: '192.0.2.19', requests: null, total: 5, loginFail: 2, c404: 5 },
];
const metrics = [
  ['speed.p95_ms', 'Ответ сервера', 'мс', 50, '11'],
  ['errors.total', 'Ошибок у пользователей', '', 0, '10'],
  ['data.fill_total', 'Записей, которые нужно заполнить', '', 4347, '12'],
];

async function fixture(t, { theme = 'light', role = 'admin' } = {}) {
  const browser = await playwright.chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
  const errors = [], securityCalls = [];
  let respondSecurity;
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ theme, role }) => {
    localStorage.setItem('dc-theme', theme);
    if (role) {
      sessionStorage.setItem('dc_token', 'test-token');
      sessionStorage.setItem('dc_user', JSON.stringify({ username: 'учебная', role }));
    }
    const setZoom = () => { document.documentElement.style.zoom = '1.25'; };
    document.addEventListener('DOMContentLoaded', setZoom, { once: true });
  }, { theme, role });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    const path = url.pathname;
    if (path === '/api/health/security') {
      securityCalls.push(url.searchParams.get('days'));
      return respondSecurity ? respondSecurity(route) : route.fulfill({ json: {
        updatedAt: '2026-12-14T12:00:00.000Z', from: '2026-12-14T00:00:00.000Z', to: '2026-12-14T12:00:00.000Z',
        collectionStartedAt: '2026-12-14T10:00:00.000Z', items: rows,
        alerts: [{ ip: rows[0].ip, loginFail: 5 }], coverage: { partial: true },
        totals: { requests: 950, loginFail: 5, credentialRefusals: 5, loginLimited: 2, c401: 8, c403: 0, c404: 5, c429: 2, c401Refresh: 1, c401Health: 0, c401Other: 2, c401Authorized: 2 },
        threshold: { attempts: 5, windowMinutes: 10 },
      } });
    }
    if (path === '/api/control/catalog') return route.fulfill({ json: { items: metrics.map(([key, label, unit]) => ({ key, label, unit, group: 'summary' })), groups: { summary: 'Показатели' } } });
    if (path === '/api/control/monthly') {
      return route.fulfill({ json: { items: Array.from({ length: 6 }, (_, index) => {
        const month = String(index + 7).padStart(2, '0');
        return { month: '2026-' + month, m: Object.fromEntries(metrics.filter(metric => metric[4] === month).map(([key,,, value]) => [key, { last: value }])) };
      }) } });
    }
    if (path.startsWith('/api/')) return route.fulfill({ json: { items: [], logins: [], activity: [] } });
    const asset = path === '/admin/' ? '../admin/index.html' : path.replace(/^\/admin\//, '../admin/').replace(/^\/app\//, '../pwa/');
    if (!asset.startsWith('../admin/') && !asset.startsWith('../pwa/')) return route.abort();
    try {
      return route.fulfill({ body: await readFile(new URL(asset, import.meta.url)), contentType: mime[extname(asset)] });
    } catch { return route.fulfill({ status: 404 }); }
  });
  await page.clock.install({ time: new Date('2026-12-14T12:00:00Z') });
  await page.goto(origin + '/admin/');
  return { page, errors, securityCalls, response: fn => { respondSecurity = fn; } };
}
const browserMissing = !playwright || !executablePath ? 'Нужны Playwright и Chromium' : false;
const tab = (page, id) => page.locator('.tab[data-tab="' + id + '"]');
async function shot(page, name) {
  const root = process.env.C329_EVIDENCE;
  if (!root) return;
  await mkdir(root, { recursive: true });
  await page.screenshot({ path: join(root, name + '.png'), animations: 'disabled' });
}

for (const theme of ['light', 'dark']) test('C329: заполненное «Состояние» при 125%, ' + theme, { skip: browserMissing }, async t => {
  const { page, errors, securityCalls } = await fixture(t, { theme });
  await tab(page, 'server').click();
  await page.getByRole('button', { name: 'Безопасность в «Состоянии»' }).click();
  const block = page.getByRole('region', { name: 'Безопасность' });
  await block.getByText('Серия отказов входа.', { exact: false }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).zoom), '1.25');
  assert.match(await block.innerText(), /включительно.*исключительно/s);
  assert.match(await block.innerText(), /Объём запросов доступен с начала сбора/);
  assert.match(await block.innerText(), /Охват неполный/);
  assert.doesNotMatch(await block.innerText(), /test-token/);
  await block.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await shot(page, 'security-overview-' + theme);
  const sourceTable = block.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Последний отказ', exact: true }) }).first();
  assert.ok(await sourceTable.evaluate(el => el.scrollWidth <= el.parentElement.clientWidth + 2), 'таблица адресов помещается при 125%');
  await block.getByRole('combobox', { name: 'Фильтр отказов' }).selectOption('login');
  assert.equal(await block.getByRole('button', { name: 'Разбор адреса', exact: false }).count(), 1);
  await block.getByRole('combobox', { name: 'Фильтр отказов' }).selectOption('series');
  assert.equal(await block.getByRole('button', { name: 'Разбор адреса', exact: false }).count(), 1);
  await block.getByRole('button', { name: 'Разбор адреса ' + rows[0].ip }).click();
  await block.getByText('Разбор адреса ' + rows[0].ip, { exact: true }).waitFor();
  await shot(page, 'security-' + theme);
  await block.getByRole('button', { name: '30 дней', exact: true }).click();
  await block.getByText('Серия отказов входа.', { exact: false }).waitFor();
  assert.deepEqual(securityCalls, ['1', '30']);
  await page.getByRole('button', { name: 'Свои месяцы' }).click();
  const cards = page.locator('#control-root .cc-cards');
  await cards.getByText('50 мс', { exact: true }).waitFor();
  assert.match(await cards.innerText(), /Ошибок у пользователей\n0/);
  assert.match(await cards.innerText(), /4\s347/);
  assert.match(await cards.innerText(), /Месяц значения — 2026-11/);
  assert.match(await cards.innerText(), /Диск занят\nнет данных/);
  await cards.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await shot(page, 'months-' + theme);
  await block.getByRole('button', { name: 'Входы и действия', exact: true }).click();
  await page.locator('#visits-box').getByText('Последний вход', { exact: true }).waitFor();
  await page.clock.runFor(120_000);
  assert.deepEqual(securityCalls, ['1', '30']);
  assert.deepEqual(errors, []);
});

test('C329: автоматическое обновление видимой вкладки через минуту', { skip: browserMissing }, async t => {
  const { page, securityCalls } = await fixture(t);
  await tab(page, 'control').click();
  const block = page.getByRole('region', { name: 'Безопасность' });
  await block.getByText('Серия отказов входа.', { exact: false }).waitFor();
  await page.clock.runFor(55_000);
  assert.deepEqual(securityCalls, ['1']);
  const issued = page.waitForResponse(/health\/security/);
  await page.clock.runFor(7_000);
  await issued;
  assert.deepEqual(securityCalls, ['1', '1']);
});

test('C329: пауза скрытой вкладки, один запрос и безопасный повтор', { skip: browserMissing }, async t => {
  const { page, securityCalls, response } = await fixture(t);
  await tab(page, 'control').click();
  const block = page.getByRole('region', { name: 'Безопасность' });
  await block.getByText('Серия отказов входа.', { exact: false }).waitFor();
  const changeVisibility = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await changeVisibility(true);
  await page.clock.runFor(120_000);
  assert.deepEqual(securityCalls, ['1']);
  let pending;
  response(route => new Promise(resolve => { pending = async () => { await route.fulfill({ status: 500, json: { message: 'Учебное скрытое сообщение' } }); resolve(); }; }));
  const issued = page.waitForRequest(/health\/security/);
  await changeVisibility(false);
  await issued;
  await page.clock.runFor(120_000);
  assert.deepEqual(securityCalls, ['1', '1']);
  assert.equal(await block.getByRole('button', { name: 'Обновить' }).isDisabled(), true);
  await pending();
  await block.getByText('Не удалось обновить сводку.', { exact: false }).waitFor();
  assert.doesNotMatch(await block.innerText(), /Учебное скрытое сообщение/);
  response(route => route.fulfill({ json: { items: rows, alerts: [{}], totals: { requests: 0 }, coverage: { partial: true, reasons: ['read_unavailable'] } } }));
  await block.getByRole('button', { name: 'Обновить' }).click();
  await block.getByText('Сводка временно недоступна.', { exact: false }).waitFor();
  assert.match(await block.locator('.cc-cards').innerText(), /Запросы API\s+нет данных/);
  assert.equal(await block.getByText(rows[0].ip, { exact: true }).count(), 0);
  response(route => route.fulfill({ status: 403, json: { message: 'Учебное скрытое сообщение' } }));
  await block.getByRole('button', { name: 'Обновить' }).click();
  await block.getByText('Раздел доступен только администратору.').waitFor();
  assert.equal(await block.getByText(rows[0].ip, { exact: true }).count(), 0);
  response(null);
  await block.getByRole('button', { name: 'Обновить' }).click();
  await block.getByText('Обновлено', { exact: false }).waitFor();
  assert.deepEqual(securityCalls, ['1', '1', '1', '1', '1']);
  await page.locator('#logout-btn').click();
  await page.clock.runFor(120_000);
  assert.equal(await block.isVisible(), false);
  assert.equal(await block.getByText(rows[0].ip, { exact: true }).count(), 0);
  assert.deepEqual(securityCalls, ['1', '1', '1', '1', '1']);
});

test('C329: исторические 401 и 404 без разбивки и без тревоги', { skip: browserMissing }, async t => {
  const { page, response } = await fixture(t);
  response(route => route.fulfill({ json: {
    items: [{ ip: rows[1].ip, total: 14, c401: 8, c404: 6, loginFail: 8 }],
    totals: { c401: 8, c403: 0, c404: 6 }, alerts: [],
  } }));
  await tab(page, 'control').click();
  const block = page.getByRole('region', { name: 'Безопасность' });
  await block.getByRole('button', { name: 'Разбор адреса ' + rows[1].ip }).waitFor();
  assert.equal(await block.getByText('Серия отказов входа.', { exact: true }).isVisible(), false);
  await block.getByText('Разбивка HTTP 401', { exact: true }).click();
  const breakdown = block.locator('details');
  assert.match(await breakdown.innerText(), /При входе\s+нет данных/);
  assert.match(await breakdown.innerText(), /Остальные запросы\s+нет данных/);
  await block.getByRole('combobox', { name: 'Фильтр отказов' }).selectOption('login');
  await block.getByText('По этому фильтру адресов нет.', { exact: true }).waitFor();
});

test('C329: серия до полуночи видна отдельно от счётчиков текущих суток', { skip: browserMissing }, async t => {
  const { page, response } = await fixture(t);
  response(route => route.fulfill({ json: {
    from: '2026-12-14T00:00:00Z', to: '2026-12-14T00:02:00Z', updatedAt: '2026-12-14T00:02:00Z',
    items: [rows[1]], alerts: [{ ip: rows[0].ip, loginFail: 6, lastFailureAt: '2026-12-13T23:59:58Z' }],
    threshold: { attempts: 5, windowMinutes: 10 },
  } }));
  await tab(page, 'control').click();
  const block = page.getByRole('region', { name: 'Безопасность' });
  const button = block.getByRole('button', { name: 'Разбор адреса ' + rows[0].ip });
  await block.getByText('Серия отказов входа.', { exact: true }).waitFor();
  assert.equal(await button.count(), 0);
  await block.getByRole('combobox', { name: 'Фильтр отказов' }).selectOption('series');
  assert.match(await button.locator('xpath=ancestor::tr').innerText(), /нет данных/);
  await button.click();
  await block.getByText(/Короткое окно, 10 мин. UTC — отказов входа 6.*13\.12\.2026.*23:59:58 UTC/).waitFor();
  await block.getByText('За выбранный период счётчики этого адреса недоступны.', { exact: false }).waitFor();
});

for (const role of ['manager', null]) test('C329: без запроса сводки, ' + (role || 'аноним'), { skip: browserMissing }, async t => {
  const { page, securityCalls } = await fixture(t, { role });
  if (role) await tab(page, 'control').click();
  assert.equal(await page.locator('#security-root').isVisible(), false);
  assert.deepEqual(securityCalls, []);
});

test('C329: общая серия без адреса и без дубля адресного предупреждения', { skip: browserMissing }, async t => {
  const { page, errors, response } = await fixture(t);
  const root = page.locator('#security-root');
  let addresses = [];
  response(route => route.fulfill({ json: {
    totals: { loginFail: 6 }, items: [], alerts: addresses,
    overallLoginAlert: { loginFail: 6 }, coverage: { partial: true, reasons: ['unverified_proxy'] },
    threshold: { attempts: 5, windowMinutes: 10 },
  } }));
  await tab(page, 'control').click();
  await root.getByText('Серия отказов входа по всем адресам.', { exact: true }).waitFor();
  await root.getByText(/В коротком окне — 6 ответов 401 при входе/).waitFor();
  assert.equal(await root.getByText(/Адресов с серией/).count(), 0);

  addresses = [{ ip: rows[0].ip, loginFail: 5 }];
  await root.getByRole('button', { name: 'Обновить', exact: true }).click();
  await root.getByText(/Адресов с серией/).waitFor();
  assert.equal(await root.getByText('Серия отказов входа по всем адресам.', { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});
