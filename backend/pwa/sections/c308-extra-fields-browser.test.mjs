import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C308 · готовое название, новое поле, дубли и отмена ввода в браузере', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const assets = new URL('../', import.meta.url);
  await page.route('http://fields.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><main></main>' });
    await route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(path, assets)) });
  });
  await page.goto('http://fields.test/');
  await page.evaluate(async () => {
    const { buildExtraFields } = await import('/sections/invoice-attachment-extra.js');
    window.deliverySelections = 0;
    window.form = buildExtraFields({ extraFieldNames: ['Адрес доставки'] }, { onDelivery: () => { window.deliverySelections++; } });
    document.querySelector('main').append(window.form.el);
  });
  assert.equal(await page.evaluate(() => window.form.dirty()), false);
  await page.getByRole('button', { name: 'Добавить поле' }).click();
  const names = page.getByRole('combobox', { name: 'Название поля' });
  const values = page.getByRole('textbox', { name: 'Значение поля' });
  await names.first().click();
  await page.getByText('Доставка', { exact: true }).click();
  assert.equal(await names.count(), 0);
  assert.equal(await page.evaluate(() => window.deliverySelections), 1);
  await page.getByRole('button', { name: 'Добавить поле' }).click();
  await names.first().fill(' ДОСТАВКА ');
  await names.first().press('Tab');
  assert.equal(await names.count(), 0);
  assert.equal(await page.evaluate(() => window.deliverySelections), 2);
  await page.getByRole('button', { name: 'Добавить поле' }).click();
  await names.first().click();
  await page.getByText('Адрес доставки', { exact: true }).click();
  await values.first().fill('Склад А');
  await page.getByRole('button', { name: 'Добавить поле' }).click();
  await names.last().fill('Код допуска');
  const menuOpen = () => names.last().evaluate(input => input.nextElementSibling.matches(':popover-open'));
  assert.equal(await menuOpen(), true);
  await names.last().press('Tab');
  assert.equal(await menuOpen(), false);
  await names.last().click();
  await values.last().click();
  assert.equal(await menuOpen(), false);
  await names.last().click();
  await page.evaluate(async () => {
    const scroller = document.querySelector('main');
    scroller.style.cssText = 'height:150px;overflow:auto';
    const spacer = document.createElement('div');
    spacer.style.height = '1000px';
    scroller.append(spacer);
    const scrolled = new Promise(resolve => scroller.addEventListener('scroll', resolve, { once: true }));
    scroller.scrollTop = 500;
    await scrolled;
  });
  assert.equal(await menuOpen(), false);
  await values.last().fill('42');
  assert.deepEqual(await page.evaluate(() => window.form.read()), [
    { name: 'Адрес доставки', value: 'Склад А' }, { name: 'Код допуска', value: '42' },
  ]);
  await names.last().fill(' АДРЕС   доставки');
  await assert.rejects(() => page.evaluate(() => window.form.read()), /уже добавлено/);
  const remove = page.getByRole('button', { name: 'Удалить поле' });
  await remove.last().click();
  await remove.first().click();
  assert.equal(await page.evaluate(() => window.form.dirty()), false);
  assert.equal(await page.evaluate(() => window.form.read()), undefined);
});
