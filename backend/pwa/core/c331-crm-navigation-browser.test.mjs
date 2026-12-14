import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c331-navigation.test';
const files = { app: new URL('../', import.meta.url), admin: new URL('../../admin/', import.meta.url) };
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const roles = {
  admin: { id: 'admin', username: 'admin-fixture', role: 'admin', displayName: 'Тестовый администратор' },
  user: { id: 'user', username: 'user-fixture', role: 'user', displayName: 'Тестовый сотрудник' },
  stock: { id: 'stock', username: 'stock-fixture', role: 'r-pipe', baseRole: 'manager', roleLabel: 'Труборез',
    displayName: 'Тестовый кладовщик', sections: ['stock'], canMoney: false },
};
const stockItem = { id: 'pipe', materialId: 'pipe', name: 'Труба 40×20×2', metal: 'pipe', unit: 'м',
  materialGrade: 'Ст3', countMode: 'single', quantity: 12, washed: true, categoryId: 'pipe-cat', dims: { length: 6000 },
  sectionProfile: { shape: 'rect', state: 'complete', label: '40×20×2', widthMm: 40, heightMm: 20, wallMm: 2 } };
const stockHash = (kind) => kind === 'stock' ? '#stock?view=pipe' : '#stock?all=1';
const list = (items) => ({ items, total: items.length, page: 1, limit: 50, counts: {} });
let browser;

before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

function fixtureResponse(path, role) {
  switch (path) {
    case '/auth/me': return role;
    case '/health/backups/reminder': return { lastDownloadAt: '2026-12-10', releasesSince: 0 };
    case '/admin/users': return list([{ ...roles.admin, active: true }, { ...roles.user, active: true }]);
    case '/stock/items': return list([stockItem]);
    case '/stock/zones': return list([{ id: 'zone', name: 'Трубы' }]);
    case '/stock/categories': return list([{ id: 'pipe-cat', name: 'Профильные трубы' }]);
    case '/audit-logs/facets': return { entityTypes: [], actions: [], users: [] };
    case '/audit-logs':
    case '/audit-logs/app': return list([{ id: 'audit-row', actorName: 'Тестовый сотрудник', action: 'update',
      entityType: 'Material', entityId: 'pipe', createdAt: '2026-12-10T12:00:00Z' }]);
    case '/dicts': return list([{ title: 'Номенклатура', items: [{ key: 'categories', title: 'Категории', count: 1 }] }]);
    case '/dicts/categories': return { ...list([{ id: 'pipe-cat', name: 'Профильные трубы' }]),
      dict: { key: 'categories', title: 'Категории', columns: [{ key: 'name', label: 'Название' }], fields: [] } };
    default: return { ...list([]), feed: [], week: [], metrics: {} };
  }
}

async function fixture(t, { kind, prefix, theme, width }) {
  const role = roles[kind];
  const context = await browser.newContext({
    serviceWorkers: 'block', viewport: { width: kind === 'stock' ? 1600 : width, height: 980 }, reducedMotion: 'reduce',
  });
  t.after(() => context.close());
  await context.addInitScript(({ role, theme }) => {
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dca_user', JSON.stringify(role));
    localStorage.setItem('dc-theme', theme);
  }, { role, theme });
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  page.on('pageerror', (error) => errors.push(error.stack));
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || !url.pathname.startsWith(prefix + '/')) return route.abort();
    const pathname = url.pathname.slice(prefix.length);
    if (pathname.startsWith('/api/')) return route.fulfill({ json: fixtureResponse(pathname.slice(4), role) });
    if (pathname === '/app/version.json' || pathname === '/admin/version.json') {
      return route.fulfill({ json: { v: 'c331-fixture', n: 331 } });
    }
    const parsed = /^\/(app|admin)\/(.*)$/.exec(pathname);
    if (!parsed) return route.fulfill({ status: 404 });
    const [, section, leaf] = parsed;
    const file = leaf || 'index.html';
    const type = types[extname(file)];
    if (!type || file.includes('..')) return route.fulfill({ status: 404 });
    try {
      return await route.fulfill({ contentType: type, body: await readFile(new URL(file, files[section])) });
    } catch { return route.fulfill({ status: 404 }); }
  });
  return { page, errors };
}

async function screenshot(page, name) {
  const dir = process.env.C331_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png') });
}

async function assertOnScreen(page, menu) {
  const rect = await menu.boundingBox();
  assert.ok(rect);
  const viewport = page.viewportSize();
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= viewport.width
    && rect.y + rect.height <= viewport.height, JSON.stringify(rect));
  const hasEmptyGroup = await menu.locator('.pm-group').evaluateAll(groups =>
    groups.some(group => !group.querySelector('.pm-item')));
  assert.equal(hasEmptyGroup, false);
}

for (const prefix of ['', '/db']) {
  for (const [theme, width] of [['light', 1440], ['dark', 1024]]) {
    for (const kind of Object.keys(roles)) {
      test('Настройки ' + kind + ' · ' + (prefix || '/') + ' · ' + theme, async (t) => {
        const { page, errors } = await fixture(t, { kind, prefix, theme, width });
        const appPath = prefix + '/app/';
        const adminPath = prefix + '/admin/';
        const backHash = stockHash(kind);
        const stockRow = kind === 'stock' ? page.locator('[data-material-id="pipe"]').first()
          : page.getByText(stockItem.name, { exact: true }).first();
        await page.goto(origin + appPath + backHash);
        await stockRow.waitFor();
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
        const button = page.getByRole('button', { name: 'Настройки', exact: true });
        const menu = page.locator('.pm-settings');
        const item = (name) => menu.getByRole('menuitem', { name, exact: true });
        const group = (name) => menu.getByRole('group', { name, exact: true });
        const open = async () => { await button.click(); await menu.waitFor(); };
        await button.focus();
        await button.press('Enter');
        await menu.waitFor();
        assert.equal(await item('CRM').count(), 0);
        assert.equal(await menu.locator('a[href="/"]').count(), 0);
        assert.equal(await group('Система').count(), kind === 'admin' ? 1 : 0);
        assert.equal(await group('Данные').count(), kind === 'stock' ? 0 : 1);
        assert.equal(await menu.locator('.pm-group.sep').count(), 1);
        assert.equal(await item('Администрирование').count(), kind === 'admin' ? 1 : 0);
        assert.equal(await item('Справочники').count(), kind === 'stock' ? 0 : 1);
        assert.equal(await item('Корзина').count(), kind === 'stock' ? 0 : 1);
        assert.equal(await item('История').count(), kind === 'admin' ? 1 : 0);
        assert.equal(await item('Установить на телефон').isVisible(), true);
        await assertOnScreen(page, menu);
        if (prefix) await screenshot(page, 'pwa-' + kind + '-' + theme);
        await page.keyboard.press('End');
        assert.equal(await item('Выйти').evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Home');
        const firstItem = kind === 'stock' ? 'Установить на телефон' : 'Справочники';
        assert.equal(await item(firstItem).evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        assert.equal(await button.getAttribute('aria-expanded'), 'false');
        assert.equal(await button.evaluate(el => el === document.activeElement), true);
        assert.equal(new URL(page.url()).hash, backHash);

        if (kind !== 'stock') {
          const steps = [['Справочники', '#dicts', 'Профильные трубы'], ['Корзина', '#trash', 'Корзина пуста']];
          if (kind === 'admin') steps.push(['История', '#history', roles.user.displayName]);
          for (const [name, hash, landmark] of steps) {
            await open();
            await item(name).click();
            await page.waitForURL(url => url.hash === hash);
            await page.locator('#page').getByText(landmark, { exact: true }).first().waitFor();
            await menu.waitFor({ state: 'detached' });
            await page.getByRole('button', { name: 'Назад', exact: true }).click();
            await page.waitForURL(url => url.hash === backHash);
            await stockRow.waitFor();
          }
        }

        if (kind === 'admin') {
          await open();
          assert.equal(await item('Администрирование').getAttribute('href'), adminPath);
          await item('Администрирование').click();
          await page.waitForURL(origin + adminPath);
          await page.locator('#users-table tbody').getByText(roles.user.displayName).waitFor();
          const side = page.getByRole('complementary', { name: 'Меню администрирования' });
          assert.equal(await side.getByRole('link', { name: 'CRM', exact: true }).count(), 0);
          assert.equal(await side.locator('#crm-link').count(), 0);
          const back = side.getByRole('link', { name: 'Рабочее место', exact: true });
          assert.equal(await back.getAttribute('href'), '../app/');
          const adminLogout = side.getByRole('button', { name: 'Выйти', exact: true });
          await adminLogout.scrollIntoViewIfNeeded();
          assert.equal(await adminLogout.isVisible(), true);
          assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
          if (prefix) await screenshot(page, 'admin-' + theme);
          await side.getByRole('button', { name: 'Журнал', exact: true }).click();
          await page.locator('#audit-table').getByText('Тестовый сотрудник', { exact: true }).waitFor();
          await back.click();
          await page.waitForURL(url => url.pathname === appPath);
          await button.waitFor();
        }

        await open();
        await item('Выйти').click();
        await page.getByRole('textbox', { name: 'Логин' }).waitFor();
        assert.deepEqual(errors, []);
      });
    }
  }
}
