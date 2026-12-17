import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C348: распределение позиции по версии', () => {
  let ctx: TestContext;
  let token: string, orderId: string, productId: string;
  const api = () => request(ctx.app.getHttpServer());
  const post = (url: string, access = token) => api().post('/api/' + url).set(authHeader(access));
  const db = () => ctx.connection.db!;
  const lines = () => db().collection('incomes');
  const read = (id: string) => lines().findOne({ _id: new Types.ObjectId(id) });
  const requests = (title: string) => db().collection('productrequests').countDocuments({ title });
  const createLine = async (title: string) => {
    const { body } = await post('incomes').send({ orderId, title, qty: 1, unitPrice: 100 }).expect(201);
    // У старых позиций поля version нет.
    await lines().updateOne({ _id: new Types.ObjectId(body.id) }, { $unset: { version: '' } });
    return String(body.id);
  };
  const choose = (lineId: string) => post('matching/confirm').send({ lineId, productId, expectedVersion: 0 });
  const propose = (incomeId: string) => post('product-requests').send({ incomeId, expectedVersion: 0 });

  beforeAll(async () => {
    ctx = await createTestApp();
    token = (await loginAsAdmin(ctx.app)).access;
    orderId = (await post('salesorders').send({ orderNo: 'С348', customer: 'Школа', stage: 'new' }).expect(201)).body.id;
    productId = (await post('showcase').send({ sku: 'C348-A', name: 'Стойка C348', type: 'Спорт' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('пользователь без права записи получает 403, некорректная версия — 400', async () => {
    const lineId = await createLine('Доступ C348');
    const credentials = { username: 'c348-user', password: 'c348-role-test-123' };
    await post('admin/users').send({ ...credentials, role: 'user' }).expect(201);
    const user = (await api().post('/api/auth/login').send(credentials).expect(200)).body.access;
    for (const [url, body] of [
      ['matching/confirm', { lineId, productId }],
      ['product-requests', { incomeId: lineId }],
    ] as const) {
      await post(url, user).send({ ...body, expectedVersion: 0 }).expect(403);
      for (const expectedVersion of [null, -1, 0.5]) await post(url).send({ ...body, expectedVersion }).expect(400);
    }
    expect((await read(lineId))?.version).toBeUndefined();
    expect(await requests('Доступ C348')).toBe(0);
  });

  it('выбор изделия блокирует запоздалую заявку и повтор выбора', async () => {
    const title = 'Успели выбрать C348';
    const id = await createLine(title);
    await choose(id).expect(200);
    expect((await propose(id).expect(409)).body.code).toBe('STALE');
    await choose(id).expect(409);
    expect(await read(id)).toMatchObject({ version: 1, productId: new Types.ObjectId(productId), matchStatus: 'confirmed' });
    expect(await requests(title)).toBe(0);
  });

  it('заявка блокирует запоздалый выбор и повтор без дубликата', async () => {
    const title = 'Успели отправить C348';
    const id = await createLine(title);
    const result = await propose(id).expect(201);
    expect((await choose(id).expect(409)).body.code).toBe('STALE');
    await propose(id).expect(409);
    expect(await read(id)).toMatchObject({ version: 1, productRequestId: new Types.ObjectId(result.body.id), lineType: 'new_product' });
    expect(await requests(title)).toBe(1);
  });

  it('параллельные действия над одной версией оставляют ровно одно решение', async () => {
    const title = 'Гонка C348';
    const id = await createLine(title);
    const [match, proposal] = await Promise.all([choose(id), propose(id)]);
    expect([[200, 409], [409, 201]]).toContainEqual([match.status, proposal.status]);
    const saved = await read(id);
    expect(saved?.version).toBe(1);
    expect(!!saved?.productId).toBe(match.status === 200);
    expect(!!saved?.productRequestId).toBe(proposal.status === 201);
    expect(await requests(title)).toBe(proposal.status === 201 ? 1 : 0);
  });

  it('старая форма услуги не заменяет заявку на новое изделие', async () => {
    const id = await createLine('Услуга или проектирование');
    const serviceId = (await post('dicts/services').send({ name: 'Услуга C348' }).expect(201)).body.id;
    await propose(id).expect(201);
    await api().patch('/api/incomes/' + id).set(authHeader(token)).send({ version: 0, lineType: 'service', serviceId, unitPrice: 100 }).expect(409);
    expect(await read(id)).toMatchObject({ version: 1, lineType: 'new_product' });
  });

  it.each(['closed', 'cancelled'])('не распределяет из старого окна после смены этапа на %s', async stage => {
    const title = 'Позднее изменение ' + stage;
    const id = await createLine(title);
    const orders = db().collection('salesorders');
    const filter = { _id: new Types.ObjectId(orderId) };
    await orders.updateOne(filter, { $set: { stage } });
    try {
      await choose(id).expect(409);
      await propose(id).expect(409);
      const serviceId = (await post('dicts/services').send({ name: 'Услуга ' + stage }).expect(201)).body.id;
      await api().patch('/api/incomes/' + id).set(authHeader(token)).send({ version: 0, lineType: 'service', serviceId, unitPrice: 100 }).expect(409);
      expect((await read(id))?.version).toBeUndefined();
      expect(await requests(title)).toBe(0);
    } finally { await orders.updateOne(filter, { $set: { stage: 'new' } }); }
  });
});
