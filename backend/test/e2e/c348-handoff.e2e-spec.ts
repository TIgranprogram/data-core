import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C348: из заказа в проектирование и производство', () => {
  let ctx: TestContext, token: string;
  const api = () => request(ctx.app.getHttpServer());
  const post = (url: string) => api().post('/api/' + url).set(authHeader(token));
  const get = (url: string) => api().get('/api/' + url).set(authHeader(token));
  beforeAll(async () => { ctx = await createTestApp(); token = (await loginAsAdmin(ctx.app)).access; });
  afterAll(async () => { await ctx?.cleanup(); });

  it('пустой договор, выбор и передача без повтора, сверка этапа под блокировкой', async () => {
    const key = '38-26';
    const endpoint = 'production-orders/' + key;
    const orderId = (await post('salesorders').send({ orderNo: 'С348', productionNo: key, customer: 'Школа', stage: 'new' }).expect(201)).body.id;
    const stage = { stage: 'production', requireDistribution: true };
    const list = async () => (await get('production-orders').query({ search: key }).expect(200)).body.items[0];
    expect(await list()).toMatchObject({ lineCount: 0, emptyContractCount: 1 });
    await post(endpoint + '/stage').send(stage).expect(409);
    const lineId = (await post('incomes').send({ orderId, title: 'Позиция 1', qty: 1, unitPrice: 100 }).expect(201)).body.id;
    expect(await list()).toMatchObject({ lineCount: 1, unassignedCount: 1, waitingDesignCount: 0, emptyContractCount: 0 });
    await post(endpoint + '/stage').send(stage).expect(409);
    await api().patch('/api/salesorders/' + orderId).set(authHeader(token)).send(stage).expect(409);
    const productId = (await post('showcase').send({ sku: 'C348-H', name: 'Стойка C348', type: 'Спорт' }).expect(201)).body.id;
    await post('matching/confirm').send({ lineId, productId }).expect(200);
    const task = { orderId, lineIds: [lineId], onlyMissing: true };
    await post('design-tasks/from-order').send(task).expect(200);
    expect((await post('design-tasks/from-order').send(task).expect(200)).body.created).toBe(0);
    expect((await get(endpoint).expect(200)).body.orders[0].lines[0]).toMatchObject({ designState: 'queue', productId });
    const jobs = (await get('design-tasks').query({ orderId }).expect(200)).body.items;
    expect(jobs).toHaveLength(1);
    await ctx.connection.db!.collection('designtasks').updateOne({ _id: new Types.ObjectId(jobs[0].id) },
      { $set: { status: 'done' }, $unset: { openIncomeId: '' } });
    expect((await post('design-tasks/from-order').send(task).expect(200)).body.created).toBe(0);
    expect((await get(endpoint).expect(200)).body.orders[0].lines[0].designState).toBe('done');
    expect((await post(endpoint + '/stage').send(stage).expect(200)).body.stage).toBe('production');
    expect((await get('work-tasks').query({ orderId }).expect(200)).body.total).toBe(0);
    const tasks = ctx.connection.db!.collection('worktasks');
    const pair = { orderId: new Types.ObjectId(orderId), incomeId: new Types.ObjectId(lineId) };
    const product = new Types.ObjectId(productId);
    const duplicate = await ctx.connection.db!.collection('incomes').insertOne({
      orderId: pair.orderId, productId: product, title: 'Позиция 1', qty: 1, unitPrice: 100,
    });
    await tasks.insertMany([
      { ...pair, seq: 36501, productId: product, status: 'waiting' },
      { ...pair, seq: 36502, status: 'work', moduleWork: { name: 'Модуль' } },
      { ...pair, seq: 36503, status: 'work', deletedAt: new Date() },
      { ...pair, seq: 36504, incomeId: duplicate.insertedId, productId: new Types.ObjectId(), status: 'done' },
    ]);
    for (let i = 0; i < 2; i++) {
      const lines = (await get(endpoint).expect(200)).body.orders[0].lines;
      expect(lines).toContainEqual(expect.objectContaining({ id: lineId, productId, workState: 'waiting' }));
      const second = lines.find((line: { id: string }) => line.id === String(duplicate.insertedId));
      expect(second).toMatchObject({ productId });
      expect(second).not.toHaveProperty('workState');
    }
    expect(await tasks.countDocuments(pair)).toBe(3);
  });

  it('подтверждение старого списка не захватывает добавленный договор, снятые строки не идут в изготовление', async () => {
    const productionNo = '36-26';
    const endpoint = 'production-orders/' + productionNo;
    const add = async (orderNo: string) => {
      const orderId = (await post('salesorders').send({ orderNo, productionNo, customer: 'Школа', stage: 'new' }).expect(201)).body.id;
      const line = (await post('incomes').send({ orderId, title: 'Позиция группы', qty: 1, unitPrice: 10 }).expect(201)).body;
      await ctx.connection.db!.collection('incomes').updateOne({ _id: new Types.ObjectId(line.id) }, { $set: { matchStatus: 'none' } });
      return orderId;
    };
    const a = await add('А348'), b = await add('Б348'), c = await add('В348');
    const stage = { stage: 'production', requireDistribution: true, expectedOrderIds: [a, b], selectedOrderIds: [a, b] };
    await post(endpoint + '/stage').send(stage).expect(409);
    expect((await get(endpoint).expect(200)).body.orders.every((o: { stage: string }) => o.stage === 'new')).toBe(true);
    const changed = await post(endpoint + '/stage').send({ ...stage, expectedOrderIds: [a, b, c] }).expect(200);
    expect(changed.body.changed.sort()).toEqual([a, b].sort());
    await ctx.connection.db!.collection('incomes').insertOne({ orderId: new Types.ObjectId(c), title: 'Отменённая', qty: 7, cancelledAt: new Date() });
    const card = (await get(endpoint).expect(200)).body;
    expect(card.unmatchedCount).toBe(0);
    expect(JSON.stringify(card.toProduce)).not.toContain('Отменённая');
    expect(card.orders.find((o: { id: string }) => o.id === c).lines).toHaveLength(2);
  });

  it('две отправки одной позиции создают одну строку, соседняя получает следующий номер', async () => {
    const orderId = (await post('salesorders').send({ orderNo: 'Д348', customer: 'Школа', stage: 'new' }).expect(201)).body.id;
    const add = (clientUid: string, key: string) => post('incomes').set('Idempotency-Key', key)
      .send({ orderId, clientUid, title: 'Позиция ' + clientUid, qty: 1, unitPrice: 10 }).expect(201);
    const [a, b, c] = await Promise.all([add('c348-repeat-001', 'c348-first-0001'), add('c348-repeat-001', 'c348-second-001'), add('c348-other-002', 'c348-third-0001')]);
    expect(a.body.id).toBe(b.body.id);
    expect(a.body.id).not.toBe(c.body.id);
    const rows = (await get('salesorders/' + orderId).expect(200)).body.lines;
    expect(rows.map((l: {lineNo: number}) => l.lineNo).sort()).toEqual([1, 2]);
  });
});
