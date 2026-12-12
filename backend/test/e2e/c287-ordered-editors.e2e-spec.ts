import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const baskets = '/api/supply/baskets';
const requests = '/api/supply/requests';
const invoices = '/api/supply/invoices';
const oid = (id: string) => new Types.ObjectId(id);
type Actor = { id: string; auth: ReturnType<typeof authHeader> };
type Edit = { requestId: string; expectedQty: number; qty: number };

describe('C287 P1-04 — два сотрудника редактируют заказанную корзину', () => {
  let ctx: TestContext;
  const http = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  let admin: ReturnType<typeof authHeader>;
  let first: Actor, second: Actor, observer: Actor;
  let supplierId: string, materialId: string;

  beforeAll(async () => {
    const database = process.env.MONGO_DB_TEST ?? 'datacore-test';
    if (!/^datacore-test(?:-[a-z0-9-]+)?$/.test(database)) throw new Error('Требуется отдельная тестовая БД');
    if (process.env.C287_DB_EXACT && process.env.C287_DB_EXACT !== database) throw new Error('Контур C287 не совпал');
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const account = async (username: string, role: string): Promise<Actor> => {
      const password = 'c287-ordered-editors-fixture';
      await http().post('/api/admin/users').set(admin).send({ username, password, role }).expect(201);
      const { body } = await http().post('/api/auth/login').send({ username, password }).expect(200);
      return { id: body.user.id, auth: authHeader(body.access) };
    };
    const makeRole = async (label: string, baseRole: string, money: boolean) => (await http().post('/api/roles').set(admin)
      .send({ label, baseRole, money, appSections: ['requests'], requestCartCreate: baseRole === 'manager' }).expect(201)).body.name;
    const managerRole = await makeRole('Редактор заказанной корзины C287', 'manager', true);
    first = await account('c287-ordered-first', managerRole);
    second = await account('c287-ordered-second', managerRole);
    observer = await account('c287-ordered-observer', await makeRole('Чтение заказанной корзины C287', 'user', false));
    expect(first.id).not.toBe(second.id);
    expect(first.auth).not.toEqual(second.auth);
    supplierId = String((await db().collection('organizations').insertOne({
      name: 'Учебный поставщик C287', inn: '9900028791', type: ['supplier'], deletedAt: null,
    })).insertedId);
    materialId = (await http().post('/api/stock/items').set(admin).send({
      name: 'Эталонный крепёж М8 C287', unit: 'шт', categoryName: 'Крепёж C287', article: '00800',
    }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx?.cleanup(); });

  async function orderedBasket(suffix: string) {
    const newRequest = async (standard: string, article: string) => (await http().post(requests).set(admin).send({
      title: 'Гайка М8 ' + standard + ' · ' + suffix, article, materialId, supplierId, unit: 'шт', qty: 1000, priceHint: 1250,
    }).expect(201)).body;
    const target = await newRequest('DIN 6334', '001156');
    const sibling = await newRequest('DIN 934', '001159');
    const { body: basket } = await http().post(baskets).set(admin).send({ rows: [], name: 'Заказанная C287 · ' + suffix }).expect(201);
    const basketPath = baskets + '/' + basket.id;
    await http().post(baskets + '/request-move').set(admin).send({
      target: { id: basket.id, revision: basket.revision }, requestIds: [target.id, sibling.id],
    }).expect(200);
    const { body: linked } = await http().get(basketPath).set(admin).expect(200);
    const operationId = randomUUID();
    const orderBody = { revision: linked.revision, operationId, selection: 'requests', items: [],
      requestIds: [target.id, sibling.id] };
    const { body: receipt } = await http().post(basketPath + '/order').set(admin).send(orderBody).expect(200);
    expect(receipt.invoiceIds).toHaveLength(1);
    expect(receipt.requestIds.slice().sort()).toEqual([target.id, sibling.id].sort());
    const invoiceId = receipt.invoiceIds[0] as string;
    const invoicePath = invoices + '/' + invoiceId;
    return {
      target, sibling, basketId: basket.id as string, operationId, invoiceId,
      readOrder: async (actor: Actor) => (await http().get(basketPath + '/orders/' + operationId).set(actor.auth).expect(200)).body,
      readInvoice: async (actor: Actor) => (await http().get(invoicePath).set(actor.auth).expect(200)).body,
      readRequests: async (actor: Actor) => Promise.all([target, sibling].map(async row =>
        (await http().get(requests + '/' + row.id).set(actor.auth).expect(200)).body)),
      patch: (actor: Actor, body: object) => http().patch(invoicePath + '/draft-basket').set(actor.auth).send(body),
      command: (version: number, edits: Edit[]) => ({ basketId: basket.id, operationId, version, edits, removeIds: [], items: [] }),
      snapshot: () => Promise.all([
        db().collection('supplyrequests').find().sort({ _id: 1 }).toArray(),
        db().collection('supplyinvoices').find().sort({ _id: 1 }).toArray(),
        db().collection('supplybaskets').findOne({ _id: oid(basket.id) }),
        db().collection('auditlogs').find({
          action: 'supply.invoice.updated', entityType: 'SupplyInvoice', entityId: oid(invoiceId),
        }).sort({ _id: 1 }).toArray(),
      ]),
    };
  }

  it.each([false, true])('отклоняет устаревшие поля после независимых чтений, обратный порядок=%s', async reverse => {
    const [writer, staleWriter] = reverse ? [second, first] : [first, second];
    const f = await orderedBasket(reverse ? 'обратный порядок' : 'прямой порядок');
    const initial = await Promise.all([writer, staleWriter].map(actor => Promise.all([f.readInvoice(actor), f.readOrder(actor)])));
    const [[originalInvoice, originalOrder], [staleInvoice, staleOrder]] = initial;
    expect(originalInvoice).toEqual(staleInvoice);
    expect(originalOrder).toEqual(staleOrder);
    expect(originalInvoice.basketContext).toEqual({ kind: 'order', basketId: f.basketId, operationId: f.operationId });
    const marker = (id: string, article: string, qty: number) => ({ id, materialId, article, qty, status: 'ordered' });
    const target = (qty: number) => marker(f.target.id, '001156', qty);
    const sibling = marker(f.sibling.id, '001159', 1000);
    const assertRows = (rows: object[], qty: number, showsInvoice = true) => {
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining([expect.objectContaining(target(qty)), expect.objectContaining(sibling)]));
      if (showsInvoice) for (const row of rows) expect(row).toMatchObject({ invoiceId: f.invoiceId });
    };
    assertRows(originalInvoice.requests, 1000);
    assertRows(originalOrder.requests, 1000, false);
    const edit = (qty: number, expectedQty: number) => ({ requestId: f.target.id, qty, expectedQty });
    const exactInitial = await f.snapshot();
    const observerBefore = await f.readInvoice(observer);
    expect(observerBefore.version).toBe(originalInvoice.version);
    await f.patch(observer, f.command(originalInvoice.version, [edit(1003, 1000)])).expect(403);
    expect(await f.snapshot()).toEqual(exactInitial);

    const saved = (await f.patch(writer, f.command(originalInvoice.version, [edit(1001, 1000)])).expect(200)).body;
    expect(saved.version).toBeGreaterThan(originalInvoice.version);
    assertRows(saved.requests, 1001);
    const afterSave = await f.snapshot();
    const stale = await f.patch(staleWriter, f.command(staleInvoice.version, [edit(1002, 1000)])).expect(409);
    expect(stale.body.message).toMatch(/Счёт изменился/);
    expect(await f.snapshot()).toEqual(afterSave);

    const badQuantity = await f.patch(staleWriter, f.command(saved.version, [
      { requestId: f.sibling.id, expectedQty: 1000, qty: 1004 }, edit(1002, 1000),
    ])).expect(409);
    expect(badQuantity.body.message).toMatch(/Количество изменилось/);
    expect(await f.snapshot()).toEqual(afterSave);
    for (const actor of [writer, staleWriter]) {
      expect(await f.readInvoice(actor)).toEqual(saved);
      assertRows((await f.readOrder(actor)).requests, 1001, false);
      assertRows(await f.readRequests(actor), 1001);
    }

    const refreshed = await f.readInvoice(staleWriter);
    const newQty = refreshed.requests.find((row: { id: string }) => row.id === f.target.id).qty;
    const returned = (await f.patch(staleWriter, f.command(refreshed.version, [edit(1002, newQty)])).expect(200)).body;
    expect(returned.version).toBeGreaterThan(saved.version);
    for (const actor of [writer, staleWriter]) {
      expect(await f.readInvoice(actor)).toEqual(returned);
      assertRows((await f.readOrder(actor)).requests, 1002, false);
      assertRows(await f.readRequests(actor), 1002);
    }
    const final = await f.snapshot();
    expect(final[0]).toHaveLength(exactInitial[0].length);
    expect(final[1]).toHaveLength(exactInitial[1].length);
    for (const actual of [afterSave[0], final[0]]) {
      expect(actual.find(row => String(row._id) === f.sibling.id))
        .toEqual(exactInitial[0].find(row => String(row._id) === f.sibling.id));
    }
    expect(final[3].map(row => String(row.userId))).toEqual([writer.id, staleWriter.id]);
  });
});
