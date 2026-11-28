import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin, type AuthTokens } from '../setup/admin.fixture';

/**
 * Отгрузки (ОТГ): остаток, 400 «Осталось N», причина при частичной отгрузке, этап заказа сам
 * (partly → shipped → отмена → partly/ready), история заказа, PDF, очередь паспортов.
 */
describe('Shipments (отгрузки)', () => {
  let ctx: TestContext | undefined;
  let app: INestApplication;
  let token: AuthTokens;
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token.access);
  let orderId = '', urnId = '', benchId = '', noQtyId = '';

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    token = await loginAsAdmin(app);
    for (const c of ['salesorders', 'incomes', 'shipments', 'auditlogs']) await db().collection(c).deleteMany({});
    const o = await http().post('/api/salesorders').set(auth()).send({ orderNo: 'ОТГ-1', customer: 'ООО Школа', stage: 'ready' }).expect(201);
    orderId = o.body.id;
    await http().patch(`/api/salesorders/${orderId}`).set(auth()).send({ productionNo: '' }).expect(200); // № заказа выдаётся автоматически — тесту нужен договор без него
    const mk = async (title: string, qty?: number) => (await http().post('/api/incomes').set(auth()).send({ orderId, title, ...(qty ? { qty, unit: 'шт' } : {}) }).expect(201)).body.id as string;
    urnId = await mk('Урна', 15);
    benchId = await mk('Скамья', 4);
    noQtyId = await mk('Без количества');
  });
  afterAll(async () => { await ctx?.cleanup(); });

  let first = '';

  it('нельзя больше остатка (400 «Осталось»), без количества в заказе и без причины при частичной — 400', async () => {
    const r = await http().post(`/api/salesorders/${orderId}/shipments`).set(auth()).send({ lines: [{ incomeId: urnId, qty: 16 }], reason: 'x' }).expect(400);
    expect(r.body.message).toContain('осталось 15');
    await http().post(`/api/salesorders/${orderId}/shipments`).set(auth()).send({ lines: [{ incomeId: noQtyId, qty: 1 }] }).expect(400);
    await http().post(`/api/salesorders/${orderId}/shipments`).set(auth()).send({ lines: [{ incomeId: urnId, qty: 5 }] }).expect(400);
    expect((await http().get(`/api/salesorders/${orderId}/shipments`).set(auth()).expect(200)).body.total).toBe(0);
  });

  it('частичная отгрузка: номер, остаток, этап «Частично отгружен», позиция «отгружено / осталось»', async () => {
    const r = await http().post(`/api/salesorders/${orderId}/shipments`).set(auth()).send({ lines: [{ incomeId: urnId, qty: 5 }], reason: 'остальное в производстве', receiver: 'Иванов' }).expect(201);
    first = r.body.id;
    expect(r.body).toMatchObject({ number: 'ОТГ-ОТГ-1-1', orderStage: 'partly', qtyTotal: 5 });
    const list = (await http().get(`/api/salesorders/${orderId}/shipments`).set(auth()).expect(200)).body;
    expect(list.remaining.find((x: { incomeId: string }) => x.incomeId === urnId)).toMatchObject({ qty: 15, shipped: 5, left: 10 });
    expect(list.remaining.find((x: { incomeId: string }) => x.incomeId === urnId)).toMatchObject({ canShip: true, missing: [], work: null });
    expect(typeof list.shippable).toBe("number");
    const card = (await http().get(`/api/salesorders/${orderId}`).set(auth()).expect(200)).body;
    expect(card).toMatchObject({ stage: 'partly', stageLabel: 'Частично отгружен', shipmentCount: 1 });
    expect(card.lines.find((l: { id: string }) => l.id === urnId)).toMatchObject({ shipped: 5, left: 10 });
    expect((await http().get('/api/salesorders').query({ filter: 'active' }).set(auth()).expect(200)).body.items.map((x: { id: string }) => x.id)).toContain(orderId);
  });

  it('остаток по всем позициям с количеством — этап «Отгружен»; отмена возвращает остаток и этап', async () => {
    const r = await http().post(`/api/salesorders/${orderId}/shipments`).set(auth()).send({ lines: [{ incomeId: urnId, qty: 10 }, { incomeId: benchId, qty: 4 }] }).expect(201);
    expect(r.body).toMatchObject({ number: 'ОТГ-ОТГ-1-2', orderStage: 'shipped' });
    await http().delete(`/api/shipments/${r.body.id}`).set(auth()).expect(200);
    const list = (await http().get(`/api/salesorders/${orderId}/shipments`).set(auth()).expect(200)).body;
    expect(list.stage).toBe('partly');
    expect(list.remaining.find((x: { incomeId: string }) => x.incomeId === benchId).left).toBe(4);
    const back = await http().post(`/api/shipments/${r.body.id}/restore`).set(auth()).expect(200);
    expect(back.body.orderStage).toBe('shipped');
    await http().delete(`/api/shipments/${r.body.id}`).set(auth()).expect(200);
  });

  it('правка примечания, печатная форма PDF, история заказа', async () => {
    await http().patch(`/api/shipments/${first}`).set(auth()).send({ docNo: 'УПД-7' }).expect(200);
    const pdf = await http().get(`/api/shipments/${first}/pdf`).set(auth()).buffer().parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const h = (await http().get(`/api/salesorders/${orderId}/history`).query({ type: 'shipment', search: 'урна' }).set(auth()).expect(200)).body;
    expect(h.items.length).toBeGreaterThan(0);
    const all = (await http().get(`/api/salesorders/${orderId}/history`).query({ type: 'shipment' }).set(auth()).expect(200)).body;
    expect(all.items.some((i: { text: string }) => i.text.includes('Отгрузка отменена'))).toBe(true);
    await http().get(`/api/salesorders/${orderId}/history`).query({ type: 'nope' }).set(auth()).expect(400);
  });

  it('C068-2: незавершённые модули и сборка требуют причину, а история хранит состояние при отгрузке', async () => {
    const order = (await http().post('/api/salesorders').set(auth()).send({ orderNo: 'ОТГ-C068-2', customer: 'Учебный заказчик' }).expect(201)).body.id as string;
    const makeLine = async (title: string, qty: number) => (await http().post('/api/incomes').set(auth()).send({ orderId: order, title, qty, unit: 'шт' }).expect(201)).body.id as string;
    const modular = await makeLine('Модульная конструкция', 6);
    const ready = await makeLine('Готовая рама', 2);
    const ongoing = new Types.ObjectId();
    const work = db().collection('worktasks');
    const task = (lineId: string) => ({ incomeId: new Types.ObjectId(lineId), orderId: new Types.ObjectId(order), deletedAt: null });
    await work.insertMany([
      { ...task(modular), _id: ongoing, seq: 7011, status: 'work', route: [{ name: 'Сварка' }], stepIndex: 0, createdAt: new Date('2026-11-20'), moduleWork: { lineId: new Types.ObjectId() } },
      { ...task(modular), seq: 7012, status: 'done', createdAt: new Date('2026-11-21'), moduleWork: { lineId: new Types.ObjectId() } },
      { ...task(ready), seq: 7013, status: 'done', createdAt: new Date('2026-11-20') },
      { ...task(ready), seq: 7014, status: 'cancelled', createdAt: new Date('2026-11-22') },
    ]);
    const route = `/api/salesorders/${order}/shipments`;
    const get = async () => (await http().get(route).set(auth()).expect(200)).body;
    const post = () => http().post(route).set(auth());
    expect((await get()).remaining).toEqual(expect.arrayContaining([
      expect.objectContaining({ incomeId: modular, canShip: false, requiresProductionReason: true, work: expect.objectContaining({ id: String(ongoing), currentStep: 'Сварка' }) }),
      expect.objectContaining({ incomeId: ready, canShip: true, requiresProductionReason: false }),
    ]));
    const complete = [{ incomeId: modular, qty: 6 }, { incomeId: ready, qty: 2 }];
    const blocked = await post().send({ lines: complete, reason: '   ' }).expect(400);
    expect(blocked.body).toMatchObject({ code: 'REASON_REQUIRED', message: expect.stringMatching(/причин.*не заверш/i) });
    expect(await db().collection('counters').countDocuments({ entity: 'Shipment', prefix: order })).toBe(0);
    expect((await get()).total).toBe(0);

    const partial = await post().send({ lines: [{ incomeId: ready, qty: 2 }] }).expect(400);
    expect(partial.body.message).toContain('не весь остаток');
    const firstPart = await post().send({ lines: [{ incomeId: ready, qty: 2 }], reason: 'Остальное поедет отдельно' }).expect(201);
    expect(firstPart.body.lines[0]).not.toHaveProperty('unfinishedWork');

    await work.updateOne({ _id: ongoing }, { $set: { status: 'done' } });
    expect((await get()).remaining).toContainEqual(expect.objectContaining({
      incomeId: modular, requiresProductionReason: true, missing: ['Изготовление всей позиции ещё не завершено'],
    }));
    const premature = { clientUid: 'c068-2-shipment', lines: [{ incomeId: modular, qty: 6 }] };
    const sent = await post().send({ ...premature, reason: '  Передана для сборки на месте  ' }).expect(201);
    expect(sent.body).toMatchObject({ orderStage: 'shipped', reason: 'Передана для сборки на месте', lines: [{ incomeId: modular, unfinishedWork: true }] });
    expect(sent.body.who.name).toBeTruthy();
    await work.insertOne({ ...task(modular), seq: 7015, status: 'done', createdAt: new Date('2026-11-23') });
    expect((await post().send(premature).expect(201)).body).toMatchObject({ id: sent.body.id, reason: sent.body.reason, lines: [{ unfinishedWork: true }] });
    expect((await get()).items.find((item: { id: string }) => item.id === sent.body.id)).toMatchObject({ lines: [{ unfinishedWork: true }] });
    const history = (await http().get(`/api/salesorders/${order}/history`).query({ type: 'shipment', search: 'завершения изготовления' }).set(auth()).expect(200)).body;
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({ who: sent.body.who.name, text: expect.stringContaining(sent.body.reason) });
  });

  it('C068-2: готовая позиция целиком отгружается без причины', async () => {
    const order = (await http().post('/api/salesorders').set(auth()).send({ orderNo: 'ОТГ-C068-ДОПУСК', customer: 'Учебный заказчик' }).expect(201)).body.id as string;
    const line = (await http().post('/api/incomes').set(auth()).send({ orderId: order, title: 'Готовое изделие', qty: 1 }).expect(201)).body.id as string;
    await db().collection('worktasks').insertOne({ orderId: new Types.ObjectId(order), incomeId: new Types.ObjectId(line), seq: 7016, status: 'done' });
    const r = await http().post(`/api/salesorders/${order}/shipments`).set(auth()).send({ lines: [{ incomeId: line, qty: 1 }] }).expect(201);
    expect(r.body.reason).toBeNull();
    expect(r.body.lines[0]).not.toHaveProperty('unfinishedWork');
  });

  it('очередь паспортов отвечает формой { items, total, counts }', async () => {
    const q = (await http().get('/api/passports/queue').set(auth()).expect(200)).body;
    expect(q).toEqual(expect.objectContaining({ items: expect.any(Array), total: expect.any(Number), counts: { none: expect.any(Number), draft: expect.any(Number), rework: expect.any(Number), hot: expect.any(Number) } }));
  });
});
