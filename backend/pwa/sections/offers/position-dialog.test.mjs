import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

test('КП — новая позиция, каталог, отмена и защита исходной строки', async t => {
  const root = new URL('../../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1152, height: 720 }, deviceScaleFactor: 1.25 });
  const shots = process.env.C366_POS_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  let uploads = 0;
  let forbidden = false;
  const writes = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://offer.test') return route.abort();
    if (route.request().method() !== 'GET') writes.push(url.pathname);
    if (url.pathname.endsWith('/showcase')) return route.fulfill({ json: {
      items: [{ id: 'p1', sku: 'P1', name: 'Урна', price: 100, colors: ['Синий', 'Белый'], sizes: ['S', 'M'], photo: { url: '/uploads/p1.png' } }], total: 1, page: 1, limit: 20,
    } });
    if (url.pathname.endsWith('/p1.png')) return route.fulfill({ contentType: 'image/png', body: png });
    if (url.pathname.endsWith('/photos/upload')) {
      if (forbidden) return route.fulfill({ status: 403, json: { message: 'Нет прав на загрузку' } });
      uploads++;
      return route.fulfill({ json: { id: 'f1', storageUrl: '/uploads/new.png' } });
    }
    if (url.pathname === '/app/') {
      const index = await readFile(new URL('index.html', root), 'utf8');
      return route.fulfill({ contentType: 'text/html', body: index.match(/<link rel="stylesheet"[^>]+>/g).join('') + '<body></body>' });
    }
    const contentType = url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css';
    try { return await route.fulfill({ contentType, body: await readFile(new URL(url.pathname.replace(/^\/app\//, '/').slice(1), root)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('https://offer.test/app/');
  page.setDefaultTimeout(2500);
  await page.evaluate(async () => {
    localStorage.setItem('dca_user', JSON.stringify({ id: 'test', role: 'manager', sections: ['offers'] }));
    localStorage.setItem('dca_access', 'synthetic');
    const { editOfferItem } = await import('/sections/offers/position-dialog.js');
    window.edit = editOfferItem;
  });
  const click = label => page.getByRole('button', { name: label, exact: true }).click();
  const field = label => page.getByLabel(label, { exact: true });
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(value => {
      document.documentElement.dataset.theme = value;
      window.result = window.edit({}, { isNew: true });
    }, theme);
    await click('Добавить в КП');
    assert.match(await page.locator('.form-error').innerText(), /название/);
    await click('Характеристики');
    await click('Выбрать из продукции');
    await page.getByPlaceholder('Название или артикул изделия').fill('Урна');
    await page.getByText('Урна', { exact: true }).click();
    assert.match(await page.locator('.offer-position-photo img').getAttribute('src'), /p1.png$/);
    assert.ok(await field('Количество').isVisible());
    await field('Количество').fill('0x10');
    await click('Добавить в КП');
    assert.match(await page.locator('.form-error').innerText(), /количество/);
    await field('Количество').fill('2,5');
    if (shots) await page.screenshot({ animations: 'disabled', path: shots + '/' + theme + '-main.png' });
    await field('Цена за единицу, ₽').fill('-1');
    await click('Характеристики');
    await field('Цвет').click();
    await page.getByRole('option', { name: 'Белый' }).click();
    await field('Размер').fill('XL');
    await field('Размер').press('Tab');
    if (shots) await page.screenshot({ animations: 'disabled', path: shots + '/' + theme + '-details.png' });
    await click('Добавить в КП');
    assert.match(await page.locator('.form-error').innerText(), /цену/);
    await field('Цена за единицу, ₽').fill('120');
    await click('Добавить в КП');
    const saved = await page.evaluate(() => window.result);
    assert.equal(saved.size, 'XL');
    assert.deepEqual([saved.productId, saved.productName, saved.color, saved.quantity, saved.unitPrice], ['p1', 'Урна', 'Белый', 2.5, 120]);
    await page.evaluate(row => {
      window.row = row;
      window.result = window.edit(row);
    }, saved);
    await field('Название').fill('Изменение');
    await click('Убрать');
    const before = uploads;
    const choose = () => page.locator('.offer-position input[type=file]').setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: png });
    await choose();
    await click('Отмена');
    assert.equal(await page.evaluate(() => window.result), null);
    assert.equal(uploads, before);
    assert.deepEqual(await page.evaluate(() => window.row), saved);
    await page.evaluate(() => { window.result = window.edit(window.row); });
    await choose();
    forbidden = true;
    await click('Применить');
    await page.locator('.form-error').waitFor({ state: 'visible' });
    assert.equal(await field('Название').inputValue(), 'Урна');
    assert.match(await page.locator('.offer-position-photo img').getAttribute('src'), /^blob:/);
    forbidden = false;
    await click('Применить');
    assert.equal(uploads, before + 1);
    assert.equal((await page.evaluate(() => window.result)).photoUrl, '/uploads/new.png');
    await page.evaluate(() => { window.result = window.edit({ ...window.row, sourceRowKey: 'import' }); });
    assert.ok(await field('Название').isDisabled());
    assert.ok(await field('Количество').isDisabled());
    assert.equal(await page.getByText('Выбрать из продукции').count(), 0);
    await click('Применить');
    assert.equal((await page.evaluate(() => window.result)).sourceRowKey, 'import');
    await page.evaluate(() => { window.result = window.edit({}, { isNew: true }); });
    await field('Название').fill('Без цены');
    await field('Цена за единицу, ₽').fill('1e5');
    await click('Добавить в КП');
    assert.match(await page.locator('.form-error').innerText(), /цену/);
    await field('Цена за единицу, ₽').fill('');
    await click('Добавить в КП');
    assert.equal((await page.evaluate(() => window.result)).unitPrice, null);
  }
  assert.ok(writes.every(path => path.endsWith('/photos/upload')));
  await page.evaluate(async () => {
    const { newLines } = await import('/sections/offers/new-lines.js');
    window.lines = [];
    window.changed = 0;
    document.body.append(newLines(window.lines, () => window.changed++));
  });
  await click('+ Позиция');
  await field('Название').fill('Стойка');
  await field('Количество').fill('2');
  await field('Цена за единицу, ₽').fill('100');
  await click('Добавить в КП');
  const table = page.locator('table');
  await table.getByText('Стойка', { exact: true }).waitFor();
  assert.match(await table.innerText(), /200/);
  await click('Редактировать позицию');
  await field('Количество').fill('3');
  await click('Применить');
  await table.getByText(/300/).waitFor();
  await click('Убрать строку');
  await click('Отмена');
  assert.equal(await page.evaluate(() => window.changed), 2);
  await click('Убрать строку');
  await click('Убрать');
  assert.deepEqual(await page.evaluate(() => [window.lines.length, window.changed]), [0, 3]);
});
