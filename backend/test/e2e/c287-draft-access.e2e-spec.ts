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

describe('C287 — доступ к повтору сохранения черновика', () => {
  let ctx: TestContext;
  const http = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  let admin: ReturnType<typeof authHeader>;
  let first: Actor, observer: Actor;
  let supplierId: string, materialId: string, siblingMaterialId: string;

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
    observer = await account('c287-ordered-observer', await makeRole('Чтение заказанной корзины C287', 'user', false));
    supplierId = String((await db().collection('organizations').insertOne({
      name: 'Учебный поставщик C287', inn: '9900028791', type: ['supplier'], deletedAt: null,
    })).insertedId);
    materialId = (await http().post('/api/stock/items').set(admin).send({
      name: 'Эталонный крепёж М8 C287', unit: 'шт', categoryName: 'Крепёж C287', article: '00800',
    }).expect(201)).body.id;
    siblingMaterialId = (await http().post('/api/stock/items').set(admin).send({
      name: 'Эталонный сосед C287', unit: 'шт', categoryName: 'Крепёж C287', article: '00801',
    }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx?.cleanup(); });

  async function orderedBasket(suffix: string) {
    const newRequest = async (standard: string, article: string, lineMaterialId: string) => (await http().post(requests).set(admin).send({
      title: 'Гайка М8 ' + standard + ' · ' + suffix, article, materialId: lineMaterialId, supplierId, unit: 'шт', qty: 1000, priceHint: 1250,
    }).expect(201)).body;
    const target = await newRequest('DIN 6334', '001156', materialId);
    const sibling = await newRequest('DIN 934', '001159', siblingMaterialId);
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
      readInvoice: async (actor: Actor) => (await http().get(invoicePath).set(actor.auth).expect(200)).body,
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

  async function scopedActor(username: string) {
    const current = await db().collection('materials').findOne({ _id: oid(materialId) });
    expect(current?.categoryId).toBeTruthy();
    const role = (await http().post('/api/roles').set(admin).send({
      label: 'Учебная складская область ' + username, baseRole: 'manager', money: true,
      appSections: ['requests', 'stock'], requestCartCreate: true,
      stockCategoryIds: [String(current!.categoryId)],
    }).expect(201)).body;
    const password = 'c287-synthetic-scope-test';
    await http().post('/api/admin/users').set(admin).send({ username, password, role: role.name }).expect(201);
    const login = (await http().post('/api/auth/login').send({ username, password }).expect(200)).body;
    return { id: login.user.id, auth: authHeader(login.access) };
  }

  async function inForeignCategory(run: () => Promise<void>) {
    const current = (await db().collection('materials').findOne({ _id: oid(materialId) }))!;
    const item = (await http().post('/api/stock/items').set(admin).send({
      name: 'Недоступная учебная позиция ' + randomUUID(), unit: 'шт', categoryName: 'Чужая учебная категория C287',
    }).expect(201)).body;
    const foreign = (await db().collection('materials').findOne({ _id: oid(item.id) }))!;
    const route = '/api/stock/items/' + materialId;
    expect(String(foreign.categoryId)).not.toBe(String(current.categoryId));
    await http().patch(route).set(admin).send({ categoryId: String(foreign.categoryId) }).expect(200);
    try { await run(); }
    finally { await http().patch(route).set(admin).send({ categoryId: String(current.categoryId) }).expect(200); }
  }

  it('сохраняет обычный повтор один раз и запрещает чужую роль и другой запрос с тем же ключом', async () => {
    const f = await orderedBasket('один повтор');
    const actor = await scopedActor('c287-draft-normal');
    const key = randomUUID();
    const before = await f.readInvoice(actor);
    const command = f.command(before.version, [{ requestId: f.target.id, expectedQty: 1000, qty: 1001 }]);
    // Имитация потерянного ответа: клиент повторяет исходную команду и ключ без новой версии.
    const committed = await f.patch(actor, command).set('Idempotency-Key', key).expect(200);
    expect(committed.body.version).toBeGreaterThan(before.version);
    expect(committed.body.requests.find((row: { id: string }) => row.id === f.sibling.id).qty).toBe(1000);
    const committedState = await f.snapshot();
    const replay = await f.patch(actor, command).set('Idempotency-Key', key).expect(200);
    expect(replay.body).toEqual(committed.body);
    const mismatch = await f.patch(actor, { ...command, operationId: randomUUID() }).set('Idempotency-Key', key).expect(409);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const outsider = await f.patch(observer, command).set('Idempotency-Key', key).expect(403);
    expect(outsider.body.requests).toBeUndefined();
    expect(await f.snapshot()).toEqual(committedState);
  });

  it.each([false, true])('закрывает кеш при смене склада строки, снята со счёта: %s', async detached => {
    const f = await orderedBasket(String(detached));
    const actor = await scopedActor('c287-draft-scope-' + Number(detached));
    const key = randomUUID();
    const before = await f.readInvoice(actor);
    const command = f.command(before.version, [{ requestId: f.target.id, expectedQty: 1000, qty: 1001 }]);
    const accepted = await f.patch(actor, command).set('Idempotency-Key', key).expect(200);
    expect(accepted.body.requests.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([f.target.id, f.sibling.id]));
    if (detached) {
      await f.patch(first, { ...f.command(accepted.body.version, []), removeIds: [f.target.id] }).expect(200);
    }

    await inForeignCategory(async () => {
      const current = await f.readInvoice(actor);
      expect(current.partial).toBe(!detached);
      expect(current.requests.map((row: { id: string }) => row.id)).toEqual([f.sibling.id]);
      expect(current.requests[0].qty).toBe(1000);
      const state = await f.snapshot();
      if (!detached) {
        const fresh = await f.patch(actor, command).set('Idempotency-Key', randomUUID()).expect(403);
        expect(fresh.body.requests).toBeUndefined();
      }
      const replay = await f.patch(actor, command).set('Idempotency-Key', key);
      expect(await f.snapshot()).toEqual(state);
      expect({ status: replay.status, requests: replay.body.requests?.length, basket: replay.body.basketContext }).toEqual({
        status: 403, requests: undefined, basket: undefined,
      });
    });
  });
});
