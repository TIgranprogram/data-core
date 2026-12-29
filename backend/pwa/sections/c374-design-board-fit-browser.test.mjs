import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4374';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const user = { id: 'c374-user', role: 'admin', displayName: 'Проверка проектирования', sections: ['design'] };
const statuses = ['cancelled', 'done', 'paused', 'queue', 'work'];
const tasks = statuses.flatMap((status, i) => Array.from({ length: 6 }, (_, j) => ({
  id: 'task-' + status + '-' + j, code: 'D-' + (85 + 6 * i + j), seq: 85 + 6 * i + j, seqNo: 12 + j, status,
  orderId: 'order-11', productionNo: '11-26', deadline: '2026-09-25', sku: String(3208 + j),
  pauseReason: status === 'paused' ? 'Проверить крепления и основание перед монтажом' : '',
  productName: ['Качели', 'Гамак деревянный', 'Верёвочная площадка для гимнастики с лестницей и сеткой', 'Спорт'.repeat(12), 'Горка', 'Карусель'][j],
  photo: j === 2 ? null : '/uploads/' + (j % 2 ? 'tall' : 'wide') + '.svg',
})));

async function fixture(t) {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1536, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  await page.addInitScript(u => {
    localStorage.setItem('dca_user', JSON.stringify(u));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dc-theme', 'light');
  }, user);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice('/app/'.length) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path.startsWith('/uploads/')) {
      const [w, h] = path.includes('wide') ? [640, 320] : [240, 420];
      const body = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 240 180"><rect width="100%" height="100%" fill="white"/><path stroke="#885531" stroke-width="9" fill="none" d="M25 165L57 29L89 165M151 165L183 29L215 165M36 29H204"/><path stroke="#314453" stroke-width="4" fill="none" d="M86 29V110H154V29"/><rect x="76" y="106" width="88" height="12" fill="#24826d"/></svg>`;
      return route.fulfill({ contentType: 'image/svg+xml', body });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/design-board') return route.fulfill({ json: { orders: [], tasks } });
    if (path === '/api/design-stickers') return route.fulfill({ json: ['deadline', 'product'].map(systemField => ({ kind: 'system', systemField })) });
    if (path === '/api/design-tasks') {
      const selected = url.searchParams.get('status')?.split(',');
      const items = tasks.filter(row => !selected || selected.includes(row.status));
      return route.fulfill({ json: { items, total: items.length } });
    }
    if (path.startsWith('/api/design-tasks/task-') && path.split('/').length === 4) return route.fulfill({ json: tasks.find(r => path.endsWith(r.id)) });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#design?view=board');
  await page.locator('.design-board-task .stk').first().waitFor();
  return page;
}

async function checkColumn(page, key, theme) {
  const side = !['queue', 'work'].includes(key);
  if (side) await page.locator('#design-status-tab-' + key).click();
  const col = page.locator(`.design-board-layout .col[data-key="${key}"]`);
  const group = col.locator('.db-order').filter({ hasText: '№ 11-26' });
  await group.waitFor();
  const cards = group.locator('.design-board-task');
  if (!(await cards.first().isVisible())) await group.locator('.db-chev').click();
  await cards.first().locator('.stk').first().waitFor();
  assert.equal(await cards.count(), 6);
  // После смены ширины доска может заменить карточки между выборкой и замером.
  // Повторяем только для отсоединённых узлов. Ошибки живой карточки оставляем.
  let errors = null;
  for (let attempt = 0; errors === null && attempt < 3; attempt++) {
    errors = await cards.evaluateAll(measureCards);
  }
  assert.deepEqual(errors, [], theme + ' ' + key + (errors === null
    ? ' карточки заменены во всех трёх замерах'
    : ' выход за рамки или обрезка ' + JSON.stringify(errors)));
  const dir = process.env.DC_C374_EVIDENCE;
  if (dir && ['cancelled', 'work'].includes(key)) await page.screenshot({ path: join(dir, key + '-' + theme + '.png') });
  if (side) await page.locator('#design-status-tab-' + key).click();
}

async function measureCards(nodes) {
  if (nodes.length !== 6) return [['карточек', nodes.length]];
  const images = nodes.flatMap(card => [...card.querySelectorAll('img')]);
  const detached = () => nodes.some(card => !card.isConnected) || images.some(img => !img.isConnected);
  if (detached()) return null;
  const decoded = await Promise.allSettled(images.map(img => { img.loading = 'eager'; return img.decode(); }));
  if (detached()) return null;
  if (decoded.some(result => result.status === 'rejected')) return [['ошибка декодирования фото']];
  return nodes.flatMap((card, i) => {
    const box = card.getBoundingClientRect();
    const bad = [];
    if (card.querySelectorAll('img.t-pic').length !== (i === 2 ? 0 : 1)) bad.push([i, 'количество фото']);
    for (const el of card.querySelectorAll('.t-pic, .t-title, .t-sub, .stk, .t-card-tools, .k-menu-btn, .t-pick')) {
      const r = el.getBoundingClientRect();
      if (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1 ||
        el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) bad.push([i, el.className, Math.round(r.right - box.right), el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
      if (el.tagName === 'IMG' && (!el.naturalWidth || getComputedStyle(el).objectFit !== 'contain')) bad.push([i, 'фото']);
    }
    return bad;
  });
}

test('C374 · карточки заказа № 11-26 остаются внутри рамок во всех колонках проектирования', async t => {
  const page = await fixture(t);
  for (const [theme, width] of [['light', 1536], ['dark', 1280], ['soft', 1104]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(v => { document.documentElement.dataset.theme = v; }, theme);
    for (const status of statuses) await checkColumn(page, status, theme);
  }
});

test('C374 · группа заказа, меню, открытие по фото и клавиатуре, отмена переноса', async t => {
  const page = await fixture(t);
  const tab = page.locator('#design-status-tab-cancelled');
  await tab.click();
  const group = page.locator('#design-status-panel .db-order').filter({ hasText: '№ 11-26' });
  const task = group.locator('.design-board-task').first();
  await group.locator('.db-chev').click();
  await task.waitFor({ state: 'hidden' });
  await group.locator('.db-inv-chip').click();
  await task.getByRole('button', { name: 'Действия' }).click();
  await page.getByText('Копировать ссылку', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('Копировать ссылку', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await tab.getAttribute('aria-expanded'), 'true');
  const drawer = page.getByRole('dialog', { name: 'D-85 · Качели' });
  for (const mode of ['photo', 'keyboard']) {
    if (mode === 'photo') await task.locator('.t-pic').click();
    else await task.press('Enter');
    await drawer.waitFor();
    assert.ok(page.url().includes('open=task-cancelled-0'));
    if (mode === 'photo') await drawer.getByRole('button', { name: 'Закрыть', exact: true }).click();
    else await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(await tab.getAttribute('aria-expanded'), 'true');
    assert.equal(await task.isVisible(), true);
  }
  await page.keyboard.press('Escape');
  assert.equal(await tab.getAttribute('aria-expanded'), 'false');
  assert.ok(await tab.evaluate(el => document.activeElement === el));
  const source = page.locator('.design-board .col[data-key="queue"] .design-board-task').first();
  const { x, y } = await source.locator('.t-title').boundingBox();
  await page.mouse.move(x + 10, y + 5);
  await page.mouse.down();
  await page.mouse.move(x + 90, y + 10, { steps: 4 });
  await page.locator('.drag-ghost.design-board-task').waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.locator('.drag-ghost.design-board-task').waitFor({ state: 'hidden' });
  await source.waitFor();
});
