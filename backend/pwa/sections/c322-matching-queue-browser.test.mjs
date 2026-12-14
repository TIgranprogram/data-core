import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://127.0.0.1:4322';
const app = origin + '/db/app/';
const assets = new URL('../', import.meta.url);
const artifacts = resolve('tools/logs/c322-browser', process.env.C322_STAGE || 'after');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const orders = [1, 2, 3].map(n => ({
  key: 'C322-' + n, productionNo: 'C322-' + n, stage: ['new','production','ready'][n - 1], orderNos: ['К-00' + n], customer: 'Учебный заказчик ' + n,
  title: 'Учебный заказ ' + n, lineCount: 1, deadline: '2026-12-28',
}));
const rows = Array.from({ length: 112 }, (_, i) => ({
  lineId: 'line-' + (i + 1), orderId: 'draft-' + (i + 1), productionNo: orders[i % 3].productionNo, orderNo: 'Договор-' + (i + 1),
  customer: 'Учебный заказчик с длинным названием в карточке несопоставленных', stage: 'production', qty: 2, unit: 'шт',
  ...(i === 1 ? { photo: { url: '/uploads/c322-fixture.webp' } } : {}),
  title: 'Учебная позиция ' + (i + 1) + ' — длинное описание изделия с несколькими параметрами, типом крепления и размером.',
}));
const rectFor = el => {
  const box = el.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  const clipped = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const css = getComputedStyle(p), r = p.getBoundingClientRect();
    if (css.overflowY !== 'visible' && (box.top < r.top || box.bottom > r.bottom)) {
      clipped.push({ className: p.className, overflowY: css.overflowY, top: r.top, bottom: r.bottom, client: p.clientHeight, scroll: p.scrollHeight });
    }
  }
  return { top: box.top, bottom: box.bottom, height: box.height, left: box.left, right: box.right, viewport: innerHeight, viewportWidth: innerWidth, hit: el.contains(hit), hitClass: hit?.className ?? null, clipped };
};

async function fixture(t, browser, scenario) {
  const { theme, width, height, zoom = 1, count = 112, fail = false, role = 'manager', contracts = 0 } = scenario;
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(7500);
  const user = { id: 'manager-c322', role, canMoney: true, canEditOrders: role === 'manager', sections: ['salesorders','matching','design','work'], displayName: 'Учебный менеджер' };
  const writes = [], queueReads = [], pageErrors = [];
  const localOrders = structuredClone(orders);
  const deadlineWrites = [];
  let recover = !fail;
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/db/app/')) {
      const file = path.slice('/db/app/'.length) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/db/uploads/c322-fixture.webp' || path === '/uploads/c322-fixture.webp') {
      return route.fulfill({ contentType: 'image/webp', body: await readFile(new URL('ui/catalog-art/types/pipeProf.webp', assets)) });
    }
    const api = path.replace(/^\/db\/api/, '');
    if (api === '/auth/me') return route.fulfill({ json: user });
    if (api === '/matching/unmatched/count') return route.fulfill({ json: { total: count, inProduction: count } });
    if (api === '/matching/unmatched') {
      const pageNum = Number(url.searchParams.get('page') || 1);
      const limit = Number(url.searchParams.get('limit') || 50);
      queueReads.push(pageNum);
      await new Promise(r => setTimeout(r, 160));
      if (!recover) return route.fulfill({ status: 500, json: { message: 'Учебный отказ' } });
      return route.fulfill({ json: { items: rows.slice(0, count).slice((pageNum - 1) * limit, pageNum * limit), total: count, facets: {} } });
    }
    if (api === '/matching/suggest') {
      const row = rows.find(item => item.orderId === url.searchParams.get('orderId'));
      return route.fulfill({ json: { orderNo: row?.orderNo, items: row ? [row] : [] } });
    }
    if (api === '/production-orders/unassigned') {
      const items = Array.from({ length: contracts }, (_, i) => ({
        id: 'unassigned-' + (i + 1), orderNo: 'СВОБ-' + (i + 1), customer: 'Учебный контрагент', lineCount: 1,
      }));
      return route.fulfill({ json: { items, total: items.length } });
    }
    if (api === '/production-orders') {
      const stage = url.searchParams.get('stage');
      const items = localOrders.filter(order => !stage || order.stage === stage);
      return route.fulfill({ json: { items, total: items.length, counts: { active: 3 } } });
    }
    if (api.startsWith('/production-orders/')) {
      const item = localOrders.find(order => order.key === api.split('/')[2]) ?? localOrders[0];
      return route.fulfill({ json: { ...item, orders: [{
        id: 'contract-' + item.key, orderNo: item.orderNos[0], customer: item.customer, stage: item.stage, shipDate: item.deadline,
        lines: [], productionNo: item.productionNo,
      }], lines: [] } });
    }
    if (api.startsWith('/salesorders/contract-C322-') && req.method() === 'PATCH' && role === 'manager') {
      const item = localOrders.find(order => 'contract-' + order.key === api.split('/')[2]);
      if (!item) return route.fulfill({ status: 404 });
      const { shipDate } = req.postDataJSON();
      deadlineWrites.push({ contract: api.split('/')[2], shipDate });
      item.deadline = shipDate;
      return route.fulfill({ json: { id: 'contract-' + item.key, shipDate } });
    }
    if (req.method() !== 'GET') writes.push({ path, method: req.method() });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(app + '#salesorders?view=board&filter=active');
  await page.locator('.board').waitFor();
  if (zoom !== 1) await page.evaluate(value => { document.documentElement.style.zoom = value; }, zoom);
  return { page, queueReads, writes, pageErrors, deadlineWrites, localOrders, recover: () => { recover = true; } };
}

test('C322 · очередь в заполненной оболочке заказов', async t => {
  await mkdir(artifacts, { recursive: true });
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true, args: ['--disable-background-networking'] });
  t.after(() => browser.close());
  for (const scenario of [
    { theme: 'dark', width: 1366, height: 768, zoom: 1.25 },
    { theme: 'light', width: 2560, height: 1350 },
  ]) await t.test(JSON.stringify(scenario), async t => {
    const { page, writes, pageErrors, queueReads } = await fixture(t, browser, scenario);
    const queue = page.locator('.ua-top').first();
    const toggle = queue.locator('summary').or(queue.locator('.k-sec-head')).first();
    await toggle.waitFor();
    assert.match(await toggle.innerText(), /112/);
    const arrow = toggle.locator('.form-sec-chev');
    assert.equal((await arrow.evaluate(rectFor)).hit, true);
    await arrow.click();
    const first = queue.getByRole('button', { name: 'Выбрать…', exact: true }).first();
    await first.waitFor();
    const geometry = await first.evaluate(rectFor);
    const label = scenario.theme + '-' + scenario.width + '-open';
    await page.screenshot({ path: artifacts + '/' + label + '.png' });
    await writeFile(artifacts + '/' + label + '.json', JSON.stringify(geometry, null, 2));
    assert.equal(geometry.hit, true, 'Кнопка первой строки должна получать клик до автопрокрутки');
    assert.equal(geometry.clipped.length, 0, 'Кнопка не должна обрезаться предками');
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.deepEqual(writes, []);
    assert.deepEqual(pageErrors, []);
    if (process.env.C322_STAGE === 'before') return;
    const firstRow = queue.getByRole('row').filter({ hasText: /Учебная позиция 1 —/ }).first();
    assert.equal(await firstRow.locator('.mt-nopic').count(), 0, 'Нет пустой миниатюры в компактной строке');
    assert.equal(await firstRow.getByText('Нет совпадений', { exact: true }).count(), 1);
    const photo = queue.getByRole('button', { name: 'Открыть фото крупно', exact: true }).first().locator('img');
    await photo.waitFor({ state: 'attached' });
    await page.waitForFunction(() => {
      const photo = document.querySelector('.ua-top .mq-body .mt-picbtn img');
      return photo?.complete && photo.naturalWidth > 0;
    });
    const initialHeading = page.locator('.board .col-head').first();
    const boardGeometry = await initialHeading.evaluate(rectFor);
    await writeFile(artifacts + '/' + scenario.theme + '-board-open.json', JSON.stringify(boardGeometry, null, 2));
    assert.equal(boardGeometry.hit, true, 'Заголовок колонки доступен сразу после раскрытия очереди');
    const orderButton = page.locator('.board .tcard').filter({ hasText: 'Заказ № C322-1' }).first();
    const cardGeometry = await orderButton.getByText('Заказ № C322-1', { exact: true }).evaluate(rectFor);
    await writeFile(artifacts + '/' + scenario.theme + '-board-card.json', JSON.stringify(cardGeometry, null, 2));
    assert.equal(cardGeometry.hit, true, 'Карточка соседней доски доступна при открытой очереди');
    const filters = queue.getByRole('button', { name: 'Фильтры', exact: true });
    await filters.click();
    assert.equal((await first.evaluate(rectFor)).clipped.length, 0, 'Кнопка полностью видна с раскрытыми фильтрами доски');
    assert.equal((await first.evaluate(rectFor)).hit, true);
    assert.equal((await orderButton.getByText('Заказ № C322-1', { exact: true }).evaluate(rectFor)).hit, true);
    await page.screenshot({ path: artifacts + '/' + scenario.theme + '-board-filters.png' });
    await filters.click();
    await first.click();
    await page.waitForURL(/of=matching.*draft-1\.line-1|draft-1\.line-1.*of=matching/);
    const card = page.getByRole('dialog').last();
    await card.getByText('Договор Договор-1', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await first.waitFor();
    assert.equal(await first.evaluate(el => document.activeElement === el), true, 'Фокус возвращается к действию строки');

    const more = queue.getByRole('button', { name: 'Показать ещё', exact: true });
    const scroller = queue.locator('.mq-body .table-wrap').first();
    await scroller.focus();
    await scroller.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('.ua-top .mq-body .table-wrap')?.scrollTop > 0);
    await scroller.press('Home');
    await page.waitForFunction(() => document.querySelector('.ua-top .mq-body .table-wrap')?.scrollTop === 0);
    for (const n of [100, 112]) {
      assert.equal((await more.evaluate(rectFor)).hit, true);
      await more.click();
      await queue.getByRole('button', { name: 'Выбрать…', exact: true }).nth(n - 1).waitFor({ state: 'attached' });
    }
    const box = await scroller.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 25000);
    const last = queue.getByRole('button', { name: 'Выбрать…', exact: true }).last();
    await page.waitForFunction(() => {
      const el = document.querySelector('.ua-top .mq-body .table-wrap');
      return el && el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 3;
    });
    const lastGeometry = await last.evaluate(rectFor);
    assert.equal(lastGeometry.hit, true, 'Действие последней строки доступно после прокрутки');
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await page.screenshot({ path: artifacts + '/' + scenario.theme + '-last.png' });
    assert.ok(queueReads.includes(2) && queueReads.includes(3));
    await page.mouse.wheel(0, -25000);
    await page.waitForFunction(() => document.querySelector('.ua-top .mq-body .table-wrap')?.scrollTop === 0);
    await toggle.focus();
    await toggle.press('Enter');
    assert.equal(await queue.locator('details').evaluate(el => el.open), false);
    await toggle.press('Space');
    assert.equal(await queue.locator('details').evaluate(el => el.open), true);
    await first.waitFor();
    assert.equal(await queue.getByRole('button', { name: 'Выбрать…', exact: true }).count(), 112);
    assert.match(new URL(page.url()).hash, /view=board/);
    assert.match(new URL(page.url()).hash, /filter=active/);
    assert.equal(await toggle.evaluate(el => el.matches(':focus-visible')), true);
    await page.screenshot({ path: artifacts + '/' + scenario.theme + '-keyboard.png' });
    const firstBoardHeading = page.locator('.board .col-head').first();
    await firstBoardHeading.waitFor();
    assert.equal((await firstBoardHeading.evaluate(rectFor)).hit, true, 'Заголовок колонки остаётся доступен');
    await page.goto(app + '#salesorders?view=table&filter=active');
    await page.locator('.ls-main table').first().waitFor();
    assert.deepEqual(writes, []);
    assert.deepEqual(pageErrors, []);
  });
  if (process.env.C322_STAGE === 'before') return;
  await t.test('0 строк, одна строка, загрузка, ошибка и повтор', async t => {
    const { page: empty } = await fixture(t, browser, { theme: 'light', width: 1366, height: 768, count: 0 });
    assert.equal(await empty.locator('.ua-top summary').first().isVisible(), false);
    const { page, queueReads, writes, recover } = await fixture(t, browser, { theme: 'dark', width: 1366, height: 768, count: 1, fail: true });
    const queue = page.locator('.ua-top').first();
    await queue.locator('summary').click();
    await queue.getByText(/Загружа/).first().waitFor();
    const retry = queue.getByRole('button', { name: 'Повторить', exact: true });
    await retry.waitFor();
    await page.screenshot({ path: artifacts + '/dark-retry.png' });
    assert.equal((await retry.evaluate(rectFor)).hit, true);
    const attempts = queueReads.length;
    recover();
    await retry.click();
    const action = queue.getByRole('button', { name: 'Выбрать…', exact: true });
    await action.waitFor();
    assert.equal(await action.count(), 1);
    assert.equal((await action.evaluate(rectFor)).hit, true);
    assert.equal(queueReads.length, attempts + 1);
    assert.ok(queueReads.every(page => page === 1));
    assert.deepEqual(writes, []);
  });
  await t.test('Заказы: доска, карточка, срок, соседняя строка и роль чтения', async t => {
    const { page, deadlineWrites, localOrders } = await fixture(t, browser, { theme: 'light', width: 2560, height: 1350, count: 0 });
    const target = page.locator('.board .tcard').filter({ hasText: 'Заказ № C322-1' }).first();
    await target.getByText('Заказ № C322-1', { exact: true }).click();
    const card = page.getByRole('dialog').last();
    await card.getByRole('button', { name: 'Ещё действия', exact: true }).click();
    await card.getByRole('menuitem', { name: 'Изменить заказ', exact: true }).click();
    const editor = page.getByRole('dialog').last();
    const deadline = editor.locator('input[name=deadline]');
    await deadline.fill('2026-12-29');
    await editor.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await page.waitForFunction(() => /open=C322-1/.test(location.hash) && !/of=orderedit/.test(location.hash));
    assert.deepEqual(deadlineWrites, [{ contract: 'contract-C322-1', shipDate: '2026-12-29' }]);
    assert.equal(localOrders[1].deadline, '2026-12-28');
    await page.goto(app + '#salesorders?view=table&filter=active&open=C322-1');
    await card.getByRole('button', { name: 'Ещё действия', exact: true }).click();
    await card.getByRole('menuitem', { name: 'Изменить заказ', exact: true }).click();
    assert.equal(await deadline.inputValue(), '2026-12-29');
    await page.screenshot({ path: artifacts + '/light-deadline.png' });

    const { page: viewer, writes } = await fixture(t, browser, { theme: 'dark', width: 1366, height: 768, count: 1, role: 'user' });
    await viewer.locator('.ua-top summary').first().click();
    const queue = viewer.locator('.ua-top').first();
    await queue.getByText(/Учебная позиция 1/).waitFor();
    assert.equal(await queue.getByRole('button', { name: 'Выбрать…', exact: true }).count(), 0);
    assert.deepEqual(writes, []);
  });

  for (const profile of [
    { theme: 'dark', width: 1366, height: 768, zoom: 1.25, contracts: 3 },
    { theme: 'light', width: 2560, height: 1350, contracts: 3 },
  ]) await t.test('Таблица и соседние договоры · ' + profile.theme, async t => {
    const { page, writes } = await fixture(t, browser, profile);
    await page.goto(app + '#salesorders?view=table&filter=active');
    await page.getByRole('row').filter({ hasText: 'C322-1' }).first().waitFor();
    const matching = page.locator('.ua-top').first();
    const contracts = page.locator('.ua-top').nth(1);
    const arrow = matching.locator('summary .form-sec-chev');
    await arrow.waitFor();
    assert.equal((await arrow.evaluate(rectFor)).hit, true, 'Стрелка очереди доступна в таблице');
    await arrow.click();
    const choose = matching.getByRole('button', { name: 'Выбрать…', exact: true }).first();
    await choose.waitFor();
    assert.equal((await choose.evaluate(rectFor)).hit, true, 'Первая строка доступна в таблице');
    await page.screenshot({ path: artifacts + '/' + profile.theme + '-table-open.png' });
    await matching.getByRole('button', { name: 'Фильтры', exact: true }).click();
    const filtered = await choose.evaluate(rectFor);
    await writeFile(artifacts + '/' + profile.theme + '-table-filters.json', JSON.stringify(filtered, null, 2));
    assert.equal(filtered.hit, true, 'Фильтры не закрывают действие строки');
    assert.equal(filtered.clipped.length, 0, 'Кнопка полностью видна с раскрытыми фильтрами таблицы');
    await page.screenshot({ path: artifacts + '/' + profile.theme + '-table-filters.png' });
    await matching.getByRole('button', { name: 'Фильтры', exact: true }).click();
    if (profile.theme === 'dark') await arrow.click();
    await contracts.locator('summary .form-sec-chev').click();
    const selected = contracts.locator('.ua-row').first().getByRole('checkbox');
    await contracts.getByText('Договор СВОБ-3', { exact: true }).waitFor();
    await selected.check();
    await page.screenshot({ path: artifacts + '/' + profile.theme + '-table-contracts.png' });
    assert.equal(await selected.isChecked(), true);
    assert.deepEqual(writes, []);
  });

});
