import { Types } from 'mongoose';
import { SUPPLY_REQUEST_API_FLAG } from '../../src/modules/supply/supply-request-flag';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const requests = '/api/supply/requests';
const oid = (id: string) => new Types.ObjectId(id);

describe('C336 · общая отметка в «Заказать»', () => {
  let ctx: TestContext;
  let admin: ReturnType<typeof authHeader>;
  let scoped: ReturnType<typeof authHeader>;
  let reader: ReturnType<typeof authHeader>;
  let categoryId: Types.ObjectId;
  let otherCategoryId: Types.ObjectId;
  const api = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const rows = () => db().collection('supplyrequests');
  const invoices = () => db().collection('supplyinvoices');
  const patch = (body: object, auth = admin) => api().patch(requests + '/order-in-work').set(auth).send(body);
  const list = (auth = admin) => api().get(requests).set(auth).query({ status: 'ordered', search: 'Учебная' }).expect(200);
  const byId = (body: { items: Array<{ id: string }> }, id: string) => body.items.find(row => row.id === id);

  async function createUser(username: string, role: string) {
    const password = 'c336-test-user-only';
    await api().post('/api/admin/users').set(admin).send({ username, role, password }).expect(201);
    return authHeader((await api().post('/api/auth/login').send({ username, password }).expect(200)).body.access);
  }

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const insertCategory = async (name: string, slug: string, skuPrefix: string) =>
      (await db().collection('categories').insertOne({ name, slug, skuPrefix, type: 'material', deletedAt: null })).insertedId;
    categoryId = await insertCategory('Учебная категория C336', 'c336-own', 'C336OWN');
    otherCategoryId = await insertCategory('Другая категория C336', 'c336-other', 'C336OTH');
    const role = (await api().post('/api/roles').set(admin).send({ label: 'Учебная роль C336', baseRole: 'manager', appSections: ['requests'], stockCategoryIds: [String(categoryId)] }).expect(201)).body;
    scoped = await createUser('scoped-c336', role.name);
    const viewRole = (await api().post('/api/roles').set(admin).send({ label: 'Учебный просмотр C336', baseRole: 'user', appSections: ['requests'] }).expect(201)).body;
    reader = await createUser('reader-c336', viewRole.name);
  }, 120000);

  afterAll(async () => { await ctx?.cleanup(); });

  async function row(invoiceId?: string, category = categoryId, status = 'ordered') {
    return String((await rows().insertOne({
      title: 'Учебная заявка', categoryId: category, status, paid: false, qty: 2, priceHint: 200,
      updatedAt: new Date('2026-01-01T10:00:00Z'), ...(invoiceId ? { invoiceId: oid(invoiceId) } : {}),
    })).insertedId);
  }

  async function invoice(status = 'draft') {
    return String((await invoices().insertOne({ status, amount: 200, no: 'Учебный номер', version: 3,
      updatedAt: new Date('2026-01-01T10:00:00Z') })).insertedId);
  }

  it('показывает отметку другой сессии, сохраняет этап, агрегаты, цены, версию и соседний счёт', async () => {
    const first = await invoice(), second = await invoice();
    const a = await row(first), b = await row(second);
    const headerBefore = await invoices().findOne({ _id: oid(first) });
    const rowBefore = await rows().findOne({ _id: oid(a) });
    const before = (await list()).body;
    expect(byId(before, a)).toMatchObject({ orderInWork: false });
    await patch({ invoiceId: first, orderInWork: true }, scoped).expect(200, { orderInWork: true });
    await patch({ invoiceId: first, orderInWork: true }, scoped).expect(200, { orderInWork: true });
    const after = (await list(reader)).body;
    expect(byId(after, a)).toMatchObject({ orderInWork: true, status: 'ordered', paid: false });
    expect(byId(after, b)).toMatchObject({ orderInWork: false });
    expect((await list()).body).toMatchObject({ counts: before.counts, sum: before.sum, total: before.total });
    expect(await invoices().findOne({ _id: oid(first) })).toEqual({ ...headerBefore, orderInWork: true });
    expect(await rows().findOne({ _id: oid(a) })).toEqual(rowBefore);
    expect(await db().collection('auditlogs').countDocuments({ action: 'supply.order-in-work.updated', entityId: oid(first) })).toBe(1);
    await patch({ invoiceId: first, orderInWork: false }, reader).expect(403);
    await patch({ invoiceId: first, orderInWork: false }).expect(200, { orderInWork: false });
    expect(byId((await list()).body, a)).toMatchObject({ orderInWork: false });
  });

  it('отказывает для частичного и чужого счета, закрытого этапа и старой связи', async () => {
    const mixed = await invoice(), hidden = await invoice(), stale = await invoice();
    const a = await row(mixed);
    const b = await row(mixed, otherCategoryId);
    await row(hidden, otherCategoryId);
    await row(stale, categoryId, 'received');
    await patch({ invoiceId: mixed, orderInWork: true }).expect(200);
    const visible = (await list(scoped)).body;
    expect(byId(visible, a)).toMatchObject({ orderInWork: false });
    expect(byId(visible, b)).toBeUndefined();
    await patch({ invoiceId: mixed, orderInWork: false }, scoped).expect(403);
    await patch({ invoiceId: hidden, orderInWork: true }, scoped).expect(403);
    await patch({ invoiceId: stale, orderInWork: true }).expect(409);
    await patch({ requestIds: [a], orderInWork: true }).expect(409);
    expect(await invoices().findOne({ _id: oid(mixed) })).toMatchObject({ orderInWork: true });
  });

  it('изменяет только точные свободные строки, атомарно отклоняет смешанный набор', async () => {
    const a = await row(), b = await row(), neighbor = await row(), late = await row(undefined, categoryId, 'received');
    const original = await rows().findOne({ _id: oid(a) });
    await patch({ requestIds: [a, late], orderInWork: true }).expect(409);
    expect(await rows().findOne({ _id: oid(a) })).toEqual(original);
    await patch({ requestIds: [a, b], orderInWork: true }).expect(200, { orderInWork: true });
    expect(await rows().findOne({ _id: oid(a) })).toEqual({ ...original, orderInWork: true });
    expect((await rows().findOne({ _id: oid(b) }))?.orderInWork).toBe(true);
    expect((await rows().findOne({ _id: oid(neighbor) }))?.orderInWork).toBeUndefined();
    await patch({ requestIds: [a, b], orderInWork: false }, scoped).expect(200, { orderInWork: false });
    await patch({ requestIds: [a, a.toUpperCase()], orderInWork: false }).expect(400);
    await patch({ invoiceId: String(new Types.ObjectId()), requestIds: [a], orderInWork: false }).expect(400);
    await patch({ requestIds: [a], orderInWork: 'false' }).expect(400);
    await patch({ orderInWork: false }).expect(400);
  });

  it('после приёмки одной строки отметка работает для оставшихся заявок, скоуп включает принятую', async () => {
    const id = await invoice('issued');
    const outstanding = await row(id);
    const received = await row(id, otherCategoryId, 'received');
    const before = await rows().findOne({ _id: oid(received) });
    await patch({ invoiceId: id, orderInWork: true }, scoped).expect(403);
    await patch({ invoiceId: id, orderInWork: true }).expect(200, { orderInWork: true });
    expect(byId((await list()).body, outstanding)).toMatchObject({ orderInWork: true });
    expect(await rows().findOne({ _id: oid(received) })).toEqual(before);
    await patch({ invoiceId: id, orderInWork: false }).expect(200, { orderInWork: false });
    expect(byId((await list()).body, outstanding)).toMatchObject({ orderInWork: false });
    await invoices().updateOne({ _id: oid(id) }, { $set: { status: 'paid' } });
    await patch({ invoiceId: id, orderInWork: true }).expect(409);
  });

  it('отключённый C262 запрещает оба варианта, аудит и данные остаются прежними', async () => {
    const id = await invoice(), free = await row();
    await row(id);
    const flag = '/api/feature-flags/' + SUPPLY_REQUEST_API_FLAG;
    const setFlag = (enabledByDefault: boolean) => api().put(flag).set(admin).send({ enabledByDefault }).expect(200);
    const audit = db().collection('auditlogs');
    const keys = { action: 'supply.order-in-work.updated', entityId: { $in: [oid(id), oid(free)] } };
    await setFlag(false);
    try {
      await patch({ invoiceId: id, orderInWork: true }).expect(409);
      await patch({ requestIds: [free], orderInWork: true }).expect(409);
      expect((await invoices().findOne({ _id: oid(id) }))?.orderInWork).toBeUndefined();
      expect((await rows().findOne({ _id: oid(free) }))?.orderInWork).toBeUndefined();
      expect(await audit.countDocuments(keys)).toBe(0);
    } finally {
      await setFlag(true);
    }
  });
});
