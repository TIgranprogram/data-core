import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Фото и характеристики видны в строке КП, сохраняют связь с позицией после правки и отбора', async t => {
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
  const specs = 'Материал: металл RAL 8017, дерево\nРазмер: 7100×3650×3250 мм';
  lines[0].description = specs;
  lines[1].description = 'Покрытие <цинк>';
  lines[2].description = '  ';
  lines[3].description = 'RAL'.repeat(60);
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
    if (p === '/api/offers/projects') return r.fulfill({ json: { items: [false, true].map((isIssued, i) => ({
      id: i ? id : 'c'.repeat(24), title: i ? project.title : 'Черновой вариант', isIssued, projectKey: 'ТЗ-' + i,
      revision: 1, lineCount: lines.length, createdAt: '2026-12-18T12:00:00Z',
    })) } });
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
  const summary = rows.first().locator('td').nth(2);
  assert.ok((await summary.innerText()).includes(specs));
  assert.equal(await rows.nth(1).getByText('Покрытие <цинк>', { exact: true }).count(), 1);
  assert.equal(await rows.nth(2).locator('.u-pre').count(), 0);
  assert.ok(await summary.evaluate(cell => {
    const table = cell.closest('table');
    return table.scrollWidth <= table.parentElement.clientWidth + 1;
  }));
  await summary.getByText('Материал:', { exact: false }).click();
  await panel.locator('.k-pos-more').waitFor();
  assert.equal(await panel.locator('.k-pos-more img').count(), 0);
  const title = panel.locator('.k-pos-more input[name=name]');
  await title.fill('Позиция после правки');
  const description = panel.locator('.k-pos-more textarea[name=description]');
  assert.equal(await description.inputValue(), specs);
  await description.fill('');
  assert.ok(!(await summary.innerText()).includes('Материал'));
  const changed = 'Сосна\nРазмер: 200×300 мм';
  await description.fill(changed);
  assert.ok((await summary.innerText()).includes(changed));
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
  assert.equal(await description.inputValue(), changed);
  await panel.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await panel.getByRole('button', { name: 'Изменить черновик', exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].version, 1);
  assert.equal(writes[0].lines.length, 42);
  assert.equal(writes[0].lines[0].name, 'Позиция после правки');
  assert.equal(writes[0].lines[0].basePrice, 1200);
  assert.equal(writes[0].lines[0].description, changed);
  assert.ok((await summary.innerText()).includes(changed));
  assert.equal(writes[0].lines[1].sourceKey, 'key-1');
  assert.equal(writes[0].lines[1].name, 'Позиция 1');
  // В выпущенном КП описание остаётся в основной строке, без копии в подробностях.
  project.issued = { items: [] };
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.evaluate(id => localStorage.setItem('dc-ui-' + id, JSON.stringify({ detailW: 420 })), user.id);
  await page.reload();
  await summary.waitFor();
  assert.ok(await summary.evaluate(cell => {
    const table = cell.closest('table');
    return table.parentElement.clientWidth <= 420 && table.scrollWidth <= table.parentElement.clientWidth + 1;
  }));
  await summary.getByText('Сосна', { exact: false }).click();
  const details = panel.locator('.k-pos-more');
  await details.waitFor();
  assert.ok((await summary.innerText()).includes(changed));
  assert.doesNotMatch(await details.innerText(), /Сосна|Характеристики/);
  assert.equal(await details.locator('textarea').count(), 0);
  assert.equal(writes.length, 1);
  await panel.getByText('Все КП из ТЗ', { exact: true }).click();
  await panel.getByRole('button', { name: 'Создать черновик' }).waitFor();
  await panel.getByText('Черновик', { exact: true }).waitFor();
  await panel.getByText('КП с номерами', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Открыть', exact: true }).count(), 2);
  assert.deepEqual(errors, []);
});
