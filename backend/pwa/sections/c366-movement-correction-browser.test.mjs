import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://movement103.invalid';
const root = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function scenario(t, theme, fault) {
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Europe/London', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [], writes = [], seen = new Map();
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%"><link rel="stylesheet" href="ui/tokens.css">' +
      '<link rel="stylesheet" href="ui/base.css"><link rel="stylesheet" href="ui/list.css"><link rel="stylesheet" href="ui/form.css">' +
      '<link rel="stylesheet" href="ui/screens.css"><link rel="stylesheet" href="ui/kit/kit.css"><body><main></main></body></html>' });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
    }
    const path = url.pathname;
    if (req.method() === 'POST' && ['/api/stock/movements/m/correct', '/api/stock/movements/m/cancel', '/api/stock/batch/b/cancel'].includes(path)) {
      const key = req.headers()['idempotency-key'];
      const data = req.postData() ? req.postDataJSON() : undefined;
      writes.push({ path, data, key });
      if (fault === 'invalid' && writes.length === 1) return route.fulfill({ status: 400, json: { message: 'Уточните количество' } });
      if (seen.size && !seen.has(key)) return route.fulfill({ status: 409, json: { message: 'Движение уже отменено' } });
      const json = path.includes('/movements/') ? { id: 'item', quantity: 8 } : { batchId: 'b', type: 'cancel' };
      seen.set(key, json);
      if (writes.length === 1) {
        if (fault === '504') return route.fulfill({ status: 504, json: { message: 'Нет ответа' } });
        if (fault === 'broken') return route.fulfill({ status: 201, contentType: 'application/json', body: '{"id":' });
        if (fault === 'wrong') return route.fulfill({ status: 201, json: { id: 'other' } });
      }
      return route.fulfill({ status: 201, json });
    }
    errors.push(path);
    return route.abort();
  });
  await page.goto(origin + '/app/#movements?type=out');
  await page.evaluate(async () => {
    const { movements } = await import('./sections/movements.js');
    window.movements = movements;
    window.row = { id: 'm', materialId: 'item', materialName: 'Профиль', batchId: 'b', date: '2026-12-31T21:15:00Z',
      type: 'out', delta: -4, unit: 'м', canCancel: true };
    window.changes = [];
    window.invoke = label => {
      const action = movements.card.actions(window.row).find(a => a.label === label);
      window.result = action.run(window.row, { changed: () => changes.push('changed'), reload: () => changes.push('reload') });
    };
  });
  return { page, writes, seen, dialog: page.getByRole('dialog'), invoke: name => page.evaluate(name => window.invoke(name), name) };
}

for (const [theme, fault] of [['light', '504'], ['dark', 'broken'], ['soft', 'wrong']]) {
  test('103 · исправление после потери подтверждения · ' + theme, async t => {
    const { page, writes, seen, dialog, invoke } = await scenario(t, theme, fault);
    await invoke('Исправить списание');
    const field = dialog.locator('input'), save = dialog.getByRole('button', { name: 'Исправить', exact: true });
    await field.fill('2');
    const response = page.waitForResponse(r => r.url().endsWith('/correct'));
    await save.press('Enter');
    await response;
    await page.waitForFunction(() => !document.querySelector('.modal') || document.querySelector('.modal .form-error:not([hidden])'));
    assert.equal(writes.length, 1);
    assert.equal(await dialog.count(), 1);
    assert.equal(await field.inputValue(), '2');
    assert.deepEqual(await page.evaluate(() => changes), []);
    await save.click();
    await page.evaluate(() => window.result);
    assert.deepEqual(await page.evaluate(() => changes), ['changed', 'reload']);
    assert.equal(writes.length, 2);
    assert.ok(writes[0].key && writes[0].key === writes[1].key);
    assert.deepEqual(writes.map(r => r.data), [{ qty: 2 }, { qty: 2 }]);
    assert.equal(seen.size, 1);
  });
}

test('103 · отклонённое количество можно изменить, новый ввод получает новый ключ', async t => {
  const { page, writes, dialog, invoke } = await scenario(t, 'light', 'invalid');
  await invoke('Исправить списание');
  await dialog.locator('input').fill('12');
  await dialog.locator('input').press('Enter');
  await page.waitForFunction(() => !document.querySelector('.modal') || document.querySelector('.modal .form-error:not([hidden])'));
  assert.equal(await dialog.count(), 1);
  await dialog.locator('input').fill('2');
  await dialog.locator('input').press('Enter');
  await page.evaluate(() => window.result);
  assert.notEqual(writes[0].key, writes[1].key);
  assert.deepEqual(writes.map(w => w.data.qty), [12, 2]);
});

test('103 · отмена пакета требует подтверждения, отмена диалога ничего не пишет', async t => {
  const { page, writes, dialog, invoke } = await scenario(t, 'soft');
  await invoke('Отменить всю операцию');
  assert.equal(await dialog.count(), 1);
  assert.match(await dialog.innerText(), /нескольк|все позиции/i);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.result);
  assert.equal(writes.length, 0);
  await invoke('Отменить всю операцию');
  await dialog.getByRole('button', { name: 'Отменить всю операцию' }).click();
  await page.evaluate(() => window.result);
  assert.deepEqual(writes.map(w => w.path), ['/api/stock/batch/b/cancel']);
});

test('103 · время МСК, операция, единица, отметка отмены и запрет исправления брони', async t => {
  const { page } = await scenario(t, 'dark');
  const result = await page.evaluate(() => {
    const { list } = movements;
    const m = { ...row, cancelledAt: '2026-12-31T21:20:00Z', canCancel: false };
    const cells = list.columns.map(c => c.render(m)).map(v => v?.textContent ?? v).join(' ');
    return [cells, list.card.sub(m), list.rowAction(m), list.rowAction({ ...row, reservationId: 'r' }).map(a => a.label),
      list.groupTotal([m, { ...row, type: 'in', delta: 4, cancelOf: 'm' }, row]).textContent];
  });
  assert.match(result[0], /Списание.*отменено/);
  assert.match(result[0], /-4 м/);
  assert.equal(result[2], null);
  assert.deepEqual(result[3], ['Отменить']);
  for (const text of result.slice(0, 2)) assert.match(text, /00:15/);
  assert.doesNotMatch(result[4], /приход/);
  assert.match(result[4], /расход 1/);
});

for (const batch of [false, true]) test('103 · повтор отмены при обрыве · ' + (batch ? 'пакет' : 'строка'), async t => {
  const { page, writes, dialog, invoke } = await scenario(t, 'soft', '504');
  const label = batch ? 'Отменить всю операцию' : 'Отменить движение';
  await invoke(label);
  assert.equal(await dialog.count(), 1);
  const confirm = dialog.getByRole('button', { name: label, exact: true });
  const response = page.waitForResponse(r => r.url().endsWith('/cancel'));
  await confirm.click();
  await response;
  await page.waitForFunction(() => !document.querySelector('.modal') || document.querySelector('.modal .form-error:not([hidden])'));
  assert.equal(await dialog.count(), 1);
  assert.deepEqual(await page.evaluate(() => changes), []);
  await confirm.click();
  await page.evaluate(() => window.result);
  assert.deepEqual(await page.evaluate(() => changes), ['changed', 'reload']);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].path, batch ? '/api/stock/batch/b/cancel' : '/api/stock/movements/m/cancel');
  assert.ok(writes[0].key && writes[0].key === writes[1].key);
});
