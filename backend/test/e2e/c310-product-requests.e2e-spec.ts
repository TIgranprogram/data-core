import type { INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import request from 'supertest';
import { requestKey } from '../../src/modules/product-requests/product-request-rules';
import { ProductRequestsService } from '../../src/modules/product-requests/product-requests.service';
import { authHeader, loginAsAdmin, type AuthTokens } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const oid = (value: string) => new Types.ObjectId(value);

describe('C310: заявки на создание изделий', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let admin: AuthTokens;
  const db = () => ctx.connection.db!;
  const api = () => request(app.getHttpServer());
  const auth = () => authHeader(admin.access);
  const incomes = () => db().collection('incomes');
  const requests = () => db().collection('productrequests');
  const rawLine = (id: string) => incomes().findOne({ _id: oid(id) });

  const order = async (suffix: string) => (await api().post('/api/salesorders').set(auth()).send({
    orderNo: `C310-${suffix}`, customer: 'C310', stage: 'new',
  }).expect(201)).body.id as string;
  const createLine = (orderId: string | undefined, title: string, extra: Record<string, unknown> = {}) =>
    api().post('/api/incomes').set(auth()).send({ orderId, title, qty: 2, unit: 'шт', unitPrice: 100, ...extra });
  const pending = async (orderId: string | undefined, title: string, qty = 2) => (await createLine(orderId, title, { lineType: 'new_product', qty }).expect(201)).body;
  const product = async (unique: string) => (await api().post('/api/showcase').set(auth()).send({
    sku: `C310-${unique}`, name: `Изделие C310 ${unique}`, type: 'Благоустройство',
  }).expect(201)).body.id as string;
  const addPhoto = async (lineId: string, filename: string) => {
    const result = await db().collection('photos').insertOne({ storageUrl: `/fixture/${filename}.jpg`, variant: null });
    await api().post(`/api/incomes/${lineId}/photos`).set(auth()).send({ photoId: String(result.insertedId) }).expect(200);
    return String(result.insertedId);
  };
  const createRequest = (data: Record<string, unknown>) => api().post('/api/product-requests').set(auth()).send(data);
  const patchLine = (id: string, data: Record<string, unknown>) => api().patch(`/api/incomes/${id}`).set(auth()).send(data);
  const requestCard = async (id: string) => (await api().get(`/api/product-requests/${id}`).set(auth()).expect(200)).body;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    admin = await loginAsAdmin(app);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('D01 скрытая очередь услуги пропускает готовность и «Новые», сохраняя требование исполнения', async () => {
    const orderId = await order('service-readiness');
    const serviceId = (await api().post('/api/dicts/services').set(auth()).send({ name: 'Исполнение C310' }).expect(201)).body.id;
    const line = (await createLine(orderId, 'Исполнение услуги C310', { lineType: 'service', serviceId }).expect(201)).body;
    const task = await db().collection('designtasks').insertOne({ orderId: oid(orderId), incomeId: oid(line.id), status: 'queue', deletedAt: null });
    const readiness = async () => (await api().get(`/api/production-orders/${orderId}/readiness`).set(auth()).expect(200)).body;
    const archive = async () => (await api().get(`/api/salesorders/${orderId}/archive/readiness`).set(auth()).expect(200)).body;
    const fresh = async () => (await api().get('/api/production-orders').query({ filter: 'new', search: 'C310-service-readiness' }).set(auth()).expect(200)).body;
    expect((await readiness()).checks).toContainEqual(expect.objectContaining({ key: 'design', ok: true }));
    const blockers = (await archive()).blockers;
    expect(blockers).toContainEqual(expect.objectContaining({ code: 'ACCEPTANCE_MISSING', incomeId: line.id }));
    expect(blockers).not.toContainEqual(expect.objectContaining({ code: 'WORK_OPEN' }));
    expect((await fresh()).items).toContainEqual(expect.objectContaining({ orderIds: [orderId] }));
    await db().collection('designtasks').updateOne({ _id: task.insertedId }, { $set: { assigneeId: new Types.ObjectId() } });
    expect((await readiness()).checks).toContainEqual(expect.objectContaining({ key: 'design', ok: false }));
    expect((await archive()).blockers).toContainEqual(expect.objectContaining({ code: 'WORK_OPEN' }));
  });

  it.each(['confirm', 'reject'] as const)('D03 %s защищает выбор изделия, услугу и неживые строки', async (resolution) => {
    const orderId = await order(`stale-${resolution}`);
    const title = `Новый стенд C310 ${resolution}`;
    const selected = await product(`selection-${resolution}`);
    const target = resolution === 'reject' ? await product(`target-${resolution}`) : undefined;
    const serviceId = (await api().post('/api/dicts/services').set(auth()).send({ name: `Пуск C310 ${resolution}` }).expect(201)).body.id;
    const chosen = await pending(orderId, title, 3);
    const service = await pending(orderId, title, 5);
    const cancelled = await pending(orderId, title, 7);
    const deleted = await pending(orderId, title, 11);
    const live = await pending(orderId, title, 13);
    const requestId = live.productRequestId as string;
    const edited = await patchLine(chosen.id, { productId: selected, version: chosen.version }).expect(200);
    expect(edited.body.productRequestId ?? null).toBeNull();
    expect((await requests().findOne({ _id: oid(requestId) }))?.qtyTotal).toBe(36);
    const changedService = await patchLine(service.id, { lineType: 'service', serviceId, version: service.version }).expect(200);
    expect(changedService.body.productRequestId ?? null).toBeNull();
    // Записи из старого кода: у выбранного изделия и услуги осталась ссылка на открытую заявку.
    const staleTitle = `Устаревшая формулировка ${resolution}`;
    await incomes().updateOne({ _id: oid(chosen.id) }, { $set: { productRequestId: oid(requestId), title: staleTitle } });
    await incomes().updateOne({ _id: oid(service.id) }, { $set: { productRequestId: oid(requestId) } });
    await incomes().updateOne({ _id: oid(cancelled.id) }, { $set: { cancelledAt: new Date() } });
    await incomes().updateOne({ _id: oid(deleted.id) }, { $set: { deletedAt: new Date() } });
    const excludePhoto = await addPhoto(chosen.id, `stale-${resolution}`);
    const includePhoto = await addPhoto(live.id, `live-${resolution}`);
    const protectedIds = [chosen.id, service.id, cancelled.id, deleted.id];
    const before = await Promise.all(protectedIds.map(rawLine));
    expect(await requestCard(requestId)).toMatchObject({ qtyTotal: 13, lines: [{ id: live.id }] });
    const resolve = resolution === 'confirm' ? { sku: 'C310-resolved-confirm', type: 'Благоустройство' } : { productId: target };
    const result = (await api().post(`/api/product-requests/${requestId}/${resolution}`).set(auth()).send(resolve).expect(200)).body;
    expect(result).toMatchObject({ linked: 1, qtyTotal: 13, lines: [{ id: live.id }], photos: [{ id: includePhoto }] });
    expect(await Promise.all(protectedIds.map(rawLine))).toEqual(before);
    expect(String((await rawLine(live.id))?.productId)).toBe(result.productId);
    expect(String((await rawLine(live.id))?.productRequestId)).toBe(requestId);
    expect(await db().collection('productaliases').findOne({ key: requestKey(staleTitle) })).toBeNull();
    expect(await db().collection('productaliases').findOne({ key: requestKey(title) })).toMatchObject({ productId: oid(result.productId), count: 1 });
    if (resolution === 'confirm') {
      const newProduct = await db().collection('products').findOne({ _id: oid(result.productId) });
      expect(newProduct?.photoIds.map(String)).toContain(includePhoto);
      expect(newProduct?.photoIds.map(String)).not.toContain(excludePhoto);
    }
    const resolvedLine = await rawLine(live.id);
    await patchLine(live.id, { productId: selected, version: resolvedLine!.version }).expect(200);
    expect(String((await rawLine(live.id))?.productRequestId)).toBe(requestId);
    expect(await requestCard(requestId)).toMatchObject({ lines: [{ id: live.id }] });
    const list = (await api().get('/api/product-requests').query({ status: 'all', search: title }).set(auth()).expect(200)).body;
    expect(list.items).toMatchObject([{ id: requestId, lineCount: 1, qtyTotal: 13 }]);
  });

  it('D03 переименование переносит ожидание, а закрытая старая заявка сохраняет чтение по прежней ссылке', async () => {
    const a = await pending(undefined, 'C310 прежний заголовок');
    const edited = (await patchLine(a.id, { title: 'C310 другой заголовок', version: a.version }).expect(200)).body;
    expect(edited.productRequestId).not.toBe(a.productRequestId);
    expect(await requestCard(a.productRequestId)).toMatchObject({ qtyTotal: 0, lines: [] });
    expect(await requestCard(edited.productRequestId)).toMatchObject({ qtyTotal: 2, lines: [{ id: a.id }] });
    await requests().updateOne({ _id: oid(edited.productRequestId) }, { $set: { status: 'confirmed' } });
    expect(await requestCard(edited.productRequestId)).toMatchObject({ status: 'confirmed', lines: [{ id: a.id }] });
  });

  it('D03 параллельное решение и выбор с версией не перезаписывают успешно сохранённый выбор', async () => {
    const orderId = await order('race-choice');
    const a = await pending(orderId, 'C310 соревнование выбора');
    const b = await pending(orderId, 'C310 соревнование выбора');
    const selected = await product('race-choice-selected');
    const target = await product('race-choice-target');
    const [change, close] = await Promise.all([
      patchLine(a.id, { productId: selected, version: a.version }),
      api().post(`/api/product-requests/${a.productRequestId}/reject`).set(auth()).send({ productId: target }),
    ]);
    expect(close.status).toBe(200);
    expect([200, 409]).toContain(change.status);
    expect(String((await rawLine(a.id))?.productId)).toBe(change.status === 200 ? selected : target);
    expect(String((await rawLine(b.id))?.productId)).toBe(target);
    expect(close.body.linked).toBe(change.status === 200 ? 1 : 2);
  });

  it.each(['confirm', 'reject'] as const)('D04 %s защищает manual и сохраняет авто для отдельного legacy договора', async (resolution) => {
    const mixedOrderId = await order(`manual-${resolution}`);
    const legacyOrderId = await order(`legacy-${resolution}`);
    const title = `C310 mixed ${resolution}`;
    const selected = await product(`manual-existing-${resolution}`);
    const manual = (await createLine(mixedOrderId, `Исходная строка C310 ${resolution}`, { matchingMode: 'manual', productId: selected }).expect(201)).body;
    const before = await rawLine(manual.id);
    const productsBefore = await db().collection('products').countDocuments();
    await createRequest({ incomeId: manual.id }).expect(409);
    await createLine(mixedOrderId, `Запрещённая строка C310 ${resolution}`, { matchingMode: 'manual', lineType: 'new_product' }).expect(400);
    expect(await requests().countDocuments({ title: { $in: [manual.title, `Запрещённая строка C310 ${resolution}`] } })).toBe(0);
    expect(await db().collection('products').countDocuments()).toBe(productsBefore);
    expect(await rawLine(manual.id)).toEqual(before);
    const mixed = await pending(mixedOrderId, title);
    const legacy = await pending(legacyOrderId, title);
    expect(mixed.productRequestId).toBe(legacy.productRequestId);
    const body = resolution === 'confirm' ? { sku: 'C310-manual-confirmed', type: 'Благоустройство' } : { productId: selected };
    const resolved = (await api().post(`/api/product-requests/${mixed.productRequestId}/${resolution}`).set(auth()).send(body).expect(200)).body;
    expect(resolved.linked).toBe(2);
    expect(await rawLine(manual.id)).toEqual(before);
    expect(String((await rawLine(mixed.id))?.productId)).toBe(resolved.productId);
    for (const collection of ['designtasks', 'designorders']) {
      expect(await db().collection(collection).countDocuments({ orderId: oid(mixedOrderId), deletedAt: null })).toBe(0);
      expect(await db().collection(collection).countDocuments({ orderId: oid(legacyOrderId), deletedAt: null })).toBe(1);
    }
  });

  it('D07 самостоятельные запросы сходятся в один ID, после закрытия создаётся новая открытая заявка', async () => {
    const title = 'Угловая секция C310';
    const result = await Promise.all(Array.from({ length: 6 }, (_, i) => createRequest({ title: i % 2 ? 'УГЛОВАЯ   СЕКЦИЯ c310' : title }).expect(201)));
    expect(new Set(result.map(r => r.body.id)).size).toBe(1);
    expect(result.filter(r => r.body.created)).toHaveLength(1);
    const id = result[0].body.id;
    expect(await requests().countDocuments({ titleKey: requestKey(title), status: 'open', deletedAt: null })).toBe(1);
    const target = await product('standalone-target');
    await api().post(`/api/product-requests/${id}/reject`).set(auth()).send({ productId: target }).expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ status: 'rejected', linked: 0, lines: [] });
    });
    const next = (await createRequest({ title }).expect(201)).body;
    expect(next).toMatchObject({ status: 'open', created: true });
    expect(next.id).not.toBe(id);
    expect((await createRequest({ title: `${title} другая` }).expect(201)).body.id).not.toBe(next.id);
  });

  it('D07 два договора и смешанный вход сохраняют количества и обе галереи', async () => {
    const orderA = await order('parallel-a');
    const orderB = await order('parallel-b');
    const title = 'C310 скамья параллельная';
    const a = (await createLine(orderA, title, { qty: 3 }).expect(201)).body;
    const b = (await createLine(orderB, 'C310   СКАМЬЯ параллельная', { qty: 7 }).expect(201)).body;
    const photoA = await addPhoto(a.id, 'parallel-a');
    const photoB = await addPhoto(b.id, 'parallel-b');
    const mixedTitle = 'C310 смешанный вход';
    const [first, second, standalone, fromIncome] = await Promise.all([
      createRequest({ incomeId: a.id }).expect(201), createRequest({ incomeId: b.id }).expect(201),
      createRequest({ title: mixedTitle }).expect(201), createLine(orderA, mixedTitle, { lineType: 'new_product', qty: 5 }).expect(201),
    ]);
    expect(first.body.id).toBe(second.body.id);
    expect(standalone.body.id).toBe(fromIncome.body.productRequestId);
    expect(await requests().countDocuments({ titleKey: requestKey(title), status: 'open', deletedAt: null })).toBe(1);
    const linked = await requestCard(first.body.id);
    expect(linked).toMatchObject({ qtyTotal: 10, lines: expect.arrayContaining([{ id: a.id }, { id: b.id }].map(line => expect.objectContaining(line))) });
    expect(linked.photos.map((p: { id: string }) => p.id).sort()).toEqual([photoA, photoB].sort());
    expect((await requests().findOne({ _id: oid(first.body.id) }))?.qtyTotal).toBe(10);
    expect(await requestCard(standalone.body.id)).toMatchObject({ qtyTotal: 5, lines: [{ id: fromIncome.body.id }] });
  });

  it('D07 выбирает старейшую живую заявку, сохраняет исторические дубли и откатывает сбой после резерва', async () => {
    const title = 'C310 legacy duplicate fixture';
    const titleKey = requestKey(title);
    const inserted = await requests().insertMany([
      { title, titleKey, status: 'open', createdAt: new Date('2020-01-03') },
      { title, titleKey, status: 'open', createdAt: new Date('2020-01-02') },
      { title, titleKey, status: 'open', createdAt: new Date('2020-01-01'), deletedAt: new Date() },
    ]);
    const before = await requests().find({ titleKey }).sort({ _id: 1 }).toArray();
    expect((await createRequest({ title }).expect(201)).body).toMatchObject({ id: String(inserted.insertedIds[1]), created: false });
    expect(await requests().find({ titleKey }).sort({ _id: 1 }).toArray()).toEqual(before);
    const rollbackTitle = 'C310 rollback after reservation fixture';
    const service = app.get(ProductRequestsService);
    const fault = jest.spyOn(service, 'recalc').mockRejectedValueOnce(new Error('C310 fixture: сбой после резерва'));
    try { await createLine(undefined, rollbackTitle, { lineType: 'new_product' }).expect(500); }
    finally { fault.mockRestore(); }
    expect(await incomes().countDocuments({ title: rollbackTitle })).toBe(0);
    expect(await requests().countDocuments({ titleKey: requestKey(rollbackTitle) })).toBe(0);
    const reservations = db().collection<{ _id: string }>('product_request_title_reservations');
    expect(await reservations.findOne({ _id: requestKey(rollbackTitle) })).toBeNull();
    expect((await pending(undefined, rollbackTitle)).productRequestId).toBeTruthy();
  });
});
