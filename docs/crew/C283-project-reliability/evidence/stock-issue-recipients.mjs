import assert from 'node:assert/strict';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from './isolated-app.mjs';

await withTestApp(async (origin, db, credentials) => {
  const insert = async (collection, doc) => (await db.collection(collection).insertOne({ ...doc, deletedAt: null })).insertedId;
  const warehouseId = await insert('warehouses', { name: 'Склад C283', type: 'main', isActive: true, isDefault: true });
  const categoryId = await insert('categories', { type: 'material', name: 'Метизы C283' });
  const items = [];
  for (const [i, name] of ['Гайка М6', 'Гайка М8'].entries()) {
    const id = await insert('materials', { name, article: 'C283-R' + i, unit: 'шт', materialKind: 'purchased', categoryId });
    await insert('storageitems', { materialId: id, warehouseId, quantity: 10, reservedQty: 0 });
    items.push({ id, name, qty: i + 1 });
  }
  const assembly = await insert('worktypes', { name: 'Сборка' });
  const packing = await insert('worktypes', { name: 'Упаковка' });
  const addPerson = (lastName, firstName, workTypeId) => insert('persons', { firstName, lastName, workTypeId, status: 'active' });
  const moves = db.collection('stockmovements');
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const journal = await context.newPage();
    journal.setDefaultTimeout(12000);
    await journal.goto(origin + '/app/');
    await journal.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await journal.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await journal.getByRole('button', { name: 'Войти', exact: true }).click();
    await journal.locator('.login-card').waitFor({ state: 'hidden' });

    async function form(mode) {
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const sent = [];
      const isBatch = req => req.method() === 'POST' && req.url().endsWith('/stock/batch');
      page.on('request', req => { if (isBatch(req)) sent.push(req.postDataJSON()); });
      await page.goto(origin + '/app/#stock');
      await page.getByRole('button', { name: 'Выдать материалы' }).click();
      const drawer = page.locator('.drawer');
      const staffReply = mode === 'Сотруднику'
        ? page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/dicts/persons'))
        : null;
      await drawer.getByText(mode, { exact: true }).click();
      const staff = staffReply ? (await (await staffReply).json()).items : [];
      await drawer.getByPlaceholder('Название или размер').fill('Гайка');
      for (const item of items) await drawer.getByLabel('Сколько: ' + item.name, { exact: true }).fill(String(item.qty));
      const issue = drawer.getByRole('button', { name: 'Выдать всё', exact: true });
      return { page, drawer, sent, staff, issue, response: () => page.waitForResponse(r => isBatch(r.request())) };
    }

    async function blocked(f) {
      const count = await moves.countDocuments({ type: 'out' });
      await f.issue.click();
      await f.page.locator('.toasts').getByText(/Выберите сотрудника|Выберите, кому выдаём/).first().waitFor();
      assert.equal(f.sent.length, 0);
      assert.equal(await moves.countDocuments({ type: 'out' }), count);
    }

    let batches = 0;
    async function issueAndRead(f, label, personId) {
      const response = f.response();
      await f.issue.click();
      assert.equal((await response).status(), 201);
      assert.equal(f.sent.length, 1);
      assert.equal(f.sent[0].personId, personId ? String(personId) : undefined);
      assert.equal(f.sent[0].issuedTo, personId ? undefined : label);
      assert.equal(f.sent[0].salesOrderId, undefined);
      assert.equal(f.sent[0].salesOrderLineId, undefined);
      const saved = await moves.find({ type: 'out', ...(personId ? { issuedToPersonId: personId } : { issuedTo: label }) }).toArray();
      assert.equal(saved.length, 2);
      assert.ok(saved[0].batchId);
      assert.equal(String(saved[0].batchId), String(saved[1].batchId));
      batches++;
      for (const item of items) {
        const movement = saved.find(row => String(row.materialId) === String(item.id));
        assert.equal(movement.qty, item.qty);
        assert.equal(movement.salesOrderId ?? null, null);
        assert.equal(movement.salesOrderLineId ?? null, null);
        assert.equal((await db.collection('storageitems').findOne({ materialId: item.id, warehouseId })).quantity, 10 - batches * item.qty);
        await journal.goto(origin + '/app/#movements');
        await journal.reload();
        await journal.getByRole('row').filter({ hasText: item.name }).filter({ hasText: label }).click();
        await journal.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('open') === String(movement._id));
        await journal.reload();
        const card = journal.locator('.drawer');
        await card.getByText(label, { exact: true }).waitFor();
        assert.equal(await card.getByRole('link', { name: item.name + ' →' }).getAttribute('href'), '#stock?open=' + item.id);
      }
      await f.page.close();
    }

    const zero = await form('Сотруднику');
    assert.equal(zero.staff.length, 0);
    await blocked(zero);
    await zero.page.close();
    const first = await addPerson('Учебный', 'Антон', assembly);
    const single = await form('Сотруднику');
    assert.deepEqual(single.staff.map(p => p.id), [String(first)]);
    await single.drawer.getByRole('button', { name: 'Учебный Антон', exact: true }).waitFor();
    await blocked(single);
    await single.drawer.getByRole('button', { name: 'Учебный Антон', exact: true }).click();
    await issueAndRead(single, 'Учебный Антон', first);

    await addPerson('Второй', 'Леонид', assembly);
    const third = await addPerson('Третий', 'Иван', packing);
    const several = await form('Сотруднику');
    assert.equal(several.staff.length, 3);
    await several.drawer.getByRole('tab', { name: /Сборка/ }).click();
    await several.drawer.getByRole('tab', { name: 'Второй Леонид', exact: true }).click();
    await several.drawer.getByTitle('Изменить: Вид работ', { exact: true }).click();
    await several.drawer.getByRole('tab', { name: /Упаковка/ }).click();
    await blocked(several);
    await several.drawer.getByRole('button', { name: 'Третий Иван', exact: true }).click();
    await issueAndRead(several, 'Третий Иван', third);

    const free = await form('Без заказа');
    await blocked(free);
    const customer = 'Учебный заказчик без договора';
    await free.drawer.getByLabel('Куда / кому выдано', { exact: true }).fill(customer);
    await issueAndRead(free, customer);
    assert.equal(await moves.countDocuments({ type: 'out' }), 6);
    console.log('ВЫД.1 PASS · 0/1/3 сотрудника, явный выбор после смены группы, заказчик без договора, 3 выдачи и 6 повторно открытых карточек.');
  } finally {
    await browser.close();
  }
});
