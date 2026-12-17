import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Фото в строке КП связано с исходной позицией после отбора и не повторяется в подробностях', async t => {
  const app = new URL('../', import.meta.url), id = 'a'.repeat(24), endpoint = '/api/offers/projects/' + id;
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const user = { id: 'b'.repeat(24), username: 'Проверка', role: 'manager', sections: ['offers'], canMoney: true };
  const writes = [], photos = [], errors = [], lines = Array.from({ length: 42 }, (_, i) => ({
    sourceNo: i < 2 ? '9' : String(10 + i), sourceKey: 'key-' + i, name: 'Позиция ' + i,
    unit: 'шт', quantity: 1, image: i !== 2, issues: i === 1 ? ['Нет кода'] : [],
  }));
  const project = { id, title: 'Проверка фото', revision: 1, version: 1, documents: [], companies: [], lines, issues: [] };
  await page.addInitScript(u => {
    sessionStorage.setItem('dca_user', JSON.stringify(u));
    sessionStorage.setItem('dca_access', 'local-fixture');
    sessionStorage.setItem('dca_refresh', 'local-fixture');
  }, user);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async r => {
    const { origin, pathname: p } = new URL(r.request().url());
    if (origin === 'https://test.invalid' && p === endpoint && r.request().method() === 'PATCH') {
      const body = r.request().postDataJSON();
      writes.push(body);
      project.lines = lines.map((l, i) => ({ ...l, ...body.lines[i] }));
      project.version++;
      return r.fulfill({ json: project });
    }
    if (origin !== 'https://test.invalid' || !['GET', 'HEAD'].includes(r.request().method())) {
      errors.push(p);
      return r.abort();
    }
    if (p.startsWith('/app/')) {
      const file = new URL(p.slice(5) || 'index.html', app);
      return file.href.startsWith(app.href) && existsSync(file) ? r.fulfill({ path: fileURLToPath(file) }) : r.abort();
    }
    if (p === '/api/auth/me') return r.fulfill({ json: user });
    if (p === endpoint) return r.fulfill({ json: project });
    if (p.startsWith(endpoint + '/images/')) {
      const index = Number(p.split('/').pop());
      photos.push(index);
      const body = await readFile(new URL(index === 1 ? 'icon-512.png' : 'icon-192.png', app));
      return r.fulfill({ contentType: 'image/png', body });
    }
    return r.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto('https://test.invalid/app/#offers?of=offerproject&open=' + id);
  const panel = page.locator('.drawer'), rows = panel.locator('tbody tr').filter({ hasText: /Позиция / });
  await rows.first().scrollIntoViewIfNeeded();
  await rows.first().locator('img.pic').waitFor();
  assert.equal(await rows.count(), 42);
  assert(!photos.includes(2) && !photos.includes(41));
  await rows.first().getByText('Позиция 0', { exact: true }).click();
  await panel.locator('.k-pos-more').waitFor();
  assert.equal(await panel.locator('.k-pos-more img').count(), 0);
  const title = panel.locator('.k-pos-more input[name=name]');
  await title.fill('Позиция после правки');
  await panel.locator('.k-pos-more input[name=basePrice]').fill('1200');
  await panel.locator('.k-pos-more input[name=markupPct]').fill('10');
  assert.match(await rows.first().innerText(), /1\s320/);
  assert.equal(writes.length, 0);
  await panel.getByText('Уточнить · 1', { exact: true }).click();
  assert.equal(await rows.count(), 1);
  const pic = rows.first().locator('img.pic');
  await pic.waitFor();
  assert.equal(await pic.evaluate(async el => { await el.decode(); return el.naturalWidth; }), 512);
  const before = await pic.getAttribute('src');
  await pic.click();
  const zoom = page.getByRole('dialog', { name: 'Фото', exact: true });
  await zoom.waitFor();
  assert.equal(await zoom.locator('img').evaluate(async el => { await el.decode(); return el.src; }), before);
  await page.keyboard.press('Escape');
  await zoom.waitFor({ state: 'hidden' });
  assert.equal(await rows.count(), 1);
  await panel.getByText('Все · 42', { exact: true }).click();
  await rows.first().scrollIntoViewIfNeeded();
  assert.equal(await rows.first().locator('img.pic').evaluate(async el => { await el.decode(); return el.naturalWidth; }), 192);
  assert.equal(await rows.nth(1).locator('img.pic').getAttribute('src'), before);
  assert.equal(photos.filter(i => i === 1).length, 1);
  assert.equal(await panel.locator('.k-pos-more').count(), 0);
  await rows.first().getByText('Позиция после правки', { exact: true }).click();
  assert.equal(await title.inputValue(), 'Позиция после правки');
  await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await panel.getByRole('button', { name: 'Изменить проект', exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].version, 1);
  assert.equal(writes[0].lines.length, 42);
  assert.equal(writes[0].lines[0].name, 'Позиция после правки');
  assert.equal(writes[0].lines[0].basePrice, 1200);
  assert.equal(writes[0].lines[1].sourceKey, 'key-1');
  assert.equal(writes[0].lines[1].name, 'Позиция 1');
  assert.deepEqual(errors, []);
});
