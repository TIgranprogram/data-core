import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://worker101.invalid', root = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

// Материал учтён до потери ответа. Повтор с тем же clientUid возвращает уже созданный пакет.
async function fixture(t, kind, { theme = 'light', loss, foreign, readOnly = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4000);
  const errors = [], writes = [], moves = [], loaded = new Set();
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const pipe = kind === 'pipe', zone = pipe ? 'Трубы' : 'Листовой материал';
  const item = { id: 'm101', materialId: 'm101', metal: kind, materialGrade: 'Ст3', name: pipe ? 'Труба Ст3' : 'Лист Ст3',
    unit: pipe ? 'м' : 'лист', quantity: pipe ? 12 : 4, reservedQty: 1, countMode: 'single', washed: true,
    dims: pipe ? { length: 6000 } : { width: 1250, length: 2500, thickness: 3 },
    sectionProfile: { shape: 'rect', state: 'complete', label: '40×20×2', widthMm: 40, heightMm: 20, wallMm: 2 } };
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const ok = json => route.fulfill({ json });
    if (url.origin !== origin) return route.abort();
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%">' +
      ['tokens', 'base', 'list', 'form', 'screens', 'panels', 'kit/kit'].map(file => '<link rel="stylesheet" href="ui/' + file + '.css">').join('') + '<body></body></html>' });
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(path)]) return route.fulfill({ contentType: mime[extname(path)], body: await readFile(file) });
    }
    if (path === '/api/stock/zones') return ok({ items: [{ id: 'z101', name: zone }] });
    if (path === '/api/stock/items' && url.searchParams.get('zoneId') === 'z101') return ok({ items: [item], page: 1, limit: 100, total: 1 });
    if (path === '/api/stock/items/m101/history') return ok({ items: [], total: 0 });
    if (/^\/api\/stock\/items\/m101\/(requests|reservations)$/.test(path)) {
      const list = path.split('/').at(-1), mismatch = foreign && !loaded.has(list);
      loaded.add(list);
      const row = { id: list, materialId: mismatch ? 'm102' : item.id, qty: 1, unit: item.unit,
        ...(list === 'requests' ? { num: mismatch ? 'Чужая' : '101', status: 'ordered' }
          : { groupName: 'На раму', salesOrder: mismatch ? 'Чужой заказ' : 'Заказ 101' }) };
      return ok({ items: [row], page: 1, limit: 20, total: 1 });
    }
    if (path === '/api/stock/batch' && req.method() === 'POST') {
      const body = req.postDataJSON(), key = req.headers()['idempotency-key'];
      writes.push({ body, key });
      const line = body.lines[0];
      if (!body.clientUid || !moves.some(m => m.clientUid === body.clientUid)) {
        if (item.quantity !== line.expected) return route.fulfill({ status: 409, json: { message: 'Остаток изменился' } });
        moves.push(body);
        item.quantity = line.qty;
      }
      if (writes.length === 1 && loss === '504') return route.fulfill({ status: 504, json: { message: 'Нет ответа' } });
      if (writes.length === 1 && loss === '201') return route.fulfill({ status: 201, contentType: 'application/json', body: '{"batchId":' });
      return ok({ batchId: 'recorded', type: 'count', items: [item] });
    }
    errors.push(req.method() + ' ' + path);
    return route.abort();
  });
  await page.addInitScript(kind => {
    localStorage.setItem('dca_user', JSON.stringify({ id: 'worker', baseRole: 'manager', role: 'r-' + kind,
      roleLabel: kind === 'pipe' ? 'Труборез' : 'Лазер лист', sections: ['stock'] }));
  }, kind);
  await page.goto(origin + '/app/#stock?view=' + kind);
  await page.evaluate(async opts => {
    const { mountStockWorktable } = await import('./sections/stock-worktable.js');
    window.grid = mountStockWorktable(opts.kind, { readOnly: opts.readOnly });
    document.body.append(window.grid.el);
  }, { kind, readOnly });
  await page.locator('[data-material-id="m101"]').first().waitFor();
  const field = page.locator('[data-worker-key="m101:count"]');
  async function submit(value) {
    await field.fill(value);
    const response = page.waitForResponse('**/api/stock/batch');
    await field.press('Enter');
    if (!pipe) await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await response;
    await page.waitForFunction(() => !document.querySelector('[data-worker-key="m101:count"]').disabled);
  }
  return { page, item, writes, moves, submit, field };
}

for (const kind of ['pipe', 'sheet']) {
  for (const [theme, loss] of [['light', '504'], ['dark', '201'], ['soft', '504']]) {
    test('101 · ' + kind + ' · потеря ' + loss + ', повтор пересчёта и новая операция · ' + theme, async t => {
      const { page, item, writes, moves, submit, field } = await fixture(t, kind, { theme, loss });
      const pipe = kind === 'pipe', value = pipe ? '1' : '2';
      await submit(value);
      if (pipe) await submit(value);
      else {
        const response = page.waitForResponse('**/api/stock/batch');
        await page.getByRole('button', { name: 'Повторить', exact: true }).click();
        await response;
      }
      assert.equal(writes.length, 2);
      assert.equal(writes[0].body.type, 'count');
      assert.deepEqual(writes[0].body.lines, [{ materialId: item.id, qty: pipe ? 6 : 2, expected: pipe ? 12 : 4 }]);
      assert.ok(writes[0].body.clientUid && writes[0].key);
      assert.deepEqual(writes[0], writes[1]);
      assert.equal(moves.length, 1);
      await page.waitForFunction(() => document.querySelector('[data-worker-key="m101:count"]').dataset.saved === '1');
      assert.equal(await field.inputValue(), value);
      await submit(pipe ? '2' : '4');
      assert.equal(moves.length, 2);
      assert.equal(item.quantity, pipe ? 12 : 4);
      await submit(value);
      assert.equal(moves.length, 3);
      assert.notEqual(writes[3].body.clientUid, writes[0].body.clientUid);
      assert.notEqual(writes[3].key, writes[0].key);
    });
  }

  test('101 · ' + kind + ' · отклонить контекст другого материала и повторить адресную загрузку', async t => {
    const { page, writes } = await fixture(t, kind, { foreign: true });
    await page.locator('[data-worker-row]').first().click();
    const detail = page.locator('[data-detail-material-id="m101"]');
    await page.waitForFunction(() => ['requests', 'reservations'].every(key => {
      const el = document.querySelector('[data-worker-' + key + ']');
      return el && /Чуж|не загрузились/.test(el.innerText);
    }));
    assert.doesNotMatch(await detail.innerText(), /Чуж/);
    const order = detail.getByRole('button', { name: 'Заказать', exact: true });
    assert.equal(await order.isDisabled(), true);
    for (const key of ['requests', 'reservations']) {
      await detail.locator('[data-worker-' + key + ']').getByRole('button', { name: 'Повторить' }).click();
    }
    await detail.getByText('Заказ 101', { exact: false }).waitFor();
    await detail.getByText('Заявка № 101').waitFor();
    assert.equal(await order.isEnabled(), true);
    assert.deepEqual(writes, []);
  });

  test('101 · ' + kind + ' · просмотр без пересчёта и заявки', async t => {
    const { page, writes } = await fixture(t, kind, { readOnly: true });
    await page.locator('[data-worker-row]').first().click();
    await page.getByText('Заказ 101', { exact: false }).waitFor();
    assert.equal(await page.locator('input.pg-in').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Заказать', exact: true }).count(), 0);
    assert.deepEqual(writes, []);
  });
}
