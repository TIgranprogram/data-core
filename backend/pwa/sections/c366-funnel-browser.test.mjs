import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

test('Пакет КП · смена заказчика сбрасывает прошлые условия, сохраняет ручную цену и игнорирует запоздалый ответ', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const base = 'http://127.0.0.1:4362';
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== base) return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (pathname.startsWith('/app/') && pathname.endsWith('.js')) {
      const file = new URL('..' + pathname.slice(4), import.meta.url);
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(file) });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(base);
  await page.evaluate(async () => {
    const { customerStep } = await import('/app/sections/offers/funnel/customer-step.js');
    const { itemsStep } = await import('/app/sections/offers/funnel/items-step.js');
    const { packBody } = await import('/app/sections/offers/funnel/api.js');
    const pending = new Map();
    window.fetch = async url => {
      const u = new URL(url, location.href);
      if (u.pathname.endsWith('/offers/last')) {
        const name = u.searchParams.get('customer');
        return new Promise(resolve => pending.set(name, data => resolve(Response.json(data))));
      }
      return Response.json({ items: [] });
    };
    window.pending = pending;
    const state = { customer: '', partyId: '', prices: new Map(), lines: [
      { id: 'a', name: 'Стул', qty: 1, catalogPrice: 75, price: 75 },
      { id: 'b', name: 'Стол', qty: 2, catalogPrice: 0, price: 0, askPrice: true },
    ] };
    const items = itemsStep(state, { onChange() {}, onDone() {} });
    const customer = customerStep(state, { onPrices: items.refreshPrices, onDone() {} });
    document.body.append(customer.el, items.el);
    window.snapshot = () => {
      const body = packBody(state, []);
      return [body.customer, body.objectName || '', ...body.items.map(x => x.unitPrice)];
    };
  });
  const input = page.getByPlaceholder('Кому: название заказчика');
  const snapshot = () => page.evaluate(() => window.snapshot());
  const request = async name => {
    await input.fill(name);
    await page.waitForFunction(n => window.pending.has(n), name);
  };
  const respond = (name, price) => page.evaluate(async ([n, value]) => {
    window.pending.get(n)({ offerId: n, objectName: n, prices: [
      { productId: 'a', unitPrice: value }, { productId: 'b', unitPrice: 999 },
    ] });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, [name, price]);
  await page.getByLabel(/Цена за единицу/).fill('150');
  await request('Первый');
  await respond('Первый', 110);
  assert.deepEqual(await snapshot(), ['Первый', 'Первый', 110, 150]);
  await request('Второй');
  await input.fill('Третий');
  assert.deepEqual(await snapshot(), ['Третий', '', 75, 150]);
  await respond('Второй', 220);
  assert.deepEqual(await snapshot(), ['Третий', '', 75, 150]);
  await page.getByText('Дальше — изделия').click();
  await page.waitForFunction(() => window.pending.has('Третий'));
  await respond('Третий', 330);
  assert.deepEqual(await snapshot(), ['Третий', 'Третий', 330, 150]);
});
