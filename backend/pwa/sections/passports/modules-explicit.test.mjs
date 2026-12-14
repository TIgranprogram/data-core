import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(process.env.C115_PLAYWRIGHT || '../../../../tools/design-checks/node_modules/playwright-core')); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

const origin = 'http://c324.invalid';
const first = '11'.repeat(12), second = '22'.repeat(12), uploaded = '33'.repeat(12), gallery = '44'.repeat(12), productPhoto = '66'.repeat(12);
const drawing = {
  name: 'new.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYVQAAAAASUVORK5CYII=', 'base64'),
};

test('C324: рисунок ждёт сохранения и следует за строкой с тем же названием', { skip: !chromium && 'не установлен playwright-core' }, async (t) => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const root = resolve('backend/pwa');
  const attached = [];
  let releaseUpload;
  let uploadGate = new Promise((ok) => { releaseUpload = ok; });
  let uploadId = uploaded;
  const photo = (id, name) => ({ id, originalFilename: name, storageUrl: '/drawing.png' });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url()), method = route.request().method();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<html lang="ru"><body><main></main></body></html>' });
    if (url.pathname.startsWith('/app/') && url.pathname.endsWith('.js')) {
      const file = resolve(root, url.pathname.slice(5));
      if (!file.startsWith(root + sep)) return route.abort();
      return route.fulfill({ contentType: 'text/javascript', body: readFileSync(file, 'utf8') });
    }
    if (url.pathname === '/drawing.png') return route.fulfill({ contentType: 'image/png', body: drawing.buffer });
    if (url.pathname === '/api/photos/upload') {
      await uploadGate;
      return route.fulfill({ json: photo(uploadId, 'Новый рисунок') });
    }
    if (url.pathname === '/api/showcase/c324') return route.fulfill({ json: { photos: [
      { id: productPhoto, url: '/drawing.png', thumb: '/drawing.png' },
      { id: second, url: '/drawing.png', thumb: '/drawing.png' },
      { id: '77'.repeat(12), url: '/document.pdf' },
    ] } });
    if (url.pathname === '/api/products/c324/photos') {
      if (method === 'POST') {
        const body = route.request().postDataJSON();
        attached.push(body);
        if (body.photoId === productPhoto) return route.fulfill({ status: 500, json: { message: 'Учебный ответ потерян после привязки' } });
        return route.fulfill({ json: {} });
      }
      if (!url.searchParams.has('purpose')) return route.fulfill({ json: { items: [
        { photoId: photo(gallery, 'Фото изделия') },
        { photoId: photo(second, 'Повтор второго файла') },
        { url: '/link.png' },
        { photoId: { ...photo('55'.repeat(12), 'Чертёж PDF'), mimeType: 'application/pdf' } },
      ] } });
      return route.fulfill({ json: { items: [
        { kind: 'module', photoId: photo(first, 'Первый рисунок') },
        { kind: 'module', photoId: photo(second, 'Второй рисунок') },
        ...attached.map((row) => ({ kind: 'module', photoId: photo(row.photoId, 'Привязанный рисунок') })),
      ] } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async ({ first, second }) => {
    const { modulesEditor } = await import('/app/sections/passports/modules.js');
    window.attempts = [];
    window.done = 0;
    window.mount = async (value) => {
      window.editor = modulesEditor({
        value, productId: () => 'c324', explicit: true, externalControls: true,
        save: async (rows) => { window.attempts.push(rows); return window.attempts.length > 1; },
        onDone: () => window.done++,
      });
      document.querySelector('main').replaceChildren(window.editor.controls, window.editor.el);
      await window.editor.loadPhotos();
    };
    await window.mount([{ name: 'Модуль', dims: 'Первая строка', qty: 1, photoId: first },
      { name: 'Модуль', dims: 'Вторая строка', qty: 2, photoId: second }]);
  }, { first, second });
  const save = page.getByRole('button', { name: 'Сохранить модули' });
  assert.equal(await save.isDisabled(), true);
  await page.locator('input[type=file]').first().setInputFiles(drawing);
  await page.waitForFunction(() => window.editor.busy());
  assert.equal(await save.isDisabled(), true);
  await page.getByRole('button', { name: 'Ниже', exact: true }).first().click();
  releaseUpload();
  await page.waitForFunction(() => !window.editor.busy() && document.querySelectorAll('select')[1]?.value === '33'.repeat(12));
  assert.deepEqual(await page.locator('select').evaluateAll((selects) => selects.map((el) => el.value)), [second, uploaded]);
  const options = await page.locator('select').first().locator('option').allTextContents();
  assert.ok(options.includes('Фото изделия') && !options.includes('Чертёж PDF') && !options.includes('Повтор второго файла'));
  assert.ok(options.includes('Фото изделия 1'));
  assert.equal(options.length, 6);
  await page.locator('select').first().selectOption(productPhoto);
  assert.deepEqual(attached, []);
  assert.deepEqual(await page.evaluate(() => window.attempts), []);
  await save.click();
  await page.waitForFunction(() => !window.editor.busy());
  assert.deepEqual(attached, [{ photoId: productPhoto, purpose: 'passport', kind: 'module' }]);
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(() => window.attempts), []);
  await save.click();
  await page.getByRole('alert').getByText(/Не удалось сохранить модули/).waitFor();
  assert.equal(await page.evaluate(() => window.editor.dirty()), true);
  assert.equal(await page.evaluate(() => window.done), 0);
  await save.click();
  await page.waitForFunction(() => window.done === 1);
  assert.deepEqual(attached, [productPhoto, uploaded].map(photoId => ({ photoId, purpose: 'passport', kind: 'module' })));
  const expected = [{ name: 'Модуль', dims: 'Вторая строка', qty: 2, photoId: productPhoto },
    { name: 'Модуль', dims: 'Первая строка', qty: 1, photoId: uploaded }];
  assert.deepEqual(await page.evaluate(() => window.attempts), [expected, expected]);

  await page.evaluate(() => window.mount(window.attempts.at(-1)));
  assert.deepEqual(await page.getByRole('textbox', { name: 'Габариты' }).evaluateAll((inputs) => inputs.map((el) => el.value)), ['Вторая строка', 'Первая строка']);
  await page.getByRole('textbox', { name: 'Габариты' }).first().fill('Отменённая правка');
  assert.equal(await page.evaluate(() => window.editor.dirty()), true);
  await page.evaluate(() => window.mount(window.attempts.at(-1)));
  assert.equal(await page.getByRole('textbox', { name: 'Габариты' }).first().inputValue(), 'Вторая строка');
  assert.deepEqual(await page.evaluate(() => window.attempts), [expected, expected]);

  uploadId = '88'.repeat(12);
  uploadGate = new Promise((ok) => { releaseUpload = ok; });
  await page.locator('input[type=file]').last().setInputFiles(drawing);
  await page.waitForFunction(() => window.editor.busy());
  async function remove(which) {
    await page.getByRole('button', { name: 'Убрать', exact: true })[which]().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Убрать', exact: true }).click();
  }
  await remove('last');
  releaseUpload();
  await page.waitForFunction(() => !window.editor.busy());
  assert.deepEqual(await page.locator('select').evaluateAll((selects) => selects.map((el) => el.value)), [productPhoto]);
  await remove('first');
  assert.equal(await page.getByRole('textbox', { name: 'Габариты' }).count(), 0);
  await save.click();
  await page.waitForFunction(() => window.done === 2);
  assert.deepEqual(await page.evaluate(() => window.attempts), [expected, expected, []]);
  assert.deepEqual(attached, [productPhoto, uploaded].map(photoId => ({ photoId, purpose: 'passport', kind: 'module' })));
  assert.deepEqual(errors, []);
});
