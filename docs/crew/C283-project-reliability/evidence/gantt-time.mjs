import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

const require = createRequire(new URL('../../../../backend/package.json', import.meta.url));
const { ObjectId } = require('mongoose').mongo;
const range = { from: '2026-11-02', to: '2026-11-30' };
const day = new Date('2026-11-10T12:00:00Z');

await withTestApp(async (origin, db, credentials) => {
  const workType = new ObjectId();
  await db.collection('worktypes').insertOne({ _id: workType, name: 'Учебная сборка', deletedAt: null });
  const lines = Array.from({ length: 100 }, (_, i) => ({ _id: new ObjectId(), title: 'Учебная позиция ' + i, qty: 1, deletedAt: null }));
  const plans = lines.map(line => ({ _id: new ObjectId(), incomeId: line._id, rev: 1, deletedAt: null,
    parts: [], steps: [0, 1].map(() => ({ _id: new ObjectId(), workTypeId: workType, hours: 2, plan: { start: day, end: day } })) }));
  await db.collection('incomes').insertMany(lines);
  await db.collection('orderlineplans').insertMany(plans);

  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: credentials.TEST_ADMIN_USERNAME, password: credentials.TEST_ADMIN_PASSWORD }) });
  assert.ok(login.ok, 'Вход учебного администратора');
  const { access } = await login.json();
  const apiMs = [];
  const expectedPlans = new Set(plans.map(plan => String(plan._id)));
  let bars;
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    const response = await fetch(origin + '/api/work-schedule?' + new URLSearchParams(range), { headers: { Authorization: 'Bearer ' + access } });
    assert.equal(response.status, 200);
    const data = await response.json();
    apiMs.push(Math.round((performance.now() - start) * 10) / 10);
    assert.deepEqual(new Set(data.bars.map(bar => bar.planId)), expectedPlans);
    assert.equal(data.bars.length, 200);
    bars = data.bars;
  }

  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(origin + '/app/');
    await page.evaluate(() => document.fonts.ready);
    const measurements = await page.evaluate(async ({ bars, range }) => {
      const { planner } = await import('/app/ui/kit/planner.js');
      const rows = [...new Map(bars.map(b => [b.planId, { id: b.planId, label: b.title }])).values()];
      const input = bars.map(b => ({ id: b.stepId, rowId: b.planId, title: b.title, start: b.start, end: b.end }));
      const uiMs = [];
      const host = document.createElement('main');
      document.body.replaceChildren(host);
      for (let i = 0; i < 5; i++) {
        host.replaceChildren();
        const start = performance.now();
        const { el } = planner({ ...range, rows, bars: input, autoScroll: false });
        host.append(el);
        const height = el.getBoundingClientRect().height;
        uiMs.push(Math.round((performance.now() - start) * 10) / 10);
        const nodes = host.querySelectorAll('[data-bar]');
        if (!height || new Set([...nodes].map(n => n.dataset.bar)).size !== 200) throw Error('Ожидались 200 отрисованных полос');
      }
      return uiMs;
    }, { bars, range });
    console.log(JSON.stringify({ browser: browser.version(), plans: expectedPlans.size, bars: bars.length, apiMs, uiMs: measurements }));
    assert.ok([...apiMs, ...measurements].every(ms => ms < 300), 'Сверьте замеры с порогом <300 мс');
  } finally { await browser.close(); }
});
