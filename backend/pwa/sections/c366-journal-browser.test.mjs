import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://journal.invalid';
const root = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, timezoneId = 'Europe/Moscow') {
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const { origin: site, pathname } = new URL(route.request().url());
    if (site === origin && route.request().method() === 'GET') {
      if (pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
      const file = new URL(pathname.slice(5), root);
      if (/^\/app\/[\w./-]+\.js$/.test(pathname) && file.href.startsWith(root.href)) {
        return route.fulfill({ contentType: 'text/javascript', body: await readFile(file) });
      }
    }
    errors.push(pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/');
  return page;
}

test('C366 · 88 · удаление предупреждает о частичном приходе, нулевой приход не объявляется', async t => {
  const page = await fixture(t);
  const [partial, historic, none, full, direct] = await page.evaluate(async () => {
    const { requests } = await import('/app/sections/requests.js');
    const base = { status: 'ordered', title: 'Винт', qty: 6, unit: 'шт', receiptOrderedQty: 10 };
    return [
      { receivedQty: 4 }, { receivedQty: 4, receiptOrderedQty: undefined }, { receivedQty: 0 },
      { status: 'received', receivedQty: 10 }, { status: 'received', receivedTo: 'direct', receivedQty: 10 },
    ]
      .map(row => requests.remove.text({ ...base, ...row }));
  });
  assert.match(partial, /4 из 10 шт/);
  assert.match(historic, /4 из 10 шт/);
  assert.doesNotMatch(direct, /приход|на склад/i);
  assert.match(partial, /остан|сохран/i);
  assert.doesNotMatch(none, /приход|принято/i);
  assert.match(full, /приход|принято/i);
});

// Замораживаем ответы, а не время. Изменяем порядок завершения GET без задержек сети.
async function feed(t) {
  const page = await fixture(t);
  await page.evaluate(async () => {
    const list = items => Response.json({ items, total: items.length });
    window.pending = [];
    window.fetch = (url, opts = {}) => {
      const { pathname } = new URL(url, location.href);
      if (opts.method !== 'GET') throw new Error('В ленте только чтение');
      if (['/api/stock/zones', '/api/salesorders/lookup'].includes(pathname)) return Promise.resolve(list([]));
      const kind = { '/api/stock/movements': 'out', '/api/supply/requests': 'in' }[pathname];
      if (!kind) throw new Error(pathname);
      return new Promise(resolve => window.pending.push({ kind, reply(label) {
        if (!label) return resolve(Response.json({ message: 'Отказ журнала' }, { status: 400 }));
        const stamp = new Date().toISOString();
        resolve(list([{ date: stamp, receivedAt: stamp, title: label, materialName: label, qty: 1, unit: 'шт' }]));
      } }));
    };
    const { stockMobile } = await import('/app/sections/stock-mobile.js');
    stockMobile.mount(document.querySelector('main'));
  });
  const click = key => page.locator('button[data-key="' + key + '"]').click();
  const reply = async (index, label) => page.evaluate(async ({ index, label }) => {
    window.pending[index].reply(label);
    // Вся цепочка чтения синтетического ответа завершается до следующей задачи.
    await new Promise(resolve => setTimeout(resolve, 0));
  }, { index, label });
  const expectRow = async (kind, label) => {
    assert.equal(await page.locator('button[aria-pressed=true]').getAttribute('data-key'), kind);
    assert.deepEqual(await page.locator('.m-fi-what').allInnerTexts(), [label]);
    assert.equal(await page.locator('.m-error').count(), 0);
  };
  await page.waitForFunction(() => window.pending.length === 1);
  return { page, click, reply, expectRow };
}

for (const late of ['Старая приёмка', null]) {
  test('C366 · 90–91 · ' + (late ? 'поздняя приёмка' : 'поздний отказ') + ' не заменяет выдачу', async t => {
    const { page, click, reply, expectRow } = await feed(t);
    await reply(0, 'Уже выдано');
    await page.getByText('Уже выдано').waitFor();
    await click('in');
    await click('out');
    await page.waitForFunction(() => window.pending.length === 3);
    await reply(2, 'Новая выдача');
    await page.getByText('Новая выдача').waitFor();
    await reply(1, late);
    await expectRow('out', 'Новая выдача');
  });
}

test('C366 · 90–91 · выдача → приёмка → выдача, первая выдача приходит последней', async t => {
  const { page, click, reply, expectRow } = await feed(t);
  await click('in');
  await click('out');
  assert.deepEqual(await page.evaluate(() => window.pending.map(p => p.kind)), ['out', 'in', 'out']);
  await reply(2, 'Выдано сейчас');
  await page.getByText('Выдано сейчас').waitFor();
  await reply(1, 'Получено');
  await reply(0, 'Выдано ранее');
  await expectRow('out', 'Выдано сейчас');
});

test('C366 · 90–91 · поздний отказ первой приёмки не скрывает новую, актуальный отказ виден', async t => {
  const { page, click, reply, expectRow } = await feed(t);
  await reply(0, null);
  await page.locator('.m-error').waitFor();
  await click('in');
  await click('out');
  await click('in');
  assert.deepEqual(await page.evaluate(() => window.pending.map(p => p.kind)), ['out', 'in', 'out', 'in']);
  await reply(3, 'Новый приход');
  await page.getByText('Новый приход').waitFor();
  await reply(1, null);
  await reply(2, 'Промежуточная выдача');
  await expectRow('in', 'Новый приход');
});

for (const tz of ['America/Los_Angeles', 'Europe/Moscow', 'Asia/Tokyo']) {
  test('C366 · движения · 00:00 МСК в Новый год из ' + tz, async t => {
    const page = await fixture(t, tz);
    await page.clock.setFixedTime(new Date('2027-01-01T01:00:00Z'));
    const rows = await page.evaluate(async () => {
      const { movements } = await import('/app/sections/movements.js');
      const column = movements.list.columns.find(c => c.key === 'date');
      return ['2026-12-30T20:59:59.999Z', '2026-12-31T20:59:59.999Z', '2026-12-31T21:00:00.000Z', '2027-01-01T00:00:00.000Z']
        .map(date => [movements.list.groupBy({ date }), column.render({ date })]);
    });
    assert.match(rows[0][0], /2026/);
    assert.equal(rows[0][1], '30.12.2026');
    assert.deepEqual(rows.slice(1), [
      ['Вчера', '31.12.2026'], ['Сегодня', '01.01.2027'], ['Сегодня', '01.01.2027'],
    ]);
  });
}
