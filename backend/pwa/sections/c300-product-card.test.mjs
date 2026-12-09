import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c300.test';
const sku = '5106';
const img = '/uploads/test-swing.svg';
const fixtureImage = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 270"><rect width="400" height="270" fill="white"/><path d="M50 239L91 66 138 239M271 238l37-186 48 186" fill="none" stroke="#244a82" stroke-width="12" stroke-linecap="round"/><path d="M90 69l219-17" stroke="#b94632" stroke-width="12" stroke-linecap="round"/><path d="M157 66l18 119m73-126-21 126" stroke="#69787d" stroke-width="3"/><ellipse cx="201" cy="183" rx="41" ry="13" fill="#465659" stroke="#28383c" stroke-width="4"/></svg>`;
const longName = 'Качели-гнездо с усиленной рамой, большим круглым подвесом и антивандальным креплением';
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function open(t, { theme, width, narrow, noPhoto = false, reader, tab, emptyOrders, brokenDrawings } = {}) {
  const page = await browser.newPage({ viewport: { width: width || 1920, height: 1000 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  let photos = noPhoto ? [] : [{ id: 'image', url: img }];
  const user = { id: 'fixture', role: reader ? 'user' : 'manager', sections: reader ? ['products'] : ['products', 'docs', 'salesorders'], canMoney: !reader };
  const row = () => ({ id: 'sample', sku, name: longName, status: 'active', type: 'Игровое оборудование', group: 'Качели', series: 'Городская',
    dimensions: { length: 2700, width: 1450, height: 2300 }, unit: 'шт.', weightKg: 92, price: 150000, ralCode: 'RAL 5005', photos, photo: photos[0],
    composition: [{ lineType: 'module', refId: 'm1', name: 'Рама сварная усиленная с площадками под анкерное крепление', article: 'Р-5106', quantity: 1, unit: 'шт.' },
      { kind: 'part', name: 'Подвес', article: 'П-5106', quantity: 2, unit: 'шт.' }, { kind: 'fastener', name: 'Болт М10', quantity: 4, unit: 'шт.' }],
    cost: { total: 22000, missing: 2, lines: [{ lineType: 'module', refId: 'm1', price: 22000, sum: 22000, source: 'composition' }] },
    orderLines: emptyOrders ? [] : [{ id: 'l1', orderId: 'o1', orderNo: '21-26', customer: 'Заказчик 1', qty: 2, color: 'Синий' },
      { id: 'l2', orderId: 'o1', orderNo: '21-26', customer: 'Заказчик 1', qty: 3, size: 'Усиленный' },
      { id: 'l3', orderId: 'o2', orderNo: '25-26', customer: 'Заказчик 2', qty: 1 }],
  });
  const requests = [], writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ user, theme, narrow }) => {
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_refresh', 'fixture');
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dc-theme', theme || 'light');
    if (narrow) document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.setProperty('--detail-w', '420px');
      document.documentElement.style.setProperty('--detail-over', '420px');
    });
  }, { user, theme, narrow });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (p === img) return route.fulfill({ contentType: 'image/svg+xml', body: fixtureImage });
    if (p.startsWith('/api/')) {
      requests.push(`${req.method()} ${p}`);
      if (brokenDrawings && p === '/api/products/sample/photos') return route.fulfill({ status: 503, json: { message: 'Источник временно недоступен' } });
      if (p === '/api/auth/me') return route.fulfill({ json: user });
      if (p === '/api/photos/upload' && req.method() === 'POST') return route.fulfill({ json: { id: 'new-image', storageUrl: img } });
      if (p === '/api/showcase/sample' && req.method() === 'PATCH') {
        const body = req.postDataJSON();
        writes.push(body);
        photos = body.photoIds.map(id => ({ id, url: img }));
        return route.fulfill({ json: row() });
      }
      if (p === '/api/showcase/sample') return route.fulfill({ json: row() });
      if (p.endsWith('/passport-template')) return route.fulfill({ json: { readiness: { ready: true }, passportCategory: 'BLG' } });
      if (p === '/api/showcase') return route.fulfill({ json: { items: [row()], total: 1, counts: {} } });
      if (p.endsWith('/fill-queue')) return route.fulfill({ json: { done: 5, total: 6, items: [{ key: 'composition', label: 'Состав', kind: 'product', required: true, target: 'techsheet' }] } });
      if (p === '/api/dicts/attachmentTypes') return route.fulfill({ json: { items: [{ id: 'drawing', name: 'Чертежи' }, { id: 'spec', name: 'Спецификации' }, { id: '3d', name: '3D-модели' }] } });
      if (p === '/api/products/sample/attachments') return route.fulfill({ json: { items: [{ id: 'f1', typeId: 'drawing', originalName: 'Рама.pdf', size: 1024 }] } });
      if (req.method() !== 'GET') return route.fulfill({ status: 501, json: { message: 'Запись вне сценария' } });
      return route.fulfill({ json: { items: [], total: 0, counts: {} } });
    }
    if (p === '/app/version.json') return route.fulfill({ json: { v: 'fixture' } });
    const file = p.slice('/app/'.length) || 'index.html';
    const contentType = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', woff2: 'font/woff2' }[file.split('.').at(-1)];
    if (!p.startsWith('/app/') || !contentType || file.includes('..')) return route.fulfill({ status: 404 });
    try { return await route.fulfill({ contentType, body: await readFile(new URL('../' + file, import.meta.url)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(`${origin}/app/#products?all=1&open=sample${tab ? '&tab=' + tab : ''}`);
  const panel = page.locator('.drawer').last(), content = panel.getByRole('tabpanel');
  await panel.getByRole('heading', { name: new RegExp(sku) }).waitFor();
  await content.waitFor();
  return { page, panel, content, requests, writes, errors };
}

const shots = process.env.C300_SCREENSHOTS;
async function snapshot(panel, file) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await panel.screenshot({ path: join(shots, file), animations: 'disabled' });
}

async function geometry(panel, { narrow = false } = {}) {
  const box = await panel.locator('.k-card-rail-layout').evaluate(el => {
    const rail = el.firstElementChild, pane = el.lastElementChild, body = el.closest('.drawer-body');
    const grid = pane.querySelector('.k-card-summary');
    const [left, right] = Array.from(grid?.children || [], child => child.getBoundingClientRect());
    return { rail: rail.getBoundingClientRect().right, pane: pane.getBoundingClientRect().left,
      overflow: body.scrollWidth - body.clientWidth, panelWidth: body.clientWidth,
      stacked: left && right ? right.top >= left.bottom : undefined };
  });
  assert.ok(box.rail < box.pane, JSON.stringify(box));
  assert.equal(box.overflow, 0, JSON.stringify(box));
  if (narrow) assert.ok(box.panelWidth <= 420, JSON.stringify(box));
  if (box.stacked !== undefined) assert.equal(box.stacked, narrow, JSON.stringify(box));
}

test('обзор, состав, заказы и файлы: независимые экраны, клавиатура и загрузка только при открытии', { timeout: 25000 }, async t => {
  const { page, panel, content, requests, errors } = await open(t);
  const tab = name => panel.getByRole('tab', { name });
  await content.getByText('Что дальше', { exact: true }).waitFor();
  await content.locator('.g-big').evaluate(img => img.decode());
  assert.equal(await tab('Обзор').getAttribute('aria-selected'), 'true');
  assert.equal(await content.locator('.photo-drop').isVisible(), false);
  assert.equal(requests.some(p => p.endsWith('/attachments')), false);
  await geometry(panel);
  await snapshot(panel, 'overview-light.png');
  await content.getByText('Управление фото', { exact: true }).click();
  const drop = content.locator('.photo-drop');
  await drop.locator('.pd-text').click();
  assert.equal(await drop.evaluate(el => document.activeElement === el), true);
  await content.locator('.g-big').press('Enter');
  await page.getByRole('dialog', { name: 'Фото', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await tab('Обзор').press('ArrowDown');
  await content.getByRole('table', { name: 'Модули' }).waitFor();
  assert.equal(await tab(/Состав/).getAttribute('aria-selected'), 'true');
  assert.equal(await content.getByText('Фото изделия', { exact: true }).count(), 0);
  assert.equal(await content.getByRole('columnheader', { name: 'Сумма' }).count(), 3);
  await geometry(panel);
  await snapshot(panel, 'composition-light.png');
  await tab(/Заказы/).click();
  const order = content.locator('details > summary').filter({ hasText: 'Заказ № 21-26' });
  await order.waitFor();
  assert.equal(await order.count(), 1);
  assert.equal(await content.getByText('3 шт.', { exact: true }).isVisible(), true);
  assert.equal(await content.getByRole('link', { name: 'Открыть заказ' }).getAttribute('href'), '#salesorders?open=o1');
  await tab('Файлы').click();
  await content.getByText('Вложения', { exact: true }).waitFor();
  await content.getByText('Чертежи', { exact: true }).click();
  await content.getByText('Рама.pdf', { exact: true }).waitFor();
  assert.equal(requests.filter(p => p.endsWith('/attachments')).length, 1);
  await geometry(panel);
  await snapshot(panel, 'files-light.png');
  await content.getByRole('button', { name: 'Выпущенные паспорта' }).click();
  await content.getByText('Упрощённый шаблон готов').waitFor();
  assert.equal(await tab('Паспорт').getAttribute('aria-selected'), 'true');
  await tab(/Тех\. описание/).click();
  await content.getByText('Техническое описание', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('тёмная тема: прямой адрес «Состав», узкая карточка, нет фото и ограниченные права', { timeout: 20000 }, async t => {
  const { panel, content, requests, errors } = await open(t, { theme: 'dark', width: 2560, narrow: true, noPhoto: true, reader: true, tab: 'comp' });
  await content.getByRole('table', { name: 'Модули' }).waitFor();
  assert.equal(await panel.getByRole('tab', { name: /Состав/ }).getAttribute('aria-selected'), 'true');
  assert.equal(await content.getByRole('columnheader', { name: 'Сумма' }).count(), 0);
  assert.equal(await panel.getByRole('tab', { name: /Заказы/ }).count(), 0);
  assert.equal(await content.getByRole('button', { name: 'Изменить состав' }).count(), 0);
  await geometry(panel, { narrow: true });
  await panel.getByRole('tab', { name: 'Обзор' }).click();
  await content.getByText('Фото пока нет', { exact: true }).waitFor();
  assert.equal(await content.getByText('Цена', { exact: true }).count(), 0);
  assert.equal(await content.getByText('Добавить фото', { exact: true }).count(), 0);
  assert.equal(requests.some(p => p.endsWith('/fill-queue')), false);
  await geometry(panel, { narrow: true });
  await snapshot(panel, 'overview-narrow-dark.png');
  assert.deepEqual(errors, []);
});

test('тёмная тема: обзор на стандартной панели', { timeout: 20000 }, async t => {
  const { panel, content, errors } = await open(t, { theme: 'dark', width: 1920 });
  await content.getByText('Что дальше', { exact: true }).waitFor();
  await content.locator('.g-big').evaluate(img => img.decode());
  await geometry(panel);
  await snapshot(panel, 'overview-dark.png');
  assert.deepEqual(errors, []);
});

test('1024 px: после перехода в другой раздел вставка фото работает один раз и переживает повторное открытие', { timeout: 20000 }, async t => {
  const { page, panel, content, requests, writes, errors } = await open(t, { width: 1024, noPhoto: true });
  await content.getByText('Что дальше', { exact: true }).waitFor();
  await panel.getByRole('tab', { name: /Состав/ }).click();
  await content.getByRole('table', { name: 'Модули' }).waitFor();
  await panel.getByRole('tab', { name: 'Обзор' }).click();
  await content.getByText('Добавить фото', { exact: true }).click();
  const zone = content.locator('.photo-drop');
  await zone.locator('.pd-text').click();
  await zone.evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(['fixture'], 'образец.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await content.locator('.g-big').evaluate(img => img.decode());
  assert.deepEqual(writes, [{ photoIds: ['new-image'] }]);
  assert.equal(requests.filter(p => p === 'POST /api/photos/upload').length, 1);
  await page.reload();
  await content.locator('.g-big').evaluate(img => img.decode());
  await geometry(panel);
  assert.deepEqual(errors, []);
});

test('пустые заказы сразу видны; адрес восстанавливает вкладку; сбой чертежей и фокус паспорта не скрываются', async t => {
  const { page, panel, content, errors } = await open(t, { emptyOrders: true, brokenDrawings: true });
  await content.getByText('Что дальше', { exact: true }).waitFor();
  await panel.getByRole('tab', { name: 'Заказы' }).click();
  await content.getByText('Изделие ещё не встречается в заказах').waitFor();
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('productTab'), 'orders');
  await page.reload();
  await content.getByText('Изделие ещё не встречается в заказах').waitFor();
  await panel.getByRole('tab', { name: 'Файлы' }).click();
  await content.getByText('Фото и файлы изделия не загрузились', { exact: true }).waitFor();
  await content.getByRole('button', { name: 'Выпущенные паспорта' }).click();
  await content.getByText('Упрощённый шаблон готов').waitFor();
  assert.equal(await content.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(errors, []);
});

test('420 px: менеджер видит сумму и скачивание без прокрутки таблиц', { timeout: 20000 }, async t => {
  const { panel, content, errors } = await open(t, { width: 2560, narrow: true, theme: 'dark', tab: 'comp' });
  const fits = async (target) => {
    await target.waitFor();
    const result = await target.evaluate(el => {
      const wrap = el.closest('.table-wrap');
      const { left, right } = el.getBoundingClientRect();
      const bounds = wrap.getBoundingClientRect();
      return wrap.scrollWidth <= wrap.clientWidth + 1 && left >= bounds.left - 1 && right <= bounds.right + 1;
    });
    assert.equal(result, true, 'Важное значение или действие уехало за границу таблицы');
  };
  const moduleTable = content.getByRole('table', { name: 'Модули' });
  await fits(moduleTable.locator('tbody td').last().locator('span').first());
  await snapshot(panel, 'composition-narrow-dark.png');
  await panel.getByRole('tab', { name: 'Файлы' }).click();
  await content.getByText('Чертежи', { exact: true }).click();
  await fits(content.getByRole('button', { name: 'Скачать' }));
  await snapshot(panel, 'files-narrow-dark.png');
  assert.deepEqual(errors, []);
});
