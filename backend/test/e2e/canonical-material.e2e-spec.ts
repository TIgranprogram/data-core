import request from 'supertest';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C309: материал, исходные заявки и предложения', () => {
  let ctx: TestContext | undefined;
  let admin: ReturnType<typeof authHeader>;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  const requests = '/api/supply/requests', offers = '/api/supply/catalog/items';
  const suppliers = [new Types.ObjectId(), new Types.ObjectId()];
  const ownCompany = new Types.ObjectId();
  let first: { id: string; categoryId: string }, second: { id: string; categoryId: string };
  const id = (value: string) => new Types.ObjectId(value);
  const links = (materialId: string, headers = admin) => http().get(requests + '/product-links/' + materialId).set(headers);
  const catalog = (itemId: string) => http().get(offers + '/' + itemId).set(admin);
  const strict = (body: object) => http().post(offers).query({ createOnly: '1' }).set(admin).send(body);

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    await db().collection('organizations').insertMany([
      { _id: suppliers[0], name: 'Поставщик C309 первый', inn: '9900030901', type: ['supplier'] },
      { _id: suppliers[1], name: 'Поставщик C309 второй', inn: '9900030902', type: ['supplier'] },
      { _id: ownCompany, name: 'Компания C309', inn: '9900030903', isOurCompany: true },
    ]);
    const stock = async (name: string, categoryName: string) =>
      (await http().post('/api/stock/items').set(admin).send({ name, categoryName, unit: 'шт' }).expect(201)).body;
    first = await stock('Винт C309 M6×25', 'Крепёж C309');
    second = await stock('Винт C309 M6×30', 'Другой крепёж C309');
  });
  afterAll(async () => { await ctx?.cleanup(); });

  async function catalogManager(label: string, warehouseIds: string[] = []) {
    const role = (await http().post('/api/roles').set(admin)
      .send({ label, baseRole: 'manager', appSections: ['suppliercatalog'], warehouseIds, money: false }).expect(201)).body;
    const credentials = { username: label, password: 'local-c309-only' };
    await http().post('/api/admin/users').set(admin).send({ ...credentials, role: role.name }).expect(201);
    return authHeader((await http().post('/api/auth/login').send(credentials).expect(200)).body.access);
  }

  it('manager без денег правит URL, а цена и дата защищены в PATCH и обоих POST', async () => {
    const actor = await catalogManager('c309-catalog-no-money');
    const base = { name: 'Проверка прав C309', article: 'C309-NO-MONEY', supplierId: String(suppliers[0]), materialId: first.id };
    const priceDate = '2026-03-03';
    const created = (await strict({ ...base, price: 8, priceDate }).expect(201)).body;
    const patch = (body: object) => http().patch(offers + '/' + created.id).set(actor).send(body);
    const url = 'https://market.example/allowed';
    await patch({ productUrl: url }).expect(200);
    await patch({ priceDate: '2026-04-04', productUrl: 'https://market.example/rejected' }).expect(403);
    // Глобальная маска удаляет price до контроллера; цена в Mongo не меняется.
    await patch({ price: 0 }).expect(200);
    for (const createOnly of ['0', '1']) {
      await http().post(offers).query({ createOnly }).set(actor)
        .send({ ...base, article: 'C309-NO-MONEY-POST', priceDate }).expect(403);
    }
    await http().post('/api/supply/catalog/bulk').set(actor)
      .send({ items: [{ ...base, article: 'C309-NO-MONEY-POST', price: 0, priceDate }] }).expect(403);
    const items = db().collection('supplieritems');
    expect(await items.countDocuments({ article: 'C309-NO-MONEY-POST' })).toBe(0);
    expect(await items.findOne({ _id: id(created.id) })).toMatchObject({ priceHint: 8, priceDate: new Date(priceDate), productUrl: url });
    await http().post(offers).query({ createOnly: '1' }).set(actor)
      .send({ ...base, article: 'C309-NO-MONEY-POST', productUrl: url }).expect(201);
  });

  it('менеджер склада строго создаёт предложение только для доступного материала', async () => {
    const zone = (await http().post('/api/stockzones').set(admin)
      .send({ name: 'Склад для POST C309', categoryIds: [first.categoryId] }).expect(201)).body;
    const actor = await catalogManager('c309-catalog-create-scoped', [zone.id]);
    const base = { name: 'Складское предложение C309', article: 'C309-SCOPED-POST', supplierId: String(suppliers[0]) };
    const productUrl = 'https://market.example/scoped';
    const create = (materialId: string, extra = {}) => http().post(offers).query({ createOnly: '1' }).set(actor)
      .send({ ...base, materialId, productUrl, ...extra });
    await create(second.id).expect(403);
    await create(first.id, { priceDate: '2026-03-03' }).expect(403);
    await http().post(offers).set(actor).send({ ...base, materialId: first.id }).expect(403);
    await http().post('/api/supply/catalog/bulk').set(actor).send({ items: [{ ...base, materialId: first.id }] }).expect(403);
    const results = await Promise.all([create(first.id), create(first.id)]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    await create(first.id, { productUrl: 'https://market.example/rejected' }).expect(409);
    const stored = await db().collection('supplieritems').find({ article: base.article }).toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ materialId: id(first.id), categoryId: id(first.categoryId), productUrl });
  });

  it('изменение связи после проверки склада блокирует PATCH URL атомарно', async () => {
    const zone = (await http().post('/api/stockzones').set(admin)
      .send({ name: 'Склад для PATCH C309', categoryIds: [first.categoryId] }).expect(201)).body;
    const actor = await catalogManager('c309-catalog-scoped', [zone.id]);
    const created = (await strict({
      name: 'Проверка гонки C309', article: 'C309-RACE-SCOPE', supplierId: String(suppliers[0]), materialId: first.id,
    }).expect(201)).body;
    const items = db().collection('supplieritems');
    const _id = id(created.id);
    const patch = (productUrl: string) => http().patch(offers + '/' + created.id).set(actor).send({ productUrl });
    const allowed = 'https://market.example/visible';
    const rejected = 'https://market.example/after-move';
    await patch(allowed).expect(200);
    const prototype = Object.getPrototypeOf(items) as typeof items;
    const update = prototype.findOneAndUpdate;
    const spy = jest.spyOn(prototype, 'findOneAndUpdate').mockImplementation(async function (this: typeof items, ...args: [...Parameters<typeof update>, unknown?]) {
      if (this.collectionName === 'supplieritems' && String(args[0]._id) === String(_id)) {
        await items.updateOne({ _id }, { $set: { materialId: id(second.id), categoryId: id(second.categoryId) } });
      }
      return Reflect.apply(update, this, args);
    });
    try {
      await patch(rejected).expect(409);
    } finally { spy.mockRestore(); }
    expect(await items.findOne({ _id })).toMatchObject({
      productUrl: allowed, materialId: id(second.id), categoryId: id(second.categoryId),
    });
    await patch(rejected).expect(403);
  });

  it('ссылки читаются по точному материалу, без денег и с правом на исходную заявку', async () => {
    const url = 'https://market.example/bolt?article=001245&size=M6x25';
    const original = (await http().post(requests).set(admin).send({
      materialId: first.id, title: 'Винт по заявке C309', productUrl: url, qty: 2, priceHint: 99,
    }).expect(201)).body;
    const legacy = new Types.ObjectId();
    const archived = new Types.ObjectId();
    await db().collection('supplyrequests').insertMany([
      { _id: legacy, num: 801, materialId: first.id, supplierId: suppliers[0], supplierName: 'Имя на момент заявки',
        productUrl: 'javascript:legacy', priceHint: 12, status: 'requested' },
      { _id: archived, num: 802, materialId: id(first.id), productUrl: 'https://archive.example/bolt', deletedAt: new Date() },
      { materialId: id(second.id), num: 803, productUrl: 'https://different.example/bolt' },
      { materialId: id(first.id), num: 804, productUrl: '' },
    ]);
    const all = (await links(first.id).query({ page: 1, limit: 1 }).expect(200)).body;
    const later = (await links(first.id).query({ page: 2, limit: 1 }).expect(200)).body;
    expect(all).toMatchObject({ total: 2, page: 1, limit: 1 });
    expect(later).toMatchObject({ total: 2, page: 2, limit: 1 });
    expect([...all.items, ...later.items]).toEqual(expect.arrayContaining([
      { requestId: original.id, num: original.num, productUrl: url, supplierId: null, supplierName: '' },
      { requestId: String(legacy), num: 801, productUrl: 'javascript:legacy', supplierId: String(suppliers[0]), supplierName: 'Имя на момент заявки' },
    ]));
    expect((await links(second.id).expect(200)).body.total).toBe(1);
    await links(String(new Types.ObjectId())).expect(404);
    await http().post(requests).set(admin).send({ materialId: first.id, title: 'Небезопасный URL', productUrl: '//other.example/a' }).expect(400);
    await http().patch(requests + '/' + legacy).set(admin).send({ notes: 'Сохраняем старый текст', productUrl: 'javascript:legacy' }).expect(200);
    expect(await db().collection('supplyrequests').findOne({ _id: legacy })).toMatchObject({ productUrl: 'javascript:legacy', notes: 'Сохраняем старый текст' });
    await http().patch(requests + '/' + original.id).set(admin).send({ productUrl: 'javascript:new' }).expect(400);
    expect(await db().collection('supplyrequests').findOne({ _id: id(original.id) })).toMatchObject({ productUrl: url });

    const zone = (await http().post('/api/stockzones').set(admin)
      .send({ name: 'Склад для ссылок C309', categoryIds: [first.categoryId] }).expect(201)).body;
    const login = async (name: string, appSections: string[], warehouseIds: string[] = []) => {
      const role = (await http().post('/api/roles').set(admin)
        .send({ label: name, baseRole: 'manager', appSections, warehouseIds }).expect(201)).body;
      const credentials = { username: name, password: 'local-c309-only' };
      await http().post('/api/admin/users').set(admin).send({ ...credentials, role: role.name }).expect(201);
      return authHeader((await http().post('/api/auth/login').send(credentials).expect(200)).body.access);
    };
    const catalogOnly = await login('c309-catalog-only', ['suppliercatalog']);
    await links(first.id, catalogOnly).expect(403);
    const keeper = await login('c309-stock-only', ['stock'], [zone.id]);
    expect((await links(first.id, keeper).expect(200)).body.total).toBe(2);
    await links(second.id, keeper).expect(403);
  });

  it('точная выборка источников использует действующий индекс материала в MongoDB 4.4', async () => {
    const rows = db().collection('supplyrequests');
    const materialId = id(first.id);
    const foreign = new Types.ObjectId();
    const noise = Array.from({ length: 600 }, () => ({ materialId: foreign, status: 'requested', productUrl: 'https://other.example/ignored' }));
    await rows.insertMany(noise);
    try {
      const plan = await rows.find({
        materialId: { $in: [materialId, String(materialId), String(materialId).toUpperCase()] },
        deletedAt: null, productUrl: { $ne: '' }, $expr: { $eq: [{ $type: '$productUrl' }, 'string'] },
      }, { projection: { num: 1, productUrl: 1, supplierId: 1, supplierName: 1 } })
        .sort({ _id: -1 }).limit(20).explain('executionStats');
      expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('materialId_1');
      expect(plan.executionStats.totalDocsExamined).toBeLessThan(12);
    } finally { await rows.deleteMany({ materialId: foreign }); }
  });

  it('строгий POST конкурентно создаёт одну строку и сохраняет связи и отдельные URL', async () => {
    const url = 'https://supplier-a.example/001245', otherUrl = 'https://supplier-b.example/001245';
    const base = { name: 'Винт C309 из прайса', article: '001245', supplierId: String(suppliers[0]), price: 20, priceDate: '2026-03-01', note: 'Историческое примечание' };
    const attempts = await Promise.all([first, second].map((material) => strict({ ...base, materialId: material.id, productUrl: url })));
    expect(attempts.map((result) => result.status).sort()).toEqual([201, 409]);
    const one = attempts.find((result) => result.status === 201)!.body;
    const otherMaterial = one.materialId === first.id ? second.id : first.id;
    expect(one).toMatchObject({ article: '001245', productUrl: url, priceHint: 20 });
    const two = (await strict({ ...base, supplierId: String(suppliers[1]), materialId: one.materialId, productUrl: otherUrl }).expect(201)).body;
    await strict({ ...base, materialId: otherMaterial, productUrl: 'https://never.example/item', price: 99 }).expect(409);
    expect((await catalog(one.id).expect(200)).body).toMatchObject({ materialId: one.materialId, productUrl: url, priceHint: 20 });
    await strict({ ...base, article: 'UNSAFE', materialId: one.materialId, productUrl: 'data:text/plain,no' }).expect(400);
    await http().patch(offers + '/' + one.id).set(admin)
      .send({ article: '001246', price: 30, priceDate: '2026-04-04', productUrl: url + '/new' }).expect(200);
    expect(await db().collection('supplieritems').findOne({ _id: id(one.id) })).toMatchObject({
      article: '001246', vendorArticle: '001246', note: base.note, productUrl: url + '/new', priceDate: new Date('2026-04-04'),
    });
    expect((await catalog(two.id).expect(200)).body).toMatchObject({ productUrl: otherUrl, article: '001245', priceHint: 20 });
    await db().collection('supplieritems').updateOne({ _id: id(two.id) }, { $set: { productUrl: 'legacy:unchanged' } });
    await http().patch(offers + '/' + two.id).set(admin).send({ price: 25, productUrl: 'legacy:unchanged' }).expect(200);
    expect((await catalog(two.id).expect(200)).body.productUrl).toBe('legacy:unchanged');
    await http().patch(offers + '/' + two.id).set(admin).send({ productUrl: 'ftp://invalid.example/item' }).expect(400);
    await http().patch(offers + '/' + two.id).set(admin).send({ productUrl: null }).expect(200);
    expect((await catalog(two.id).expect(200)).body.productUrl).toBeNull();

    const legacy = await http().post(offers).set(admin)
      .send({ ...base, article: '001246', materialId: otherMaterial, name: 'Старый upsert', price: 42 }).expect(201);
    expect(legacy.body).toMatchObject({ updated: 1, errors: [] });
    expect((await catalog(one.id).expect(200)).body).toMatchObject({ materialId: otherMaterial, productUrl: url + '/new', note: base.note, priceHint: 42 });
  });

  it('обычная строка счёта сохраняет собственную ссылку заявки', async () => {
    const productUrl = 'http://example.test/receipt/item?ref=001245';
    const row = (await http().post(requests).set(admin).send({
      materialId: first.id, title: 'Строка счёта C309', unit: 'шт', qty: 1, priceHint: 10,
      supplierId: String(suppliers[0]), companyName: 'Компания C309', invoiceNo: 'C309-URL', productUrl,
    }).expect(201)).body;
    const invoice = (await http().post('/api/supply/invoices').set(admin).send({ requestIds: [row.id] }).expect(201)).body.items[0];
    const saved = (await http().get('/api/supply/invoices/' + invoice.id).set(admin).expect(200)).body;
    expect(saved.requests).toEqual(expect.arrayContaining([expect.objectContaining({ id: row.id, materialId: first.id, productUrl })]));
    expect((await links(first.id).expect(200)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ requestId: row.id, productUrl })]));
  });
});
