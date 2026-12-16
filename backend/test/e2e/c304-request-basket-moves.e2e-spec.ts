import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { SupplyInvoiceService } from '../../src/modules/supply/supply-invoice.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const baskets = '/api/supply/baskets';
const requests = '/api/supply/requests';
const oid = (id: string) => new Types.ObjectId(id);
const uuid = () => randomUUID();

describe('C304: исходные заявки в общих корзинах', () => {
  let ctx: TestContext | undefined;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  let admin: ReturnType<typeof authHeader>;
  let observer: ReturnType<typeof authHeader>;
  let scoped: ReturnType<typeof authHeader>;
  let supplierId: string;
  let itemId: string;
  let excludedId: string;
  const save = async (rows: object[] = []) => (await http().post(baskets).set(admin).send({ rows }).expect(201)).body;
  const original = async (options: object = {}) => (await http().post(requests).set(admin)
    .send({ title: 'Учебная заявка C304', materialId: itemId, unit: 'м', qty: 6, priceHint: 125, ...options }).expect(201)).body;
  const get = async (id: string, auth = admin) => (await http().get(`${baskets}/${id}`).set(auth).expect(200)).body;
  const move = (body: object, auth = admin) => http().post(`${baskets}/request-move`).set(auth).send(body);
  const order = (id: string, body: object, auth = admin) => http().post(`${baskets}/${id}/order`).set(auth).send(body);
  const endpoint = (basket: { id: string; revision: number }) => ({ id: basket.id, revision: basket.revision });
  const snapshot = (id: string) => db().collection('supplyrequests').findOne({ _id: oid(id) });

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    supplierId = String((await db().collection('organizations').insertOne({ name: 'Поставщик C304', inn: '9900030401' })).insertedId);
    for (const [name, categoryName] of [['Труба C304', 'Доступный C304'], ['Доска C304', 'Другой C304']]) {
      const { body } = await http().post('/api/stock/items').set(admin).send({ name, categoryName, unit: 'м' }).expect(201);
      if (!itemId) itemId = body.id;
      else excludedId = body.id;
    }
    const material = await db().collection('materials').findOne({ _id: oid(itemId) });
    const role = async (name: string, dto: object) => {
      const { body } = await http().post('/api/roles').set(admin).send({ label: name, appSections: ['requests'], ...dto }).expect(201);
      const password = 'c304-isolated-user';
      await http().post('/api/admin/users').set(admin).send({ username: name, password, role: body.name }).expect(201);
      return authHeader((await http().post('/api/auth/login').send({ username: name, password }).expect(200)).body.access);
    };
    observer = await role('c304-observer', { baseRole: 'user' });
    scoped = await role('c304-manager', { baseRole: 'manager', stockCategoryIds: [String(material!.categoryId)] });
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('параллельный перенос создаёт одну корзину, разделяет доску до пагинации и возвращает запись с тем же ID', async () => {
    const a = await original({ supplierId, title: 'Пагинация C304 A' });
    const b = await original({ supplierId, title: 'Пагинация C304 B' });
    const c = await original({ supplierId, title: 'Пагинация C304 C' });
    const before = await Promise.all([snapshot(a.id), snapshot(b.id), snapshot(c.id)]);
    const insert = { newBasketUid: uuid(), requestIds: [a.id, b.id] };
    await move(insert, observer).expect(403);
    const results = await Promise.all([move(insert).expect(200), move(insert).expect(200)]);
    expect(results[0].body).toEqual(results[1].body);
    const { targetId } = results[0].body;
    await move({ ...insert, requestIds: [a.id] }).expect(409);
    const orig = await get(targetId);
    expect(orig).toMatchObject({ rows: [], linkedRequests: expect.arrayContaining([
      expect.objectContaining({ id: a.id, materialId: itemId, num: a.num, qty: 6, supplierId, supplierName: 'Поставщик C304', priceHint: 125 }),
      expect.objectContaining({ id: b.id, num: b.num }),
    ]) });
    expect((await get(targetId, observer)).linkedRequests[0]).not.toHaveProperty('priceHint');
    const query = { status: 'requested', search: 'Пагинация C304', limit: 1, sort: 'num' };
    const board = await http().get(requests).set(admin).query({ ...query, excludeBaskets: 1 }).expect(200);
    expect(board.body).toMatchObject({ items: [{ id: c.id }], total: 1, counts: { requested: 1 }, sum: 125 });
    expect((await http().get(requests).set(admin).query(query).expect(200)).body).toMatchObject({ items: [{ id: a.id }], total: 3 });

    const destination = await save();
    const body = { source: endpoint(orig), target: endpoint(destination), requestIds: [a.id] };
    await move(body).expect(200);
    await move(body).expect(200);
    await move({ ...body, requestIds: [b.id] }).expect(409);
    expect((await get(targetId)).linkedRequests).toMatchObject([{ id: b.id }]);
    const target = await get(destination.id);
    expect(target.linkedRequests).toMatchObject([{ id: a.id }]);
    await move({ source: endpoint(target), requestIds: [c.id] }).expect(409);
    const back = { source: endpoint(target), requestIds: [a.id] };
    await move(back).expect(200);
    await move(back).expect(200);
    await http().get(baskets + '/' + destination.id).set(admin).expect(404);
    expect((await http().get(baskets).set(admin).expect(200)).body.items.map((row: { id: string }) => row.id)).not.toContain(destination.id);
    await move({ ...back, requestIds: [c.id] }).expect(404);
    expect(await Promise.all([snapshot(a.id), snapshot(b.id), snapshot(c.id)])).toEqual([
      { ...before[0], basketPlacementVersion: 3 }, { ...before[1], basketPlacementVersion: 1 }, before[2],
    ]);
    const source = await get(targetId);
    await http().delete(`${baskets}/${targetId}?revision=${source.revision}`).set(admin).expect(204);
    expect((await http().get(requests).set(admin).query({ ...query, excludeBaskets: 1 }).expect(200)).body.total).toBe(3);
    await move(insert).expect(409);
  });

  it('корзина скрыта целиком по складу, недействующая ссылка не скрывает и не разрешает перенос', async () => {
    const visible = await original();
    const excluded = await original({ materialId: excludedId });
    const result = await move({ newBasketUid: uuid(), requestIds: [visible.id, excluded.id] }).expect(200);
    const id = result.body.targetId;
    await http().get(`${baskets}/${id}`).set(scoped).expect(403);
    const visibleBaskets = (await http().get(baskets).set(scoped).expect(200)).body.items;
    expect(visibleBaskets).not.toContainEqual(expect.objectContaining({ id }));
    const board = (await http().get(requests).set(scoped).query({ status: 'requested', excludeBaskets: 1 }).expect(200)).body.items;
    expect(board).toContainEqual(expect.objectContaining({ id: visible.id }));
    expect(board).not.toContainEqual(expect.objectContaining({ id: excluded.id }));
    await move({ source: endpoint(await get(id)), requestIds: [visible.id] }, scoped).expect(403);
    await move({ target: endpoint(await save()), requestIds: [excluded.id] }, scoped).expect(403);
    await http().patch(`${requests}/${excluded.id}`).set(admin).send({ statusLabel: 'Отменено' }).expect(200);
    expect((await get(id, scoped)).linkedRequests).toMatchObject([{ id: visible.id }]);
    await move({ source: endpoint(await get(id)), requestIds: [excluded.id] }).expect(409);
    const { revision } = await get(id);
    await http().delete(`${baskets}/${id}?revision=${revision}`).set(admin).expect(204);
    expect(await db().collection('supplybasketlinks').countDocuments({ basketId: oid(id) })).toBe(0);
  });

  it('переводит одну ссылку отдельно и заказывает оставшуюся связанную и каталожную строку в общем счёте', async () => {
    const unassigned = await original({ title: 'Без поставщика C304' });
    const linked = await original({ supplierId, title: 'Со счётом C304' });
    const item = { materialId: itemId, qty: 9, supplierId };
    const basket = await save([item]);
    await move({ target: endpoint(basket), requestIds: [linked.id, unassigned.id] }).expect(200);
    let revision = (await get(basket.id)).revision;
    await order(basket.id, { revision, operationId: uuid(), selection: 'all', items: [item], requestIds: [linked.id] }).expect(409);
    await order(basket.id, { revision, operationId: uuid(), selection: 'requests', items: [item], requestIds: [unassigned.id] }).expect(400);
    const first = { revision, operationId: uuid(), selection: 'requests', items: [], requestIds: [unassigned.id] };
    const { body: partial } = await order(basket.id, first).expect(200);
    expect(partial).toMatchObject({ remaining: 2, requestIds: [unassigned.id], invoiceIds: [] });
    expect(await snapshot(unassigned.id)).toMatchObject({ num: unassigned.num, qty: 6, priceHint: 125, status: 'ordered' });
    expect(await snapshot(unassigned.id)).not.toHaveProperty('invoiceId');
    revision = (await get(basket.id)).revision;
    const command = { revision, operationId: uuid(), selection: 'supplier', supplierId, items: [item], requestIds: [linked.id] };
    const before = await snapshot(linked.id);
    const service = ctx!.app.get(SupplyInvoiceService);
    const writer = service.createDraftsInSession.bind(service);
    const invoicesBefore = await db().collection('supplyinvoices').countDocuments();
    const requestsBefore = await db().collection('supplyrequests').countDocuments();
    const inject = jest.spyOn(service, 'createDraftsInSession').mockImplementationOnce(async (...args) => {
      await writer(...args);
      throw new Error('Проверочный сбой смешанного заказа');
    });
    try { await order(basket.id, command).expect(500); } finally { inject.mockRestore(); }
    expect(await snapshot(linked.id)).toEqual(before);
    expect(await db().collection('supplyrequests').countDocuments()).toBe(requestsBefore);
    expect(await db().collection('supplyinvoices').countDocuments()).toBe(invoicesBefore);
    expect(await get(basket.id)).toMatchObject({ revision, linkedRequests: [{ id: linked.id }] });
    const { body: done } = await order(basket.id, command).expect(200);
    expect(done).toMatchObject({ remaining: 0, requestIds: expect.arrayContaining([linked.id]) });
    expect(done.requestIds).toHaveLength(2);
    expect(done.invoiceIds).toHaveLength(1);
    expect(await db().collection('supplyrequests').countDocuments({ invoiceId: oid(done.invoiceIds[0]) })).toBe(2);
    expect(await snapshot(linked.id)).toMatchObject({ num: linked.num, qty: 6, priceHint: 125, status: 'ordered', invoiceId: oid(done.invoiceIds[0]) });
    expect((await order(basket.id, first).expect(200)).body).toEqual(partial);
    const material = await db().collection('materials').findOne({ _id: oid(excludedId) });
    await db().collection('supplyrequests').updateOne({ _id: oid(linked.id) }, { $set: { materialId: material!._id } });
    await order(basket.id, command, scoped).expect(403);
    expect(await db().collection('supplybasketlinks').countDocuments({ basketId: oid(basket.id) })).toBe(0);
  });

  it('объединяет в одном счёте исходные заявки с пустой ссылкой и поставщиком в обеих BSON-формах', async () => {
    const old = await original({ supplierId, title: 'Историческая C304', qty: 5, priceHint: 125 });
    const fresh = await original({ supplierId, title: 'Новая C304', qty: 11, priceHint: 275 });
    const rawSupplier = supplierId.toUpperCase();
    await db().collection('supplyrequests').updateOne({ _id: oid(old.id) }, {
      $set: { invoiceId: null, supplierId: rawSupplier },
    });
    expect(await snapshot(old.id)).toMatchObject({ invoiceId: null, supplierId: rawSupplier });
    expect(await snapshot(fresh.id)).toMatchObject({ supplierId: oid(supplierId) });
    const target = await save();
    await move({ target: endpoint(target), requestIds: [old.id, fresh.id] }).expect(200);
    const draft = await get(target.id);
    expect(draft.linkedRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: old.id, supplierId }),
      expect.objectContaining({ id: fresh.id, supplierId }),
    ]));
    const { body: receipt } = await order(target.id, {
      revision: draft.revision, operationId: uuid(), selection: 'supplier', supplierId, items: [], requestIds: [old.id, fresh.id],
    }).expect(200);
    expect(receipt.remaining).toBe(0);
    expect(new Set(receipt.requestIds)).toEqual(new Set([old.id, fresh.id]));
    expect(receipt.invoiceIds).toHaveLength(1);
    const invoiceId = oid(receipt.invoiceIds[0]);
    expect(await db().collection('supplyinvoices').findOne({ _id: invoiceId })).toMatchObject({
      supplierId: oid(supplierId), status: 'draft', amount: 400,
    });
    expect(await snapshot(old.id)).toMatchObject({
      _id: oid(old.id), num: old.num, supplierId: rawSupplier, qty: 5, priceHint: 125, status: 'ordered', invoiceId,
    });
    expect(await snapshot(fresh.id)).toMatchObject({
      _id: oid(fresh.id), num: fresh.num, supplierId: oid(supplierId), qty: 11, priceHint: 275, status: 'ordered', invoiceId,
    });
  });

  it('заказывает по индексу одну из двух длин материала, сохраняя другую длину и исходную заявку', async () => {
    const linked = await original({ supplierId, title: 'Отдельная исходная C304' });
    const before = await snapshot(linked.id);
    const first = { materialId: itemId, supplierId, orderLengthM: 2, qty: 2 };
    const second = { materialId: itemId, supplierId, orderLengthM: 6, qty: 6 };
    const basket = await save([first, second]);
    await move({ target: endpoint(basket), requestIds: [linked.id] }).expect(200);
    const draft = await get(basket.id);
    const command = { revision: draft.revision, operationId: uuid(), selection: 'catalog', rowIndex: 1,
      items: [{ materialId: second.materialId, qty: second.qty, supplierId }] };
    await order(basket.id, { ...command, requestIds: [linked.id] }).expect(400);
    await order(basket.id, { ...command, supplierId }).expect(400);
    await order(basket.id, { ...command, rowIndex: 200 }).expect(400);
    await order(basket.id, { ...command, rowIndex: 0 }).expect(400);
    const { body: receipt } = await order(basket.id, command).expect(200);
    expect(receipt).toMatchObject({ remaining: 2, revision: draft.revision + 1 });
    expect(receipt.requestIds).toHaveLength(1);
    expect(receipt.invoiceIds).toHaveLength(1);
    expect(receipt.requestIds).not.toContain(linked.id);
    expect(await snapshot(receipt.requestIds[0])).toMatchObject({ qty: second.qty, supplierId: oid(supplierId), status: 'ordered' });
    expect(await snapshot(linked.id)).toEqual({ ...before, basketPlacementVersion: 1 });
    expect(await get(basket.id)).toMatchObject({ rows: [first], linkedRequests: [{ id: linked.id }] });
    expect((await order(basket.id, command).expect(200)).body).toEqual(receipt);
    await order(basket.id, { ...command, rowIndex: 0 }).expect(409);
    await order(basket.id, { ...command, operationId: uuid() }).expect(409);
  });

  it('старый submit создаёт только строки каталога и возвращает старые заявки на доску', async () => {
    const linked = await original({ supplierId });
    const before = await snapshot(linked.id);
    const row = { materialId: itemId, qty: 2, supplierId };
    const basket = await save([row]);
    await move({ target: endpoint(basket), requestIds: [linked.id] }).expect(200);
    const revision = (await get(basket.id)).revision;
    const send = () => http().post(`${baskets}/${basket.id}/submit`).set(admin).send({ revision, items: [row] }).expect(200);
    const { body: sent } = await send();
    expect(sent.total).toBe(1);
    expect(sent.items[0].id).not.toBe(linked.id);
    expect((await send()).body).toEqual(sent);
    expect(await snapshot(linked.id)).toEqual({ ...before, basketPlacementVersion: 1 });
    expect(await db().collection('supplybasketlinks').countDocuments({ _id: oid(linked.id) })).toBe(0);
  });
});
