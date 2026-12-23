import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://correction104.invalid', root = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, theme = 'light', conflict = '') {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4500);
  const errors = [], writes = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%">' +
      ['tokens', 'base', 'list', 'form', 'screens', 'kit/kit'].map(file => '<link rel="stylesheet" href="ui/' + file + '.css">').join('') +
      '<body><main></main></body></html>' });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
    }
    if (req.method() === 'GET' && url.pathname === '/api/salesorders/s/lines-lookup') {
      return route.fulfill({ json: [{ id: 'l', productionNo: '21-26', seqNo: 7, title: 'Площадка' }] });
    }
    if (req.method() === 'GET' && url.pathname === '/api/stock/movements') {
      reads.push(url.searchParams.get('id'));
      return route.fulfill({ json: { items: [{ id: 'm', cancelledAt: conflict === 'cancelled' ? '2026-12-19T13:12:00Z' : null }] } });
    }
    if (req.method() === 'POST' && url.pathname === '/api/stock/movements/m/correct') {
      writes.push(req.postDataJSON());
      if (conflict && writes.length === 1) return route.fulfill({ status: 409, json: { message: conflict === 'cancelled' ? 'Движение уже отменено' : 'Проверьте количество' } });
      return route.fulfill({ status: 201, json: { id: 'item', quantity: 6 } });
    }
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/#movements');
  await page.evaluate(async () => {
    window.moves = (await import('./sections/movements.js')).movements;
    window.row = { id: 'm', materialId: 'item', materialName: 'Профиль 60×30', date: '2026-12-19T08:32:00Z',
      type: 'out', delta: -4, unit: 'м', canCancel: true };
    window.changes = [];
  });
  const open = (data, list = false) => page.evaluate(([data, list]) => {
    const m = { ...row, ...data };
    const actions = list ? moves.list.rowAction(m) : moves.card.actions(m);
    window.result = actions.find(a => a && a.label.startsWith('Исправить')).run(m, { changed: () => changes.push('changed'), reload: () => changes.push('reload') });
  }, [data, list]);
  const dialog = page.getByRole('dialog');
  const capture = async name => {
    if (process.env.C366_SHOTS) await dialog.screenshot({ path: process.env.C366_SHOTS + '/104-' + name + '.png', animations: 'disabled' });
  };
  return { page, open, dialog, input: dialog.locator('input'), capture, writes, reads };
}

for (const [theme, data, expected] of [
  ['light', { issuedTo: 'Иванов', salesOrderId: 's', salesOrderLineId: 'l' }, /21-26-7.*Площадка.*Иванов/s],
  ['dark', { reason: 'Брак при обрезке', materialName: 'Профиль ' + 'ДлинныйАртикул'.repeat(7) }, /Брак при обрезке/],
  ['soft', { issuedTo: 'Монтажная бригада' }, /Монтажная бригада/],
]) test('104 · назначение, исходная запись и последствия · ' + theme, async t => {
  const { page, open, input, dialog, capture, writes } = await fixture(t, theme);
  await open(data, theme === 'dark');
  await input.press('Tab');
  if (theme === 'light' && (await dialog.innerText()).includes('Выдано')) await dialog.getByText(/21-26-7/).waitFor();
  await input.fill('2,5');
  await capture(theme);
  const text = await dialog.innerText();
  assert.match(text, expected);
  assert.match(text, /19\.12\.2026 11:32/);
  assert.match(text, /4 м/);
  assert.match(text, /проведено/i);
  assert.match(text, /отмен.*нов/is);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await input.press('Enter');
  await page.evaluate(() => window.result);
  assert.deepEqual(writes, [{ qty: 2.5 }]);
  if (theme !== 'dark') assert.deepEqual(await page.evaluate(() => changes), ['changed', 'reload']);
});

test('104 · после открытия запись отменена, ввод остаётся, повторная отправка недоступна', async t => {
  const { page, open, input, dialog, capture, writes, reads } = await fixture(t, 'soft', 'cancelled');
  await open({ issuedTo: 'Участок 3' });
  await input.fill('2,5');
  await input.press('Enter');
  await dialog.getByText(/отменено/i).first().waitFor();
  await capture('cancelled');
  assert.equal(await input.inputValue(), '2,5');
  assert.equal(await input.isEditable(), false);
  assert.deepEqual(reads, ['m']);
  assert.match(await dialog.innerText(), /16:12/);
  assert.doesNotMatch(await dialog.innerText(), /исправление не проведено/i);
  assert.equal(await dialog.getByRole('button', { name: 'Исправить', exact: true }).count(), 0);
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  await dialog.getByRole('button', { name: 'Выйти без сохранения' }).click();
  await page.evaluate(() => window.result);
  assert.deepEqual(writes, [{ qty: 2.5 }]);
  assert.deepEqual(await page.evaluate(() => changes), ['changed', 'reload']);
  assert.doesNotMatch(await page.locator('body').innerText(), /Списание исправлено/);
});

test('104 · другой конфликт не превращает действующее списание в отменённое', async t => {
  const { page, open, input, dialog, writes } = await fixture(t, 'dark', 'other');
  await open({});
  await input.fill('9');
  await input.press('Enter');
  await dialog.getByText('Проверьте количество').waitFor();
  assert.equal(await input.inputValue(), '9');
  assert.equal(await input.isEditable(), true);
  await input.fill('3');
  await input.press('Enter');
  await page.evaluate(() => window.result);
  assert.deepEqual(writes, [{ qty: 9 }, { qty: 3 }]);
});

test('104 · Escape и отмена с изменениями, возврат к вводу и отказ без записи', async t => {
  const { page, open, input, dialog, capture, writes } = await fixture(t);
  await open({}, true);
  await input.fill('1,25');
  await input.press('Escape');
  assert.equal(await dialog.count(), 1);
  await capture('exit');
  await page.keyboard.press('Escape');
  assert.equal(await input.inputValue(), '1,25');
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  await dialog.getByRole('button', { name: 'Выйти без сохранения' }).press('Enter');
  await page.evaluate(() => window.result);
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(writes, []);
});

test('104 · без изменений выход сразу, недоступные движения не исправляются', async t => {
  const { page, open, input, dialog, writes } = await fixture(t);
  await open({});
  await input.press('Escape');
  assert.equal(await dialog.count(), 0);
  const labels = await page.evaluate(() => [{ cancelledAt: '2026-12-19T13:12:00Z', canCancel: false }, { cancelOf: 'origin', canCancel: false },
    { type: 'in' }, { reservationId: 'r' }, { canCancel: false }].flatMap(data => {
    const m = { ...row, ...data };
    return [...moves.list.rowAction(m) || [], ...moves.card.actions(m)].filter(Boolean).map(a => a.label);
  }));
  assert.ok(!labels.some(label => label.startsWith('Исправить')));
  assert.deepEqual(writes, []);
});

test('104 · двойной Enter и Escape до ответа не дублируют исправление или обновление карточки', async t => {
  const { page, open, input, dialog, writes } = await fixture(t);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route('**/api/stock/movements/m/correct', async route => { await wait; await route.fallback(); });
  await open({});
  await input.fill('2');
  const sent = page.waitForRequest('**/api/stock/movements/m/correct');
  try {
    await input.press('Enter');
    await sent;
    await input.press('Enter');
    assert.equal(await dialog.getByRole('button', { name: 'Исправить', exact: true }).isEnabled(), false);
    await input.press('Escape');
  } finally { release(); }
  await page.evaluate(() => window.result);
  assert.deepEqual(await page.evaluate(() => changes), ['changed', 'reload']);
  assert.deepEqual(writes, [{ qty: 2 }]);
});

test('104 · смена сессии с изменённым полем не возвращает окно предыдущего пользователя', async t => {
  const { page, open, input, dialog, writes } = await fixture(t);
  await open({ issuedTo: 'Иванов' });
  await input.fill('3');
  await page.evaluate(async () => (await import('./core/api.js')).resetRequestScope());
  await page.evaluate(() => window.result);
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(writes, []);
});
