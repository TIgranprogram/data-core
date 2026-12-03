import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findBrowser } from '../browser-path.mjs';

const app = new URL('../../backend/pwa/', import.meta.url);
const origin = 'https://passport-print.test';
const fileCard = { id: 'file', status: 'issued', passportNumber: '602', printSource: 'file', printFile: { name: 'Стойка.pdf', hasFile: true } };

test('Выбор паспортов заказа и печать готового PDF из краткой строки', async () => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(origin + '/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/app/') {
        const index = await readFile(new URL('index.html', app), 'utf8');
        return route.fulfill({ contentType: 'text/html', body: index.split('<body>')[0] + '<body></body></html>' });
      }
      if (pathname === '/api/passports/file') return route.fulfill({ json: fileCard });
      if (pathname.endsWith('/pdf')) return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' });
      if (pathname.startsWith('/app/')) return route.fulfill({ path: fileURLToPath(new URL(pathname.slice(5), app)) });
      return route.fulfill({ status: 404 });
    });
    await page.goto(origin + '/app/');
    const openOrder = () => page.evaluate(async () => {
      const { printOrderDialog } = await import('/app/sections/order-passport-plan.js');
      void printOrderDialog({ orderId: 'order', orderNo: '36-26', firm: { hasSeal: true, hasSignature: true }, lines: [
        { state: 'issued', lineNo: 1, incomeId: 'a', passport: { id: 'site', number: '601' }, printName: 'Скамья' },
        { state: 'issued', lineNo: 2, incomeId: 'b', passport: { id: 'file', number: '602' }, printFileName: 'Стойка.pdf' },
        { state: 'issued', lineNo: 3, incomeId: 'c', passport: { id: 'other', number: '603' }, printName: 'Ворота' },
        { state: 'attached', lineNo: 4, incomeId: 'd', source: 'attachment', printFileName: 'Вложение.pdf' },
      ] }, { only: new Set(['a', 'b']) });
    });
    await openOrder();
    const dialog = page.getByRole('dialog');
    await dialog.getByText(/Готовые PDF войдут в общий файл/).waitFor();
    assert.equal(await dialog.getByRole('checkbox', { name: /Скамья/ }).isChecked(), true);
    assert.equal(await dialog.getByRole('checkbox', { name: /Стойка.pdf/ }).isChecked(), true);
    assert.equal(await dialog.getByRole('checkbox', { name: /Ворота/ }).isChecked(), false);
    assert.equal(await dialog.getByText(/Вложение.pdf/).count(), 0);
    if (process.env.C141_EVIDENCE) await dialog.screenshot({ path: join(process.env.C141_EVIDENCE, 'order-print-mixed.png') });
    for (const [seal, sign] of [[false, false], [true, false], [false, true], [true, true]]) {
      if (seal || sign) await openOrder();
      await dialog.getByRole('checkbox', { name: 'Печать', exact: true }).setChecked(seal);
      await dialog.getByRole('checkbox', { name: 'Подпись', exact: true }).setChecked(sign);
      const [bulk] = await Promise.all([page.waitForRequest('**/order/order/pdf?**'), dialog.getByRole('button', { name: 'Скачать PDF' }).click()]);
      const query = new URL(bulk.url()).searchParams;
      assert.equal(query.get('ids'), 'site,file');
      assert.equal(query.get('readOnly'), '1');
      assert.equal(query.get('stamp'), seal || sign ? '1' : null);
      assert.equal(query.get('seal'), seal ? '1' : '0');
      assert.equal(query.get('sign'), sign ? '1' : '0');
      await dialog.waitFor({ state: 'hidden' });
    }

    const [detail] = await Promise.all([page.waitForRequest('**/passports/file?**'), page.evaluate(async () => {
      const { printDialog } = await import('/app/sections/passports/dialogs.js');
      document.documentElement.dataset.theme = 'dark';
      void printDialog({ id: 'file', status: 'issued', passportNumber: '602' });
    })]);
    assert.equal(new URL(detail.url()).searchParams.get('readOnly'), '1');
    await dialog.getByText(/прикреплённый файл «Стойка.pdf»/).waitFor();
    assert.equal(await dialog.getByRole('checkbox').count(), 0);
    assert.equal(await dialog.getByRole('radiogroup').count(), 0);
    if (process.env.C141_EVIDENCE) await dialog.screenshot({ path: join(process.env.C141_EVIDENCE, 'order-print-single.png') });
    const [single] = await Promise.all([page.waitForRequest('**/passports/file/pdf**'), dialog.getByRole('button', { name: 'Скачать', exact: true }).click()]);
    assert.deepEqual([...new URL(single.url()).searchParams.keys()], ['readOnly']);
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
