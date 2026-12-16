import request from 'supertest';
import { Types } from 'mongoose';
import type { TestContext } from '../setup/test-db';
import { createTestApp } from '../setup/test-db';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';

const base = '/api/supply/baskets';

describe('C301: общие корзины заявок', () => {
  let ctx: TestContext | undefined;
  const http = () => request(ctx!.app.getHttpServer());
  let admin: ReturnType<typeof authHeader>;
  let staff: ReturnType<typeof authHeader>;
  let editor: ReturnType<typeof authHeader>;
  let closed: ReturnType<typeof authHeader>;
  let scoped: ReturnType<typeof authHeader>;
  let materialId: string;
  const row = (qty = 2) => ({ materialId, qty, name: 'Труба C301', unit: 'м', supplierId: null,
    pipe: { unitMode: 'metres', lengthM: 6, material: 'Сталь' } });

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const { body: role } = await http().post('/api/roles').set(admin)
      .send({ label: 'Без заявок C301', baseRole: 'user', appSections: ['stock'] }).expect(201);
    const user = async (username: string, roleName: string) => {
      const password = 'c301-staff-only';
      await http().post('/api/admin/users').set(admin).send({ username, password, role: roleName }).expect(201);
      return authHeader((await http().post('/api/auth/login').send({ username, password }).expect(200)).body.access);
    };
    editor = await user('editor-c301', 'user');
    const { body: creator } = await http().post('/api/roles').set(admin)
      .send({ label: 'Отправка корзин C301', baseRole: 'user', appSections: ['requests'], requestCartCreate: true }).expect(201);
    staff = await user('staff-c301', creator.name);
    closed = await user('closed-c301', role.name);
    materialId = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Труба C301', categoryName: 'Металл', unit: 'м' }).expect(201)).body.id;
    const material = await ctx.connection.db!.collection('materials').findOne({ _id: new Types.ObjectId(materialId) });
    const { body: scopedRole } = await http().post('/api/roles').set(admin)
      .send({ label: 'Склад C301', baseRole: 'user', appSections: ['requests'], requestCartCreate: true, stockCategoryIds: [String(material!.categoryId)] }).expect(201);
    scoped = await user('scoped-c301', scopedRole.name);
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('сотрудник правит чужой черновик, не затирая конкурирующую версию или другую корзину', async () => {
    const db = ctx!.connection.db!;
    const materialKey = new Types.ObjectId(materialId);
    const photoId = (await db.collection('photos').insertOne({ storageUrl: '/uploads/c301-material.png', variant: 'original' })).insertedId;
    await db.collection('materials').updateOne({ _id: materialKey }, { $set: { photoIds: [photoId] } });
    const { body: a } = await http().post(base).set(admin).send({ rows: [row()] }).expect(201);
    const { body: b } = await http().post(base).set(staff).send({ rows: [row(7)] }).expect(201);
    const { body: list } = await http().get(base).set(staff).expect(200);
    expect(list).toMatchObject({ total: 2 });
    expect(list.items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const path = `${base}/${a.id}`;
    expect((await http().get(path).set(staff).expect(200)).body).toMatchObject({ rows: [{ ...row(), photo: { url: '/uploads/c301-material.png' } }], state: 'draft' });
    const edits = await Promise.all([3, 4].map(qty => http().patch(path).set(editor).send({ rows: [row(qty)], revision: a.revision })));
    expect(edits.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = edits.find(result => result.status === 200)!.body;
    expect(winner.revision).toBe(a.revision + 1);
    await http().post(base).set(editor).send({ rows: [row()] }).expect(403);
    await http().post(`${path}/submit`).set(editor).send({ revision: winner.revision, items: [{ materialId, qty: winner.rows[0].qty }] }).expect(403);
    await http().post(`${path}/submit`).set(staff).send({ revision: a.revision, items: [{ materialId, qty: 2 }] }).expect(409);
    await http().delete(`${path}?revision=${a.revision}`).set(admin).expect(409);
    await http().delete(`${path}?revision=${winner.revision}`).set(staff).expect(204);
    await http().get(path).set(admin).expect(404);
    expect((await http().get(`${base}/${b.id}`).set(admin).expect(200)).body.rows).toMatchObject([row(7)]);
    await http().delete(`${base}/${b.id}?revision=${b.revision}`).set(staff).expect(204);
  });

  it('не показывает пустую заготовку и закрывает корзину после удаления последней позиции', async () => {
    const { body: empty } = await http().post(base).set(staff).send({ rows: [] }).expect(201);
    const path = `${base}/${empty.id}`;
    const list = async () => (await http().get(base).set(staff).expect(200)).body.items.map((item: { id: string }) => item.id);
    expect(await list()).not.toContain(empty.id);
    const { body: filled } = await http().patch(path).set(staff).send({ revision: empty.revision, rows: [row()] }).expect(200);
    expect(await list()).toContain(empty.id);
    await http().patch(path).set(staff).send({ revision: filled.revision, rows: [] }).expect(200);
    expect(await list()).not.toContain(empty.id);
    await http().get(path).set(admin).expect(404);
    await http().patch(path).set(staff).send({ revision: filled.revision, rows: [row()] }).expect(404);
  });

  it('создание по ключу не дублирует корзину и не воскрешает удалённую', async () => {
    const body = { rows: [row()], clientUid: '5df9b35a-f651-4b9d-9e97-7edee0c5d891' };
    const creates = await Promise.all([1, 2].map(() => http().post(base).set(staff).send(body).expect(201)));
    expect(creates[0].body.id).toBe(creates[1].body.id);
    const { id, revision } = creates[0].body;
    await http().post(base).set(staff).send({ ...body, rows: [row(3)] }).expect(409);
    await http().delete(`${base}/${id}?revision=${revision}`).set(staff).expect(204);
    await http().post(base).set(staff).send(body).expect(409);
  });

  it('ограниченный склад не раскрывает корзину с чужой строкой и не разрешает ею перезаписать черновик', async () => {
    const otherId = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Доска C301', categoryName: 'Дерево C301', unit: 'шт' }).expect(201)).body.id;
    const other = { materialId: otherId, qty: 1, unit: 'шт' };
    const permitted = (await http().post(base).set(scoped).send({ rows: [row()] }).expect(201)).body;
    const mixed = (await http().post(base).set(admin).send({ rows: [row(), other] }).expect(201)).body;
    const { body: list } = await http().get(base).set(scoped).expect(200);
    expect(list.items.map((item: { id: string }) => item.id)).toEqual([permitted.id]);
    await http().get(`${base}/${mixed.id}`).set(scoped).expect(403);
    await http().patch(`${base}/${mixed.id}`).set(scoped).send({ revision: mixed.revision, rows: [row()] }).expect(403);
    await http().patch(`${base}/${permitted.id}`).set(scoped).send({ revision: permitted.revision, rows: [other] }).expect(403);
    for (const draft of [permitted, mixed]) await http().delete(`${base}/${draft.id}?revision=${draft.revision}`).set(admin).expect(204);
  });

  it('не оставляет частичную запись после ошибки Mongo и не дублирует подтверждённую отправку', async () => {
    const second = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Шайба C301', categoryName: 'Металл', unit: 'шт' }).expect(201)).body.id;
    const supplier = await ctx!.connection.db!.collection('organizations').insertOne({ name: 'Поставщик C301', inn: '9900000301' });
    const supplierId = String(supplier.insertedId);
    const rows = [row(), { materialId: second, qty: 12345, supplierId, name: 'Шайба C301' }];
    const { id, revision } = (await http().post(base).set(admin).send({ rows }).expect(201)).body;
    const path = `${base}/${id}`;
    const body = { revision, items: [{ materialId, qty: 2 }, { materialId: second, qty: 12345, supplierId }] };
    await http().post(`${path}/submit`).set(closed).send(body).expect(403);
    await http().post(`${path}/submit`).set(staff).send({ ...body, items: body.items.slice(0, 1) }).expect(400);
    const db = ctx!.connection.db!;
    const written = () => db.collection('supplyrequests').find({ materialId: { $in: body.items.map(item => new Types.ObjectId(item.materialId)) } }).toArray();
    // Валидатор изолированной БД отвергает вторую строку уже после записи первой в транзакции.
    await db.command({ collMod: 'supplyrequests', validator: { qty: { $ne: 12345 } } });
    try {
      await http().post(`${path}/submit`).set(staff).send(body).expect(500);
      expect(await written()).toEqual([]);
      expect((await http().get(path).set(staff).expect(200)).body).toMatchObject({ rows, revision, state: 'draft' });
    } finally {
      await db.command({ collMod: 'supplyrequests', validator: {} });
    }
    const submits = await Promise.all([staff, admin].map(auth => http().post(`${path}/submit`).set(auth).send(body).expect(200)));
    expect(submits[0].body).toEqual(submits[1].body);
    expect(submits[0].body).toMatchObject({ total: 2, items: [{ materialId, qty: 2, status: 'requested' }, { materialId: second, supplierId }] });
    expect(await written()).toHaveLength(2);
    for (const line of submits[0].body.items) {
      expect((await http().get(`/api/supply/requests/${line.id}`).set(staff).expect(200)).body)
        .toMatchObject({ id: line.id, qty: line.qty, materialId: line.materialId });
    }
    await http().get(path).set(staff).expect(404);
    await http().patch(path).set(staff).send({ revision, rows }).expect(409);
    expect((await http().get(base).set(staff).expect(200)).body.total).toBe(0);
    await http().delete(`${path}?revision=${revision}`).set(staff).expect(409);
    expect((await http().post(`${path}/submit`).set(staff).send(body).expect(200)).body).toEqual(submits[0].body);
    await http().post(`${path}/submit`).set(staff).send({ ...body, items: [...body.items].reverse() }).expect(409);
  });

  it('раздел закрыт для роли, поля строки и количество ограничены', async () => {
    await http().get(base).set(closed).expect(403);
    await http().post(base).set(closed).send({ rows: [] }).expect(403);
    await http().post(base).set(staff).send({ rows: [{ ...row(), qty: '2' }] }).expect(400);
    await http().post(base).set(staff).send({ rows: [{ ...row(), priceHint: 200 }] }).expect(400);
  });

  it('проверяет состав черновика до записи и подтверждает уже отправленную корзину по ключу создания', async () => {
    const db = ctx!.connection.db!;
    const orgs = await db.collection('organizations').insertMany([
      { name: 'Поставщик A C303', inn: '9900030301' }, { name: 'Поставщик B C303', inn: '9900030302' },
    ]);
    const first = String(orgs.insertedIds[0]), second = String(orgs.insertedIds[1]);
    const body = { rows: [{ ...row(), supplierId: first }], clientUid: '5df9b35a-f651-4b9d-9e97-7edee0c5d303' };
    await http().post(base).set(staff).send({ ...body, rows: [body.rows[0], { ...row(), supplierId: second }] }).expect(400);
    await http().post(base).set(staff).send({ rows: [row(900_000_000), row(200_000_000)] }).expect(400);
    const { id, revision } = (await http().post(base).set(staff).send(body).expect(201)).body;
    const { body: receipt } = await http().post(`${base}/${id}/submit`).set(admin)
      .send({ revision, items: [{ materialId, qty: 2, supplierId: first }] }).expect(200);
    const { body: recovered } = await http().post(base).set(staff).send(body).expect(201);
    expect(recovered).toMatchObject({ id, state: 'submitted', rows: [] });
    await http().post(base).set(staff).send({ ...body, rows: [row(3)] }).expect(409);
    expect((await http().get(base).set(staff).expect(200)).body.items).not.toContainEqual(expect.objectContaining({ id }));
    expect(await db.collection('supplyrequests').countDocuments({ _id: new Types.ObjectId(receipt.items[0].id) })).toBe(1);
  });

  it('две разные позиции у одного поставщика отправляются вместе', async () => {
    const second = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Шпилька C301', categoryName: 'Металл', unit: 'шт' }).expect(201)).body.id;
    const supplier = await ctx!.connection.db!.collection('organizations').insertOne({ name: 'Общий поставщик C301', inn: '9900000302' });
    const supplierId = String(supplier.insertedId);
    const items = [{ materialId, qty: 6, supplierId }, { materialId: second, qty: 2, supplierId }];
    const { id, revision } = (await http().post(base).set(staff).send({ rows: items }).expect(201)).body;
    expect((await http().post(`${base}/${id}/submit`).set(staff).send({ revision, items }).expect(200)).body)
      .toMatchObject({ total: 2, items });
  });
});
