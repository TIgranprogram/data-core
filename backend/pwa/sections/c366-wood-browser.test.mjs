import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = new URL('../', import.meta.url);
const origin = 'https://wood102.invalid';
const id = '000000000000000000000051';
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Модель /stock/batch. На сервере поиск по clientUid выполняется до проверки expected.
function stock() {
  const effects = [], confirmed = new Map();
  let physical = 10;
  return {
    effects,
    view: () => ({ quantity: physical, reservedQty: 4, free: physical - 4 }),
    async count(body) {
      if (confirmed.has(body.clientUid)) return confirmed.get(body.clientUid);
      const line = body.lines[0];
      if (line.expected !== physical || line.qty < 4) return { status: 409, json: { message: 'Уточните остаток' } };
      effects.push(line.qty);
      physical = line.qty;
      const response = { status: 201, json: { batchId: 'batch-' + effects.length, type: 'count' } };
      if (body.clientUid) confirmed.set(body.clientUid, response);
      return response;
    },
  };
}

async function fixture(t, { theme = 'light', loss, mode = 'single' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const model = stock(), calls = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%">' +
      ['tokens', 'base', 'list', 'form', 'screens', 'panels', 'kit/kit'].map(file => '<link rel="stylesheet" href="ui/' + file + '.css">').join('') +
      '<body><main></main></body></html>' });
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(path)]) return route.fulfill({ contentType: mime[extname(path)], body: await readFile(file) });
    }
    if (req.method() === 'GET' && path === '/api/stock/zones') {
      return route.fulfill({ json: { items: [{ id: 'wood', name: 'Деревообработка', categoryIds: ['board'] }] } });
    }
    if (req.method() === 'GET' && path === '/api/stock/items' && url.searchParams.get('zoneId') === 'wood') {
      const item = { id, name: 'Фанера ФСФ', unit: 'лист', categoryName: 'Фанера', countMode: mode, ...model.view() };
      return route.fulfill({ json: { items: [item], total: 1 } });
    }
    if (req.method() === 'POST' && path === '/api/stock/batch') {
      const body = req.postDataJSON();
      calls.push({ body, key: req.headers()['idempotency-key'] });
      const reply = await model.count(body);
      if (calls.length === 1 && loss === 'body') return route.fulfill({ status: 201, contentType: 'application/json', body: '{"batchId":' });
      if (calls.length === 1 && loss) return route.fulfill({ status: loss, json: { message: 'Ответ потерян' } });
      return route.fulfill(reply);
    }
    errors.push(req.method() + ' ' + path);
    return route.abort();
  });
  await page.goto(origin + '/app/#stock?view=wood');
  await page.evaluate(async () => {
    const { session } = await import('./core/api.js');
    session.user = { id: 'wood-102', role: 'wood', baseRole: 'manager', roleLabel: 'Деревообработка', sections: ['stock'] };
    const { mountWoodGrid } = await import('./sections/wood-grid.js');
    document.querySelector('main').append(mountWoodGrid().el);
  });
  const row = page.getByRole('row').filter({ hasText: 'Фанера ФСФ' });
  await row.waitFor();
  const field = row.getByRole('textbox', { name: 'Фактически, Фанера ФСФ' });
  const enter = async value => {
    await field.fill(String(value));
    const reply = page.waitForResponse(r => r.url().endsWith('/stock/batch'));
    await field.press('Enter');
    await reply;
    await page.waitForFunction(() => document.querySelector('input.pg-in:enabled'));
  };
  const totals = async () => [await field.inputValue(), ...await row.locator('td').evaluateAll(cells => cells.slice(9, 11).map(c => c.textContent))];
  return { page, model, calls, row, enter, totals };
}

for (const [theme, loss] of [['light', 504], ['soft', 'body'], ['dark', 504]]) {
  test('102 · потеря ответа после пересчёта и повтор в той же ячейке · ' + theme, async t => {
    const { calls, enter, totals, model } = await fixture(t, { theme, loss });
    assert.deepEqual(await totals(), ['10', '4', '6']);
    await enter(8);
    assert.deepEqual(model.effects, [8]);
    await enter(8);
    assert.deepEqual(await totals(), ['8', '4', '4']);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].body.lines, [{ materialId: id, qty: 8, expected: 10 }]);
    assert.ok(calls[0].body.clientUid && calls[0].key);
    assert.deepEqual(calls[1], calls[0]);
    assert.deepEqual(model.effects, [8]);
    await enter(10);
    await enter(8);
    assert.notEqual(calls[3].body.clientUid, calls[0].body.clientUid);
    assert.deepEqual(model.effects, [8, 10, 8]);
  });
}

test('102 · между потерей ответа и повтором другое движение вернуло остаток к 10', async t => {
  const { model, enter, totals } = await fixture(t, { loss: 504 });
  await enter(8);
  await model.count({ type: 'count', lines: [{ materialId: id, qty: 10, expected: 8 }], clientUid: 'other-102' });
  await enter(8);
  assert.deepEqual(model.effects, [8, 10]);
  assert.deepEqual(await totals(), ['10', '4', '6']);
});

test('102 · ниже чужой брони, без принудительного пересчёта', async t => {
  const { model, enter, totals, calls } = await fixture(t);
  await enter(3);
  assert.deepEqual(await totals(), ['10', '4', '6']);
  assert.deepEqual(model.effects, []);
  assert.equal(calls[0].body.force, undefined);
});

test('102 · несколько мест хранения, общий остаток доступен только для чтения', async t => {
  const { row, calls } = await fixture(t, { mode: 'multiple' });
  assert.equal(await row.locator('input.pg-in').count(), 0);
  assert.match(await row.innerText(), /Несколько мест хранения/);
  assert.deepEqual(calls, []);
});
