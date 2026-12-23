import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://registry110.invalid';
const root = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html' };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Как в PassportRegistryService.view, дата у действующей строки относится только к её редакции.
function registry(revision) {
  const passport = n => ({ incomeId: 'line', title: 'Качели', lineNo: 1, qty: 1, state: 'issued',
    document: { id: 'same', number: 'П-110', revision: n } });
  const receipt = { recipient: 'Север', actorName: 'Нина', handedOn: '2026-01-01', rows: [passport(1)] };
  const handed = revision === 1;
  return { orderId: 'order', productionNo: '110-26', orderNo: 'Д-5', ready: 1, handed: +handed, canHandover: !handed,
    current: handed ? receipt : null, history: [receipt], rows: [{ ...passport(revision), handedOn: handed ? receipt.handedOn : undefined }],
    fingerprint: 'version-' + revision, printNames: { line: 'Качели' }, unlinked: [] };
}

async function fixture(t, { theme = 'light', revision = 2, timezoneId = 'Europe/Moscow' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 }, deviceScaleFactor: 1.25, timezoneId, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const user = { id: 'actor', role: 'manager', displayName: 'Менеджер', sections: ['docs'] };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5) || 'index.html', root);
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) {
        return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
      }
      return route.fulfill({ status: 404 });
    }
    if (req.method() !== 'GET') { errors.push(path); return route.abort(); }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/passports/registry/order') return route.fulfill({ json: registry(revision) });
    if (path === '/api/passports/registry') {
      const r = registry(revision);
      return route.fulfill({ json: { items: [{ id: r.orderId, productionNo: r.productionNo, customer: 'Север', ready: 1,
        positions: 1, handed: r.handed, handedOn: r.current?.handedOn }], total: 1, page: 1, limit: 20 } });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#docs?tab=registries&registryState=all&registryOrder=order');
  const tables = page.locator('table[aria-label="Позиции реестра паспортов"]');
  const live = tables.first(), past = tables.nth(1);
  const list = page.getByRole('table', { name: 'Реестры паспортов по заказам' });
  await live.waitFor();
  await list.waitFor();
  const shot = async name => {
    if (process.env.C366_REGISTRY_EVIDENCE) await page.screenshot({ path: join(process.env.C366_REGISTRY_EVIDENCE, theme + '-' + name + '.png'), animations: 'disabled' });
  };
  async function reload(next) {
    revision = next;
    const refreshed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/passports/registry');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('data-changed')));
    await refreshed;
  }
  return { page, live, past, list, shot, reload };
}

for (const theme of ['light', 'dark', 'soft']) test('110 · новая редакция и история передачи предыдущей · ' + theme, async t => {
  const { page, live, past, shot } = await fixture(t, { theme, timezoneId: 'America/New_York' });
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const head = page.locator('summary').filter({ hasText: 'Север' });
  await head.press('Enter');
  await past.waitFor();
  await shot('versions');
  assert.match(await live.innerText(), /№ П-110 · ред. 2/);
  assert.match(await live.innerText(), /К передаче/);
  assert.equal(await live.getByRole('checkbox').count(), 1);
  assert.equal(await past.getByRole('checkbox').count(), 0);
  assert.match(await past.innerText(), /№ П-110 · ред. 1/);
  assert.match(await past.innerText(), /Передан/);
  assert.match(await past.innerText(), /01\.01\.2026/);
  assert.match(await head.innerText(), /01\.01\.2026/);
});

test('110 · в актуальном комплекте дата передачи остаётся календарной', async t => {
  const { live, list, shot } = await fixture(t, { revision: 1, timezoneId: 'America/New_York' });
  await shot('handed');
  assert.match(await list.innerText(), /Все переданы/);
  assert.equal(await live.getByRole('checkbox').count(), 0);
  assert.match(await live.innerText(), /01\.01\.2026/);
});

test('110 · после смены редакции открытый из заказа реестр согласован со списком', async t => {
  const { live, list, shot, reload } = await fixture(t, { revision: 1 });
  assert.match(await live.innerText(), /Передан/);
  await reload(2);
  await list.getByText('0 из 1').waitFor();
  await shot('reload');
  await live.getByText('К передаче').waitFor();
  assert.match(await live.innerText(), /ред. 2/);
  assert.equal(await live.getByRole('checkbox').count(), 1);
});

test('110 · при обновлении прежнего комплекта сохраняется отметка для передачи', async t => {
  const { page, live, reload } = await fixture(t);
  const pick = live.getByRole('checkbox');
  await pick.press('Space');
  await reload(2);
  await page.waitForLoadState('networkidle');
  assert.equal(await pick.isChecked(), true);
  assert.ok(await page.getByRole('button', { name: 'Передано заказчику' }).isEnabled());
});

test('110 · галочка старой редакции не выбирает новую с тем же номером', async t => {
  const { page, live, reload } = await fixture(t);
  const pick = live.getByRole('checkbox');
  await pick.press('Space');
  await reload(3);
  await live.getByText(/ред\. 3/).waitFor();
  assert.equal(await pick.isChecked(), false);
  assert.ok(await page.getByRole('button', { name: 'Передано заказчику' }).isDisabled());
});

test('110 · поздний ответ по прежней редакции не меняет статус передачи', async t => {
  const { page, live, reload } = await fixture(t);
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  let first = true;
  await page.route('**/api/passports/registry/order', async route => {
    if (!first) return route.fallback();
    first = false;
    await delayed;
    return route.fulfill({ json: registry(1) });
  });
  try {
    await reload(1);
    await reload(3);
    await live.getByText(/ред\. 3/).waitFor();
  } finally { release(); }
  await page.waitForLoadState('networkidle');
  assert.match(await live.innerText(), /ред\. 3/);
  assert.match(await live.innerText(), /К передаче/);
});

test('110 · запоздалый список не отмечает переданной новую редакцию', async t => {
  const { page, live, list } = await fixture(t);
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const pending = page.waitForRequest(r => new URL(r.url()).pathname === '/api/passports/registry');
  await page.route('**/api/passports/registry?*', async route => {
    await delayed;
    return route.fulfill({ json: { items: [{ id: 'order', productionNo: '110-26', customer: 'Север', ready: 1,
      positions: 1, handed: 1, handedOn: '2026-01-01' }], total: 1, page: 1, limit: 20 } });
  }, { times: 1 });
  const refresh = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('data-changed')));
  await refresh();
  await pending;
  try {
    const next = page.waitForRequest(r => new URL(r.url()).pathname === '/api/passports/registry', { timeout: 3000 });
    await refresh();
    await next;
  } finally { release(); }
  await page.waitForLoadState('networkidle');
  assert.match(await list.innerText(), /0 из 1/);
  assert.match(await live.innerText(), /К передаче/);
});

test('110 · раскрытие из списка после смены вкладки показывает действующую редакцию', async t => {
  const { page, list } = await fixture(t);
  await page.getByText('История передачи', { exact: true }).first().click();
  await list.getByText('110-26').click();
  const expanded = list.locator('table[aria-label="Позиции реестра паспортов"]').first();
  await expanded.waitFor();
  assert.match(await expanded.innerText(), /ред\. 2/);
  assert.match(await expanded.innerText(), /К передаче/);
});
