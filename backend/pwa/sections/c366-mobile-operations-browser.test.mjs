import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = new URL('../', import.meta.url);
const origin = 'https://mobile-operations.invalid';
const first = 'S-12345678', second = 'S-87654321';
const choose = name => ['На производство', name, 'Выдать в «' + name + '» без фамилии'];
const add = (name = 'Стяжка', n = 2) => ['Метизы', name, String(n), 'В список выдачи', 'Нет — к выдаче'];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Модель списывает до возврата 201. Ответ, чтение QR и смена сеанса управляются отдельно.
async function fixture(t, mode) {
  const page = await browser.newPage({ serviceWorkers: 'block', permissions: [], viewport: { width: 420, height: 880 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    const unexpected = await page.evaluate(() => window.probe?.unexpected || []);
    await page.close();
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
  });
  await page.route('**/*', async route => {
    const { origin: site, pathname } = new URL(route.request().url());
    if (site === origin && route.request().method() === 'GET') {
      if (pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
      const file = new URL(pathname.slice(5), root);
      if (/^\/app\/[\w./-]+\.(js|webp)$/.test(pathname) && file.href.startsWith(root.href)) {
        return route.fulfill({ contentType: pathname.endsWith('.js') ? 'text/javascript' : 'image/webp', body: await readFile(file) });
      }
    }
    errors.push(pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async ({ mode, first, second }) => {
    const id = n => String(n).padStart(24, '0');
    const items = ['Стяжка', 'Винт'].map((name, i) => ({ id: id(i + 1), name, quantity: 10, unit: 'шт' }));
    const applied = new Set(), gate = Promise.withResolvers();
    const s = window.probe = { writes: [], balances: [10, 10], pending: false, changes: 0, dict: [], reads: [], unexpected: [] };
    const list = rows => Response.json({ items: rows, total: rows.length });
    let user = 11, company = 21;
    const hold = async () => { s.pending = true; await gate.promise; s.pending = false; };
    window.release = () => gate.resolve();
    document.addEventListener('dc:changed', () => s.changes++);
    // Подмены до импорта сканера. Физические устройства не используются.
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
    Object.defineProperty(HTMLVideoElement.prototype, 'srcObject', { set() {} });
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { get: () => 4 });
    HTMLVideoElement.prototype.play = async () => {};
    window.BarcodeDetector = class { async detect() { return [{ rawValue: first }]; } };
    window.fetch = async (path, opts = {}) => {
      const url = new URL(path, location.href), key = url.pathname;
      if (url.origin !== location.origin) throw Error('Внешняя сеть закрыта');
      if (opts.method === 'POST' && key === '/api/auth/login') {
        return Response.json({ user: { id: id(user), organizationId: id(company), role: 'manager' }, access: 'demo-' + user, refresh: '' });
      }
      if (opts.method === 'POST' && key === '/api/stock/batch') {
        const { clientUid, lines, issuedTo, type } = JSON.parse(opts.body);
        const header = new Headers(opts.headers).get('Idempotency-Key');
        s.writes.push({ clientUid, header, lines, issuedTo, type, user });
        if (!applied.has(clientUid)) {
          applied.add(clientUid);
          for (const line of lines) s.balances[items.findIndex(i => i.id === line.materialId)] -= line.qty;
        }
        if (s.writes.length === 1) await hold();
        return Response.json({ type, batchId: clientUid, items: lines }, { status: 201 });
      }
      if ((opts.method ?? 'GET') === 'GET') {
        if (key === '/api/dicts/departments') {
          s.dict.push([user, company]);
          const names = user === 11 && company === 21 ? ['Монтаж', 'Сборка'] : ['Покраска'];
          return list(names.map((name, i) => ({ id: id(i + 50), name })));
        }
        if (key === '/api/stock/categories') return list([{ id: id(90), name: 'Метизы' }]);
        if (key === '/api/stock/items') return list(items.map((item, i) => ({ ...item, quantity: s.balances[i] })));
        if (key === '/api/supply/requests') return list([{ id: id(51), title: 'Поставка винтов', qty: 3, unit: 'шт' }]);
        if (key === '/api/qr/' + first || key === '/api/qr/' + second) {
          s.reads.push(key);
          if (key.endsWith(first) && mode === 'late-error') {
            await hold();
            return Response.json({ message: 'Не найдено' }, { status: 404 });
          }
          return Response.json({ entityType: 'S', id: key.endsWith(first) ? id(1) : id(2) });
        }
        if (key === '/api/stock/items/' + id(1) || key === '/api/stock/items/' + id(2)) {
          s.reads.push(key);
          if (key.endsWith(id(1)) && mode === 'late-card') await hold();
          return Response.json(items[mode === 'mismatch' || key.endsWith(id(2)) ? 1 : 0]);
        }
        if (['/api/stock/movements', '/api/stock/zones', '/api/dicts/persons', '/api/dicts/worktypes', '/api/salesorders/lookup'].includes(key)) return list([]);
      }
      s.unexpected.push([opts.method, key]);
      throw Error('Запрос вне сценария ' + key);
    };
    const { stockMobile } = await import('/app/sections/stock-mobile.js');
    const { session, login } = await import('/app/core/api.js');
    window.enter = async (nextUser, nextCompany) => {
      if (window.view) { session.clear(); window.view.destroy(); }
      user = nextUser; company = nextCompany;
      await login('demo', 'fixture');
      window.view = stockMobile.mount(document.querySelector('main'));
    };
    await window.enter(user, company);
  }, { mode, first, second });
  const button = label => page.getByText(label, { exact: true }).first();
  const click = async (...labels) => { for (const label of labels) await button(label).click(); };
  const state = () => page.evaluate(() => window.probe);
  const pending = () => page.waitForFunction(() => window.probe.pending);
  const release = async () => {
    await page.evaluate(() => window.release());
    await page.waitForFunction(() => !window.probe.pending);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const open = code => page.evaluate(q => window.view.update({ q }), code);
  const issue = async () => {
    await click('Выдать', ...choose('Монтаж'), ...add(), 'Выдать');
    await pending();
    assert.deepEqual((await state()).balances, [8, 10]);
  };
  await page.getByText('За неделю выдач нет').waitFor();
  return { page, button, click, state, pending, release, open, issue };
}

for (const repeat of [true, false]) {
  test('C366 · 93 · выдача после возврата в корзину ' + (repeat ? 'с повтором до 201' : 'с поздним 201'), async t => {
    const { page, click, state, issue, release } = await fixture(t);
    await issue();
    await click('Сменить получателя', '‹ Назад');
    if (repeat) {
      await click('Выдать');
      assert.equal((await state()).writes.length, 1);
    }
    await release();
    const stale = await page.getByRole('button', { name: 'Выдать', exact: true }).count();
    if (stale) await click('Выдать');
    await page.locator('.m-done').waitFor();
    const current = await state();
    assert.deepEqual(current.balances, [8, 10]);
    assert.equal(current.writes.length, 1);
    assert.equal(current.writes[0].type, 'out');
    assert.equal(current.writes[0].issuedTo, 'Монтаж');
    assert.deepEqual(current.writes[0].lines, [{ materialId: '000000000000000000000001', qty: 2 }]);
    assert.equal(current.changes, 1);
    assert.equal(stale, 0);
    // Намеренная выдача после видимого подтверждения должна получить новые ключи.
    await click('Да — ещё сюда', ...add(), 'Выдать');
    await page.waitForFunction(() => window.probe.changes === 2);
    const { balances, writes } = await state();
    assert.deepEqual(balances, [6, 10]);
    assert.equal(writes.length, 2);
    for (const field of ['clientUid', 'header']) {
      assert.ok(writes.every(w => w[field]));
      assert.notEqual(writes[0][field], writes[1][field]);
    }
  });
}

for (const step of ['выбор материала', 'новая строка', 'повтор до ответа']) {
  test('C366 · 93 · при смене получателя сохраняется только новая выдача · ' + step, async t => {
    const { click, issue, release, state, page } = await fixture(t);
    await issue();
    await click('Сменить получателя', ...choose('Сборка'), 'Ещё материал сюда же');
    if (step === 'выбор материала') {
      await page.getByText('Метизы').waitFor();
      await release();
      assert.match(await page.locator('main').innerText(), /Метизы/);
    }
    await click(...add('Винт', 3));
    if (step === 'повтор до ответа') {
      const both = page.getByRole('button', { name: 'Выдать всё (2 поз.)', exact: true });
      if (await both.count() && await both.isEnabled()) await both.click();
      assert.equal((await state()).writes.length, 1);
    }
    if (step !== 'выбор материала') await release();
    const text = await page.locator('main').innerText();
    assert.match(text, /Винт/);
    assert.match(text, /Сборка/);
    assert.doesNotMatch(text, /Стяжка/);
    await click('Выдать');
    await page.waitForFunction(() => window.probe.changes === 2);
    const { writes, balances } = await state();
    assert.deepEqual(writes.map(w => w.issuedTo), ['Монтаж', 'Сборка']);
    assert.deepEqual(writes[1].lines, [{ materialId: '000000000000000000000002', qty: 3 }]);
    assert.deepEqual(balances, [8, 7]);
  });
}

for (const [user, company, what] of [[12, 21, 'пользователя'], [11, 22, 'фирмы']]) {
  test('C366 · 95 · смена ' + what + ' во время отправки не переносит получателя или справочник', async t => {
    const { page, issue, click, state, release } = await fixture(t);
    await issue();
    await page.evaluate(([u, c]) => window.enter(u, c), [user, company]);
    await page.getByText('За неделю выдач нет').waitFor();
    await click('Выдать');
    const chooser = await page.locator('main').innerText();
    await click('На производство');
    await page.getByText(/Монтаж|Покраска/).first().waitFor();
    await release();
    assert.doesNotMatch(chooser, /Снова:|Монтаж/);
    const current = await state();
    assert.deepEqual(current.dict, [[11, 21], [user, company]]);
    assert.equal(current.writes.length, 1);
    assert.equal(current.changes, 0);
    assert.match(await page.locator('main').innerText(), /Покраска/);
  });
}

for (const mode of ['late-card', 'late-error']) {
  test('C366 · 94 · после отмены сканирования выдачи приёмка остаётся открытой · ' + mode, async t => {
    const { click, state, button, pending, release, page } = await fixture(t, mode);
    await click('Выдать', ...choose('Монтаж'), 'Сканировать QR');
    await pending();
    await click('Отмена', '‹ Назад', '‹ Назад', 'Принять');
    await button('Поставка винтов').waitFor();
    await release();
    assert.match(await page.locator('main').innerText(), /Поставка винтов/);
    assert.equal((await state()).writes.length, 0);
  });
}

test('C366 · 94 · новая QR-ссылка сохраняет нужную позицию после позднего ответа по первой', async t => {
  const { open, button, pending, release, state, page } = await fixture(t, 'late-card');
  await open(first);
  await pending();
  await open(second);
  await button('Винт').waitFor();
  await release();
  assert.match(await page.locator('main').innerText(), /Винт/);
  assert.equal((await state()).writes.length, 0);
});

test('C366 · 94 · при подмене карточки нельзя подтвердить выдачу другой позиции', async t => {
  const { click, page, state } = await fixture(t, 'mismatch');
  await click('Выдать', ...choose('Монтаж'), 'Сканировать QR');
  await page.locator('.m-error, .m-num').first().waitFor();
  assert.equal(await page.locator('.m-error').count(), 1);
  assert.equal(await page.locator('.m-num').count(), 0);
  const { reads, writes } = await state();
  assert.equal(reads.length, 2);
  assert.equal(writes.length, 0);
});
