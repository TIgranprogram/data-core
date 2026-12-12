import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const origin = 'http://qa-c287-card.invalid';
const assets = new URL('../../', import.meta.url);
const subject = 'aaaaaaaaaaaaaaaaaaaa1287';
const neighbor = 'aaaaaaaaaaaaaaaaaaaa1288';
const stockId = 'aaaaaaaaaaaaaaaaaaaa1289';
const user = { id: 'qa-c287-card', displayName: 'Учебный менеджер', role: 'manager', canMoney: true, sections: ['requests', 'stock'] };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const tests = [
  { width: 1024, theme: 'light' }, { width: 1024, theme: 'dark' },
  { width: 1440, theme: 'light' }, { width: 1440, theme: 'dark' },
];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, { width, theme }) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const row = { id: subject, num: 1287, title: 'Профиль C287', article: 'C287-A', qty: 7, unit: 'м', status: 'requested', notes: 'Исходная заметка' };
  const sibling = { ...row, id: neighbor, num: 1288, article: 'C287-B', qty: 91 };
  const stock = { id: stockId, name: 'Профиль склад C287', article: 'C287-S', quantity: 15, unit: 'м', status: 'ok', free: 15, reservedQty: 0 };
  const state = { writes: [], errors: [], next: null, request: row, sibling, stock };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort('blockedbyclient');
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5) || 'index.html', assets);
      if (!file.href.startsWith(assets.href)) return route.abort('blockedbyclient');
      try { return await route.fulfill({ contentType: mime[extname(path === '/app/' ? 'index.html' : path)] || 'application/octet-stream', body: await readFile(file) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    const model = path === '/api/supply/requests/' + subject ? 'request' : path === '/api/stock/items/' + stockId ? 'stock' : null;
    if (req.method() === 'PATCH' && model) {
      const data = req.postDataJSON();
      state.writes.push({ model, data, status: state.next?.status ?? 200 });
      if (state.next) {
        const previous = state.next;
        state.next = null;
        return route.fulfill(previous);
      }
      const { expectedQty, ...fields } = data;
      Object.assign(state[model], fields);
      return route.fulfill({ json: state[model] });
    }
    if (req.method() !== 'GET') return route.fulfill({ status: 204 });
    if (model) return route.fulfill({ json: state[model] });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/requests') return route.fulfill({ json: items([state.request, state.sibling]) });
    if (path === '/api/supply/requests/' + neighbor) return route.fulfill({ json: state.sibling });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { suppliers: [], categories: [], companies: [], requestedBy: [] } });
    if (path === '/api/stock/items') return route.fulfill({ json: items([state.stock]) });
    return route.fulfill({ json: items([]) });
  });
  return { page, state };
}

async function edit(panel) {
  await button(panel, 'Ещё действия').click();
  await panel.getByRole('menuitem', { name: 'Изменить', exact: true }).click();
}

async function rejectAtBottom(panel, state, status, json) {
  const body = panel.locator('.drawer-body');
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert(await body.evaluate(el => el.scrollTop > 100), 'форма должна быть прокручена до отправки');
  state.next = { status, json };
  await button(panel, 'Сохранить').click();
}

async function checkGeometry(locator, expectedFocus, outline = false) {
  await locator.waitFor();
  const actual = await locator.evaluate((node, id) => {
    const focused = document.activeElement;
    const frame = node.closest('.drawer-body').getBoundingClientRect();
    const buttonBar = node.closest('.drawer').querySelector('.drawer-foot').getBoundingClientRect();
    const message = node.getBoundingClientRect();
    const style = getComputedStyle(focused);
    return {
      role: node.getAttribute('role'),
      focused: id === 'message' ? focused === node : focused.name === id,
      visible: message.top >= Math.max(0, frame.top) - 1 && message.bottom <= Math.min(innerHeight, frame.bottom) + 1,
      overlapsButtons: message.bottom > buttonBar.top + 1,
      description: focused.getAttribute('aria-describedby'),
      invalid: focused.getAttribute('aria-invalid'),
      hasOutline: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2,
      messageId: node.id,
    };
  }, expectedFocus);
  assert.equal(actual.focused, true, 'ошибка должна дать ожидаемый фокус');
  assert.equal(actual.visible, true, 'сообщение целиком видно внутри панели');
  assert.equal(actual.overlapsButtons, false, 'сообщение не перекрывает кнопки');
  if (outline) assert.equal(actual.hasOutline, true, 'программный фокус заметен');
  return actual;
}

async function capture(page, name, geometry) {
  const dir = process.env.C287_CARD_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(dir, name + '.json'), JSON.stringify(geometry, null, 2) + '\n');
}

for (const options of tests) test('C287 · видимость ошибок общей карточки · ' + options.theme + ' ' + options.width, async t => {
  const { page, state } = await fixture(t, options);
  const code = options.theme + '-' + options.width;
  const panel = page.locator('.drawer').last();
  await page.goto(origin + '/app/#requests?open=' + subject);
  await edit(panel);
  const qty = panel.locator('[name=qty]');
  const note = panel.locator('[name=notes]');
  const save = button(panel, 'Сохранить');
  const alert = panel.locator('.form-error[role=alert]:visible');
  const inline = qty.locator('..').locator('.err');
  await qty.fill('12');
  await note.fill('Несохранённое примечание');

  await rejectAtBottom(panel, state, 400, { message: 'Проверьте количество', fields: [{ key: 'qty', message: 'Количество должно быть кратно упаковке' }] });
  await inline.getByText('Количество должно быть кратно упаковке', { exact: true }).waitFor();
  assert.equal(await alert.count(), 0, 'адресная причина показывается один раз');
  const field = await checkGeometry(inline, 'qty', true);
  assert.equal(field.invalid, 'true');
  assert(field.description?.split(' ').includes(field.messageId));
  await capture(page, 'request-400-field-' + code, field);

  await rejectAtBottom(panel, state, 400, { fields: ['qty'] });
  await inline.getByText('Проверьте значение', { exact: true }).waitFor();
  const fallback = await checkGeometry(inline, 'qty', true);
  assert.equal(fallback.invalid, 'true');
  assert.equal(await qty.inputValue(), '12');
  await capture(page, 'request-400-fallback-' + code, fallback);

  await rejectAtBottom(panel, state, 400, {});
  await alert.waitFor();
  assert.match(await alert.textContent(), /Не сохранено/);
  await checkGeometry(alert, 'message', true);
  assert.equal(await inline.isVisible(), false);
  assert.equal(await qty.getAttribute('aria-invalid'), null);

  await rejectAtBottom(panel, state, 500, { errorId: 'C287-TEST' });
  await alert.getByText(/C287-TEST/).waitFor();
  await capture(page, 'request-500-' + code, await checkGeometry(alert, 'message', true));
  assert.equal(await qty.inputValue(), '12');
  assert.equal(await note.inputValue(), 'Несохранённое примечание');

  await rejectAtBottom(panel, state, 409, { code: 'STALE', message: 'Количество заявки изменилось. Перечитайте карточку.' });
  await alert.getByText(/Количество заявки изменилось/).waitFor();
  await capture(page, 'request-stale-' + code, await checkGeometry(alert, 'message', true));
  assert(await save.isDisabled());
  assert.equal(await qty.inputValue(), '12');
  assert.equal(await note.inputValue(), 'Несохранённое примечание');
  state.request.qty = 11;
  await button(alert, 'Перечитать карточку').click();
  await button(page.locator('.modal'), 'Отмена').click();
  assert.equal(await qty.inputValue(), '12');
  await button(alert, 'Перечитать карточку').click();
  await button(page.locator('.modal'), 'Выйти').click();
  await qty.waitFor({ state: 'hidden' });
  await edit(panel);
  assert.equal(await qty.inputValue(), '11');
  await qty.fill('13');
  await save.click();
  await qty.waitFor({ state: 'hidden' });
  assert.equal(state.request.qty, 13);
  assert.equal(state.sibling.qty, 91);
  assert.equal(state.writes.filter(write => write.status === 200).length, 1);
  assert.equal(await alert.count(), 0);

  await page.goto(origin + '/app/#requests?open=' + neighbor);
  await edit(panel);
  assert.equal(await qty.inputValue(), '91');
  assert.equal(await alert.count(), 0);
  await page.goto(origin + '/app/?fixture=stock#stock?open=' + stockId);
  await edit(panel);
  const stockName = panel.locator('[name=name]');
  await stockName.fill('Уточнённый профиль C287');
  state.next = { status: 500, json: { errorId: 'C287-STOCK' } };
  await save.click();
  await alert.getByText(/C287-STOCK/).waitFor();
  await capture(page, 'stock-500-' + code, await checkGeometry(alert, 'message', true));
  assert.equal(await stockName.inputValue(), 'Уточнённый профиль C287');
  await save.click();
  await stockName.waitFor({ state: 'hidden' });
  assert.equal(state.stock.name, 'Уточнённый профиль C287');
  await alert.waitFor({ state: 'hidden' });
  assert.equal(await alert.count(), 0);
  assert.deepEqual(state.errors, []);
});
