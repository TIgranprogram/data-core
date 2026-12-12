import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const origin = 'http://qa-c287-dialog.invalid';
const assets = new URL('../../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort('blockedbyclient');
    if (url.pathname === '/app/') return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><button id="open">Открыть</button><input id="login" aria-label="Вход">',
    });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5), assets);
      if (!file.href.startsWith(assets.href)) return route.abort('blockedbyclient');
      try { return await route.fulfill({ contentType: 'text/javascript', body: await readFile(file) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (url.pathname === '/api/auth/confirm') return route.fulfill({ json: { token: route.request().postDataJSON().password } });
    if (url.pathname === '/api/fixture' && route.request().method() === 'DELETE') {
      const confirmed = route.request().headers()['x-confirm-token'] === 'new-proof';
      return route.fulfill({ json: { confirmed } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async () => {
    const { modal, withConfirm } = await import('/app/ui/kit/dialog.js');
    const { toastError } = await import('/app/ui/kit/toast.js');
    const { api, session } = await import('/app/core/api.js');
    session.user = { role: 'manager' };
    window.fixture = { modal, withConfirm, toastError, api, session };
  });
  return page;
}

test('обычная отмена возвращает фокус, смена сеанса закрывает окно и запрещает старый submit', async t => {
  const page = await fixture(t);
  await page.locator('#open').focus();
  await page.evaluate(() => {
    const { modal } = window.fixture;
    window.external = new AbortController();
    window.first = modal({ title: 'Внешняя отмена', signal: window.external.signal });
  });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'dialog');
  await page.evaluate(() => window.external.abort());
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open');
  assert.equal(await page.evaluate(() => Promise.race([window.first,
    new Promise(resolve => setTimeout(() => resolve('Окно не закрыто'), 500)),
  ])), null);

  const result = await page.evaluate(async () => {
    const { modal, session } = window.fixture;
    const input = document.createElement('input');
    input.value = 'Поле прежней формы';
    let runs = 0;
    const open = modal({ title: 'Старая форма', body: input, onOk: () => { runs++; return true; } });
    const oldForm = input.form;
    session.clear();
    document.querySelector('#login').focus();
    oldForm.dispatchEvent(new Event('submit', { cancelable: true }));
    return {
      accepted: await Promise.race([open, new Promise(resolve => setTimeout(() => resolve('Окно не закрыто'), 500))]),
      visible: document.querySelectorAll('.modal-back').length,
      focus: document.activeElement.id,
      runs,
    };
  });
  assert.deepEqual(result, { accepted: null, visible: 0, focus: 'login', runs: 0 });
});

test('отменённое действие не создаёт уведомление, штатная ошибка остаётся видимой', async t => {
  const page = await fixture(t);
  const outcome = await page.evaluate(() => {
    const { toastError } = window.fixture;
    toastError(Object.assign(new Error('Сеанс изменился'), { sessionCancelled: true }), 'удалить');
    const before = document.querySelectorAll('.toast').length;
    toastError(Object.assign(new Error('Проверьте позицию'), { status: 400 }), 'удалить');
    return { before, after: document.querySelectorAll('.toast').length };
  });
  assert.deepEqual(outcome, { before: 0, after: 1 });
});

test('завершение прежнего подтверждения не снимает подтверждение нового сеанса', async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    const { withConfirm } = window.fixture;
    window.old = withConfirm(() => new Promise(resolve => { window.finishOld = resolve; }))
      .then(() => false, error => error.sessionCancelled === true);
  });
  await page.locator('.modal input[name="password"]').fill('old-proof');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await page.waitForFunction(() => typeof window.finishOld === 'function');
  await page.evaluate(() => {
    const { withConfirm, session } = window.fixture;
    session.clear();
    session.user = { role: 'manager' };
    window.replacement = withConfirm(() => new Promise(resolve => { window.finishReplacement = resolve; }));
  });
  await page.locator('.modal input[name="password"]').fill('new-proof');
  await page.getByRole('button', { name: 'Подтвердить' }).click();
  await page.waitForFunction(() => typeof window.finishReplacement === 'function');
  const outcome = await page.evaluate(async () => {
    const { api } = window.fixture;
    window.finishOld();
    const cancelled = await window.old;
    const during = await api('/fixture', { method: 'DELETE' });
    window.finishReplacement();
    await window.replacement;
    const after = await api('/fixture', { method: 'DELETE' });
    return { cancelled, during: during.confirmed, after: after.confirmed };
  });
  assert.deepEqual(outcome, { cancelled: true, during: true, after: false });
});
