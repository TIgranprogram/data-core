import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Деталь — масса, размеры, сведения PDM и устойчивое положение вкладок', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://parts.test') return route.abort();
    if (url.pathname.endsWith('/where-used')) return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 20 } });
    if (url.pathname === '/app/') {
      const index = await readFile(new URL('index.html', root), 'utf8');
      return route.fulfill({ contentType: 'text/html', body: index.match(/<link rel="stylesheet"[^>]+>/g).join('') + '<body></body>' });
    }
    const contentType = url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css';
    try { return await route.fulfill({ contentType, body: await readFile(new URL(url.pathname.replace(/^\/app\//, '/').slice(1), root)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('https://parts.test/app/');
  const masses = await page.evaluate(async () => {
    localStorage.setItem('dca_user', JSON.stringify({ id: 'test', role: 'manager', sections: ['modules', 'parts'] }));
    localStorage.setItem('dca_access', 'synthetic');
    const { parts } = await import('/sections/parts.js');
    const { registryView } = await import('/ui/kit/registry.js');
    const row = { id: 'a', article: 'A', weightKg: 450, dimensions: [{ type: 'diameter', value: 32 }],
      pdm: { path: 'folder/part.ipt', version: 3 }, description: 'Проверка '.repeat(900) };
    document.body.innerHTML = '<table class="list" style="width:100%"><tbody><tr data-i="0"><td>A</td></tr></tbody></table>';
    registryView({ ...parts, get: async () => row }, () => {}).paint(document.querySelector('tbody'), [row], 1);
    const mass = parts.list.columns.find(c => c.key === 'mass').render;
    return [mass(row), mass({ weightKg: 0.45, weightUnit: 'kg' }), mass({})];
  });
  assert.deepEqual(masses, ['0,45', '0,45', '—']);
  await page.locator('.registry-toggle').click();
  const panel = page.locator('.registry-body');
  assert.match(await panel.innerText(), /Диаметр\s+32 мм/);
  assert.deepEqual(await panel.locator('.part-dimensions dt').allTextContents(), ['Диаметр']);
  assert.deepEqual(await panel.locator('.part-dimensions dd').allTextContents(), ['32 мм']);
  assert.ok(await panel.evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto'));
  const tabs = page.locator('.registry-tabs');
  const top = (await tabs.boundingBox()).y;
  for (const [label, expected] of [['Где используется', /вхождений нет/], ['Документы', /part\.ipt/], ['Работы', /Работы пока не указаны/], ['Основное', /Диаметр\s+32 мм/]]) {
    await tabs.getByText(label, { exact: true }).click();
    if (label === 'Где используется') await panel.getByText(expected).waitFor({ timeout: 3000 });
    assert.equal(await panel.locator('details, summary').count(), 0);
    assert.equal(await tabs.locator('[aria-pressed=true]').evaluate(el => getComputedStyle(el).boxShadow), 'none');
    assert.match(await panel.innerText(), expected);
    if (label === 'Документы') assert.doesNotMatch(await panel.innerText(), /folder/);
    assert.equal((await tabs.boundingBox()).y, top);
  }
});
