import request from 'supertest';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { checkSupply } from './c356-supply';

describe('C356 · один договор от КП до списания и отгрузки', () => {
  let ctx: TestContext;
  beforeAll(async () => { ctx = await createTestApp(); });
  afterAll(async () => { await ctx?.cleanup(); });

  it('сохраняет связи, фото и суммы после повторов и смены сессии', async () => {
    const { app, connection } = ctx;
    const db = connection.db!;
    const http = () => request(app.getHttpServer());
    const relogin = async () => (await loginAsAdmin(app)).access;
    let token = await relogin();
    const get = async (path: string, access = token) =>
      (await http().get('/api/' + path).set(authHeader(access)).expect(200)).body;
    const post = async (path: string, data: object, status = 201) =>
      (await http().post('/api/' + path).set(authHeader(token)).send(data).expect(status)).body;

    const customer = 'Парк C356';
    const companyId = String((await db.collection('organizations').insertOne({
      name: 'Производитель C356', inn: '2312308098', isOurCompany: true, deletedAt: null,
    })).insertedId);
    const counterpartyId = String((await db.collection('organizations').insertOne({ name: customer, inn: '0107020521', deletedAt: null })).insertedId);
    const assigneeId = String((await db.collection('persons').insertOne({ lastName: 'Конструктор', firstName: 'Иван', deletedAt: null })).insertedId);
    const title = 'Скамья C356';
    const photoUrl = '/uploads/c356-bench.png';
    const photoId = (await db.collection('photos').insertOne({ variant: 'original', storageUrl: photoUrl, deletedAt: null })).insertedId;
    const productId = String((await db.collection('products').insertOne({
      name: title, sku: '3560', photoIds: [photoId], deletedAt: null,
    })).insertedId);
    const login = { username: 'observer356', password: 'observer-c356-test' };
    await post('admin/users', { ...login, role: 'user' });
    const restricted = (await http().post('/api/auth/login').send(login).expect(200)).body.access;
    const parties = { companyId, counterpartyId, customer };
    const item = { productId, productName: title, quantity: 2, unitPrice: 1000, photoUrl };
    const offer = await post('offers', { ...parties, items: [item] });
    expect(await get('offers/' + offer.id)).toMatchObject({ total: 2000, legalVersion: 0 });
    const offerPath = 'offers/' + offer.id;
    const header = { ...parties, orderNo: 'C356-1', productionNo: '356-26', offerId: offer.id, offerNo: offer.number };
    const orderId = (await post('salesorders', { ...header, shipDate: '2027-01-31' })).id;
    const card = 'salesorders/' + orderId;
    const line = { orderId, productId, title, qty: 2, unitPrice: 1000, clientUid: 'c356-line' };
    const incomeId = (await post('incomes', line)).id;
    expect((await post('incomes', line)).id).toBe(incomeId);
    const link = { orderId, version: 0, clientUid: 'c356-link' };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await post(offerPath + '/link-order', link, 200)).toMatchObject({ orderId, legalVersion: 1 });
    }
    await post(offerPath + '/link-order', { ...link, version: 1 }, 409);

    await post('design-tasks/from-order', { orderId }, 200);
    const taskForLine = async (path: string) => {
      const tasks = (await get(path)).items.filter((t: { incomeId: string }) => t.incomeId === incomeId);
      expect(tasks).toHaveLength(1);
      expect(tasks[0].orderId).toBe(orderId);
      return tasks[0].id;
    };
    const design = await taskForLine('design-tasks?status=queue');
    for (const change of [{ status: 'work', assigneeId }, { status: 'done' }]) {
      await http().patch('/api/design-tasks/' + design).set(authHeader(token)).send(change).expect(200);
    }
    expect(await post('work-tasks/launch', { orderId }, 200)).toMatchObject({ created: 1 });
    const work = await taskForLine('work-tasks?status=work');
    let status = 'work';
    for (let i = 0; i < 6 && status !== 'done'; i++) {
      status = (await post('work-tasks/' + work + '/move', { to: 'next' }, 200)).status;
    }
    expect(status).toBe('done');
    const verifyStock = await checkSupply(app, token, orderId, relogin, restricted, companyId);
    const shipments = card + '/shipments';
    const first = { lines: [{ incomeId, qty: 1 }], reason: 'Вторая партия позже', clientUid: 'c356-first' };
    // После потери подтверждения клиент повторяет тот же запрос без чтения результата.
    await post(shipments, first);
    const replay = await post(shipments, first);
    expect(replay.id).toBeTruthy();
    expect(await get(shipments)).toMatchObject({
      total: 1, items: [{ id: replay.id }], remaining: [{ incomeId, shipped: 1, left: 1 }],
    });
    await post(shipments, { lines: [{ incomeId, qty: 2 }] }, 400);
    const second = await post(shipments, { ...first, clientUid: 'c356-second' });
    expect(second.id).not.toBe(replay.id);
    expect(second.orderStage).toBe('shipped');

    token = await relogin();
    await verifyStock();
    expect(await get(offerPath)).toMatchObject({
      ...parties, id: offer.id, orderId, legalVersion: 1, total: 2000, items: [item],
    });
    expect(await get(card)).toMatchObject({
      ...header, id: orderId, stage: 'shipped', shipmentCount: 2, amount: 2000,
      lines: [{ id: incomeId, productId, qty: 2, unitPrice: 1000, amount: 2000, photo: { url: photoUrl } }],
    });
    expect(await get(shipments)).toMatchObject({
      total: 2, remaining: [{ incomeId, shipped: 2, left: 0, work: { status: 'done' } }],
    });
    const masked = await get(offerPath, restricted);
    expect(masked).toMatchObject({ id: offer.id, orderId, items: [{ productId, quantity: 2 }] });
    expect(masked).not.toHaveProperty('total');
    expect(masked.items[0]).not.toHaveProperty('unitPrice');
    expect(masked.items[0]).not.toHaveProperty('total');
    const visible = await get(card, restricted);
    expect(visible).toMatchObject({ id: orderId, lines: [{ id: incomeId, qty: 2 }] });
    expect(visible).not.toHaveProperty('amount');
    expect(visible.lines[0]).not.toHaveProperty('unitPrice');
    expect(visible.lines[0]).not.toHaveProperty('amount');
    await http().get('/api/' + offerPath + '/pdf').set(authHeader(restricted)).expect(403);
  }, 90000);
});
