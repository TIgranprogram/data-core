import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4317';
const assets = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const html = `<!doctype html><html lang="ru"><head>
  <link rel="stylesheet" href="/app/ui/base.css">
  <link rel="stylesheet" href="/app/ui/form.css">
  <link rel="stylesheet" href="/app/ui/panels.css">
  <link rel="stylesheet" href="/app/ui/screens.css">
  <link rel="stylesheet" href="/app/ui/kit/kit.css">
</head><body><main></main></body></html>`;
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || !url.pathname.startsWith('/app/')) return route.abort();
    const file = url.pathname.slice('/app/'.length);
    if (!file) return route.fulfill({ contentType: 'text/html', body: html });
    try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
      body: await readFile(new URL(file, assets)) }); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return route.fulfill({ status: 404 });
    }
  });
  await page.goto(origin + '/app/');
  await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
  return { page, errors };
}

const active = locator => locator.evaluate(node => document.activeElement === node);

test('C316: Shift+Tab, Escape, Tab и повторный клик в настоящей карточке', async t => {
  const { page, errors } = await fixture(t, 'light', 1440);
  await page.evaluate(async () => {
    const { openCard } = await import('/app/ui/kit/card.js');
    const { h } = await import('/app/core/dom.js');
    openCard({
      id: 'demo', canEdit: () => true, title: 'Проверка меню',
      get: async () => ({ id: 'demo' }),
      card: { heading: () => 'Проверка меню', noHistory: true, view: () => [],
        parent: () => ({ label: 'Исходная запись', run: () => {} }),
        tabs: () => [{ key: 'main', label: 'Обзор', render: () => h('p', null, 'Обзор') }],
        actions: () => [{ label: 'Первое действие', more: true, run: () => {} },
          { label: 'Последнее действие', more: true, run: () => {} }] },
    }, { id: 'demo', resizable: false }, { close: () => {} });
  });
  const card = page.locator('aside[data-k="drawer"]');
  const menu = card.getByRole('menu');
  const toggle = card.getByRole('button', { name: 'Ещё действия', exact: true });
  const first = menu.getByRole('menuitem', { name: 'Первое действие' });
  const last = menu.getByRole('menuitem', { name: 'Последнее действие' });
  const previous = card.getByRole('button', { name: '← Исходная запись' });
  const following = card.getByRole('button', { name: 'В отдельном окне', exact: true });

  await toggle.press('ArrowDown');
  assert.ok(await active(first));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await active(toggle));
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'переход на кнопку сворачивает меню');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await active(previous), 'второй Shift+Tab продолжает порядок карточки');

  await toggle.press('ArrowDown');
  assert.ok(await active(first));
  await page.keyboard.press('Escape');
  assert.ok(await card.isVisible(), 'первый Escape закрывает только меню');
  assert.ok(await active(toggle));
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

  await toggle.click();
  assert.ok(await active(first));
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'повторный клик оставляет меню закрытым');
  await toggle.click();
  await page.keyboard.press('Tab');
  assert.ok(await active(last));
  await page.keyboard.press('Tab');
  assert.ok(await active(following), 'обычный Tab покидает меню в порядке карточки');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Escape');
  await card.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('C316: верхнее окно удерживает клавиатуру, подтверждение возвращает фокус', async t => {
  const { page, errors } = await fixture(t, 'dark', 1024);
  await page.evaluate(async () => {
    const { confirmDlg, modal } = await import('/app/ui/kit/dialog.js');
    const { h } = await import('/app/core/dom.js');
    const counters = document.body.dataset;
    counters.opens = counters.outer = counters.under = '0';
    const increment = key => { counters[key] = String(Number(counters[key]) + 1); };
    document.querySelector('main').append(
      h('button', { type: 'button', onclick: () => {
        increment('opens');
        const content = h('div', null, h('label', null, 'Причина', h('input', { name: 'reason' })),
          h('button', { type: 'button', onclick: async () => {
            counters.nested = String(await confirmDlg('Внутреннее подтверждение', 'Подтвердите отдельное действие.'));
          } }, 'Открыть внутреннее'));
        void modal({ title: 'Внешнее подтверждение', body: content, okText: 'Отправить',
          onOk: () => { increment('outer'); return true; } });
      } }, 'Открыть подтверждение'),
      h('button', { type: 'button', onclick: () => increment('under') }, 'Действие страницы'));
  });
  const opener = page.getByRole('button', { name: 'Открыть подтверждение', exact: true });
  const outer = page.locator('form[role="dialog"]').filter({ hasText: 'Внешнее подтверждение' });
  const nested = page.locator('form[role="dialog"]').filter({ hasText: 'Внутреннее подтверждение' });
  const input = outer.getByRole('textbox', { name: 'Причина' });
  const openNested = outer.getByRole('button', { name: 'Открыть внутреннее', exact: true });
  // Асинхронная кнопка занята до завершения confirmDlg. Возврат фокуса происходит на следующем кадре.
  const waitForReturn = async () => {
    await page.waitForFunction(button => document.activeElement === button, await openNested.elementHandle());
  };
  const submit = outer.getByRole('button', { name: 'Отправить', exact: true });
  const cancel = nested.getByRole('button', { name: 'Отмена', exact: true });
  const confirm = nested.getByRole('button', { name: 'Да', exact: true });
  const body = page.locator('body');

  await opener.click();
  assert.ok(!(await active(input)), 'ИЗ-13: поле не получает автофокус');
  await page.keyboard.press('Enter');
  assert.equal(await body.getAttribute('data-opens'), '1', 'Enter не нажимает кнопку позади окна');
  assert.equal(await body.getAttribute('data-outer'), '0', 'Enter без выбранного действия не подтверждает форму');
  await page.keyboard.press('Tab');
  assert.ok(await active(input));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await active(submit));
  await page.keyboard.press('Tab');
  assert.ok(await active(input));
  await page.keyboard.press('Tab');
  assert.ok(await active(openNested));
  await page.keyboard.press('Enter');
  await nested.waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await nested.count(), 1, 'Enter из верхнего окна не открывает его повторно из нижнего');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await active(confirm));
  await page.keyboard.press('Tab');
  assert.ok(await active(cancel));
  await page.keyboard.press('Escape');
  await nested.waitFor({ state: 'detached' });
  assert.equal(await body.getAttribute('data-nested'), 'false');
  await waitForReturn();

  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await nested.waitFor({ state: 'detached' });
  assert.equal(await body.getAttribute('data-nested'), 'true');
  await waitForReturn();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.ok(await active(submit));
  await page.keyboard.press('Enter');
  await outer.waitFor({ state: 'detached' });
  assert.equal(await body.getAttribute('data-outer'), '1');
  assert.equal(await body.getAttribute('data-under'), '0');
  assert.ok(await active(opener));
  assert.deepEqual(errors, []);
});

for (const [name, overlay, control] of [
  ['Меню действий', '.pm', 'Действие меню'],
  ['Увеличить фото', '.lightbox', 'Закрыть фото'],
]) {
  test('C316: порядок body-слоёв и возврат фокуса · ' + name, async t => {
    const { page, errors } = await fixture(t, 'dark', 1024);
    await page.evaluate(async () => {
      const { modal } = await import('/app/ui/kit/dialog.js');
      const { openPopMenu } = await import('/app/ui/kit/pop-menu.js');
      const { openZoom } = await import('/app/ui/kit/gallery.js');
      const { h } = await import('/app/core/dom.js');
      const pop = () => h('button', { type: 'button', onclick: event => openPopMenu({
        anchor: event.currentTarget, groups: [{ items: [{ label: 'Действие меню', onSelect() {} }] }],
      }) }, 'Меню действий');
      const zoom = () => h('button', { type: 'button', onclick: () =>
        openZoom([{ url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/%3E' }]) },
      'Увеличить фото');
      const button = h('button', { type: 'button', onclick: () => void modal({
        title: 'Внешнее окно', body: h('div', null, pop(), zoom()),
      }) }, 'Открыть окно');
      document.querySelector('main').append(button, pop(), zoom());
      window.openUpperTestModal = () => void modal({ title: 'Новое верхнее окно', body: h('p', null, 'Подтверждение') });
    });
    const opener = page.getByRole('button', { name: 'Открыть окно', exact: true });
    const parent = page.locator('form[role="dialog"]').filter({ hasText: 'Внешнее окно' });
    const newModal = page.locator('form[role="dialog"]').filter({ hasText: 'Новое верхнее окно' });
    const descendant = page.locator(overlay);
    const descendantControl = descendant.getByRole(overlay === '.pm' ? 'menuitem' : 'button', { name: control, exact: true });
    const anchor = parent.getByRole('button', { name, exact: true });

    await opener.click();
    await anchor.click();
    assert.ok(await active(descendantControl), 'Фокус должен перейти в дочерний открытый слой');
    await page.keyboard.press('Tab');
    assert.ok(await active(descendantControl));
    await page.keyboard.press('Escape');
    await descendant.waitFor({ state: 'detached' });
    assert.ok(await parent.isVisible());
    assert.ok(await active(anchor));
    if (overlay === '.pm') {
      await anchor.click();
      await descendant.waitFor();
      await page.locator('.modal-back').click({ position: { x: 4, y: 4 } });
      await descendant.waitFor({ state: 'detached' });
      assert.ok(await parent.isVisible(), 'Клик по подложке закрывает только меню');
    }
    await page.keyboard.press('Escape');
    assert.ok(await active(opener));

    const outside = page.locator('main').getByRole('button', { name, exact: true });
    await outside.click();
    assert.ok(await active(descendantControl));
    await page.evaluate(() => window.openUpperTestModal());
    assert.ok(await active(newModal));
    const layerOrder = await page.evaluate(selector => {
      const modal = document.querySelector('.modal-back:last-of-type');
      const previous = document.querySelector(selector);
      return Number(getComputedStyle(modal).zIndex) > Number(getComputedStyle(previous).zIndex);
    }, overlay);
    assert.ok(layerOrder, 'Новое окно отрисовано над старым слоем');
    await page.keyboard.press('Tab');
    assert.ok(await active(newModal.getByRole('button', { name: 'Отмена', exact: true })));
    await page.keyboard.press('Escape');
    await newModal.waitFor({ state: 'detached' });
    assert.ok(await active(descendantControl));
    await page.keyboard.press('Escape');
    await descendant.waitFor({ state: 'detached' });
    assert.ok(await active(outside));
    assert.deepEqual(errors, []);
  });
}
