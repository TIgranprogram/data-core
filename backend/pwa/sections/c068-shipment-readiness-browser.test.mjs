import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://127.0.0.1:4068';
const assets = new URL('../', import.meta.url);
const shipments = '/api/salesorders/order/shipments';
const user = { id: 'c068-manager', role: 'manager', displayName: 'Проверка отгрузки', sections: ['salesorders'], canMoney: false };
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const ready = { id: 'ready', title: 'Готовая рама', unit: 'шт', qty: 2 };
const assembly = { id: 'module', title: 'Модульная конструкция', unit: 'шт', qty: 6,
  requiresProductionReason: true, canShip: false, missing: ['Ещё в работе: Сварка'], links: [{ label: 'Открыть W-12', href: '#work?open=work-12' }] };
const reserved = { id: 'stock', title: 'Покупная секция', unit: 'шт', qty: 3, canShip: false, missing: ['Бронь не выдана со склада'] };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true, args: ['--disable-background-networking'] }); });
after(async () => { await browser?.close(); });

async function fixture(t, { lines, theme, width = 1440, newWork = false }) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  const errors = [], posts = [];
  const order = { id: 'order', orderNo: 'УЧ-68', customer: 'Учебный заказчик', stage: 'production', lines };
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/app/')) {
      const file = url.pathname.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: user });
    if (url.pathname === '/api/salesorders/order') return route.fulfill({ json: order });
    if (url.pathname === shipments && req.method() === 'GET') {
      const remaining = lines.map(line => ({ ...line, incomeId: line.id, left: line.qty }));
      return route.fulfill({ json: { items: [], remaining, stage: order.stage } });
    }
    if (url.pathname === shipments && req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push(body);
      if (newWork && !body.reason) return route.fulfill({ status: 400, json: {
        code: 'REASON_REQUIRED', message: 'Укажите причину, изготовление выбранной позиции ещё не завершено',
      } });
      return route.fulfill({ status: 201, json: { id: 'shipment-1' } });
    }
    if (url.pathname === '/api/shipments/shipment-1/pdf') return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#salesorders?of=shipdo&open=order');
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const drawer = page.locator('.drawer').filter({ hasText: 'Отгрузка · заказ № УЧ-68' });
  await drawer.getByText('Позиции к отгрузке', { exact: true }).waitFor();
  return {
    page, drawer, errors, posts,
    ship: drawer.getByRole('button', { name: 'Отгрузить', exact: true }),
    select: title => drawer.getByRole('checkbox', { name: 'Отгрузить: ' + title, exact: true }),
    reason: drawer.getByRole('textbox', { name: /^Причина/ }),
  };
}

async function screenshot(page, file) {
  const dir = process.env.C068_SHIP_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, file + '.png'), animations: 'disabled' });
}

test('C068-2: незавершённую позицию выбирают явно и отправляют с причиной', async t => {
  const { page, drawer, errors, posts, select, ship, reason } = await fixture(t, { theme: 'dark', width: 1024, lines: [assembly] });
  assert.equal(await select(assembly.title).isChecked(), false);
  assert.equal(await reason.count(), 0);
  await drawer.getByText('Ещё в работе: Сварка', { exact: false }).waitFor();
  await select(assembly.title).check();
  await drawer.getByRole('textbox', { name: 'Причина отгрузки до завершения изготовления' }).waitFor();
  await ship.click();
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  assert.equal(posts.length, 0);
  await reason.fill('Сборку завершат на объекте');
  await screenshot(page, 'c068-before-finish-dark');
  await ship.click();
  await drawer.waitFor({ state: 'hidden' });
  assert.deepEqual(posts.map(({ lines, reason }) => ({ lines, reason })), [
    { lines: [{ incomeId: assembly.id, qty: 6 }], reason: 'Сборку завершат на объекте' },
  ]);
  assert.deepEqual(errors, []);
});

test('C068-2: складская бронь и частичное количество остаются разными случаями', async t => {
  const { page, drawer, errors, posts, select, ship, reason } = await fixture(t, { theme: 'light', lines: [ready, assembly, reserved] });
  assert.equal(await select(ready.title).isChecked(), true);
  assert.equal(await select(assembly.title).isChecked(), false);
  assert.equal(await select(reserved.title).count(), 0);
  await drawer.getByText('Бронь не выдана со склада', { exact: true }).waitFor();
  await drawer.getByRole('textbox', { name: 'Причина неполной отгрузки', exact: true }).waitFor();
  await select(assembly.title).check();
  await drawer.getByRole('textbox', { name: 'Причина неполной отгрузки до завершения изготовления', exact: true }).waitFor();
  await select(assembly.title).uncheck();
  await reason.fill('Остальное доставят отдельно');
  const quantityFits = await drawer.getByRole('textbox', { name: 'Сколько: ' + ready.title }).evaluate(input =>
    input.getBoundingClientRect().right <= input.closest('.table-wrap').getBoundingClientRect().right);
  assert.equal(quantityFits, true, 'поле количества целиком видно в узкой панели');
  await screenshot(page, 'c068-partial-light');
  await ship.click();
  await drawer.waitFor({ state: 'hidden' });
  assert.deepEqual(posts.map(({ lines, reason }) => ({ lines, reason })), [
    { lines: [{ incomeId: ready.id, qty: 2 }], reason: 'Остальное доставят отдельно' },
  ]);
  assert.deepEqual(errors, []);
});

test('C068-2: при изменившейся готовности серверный отказ открывает поле причины', async t => {
  const { page, drawer, errors, posts, ship, reason } = await fixture(t, { theme: 'light', lines: [ready], newWork: true });
  assert.equal(await reason.count(), 0);
  await ship.click();
  await reason.waitFor();
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].reason, undefined);
  await reason.fill('Завершат изготовление на объекте');
  await ship.click();
  await drawer.waitFor({ state: 'hidden' });
  assert.deepEqual(posts[1].lines, [{ incomeId: ready.id, qty: 2 }]);
  assert.equal(posts[1].reason, 'Завершат изготовление на объекте');
  assert.deepEqual(errors, []);
});
