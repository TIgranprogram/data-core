import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://stock-retry.invalid';
const root = new URL('../', import.meta.url);
let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] });
});
after(async () => browser?.close());

// Реальные экран, обработчики и API. Транспорт фиксирует операцию до потери ответа.
// Номера в expected обозначают одну и ту же операцию, независимо от значения ключа.
async function fixture(t, { lost = [1], invoice = false } = {}) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const { origin: site, pathname } = new URL(route.request().url());
    if (site === origin) {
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
  await page.evaluate(async ({ lost, invoice }) => {
    const state = window.probe = { writes: [], unexpected: [], changes: 0 };
    const id = n => String(n).padStart(24, '0');
    const items = ['Болт', 'Гайка'].map((name, i) => ({ id: id(10 + i), name, quantity: 10, unit: 'шт' }));
    const departments = ['Монтаж', 'Сборка'].map((name, i) => ({ id: id(20 + i), name }));
    const row = { id: id(30), title: 'Винт', qty: 4, status: 'ordered', invoiceId: id(31), invoiceNo: '91', unit: 'шт' };
    const list = rows => Response.json({ items: rows, total: rows.length });
    const applied = new Set();
    document.addEventListener('dc:changed', () => state.changes++);
    window.fetch = async (path, opts = {}) => {
      const url = new URL(path, location.href);
      const api = url.pathname;
      if (url.origin === location.origin && opts.method === 'POST' &&
        (api === '/api/stock/batch' || api === '/api/supply/requests/' + row.id + '/receive')) {
        const key = new Headers(opts.headers).get('Idempotency-Key');
        const { clientUid, ...body } = JSON.parse(opts.body);
        state.writes.push({ api, body, clientUid, key });
        if (body.partial && !applied.has(clientUid)) row.qty -= body.qty;
        applied.add(clientUid);
        if (lost.includes(state.writes.length)) {
          if (body.type === 'in') return new Response(new ReadableStream({
            start(controller) { controller.error(new TypeError('Обрыв тела ответа')); },
          }), { status: 201 });
          return Response.json({ message: 'Ответ потерян' }, { status: 504 });
        }
        return Response.json(invoice ? row : { batchId: clientUid, type: body.type, items: body.lines }, { status: invoice ? 200 : 201 });
      }
      if (url.origin === location.origin && (opts.method || 'GET') === 'GET') {
        if (api === '/api/stock/categories') return list([{ id: id(1), name: 'Крепёж' }]);
        if (api === '/api/stock/items') return list(items);
        if (api === '/api/dicts/departments') return list(departments);
        if (api === '/api/supply/requests') return list(invoice && url.searchParams.get('status') !== 'received' ? [row] : []);
        if (['/api/stock/zones', '/api/salesorders/lookup', '/api/stock/movements', '/api/dicts/worktypes', '/api/dicts/persons'].includes(api)) return list([]);
      }
      state.unexpected.push(api);
      return new Response(null, { status: 400 });
    };
    const { stockMobile } = await import('/app/sections/stock-mobile.js');
    stockMobile.mount(document.querySelector('main'));
  }, { lost, invoice });

  const click = async (...labels) => {
    for (const label of labels) await page.getByText(label, { exact: true }).first().click();
  };
  const failed = () => page.locator('.m-error').waitFor();
  const verify = async expected => {
    await page.waitForFunction(count => window.probe.changes >= count, expected.length - lost.length);
    const { writes, unexpected, changes } = await page.evaluate(() => window.probe);
    assert.deepEqual(unexpected, []);
    assert.equal(writes.length, expected.length);
    assert.equal(changes, expected.length - lost.length);
    for (const field of ['clientUid', 'key']) {
      const ids = new Map();
      const seq = writes.map(w => {
        assert.ok(w[field], 'нет ' + field);
        if (!ids.has(w[field])) ids.set(w[field], ids.size + 1);
        return ids.get(w[field]);
      });
      assert.deepEqual(seq, expected, field);
    }
    writes.forEach((w, i) => assert.deepEqual(w, writes[expected.indexOf(expected[i])]));
    return writes.map(w => w.body);
  };
  return { page, click, failed, verify };
}

const select = ['Принять', 'Нет в списке — выбрать позицию', 'Крепёж', 'Болт'];
const target = name => ['На производство', name, 'Выдать в «' + name + '» без фамилии'];
const add = ['Крепёж', 'Болт', 'В список выдачи', 'Нет — к выдаче', 'Выдать'];

test('C366 · 89 · обрыв тела 201, повтор и новый приход той же позиции', async t => {
  const { click, failed, verify } = await fixture(t);
  await click(...select, 'Принять');
  await failed();
  await click('Принять', ...select, 'Принять');
  const [first] = await verify([1, 1, 2]);
  assert.equal(first.type, 'in');
});

test('C366 · 89 · другая позиция после потери подтверждения', async t => {
  const { click, failed, verify } = await fixture(t);
  await click(...select, 'Принять');
  await failed();
  await click('‹ Назад', 'Крепёж', 'Гайка', 'Принять');
  const [a, b] = await verify([1, 2]);
  assert.notEqual(a.lines[0].materialId, b.lines[0].materialId);
});

test('C366 · 90 · 504, смена получателя и Назад, затем новая выдача', async t => {
  const { click, failed, verify } = await fixture(t);
  await click('Выдать', ...target('Монтаж'), ...add);
  await failed();
  await click('Сменить получателя', '‹ Назад', 'Выдать', 'Да — ещё сюда', ...add);
  const [first] = await verify([1, 1, 2]);
  assert.equal(first.issuedTo, 'Монтаж');
});

test('C366 · 90 · изменение получателя и возврат к неподтверждённой выдаче', async t => {
  const { click, failed, verify } = await fixture(t, { lost: [1, 2] });
  await click('Выдать', ...target('Монтаж'), ...add);
  await failed();
  await click('Сменить получателя', ...target('Сборка'), 'Выдать');
  await failed();
  await click('Сменить получателя', ...target('Монтаж'), 'Выдать');
  const rows = await verify([1, 2, 1]);
  assert.deepEqual(rows.map(x => x.issuedTo), ['Монтаж', 'Сборка', 'Монтаж']);
});

test('C366 · 91 · 504, остаток 2 из 4, возврат к заявке и новая приёмка 2 из 2', async t => {
  const { page, click, failed, verify } = await fixture(t, { invoice: true });
  await click('Принять', 'Винт', '2', 'Принять');
  await failed();
  await click('‹ Назад', 'Винт');
  assert.equal(await page.locator('.m-num').innerText(), '2');
  await click('Принять', 'Принять', 'Винт', 'Принять');
  const rows = await verify([1, 1, 2]);
  assert.deepEqual(rows.map(x => [x.qty, x.partial]), [[2, true], [2, true], [2, false]]);
});

test('C366 · 91 · 504, другое количество и повтор исходной части', async t => {
  const { click, failed, verify } = await fixture(t, { invoice: true, lost: [1, 2] });
  await click('Принять', 'Винт', '1', 'Принять');
  await failed();
  await click('Сброс', '2', 'Принять');
  await failed();
  await click('Сброс', '1', 'Принять');
  const rows = await verify([1, 2, 1]);
  assert.deepEqual(rows.map(x => x.qty), [1, 2, 1]);
});
