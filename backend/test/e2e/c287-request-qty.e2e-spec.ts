import { Types, type ClientSession } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C287: условная правка количества несвязанной заявки', () => {
  let ctx: TestContext;
  let auth: ReturnType<typeof authHeader>;
  const http = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const requests = () => db().collection('supplyrequests');
  const path = (id: Types.ObjectId) => '/api/supply/requests/' + id;
  const patch = (id: Types.ObjectId, body: object) => http().patch(path(id)).set(auth).send(body);
  const events = (id: Types.ObjectId) => db().collection('auditlogs').countDocuments({ action: 'supply.request.updated', entityId: id });

  async function seed(fields: object = {}) {
    const _id = new Types.ObjectId();
    await requests().insertOne({ _id, title: 'Позиция C287', unit: 'шт', notes: 'Исходная заметка', status: 'requested', deletedAt: null, ...fields });
    return _id;
  }

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    auth = authHeader((await loginAsAdmin(ctx.app)).access);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('при двух одновременных правках пишет одного победителя, после перечитывания допускает новую правку', async () => {
    const materialId = new Types.ObjectId();
    await db().collection('materials').insertOne({ _id: materialId, name: 'Общий материал C287', article: 'COMMON-287', deletedAt: null });
    const id = await seed({ qty: 7, article: 'C287-A', materialId });
    const neighbourId = await seed({ qty: 91, article: 'C287-B', materialId });
    const neighbour = await requests().findOne({ _id: neighbourId });
    const material = await db().collection('materials').findOne({ _id: materialId });
    const results = await Promise.all([patch(id, { qty: 11, expectedQty: 7 }), patch(id, { qty: 22, expectedQty: 7 })]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(results.find(r => r.status === 409)?.body).toMatchObject({ code: 'STALE' });
    const stored = await http().get(path(id)).set(auth).expect(200);
    expect(stored.body.qty).toBe(results.find(r => r.status === 200)?.body.qty);
    expect(stored.body).not.toHaveProperty('expectedQty');
    expect(await events(id)).toBe(1);
    expect(await requests().findOne({ _id: neighbourId })).toEqual(neighbour);
    expect(await db().collection('materials').findOne({ _id: materialId })).toEqual(material);
    await patch(id, { qty: 33, expectedQty: stored.body.qty }).expect(200);
    expect(await events(id)).toBe(2);
  });

  it('отклоняет старое чтение даже если новое значение равно текущему и правка содержит другие поля', async () => {
    const id = await seed({ qty: 10 });
    const first = await patch(id, { qty: 20, expectedQty: 10 }).expect(200);
    const snapshot = await requests().findOne({ _id: id });
    const rejected = await patch(id, { qty: 20, expectedQty: 10, notes: 'Я не должна сохраниться', categoryName: 'C287 отсутствующая категория', supplierName: 'C287 отсутствующий поставщик' }).expect(409);
    expect(rejected.body).toMatchObject({ code: 'STALE' });
    expect(await requests().findOne({ _id: id })).toEqual(snapshot);
    expect(await db().collection('categories').countDocuments({ name: 'C287 отсутствующая категория' })).toBe(0);
    expect(await db().collection('organizations').countDocuments({ name: 'C287 отсутствующий поставщик' })).toBe(0);
    expect(first.body).not.toHaveProperty('expectedQty');
    expect(await events(id)).toBe(1);
  });

  it('повтор транзакции не оставляет записей справочников при проигравшей правке', async () => {
    const id = await seed({ qty: 5 });
    const edits = [
      { qty: 6, expectedQty: 5, categoryName: 'Alpha C287 race', supplierName: 'Alpha C287 supplier' },
      { qty: 7, expectedQty: 5, categoryName: 'Beta C287 race', supplierName: 'Beta C287 supplier' },
    ];
    const replies = await Promise.all(edits.map(edit => patch(id, edit)));
    expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = replies.findIndex(r => r.status === 200);
    const loser = edits[1 - winner];
    expect(await db().collection('categories').countDocuments({ name: loser.categoryName })).toBe(0);
    expect(await db().collection('organizations').countDocuments({ name: loser.supplierName })).toBe(0);
    expect(await events(id)).toBe(1);
  });

  it('откатывает уже выполненные записи справочников, если условная запись заявки не совпала', async () => {
    const id = await seed({ qty: 5 });
    const categoryName = 'Fixturerollback C287';
    const supplierName = 'C287 поставщик для отката';
    const before = await requests().findOne({ _id: id });
    type ConditionalWrite = (
      filter: { _id?: unknown; $expr?: unknown },
      update: unknown,
      options?: { session?: ClientSession },
    ) => { exec(): Promise<{ matchedCount: number }> };
    const model = ctx.connection.model('SupplyRequest') as unknown as { updateOne: ConditionalWrite };
    const updateOne = model.updateOne.bind(model);
    let resolved = false;
    const simulatedMiss = jest.spyOn(model, 'updateOne').mockImplementation((filter, update, options) => {
      if (String(filter._id) !== String(id) || !('$expr' in filter)) return updateOne(filter, update, options);
      return { exec: async () => {
        const session = options?.session;
        expect(session).toBeDefined();
        expect(await db().collection('categories').countDocuments({ name: categoryName }, { session })).toBe(1);
        expect(await db().collection('organizations').countDocuments({ name: supplierName }, { session })).toBe(1);
        resolved = true;
        return { matchedCount: 0 };
      } };
    });
    try {
      const { body } = await patch(id, { qty: 6, expectedQty: 5, categoryName, supplierName }).expect(409);
      expect(body.code).toBe('STALE');
    } finally { simulatedMiss.mockRestore(); }
    expect(resolved).toBe(true);
    expect(await requests().findOne({ _id: id })).toEqual(before);
    expect(await db().collection('categories').countDocuments({ name: categoryName })).toBe(0);
    expect(await db().collection('organizations').countDocuments({ name: supplierName })).toBe(0);
    expect(await events(id)).toBe(0);
  });

  it('не делегирует защищённую правку счёту после присоединения заявки', async () => {
    const id = await seed({ qty: 10, priceHint: 200 });
    const original = await http().get(path(id)).set(auth).expect(200);
    const invoiceId = new Types.ObjectId();
    await db().collection('supplyinvoices').insertOne({ _id: invoiceId, status: 'draft', version: 3, amount: 200, deletedAt: null });
    await requests().updateOne({ _id: id }, { $set: { invoiceId } });
    const header = await db().collection('supplyinvoices').findOne({ _id: invoiceId });
    const row = await requests().findOne({ _id: id });
    const rejected = await patch(id, { qty: 12, expectedQty: original.body.qty, notes: 'Устаревшая запись' }).expect(409);
    expect(rejected.body).toMatchObject({ code: 'STALE' });
    expect(await requests().findOne({ _id: id })).toEqual(row);
    expect(await db().collection('supplyinvoices').findOne({ _id: invoiceId })).toEqual(header);
    expect(await events(id)).toBe(0);
  });

  it.each([undefined, null, '', 0, 0.125019])('сравнивает прежнее значение %s без округления или подмены нуля', async value => {
    const id = await seed(value === undefined ? {} : { qty: value });
    const before = (await http().get(path(id)).set(auth).expect(200)).body;
    if (value === undefined) expect(before).not.toHaveProperty('qty');
    else expect(before.qty).toBe(value);
    const expectedQty = typeof value === 'number' ? value : null;
    const incorrect = expectedQty === null ? 0 : expectedQty === 0 ? null : 0.125;
    await patch(id, { qty: 1.125019, expectedQty: incorrect }).expect(409);
    expect(await events(id)).toBe(0);
    const saved = await patch(id, { qty: 1.125019, expectedQty }).expect(200);
    expect(saved.body.qty).toBe(1.125019);
    expect(await events(id)).toBe(1);
  });

  it('проверяет сочетание полей, не расширяет создание и сохраняет старый PATCH', async () => {
    const id = await seed({ qty: 10 });
    const before = await requests().findOne({ _id: id });
    for (const body of [{ expectedQty: 10 }, { qty: null, expectedQty: 10 }, { qty: 20, expectedQty: '' }, { qty: 20, expectedQty: '10' }]) {
      await patch(id, body).expect(400);
    }
    await http().post('/api/supply/requests').set(auth).send({ title: 'C287 создание', qty: 2, expectedQty: null }).expect(400);
    await http().patch(path(id)).send({ qty: 20, expectedQty: 11 }).expect(401);
    expect(await requests().findOne({ _id: id })).toEqual(before);
    expect(await events(id)).toBe(0);
    expect((await patch(id, { qty: 25 }).expect(200)).body.qty).toBe(25);
  });

  it('не сообщает о несовпадении сотруднику чужого склада', async () => {
    const ownCategory = new Types.ObjectId();
    const foreignCategory = new Types.ObjectId();
    await db().collection('categories').insertMany([
      { _id: ownCategory, name: 'Своя категория C287', slug: 'c287-own', skuPrefix: 'C287OWN', type: 'material', deletedAt: null },
      { _id: foreignCategory, name: 'Чужая категория C287', slug: 'c287-foreign', skuPrefix: 'C287FOR', type: 'material', deletedAt: null },
    ]);
    const zone = await http().post('/api/stockzones').set(auth).send({ name: 'Своя зона C287', categoryIds: [String(ownCategory)] }).expect(201);
    const role = await http().post('/api/roles').set(auth).send({ label: 'Редактор C287', baseRole: 'manager', appSections: ['requests'],
      money: false, warehouseIds: [zone.body.id], stockCategoryIds: [String(ownCategory)] }).expect(201);
    const credentials = { username: 'test-c287-scope-editor', password: 'synthetic-c287-password' };
    await http().post('/api/admin/users').set(auth).send({ ...credentials, role: role.body.name }).expect(201);
    const login = await http().post('/api/auth/login').send(credentials).expect(200);
    const id = await seed({ qty: 10, categoryId: foreignCategory });
    const result = await http().patch(path(id)).set(authHeader(login.body.access)).send({ qty: 25, expectedQty: 999 }).expect(403);
    expect(result.body.code).not.toBe('STALE');
    expect((await requests().findOne({ _id: id }))?.qty).toBe(10);
    expect(await events(id)).toBe(0);
  });
});
