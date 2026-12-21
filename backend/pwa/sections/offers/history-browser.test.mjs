import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

test('История КП доступна с правом на деньги, состав создаётся только для раскрытой версии', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'http://offers.test') return route.abort();
    if (pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="ru"><meta charset="utf-8">' +
      ['tokens','base','form','panels','kit/kit'].map(file => '<link rel="stylesheet" href="ui/' + file + '.css">').join('') + '<main></main>' });
    if (!/^\/app\/[a-zA-Z0-9_./-]+\.(js|css)$/.test(pathname)) return route.abort();
    return route.fulfill({ contentType: pathname.endsWith('.js') ? 'application/javascript' : 'text/css', body: await readFile(new URL('../../' + pathname.slice(5), import.meta.url)) });
  });
  await page.goto('http://offers.test/app/');
  assert.equal(await page.evaluate(async () => {
    const { session } = await import('./core/api.js');
    const { offerHistory } = await import('./sections/offer-source.js');
    const record = { versions: Array.from({ length: 25 }, (_, i) => ({ by: 'Автор ' + i, at: '2026-01-02T12:00:00Z',
      snapshot: { total: 246, items: [{ productName: 'Урна ' + i, quantity: 2, unitPrice: 123 }] },
    })) };
    session.user = { role: 'manager', canMoney: false };
    const hidden = offerHistory(record) === null;
    session.user = { role: 'manager', canMoney: true };
    document.querySelector('main').append(offerHistory(record));
    return hidden && record.versions[0].by === 'Автор 0';
  }), true);
  const versions = page.locator('details details > summary');
  assert.equal(await versions.count(), 25);
  assert.match(await versions.first().innerText(), /Автор 24/);
  assert.doesNotMatch(await page.locator('main').textContent(), /Урна/);
  await versions.last().click();
  await page.getByText('Урна 0', { exact: false }).first().waitFor();
  assert.match(await page.locator('main').innerText(), /123/);
  assert.doesNotMatch(await page.locator('main').textContent(), /Урна 1|Сопоставить с изделием/);
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await versions.nth(24).scrollIntoViewIfNeeded();
    assert.equal(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  }
  await versions.nth(24).click();
  await page.getByText('Урна 0', { exact: false }).first().waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});
