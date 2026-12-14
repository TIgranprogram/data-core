import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const origin = 'http://qa-c322-menu.invalid';
const assets = new URL('../../', import.meta.url);
const phase = ['before', 'after'].includes(process.env.C322_TOAST_PHASE) ? process.env.C322_TOAST_PHASE : null;
const evidence = resolve('tools/logs/c322-integration-final/toast-qa');
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const styles = ['tokens', 'base', 'list', 'form', 'screens', 'panels', 'kit/kit'];
const html = '<!doctype html><html lang="ru" data-theme="dark"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1">'
  + styles.map(name => '<link rel="stylesheet" href="/app/ui/' + name + '.css">').join('')
  + '</head><body></body></html>';

async function fixture(t, browser, viewport) {
  const page = await browser.newPage({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || !url.pathname.startsWith('/app/')) return route.abort();
    const relative = url.pathname.slice('/app/'.length);
    if (!relative) return route.fulfill({ contentType: 'text/html', body: html });
    const file = new URL(relative, assets);
    if (!file.href.startsWith(assets.href)) return route.abort();
    const source = phase === 'before' && relative === 'ui/panels.css'
      ? resolve(evidence, 'before-panels.css') : file;
    try { return await route.fulfill({ contentType: mime[extname(file.pathname)] || 'application/octet-stream',
      body: await readFile(source) }); }
    catch (err) {
      if (err.code !== 'ENOENT' || source !== file) throw err;
      return route.fulfill({ status: 404 });
    }
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async () => {
    const { openPopMenu } = await import('/app/ui/kit/pop-menu.js');
    const { toast } = await import('/app/ui/kit/toast.js');
    const { confirmDlg, modal } = await import('/app/ui/kit/dialog.js');
    const { h } = await import('/app/core/dom.js');
    const calls = window.qaToastMenu = { actions: [], undo: 0, parent: [], child: [] };
    const actions = (fn) => [
      { label: 'Копировать ссылку', onSelect: () => fn('link') },
      { label: 'Открыть в «Заказах»', onSelect: () => fn('order') },
      { label: 'Перенести: В работе', onSelect: () => fn('work') },
    ];
    const measure = el => {
      const rect = node => {
        const { left, top, right, bottom } = node.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const target = rect(el);
      const center = box => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
      const a = center(target);
      const b = center(rect(el.querySelector('.pm-lbl')));
      const hit = point => {
        const top = document.elementFromPoint(point.x, point.y);
        return { ...point, menu: el.contains(top), toast: !!top?.closest('.toast') };
      };
      const toasts = [...document.querySelectorAll('.toast')].map(rect).filter(box => box.top < target.bottom && box.bottom > target.top
        && box.left < target.right && box.right > target.left);
      return { target, toastCount: toasts.length, intersections: toasts,
        center: hit(a), labelCenter: hit(b), menuScroll: el.closest('.pm').scrollTop,
        windowScroll: window.scrollY, viewport: { width: innerWidth, height: innerHeight } };
    };
    const show = (anchor, action) => {
      openPopMenu({ anchor, groups: [{ items: actions(action) }], side: 'up' });
      const target = document.querySelector('.pm [role="menuitem"]:last-child');
      calls.geometry = measure(target);
    };
    const opener = h('button', { type: 'button', class: 'btn', onclick: () => show(opener, key => calls.actions.push(key)),
      style: { position: 'fixed', left: '50%', bottom: '0', width: '180px', height: '22px', minHeight: '22px',
        paddingBlock: '0', transform: 'translateX(-50%)' },
    }, 'Действия учебной задачи');
    const openParent = h('button', { type: 'button', class: 'btn', onclick: async () => {
      const anchor = h('button', { type: 'button', class: 'btn', onclick: () => show(anchor, async key => {
        calls.actions.push(key);
        calls.child.push(await confirmDlg('Перенести задачу?', 'Подтверждение учебного действия.', { okText: 'Перенести' }));
      }) }, 'Действия в подтверждении');
      calls.parent.push(await modal({ title: 'Внешнее подтверждение', body: anchor, okText: 'Завершить' }));
    } }, 'Открыть подтверждение');
    document.body.append(opener, openParent);
    window.qaShowToast = () => toast('Задача D-322 → На распределении', { tone: 'success',
      sub: 'Учебное уведомление о предыдущем изменении статуса', undo: () => { calls.undo++; }, notice: false, ms: 60000 });
  });
  return { page, errors };
}

async function writeEvidence(name, data) {
  if (!phase) return;
  await mkdir(evidence, { recursive: true });
  await writeFile(resolve(evidence, phase + '-' + name + '.json'), JSON.stringify(data, null, 2));
}

test('C322 · меню над уведомлением с сохранением отмены и поведения слоёв', { timeout: 35000 }, async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true, args: ['--disable-background-networking'] });
  t.after(() => browser.close());

  await t.test('центры нижнего действия и его подписи получают клик до автопрокрутки', async t => {
    const { page, errors } = await fixture(t, browser, { width: 1366, height: 768 });
    const anchor = page.getByRole('button', { name: 'Действия учебной задачи', exact: true });
    for (const point of ['center', 'labelCenter']) {
      await page.evaluate(() => window.qaShowToast());
      await anchor.click();
      const geometry = await page.evaluate(() => window.qaToastMenu.geometry);
      assert.ok(geometry.toastCount > 0, 'Уведомление действительно пересекает нижний пункт');
      assert.ok(geometry.intersections.some(box => geometry[point].x > box.left && geometry[point].x < box.right
        && geometry[point].y > box.top && geometry[point].y < box.bottom), 'Точка клика внутри прямоугольника уведомления');
      if (phase) {
        await mkdir(evidence, { recursive: true });
        await page.screenshot({ path: resolve(evidence, phase + '-' + point + '.png') });
      }
      const before = await page.evaluate(() => window.qaToastMenu.actions.length);
      await page.mouse.click(geometry[point].x, geometry[point].y);
      const after = await page.evaluate(() => ({ actions: window.qaToastMenu.actions.slice(), undo: window.qaToastMenu.undo }));
      await writeEvidence(point, { geometry, before, after });
      assert.equal(geometry.menuScroll, 0);
      assert.equal(geometry.windowScroll, 0);
      assert.equal(geometry[point].menu, true, 'В центре верхний получатель — элемент меню');
      assert.equal(geometry[point].toast, false);
      assert.deepEqual(after.actions.slice(before), ['work'], 'Настоящий клик выполняет ровно одно ожидаемое действие');
      assert.equal(await page.getByRole('menu').count(), 0);
      const undo = page.getByRole('button', { name: 'Отменить', exact: true });
      const undoHit = await undo.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      assert.equal(undoHit, true, 'После закрытия меню отмена действительно доступна мышью');
      await undo.click();
      assert.equal(await page.evaluate(() => window.qaToastMenu.undo), after.undo + 1);
      assert.equal(await undo.count(), 0);
    }
    assert.deepEqual(errors, []);
  });

  await t.test('Arrow, Home, End, Tab и Escape управляют меню при видимом уведомлении', async t => {
    const { page, errors } = await fixture(t, browser, { width: 1366, height: 768 });
    await page.evaluate(() => window.qaShowToast());
    const anchor = page.getByRole('button', { name: 'Действия учебной задачи', exact: true });
    await anchor.press('Enter');
    const item = name => page.getByRole('menuitem', { name, exact: true });
    const first = item('Копировать ссылку'), middle = item('Открыть в «Заказах»'), last = item('Перенести: В работе');
    const focused = async item => assert.equal(await item.evaluate(el => document.activeElement === el), true);
    await focused(first);
    await page.keyboard.press('ArrowDown');
    await focused(middle);
    await page.keyboard.press('End');
    await focused(last);
    await page.keyboard.press('ArrowDown');
    await focused(first);
    await page.keyboard.press('ArrowUp');
    await focused(last);
    await page.keyboard.press('Home');
    await focused(first);
    await page.keyboard.press('Shift+Tab');
    await focused(last);
    await page.keyboard.press('Tab');
    await focused(first);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('menu').count(), 0);
    assert.equal(await anchor.getAttribute('aria-expanded'), 'false');
    await focused(anchor);
    assert.deepEqual(await page.evaluate(() => window.qaToastMenu.actions), []);
    assert.deepEqual(errors, []);
  });

  await t.test('мобильный лист выше модального окна, Escape и подтверждение затрагивают только верхний слой', async t => {
    const { page, errors } = await fixture(t, browser, { width: 390, height: 844 });
    await page.evaluate(() => window.qaShowToast());
    await page.getByRole('button', { name: 'Открыть подтверждение', exact: true }).click();
    const parent = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Внешнее подтверждение' }) });
    const child = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Перенести задачу?' }) });
    const anchor = parent.getByRole('button', { name: 'Действия в подтверждении' });
    const sheet = page.locator('.pm-sheet[role="menu"]');
    const backdrop = page.locator('.pm-back');
    await anchor.press('Enter');
    assert.equal(await sheet.count(), 1);
    const layers = await page.evaluate(() => {
      const z = selector => Number(getComputedStyle(document.querySelector(selector)).zIndex);
      return { modal: z('.modal-back'), backdrop: z('.pm-back'), sheet: z('.pm-sheet'), toast: z('.toasts') };
    });
    assert.ok(layers.sheet > layers.backdrop && layers.backdrop > layers.modal && layers.sheet > layers.toast);
    await page.keyboard.press('Escape');
    assert.equal(await sheet.count(), 0);
    assert.equal(await backdrop.count(), 0);
    assert.equal(await parent.count(), 1);
    assert.equal(await anchor.evaluate(el => document.activeElement === el), true);
    for (const cancel of [true, false]) {
      await anchor.press('Enter');
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await child.waitFor();
      assert.equal(await sheet.count(), 0);
      assert.equal(await backdrop.count(), 0);
      if (cancel) await page.keyboard.press('Escape');
      else await child.getByRole('button', { name: 'Перенести', exact: true }).press('Enter');
      await child.waitFor({ state: 'detached' });
      assert.equal(await parent.count(), 1);
    }
    await parent.getByRole('button', { name: 'Отмена', exact: true }).press('Enter');
    await parent.waitFor({ state: 'detached' });
    const result = await page.evaluate(() => ({ ...window.qaToastMenu }));
    await writeEvidence('mobile', { layers, result });
    assert.deepEqual(result.actions, ['work', 'work']);
    assert.deepEqual(result.child, [false, true]);
    assert.deepEqual(result.parent, [null]);
    assert.equal(result.undo, 0);
    assert.deepEqual(errors, []);
  });
});
