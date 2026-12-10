import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { SupplyInvoiceService } from '../../src/modules/supply/supply-invoice.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const baskets = '/api/supply/baskets';
const templates = '/api/supply/basket-templates';
const oid = (id: string) => new Types.ObjectId(id);

describe('C305: сохранённые закупочные корзины изделий', () => {
  let ctx: TestContext | undefined;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  let admin: ReturnType<typeof authHeader>;
  let manager: ReturnType<typeof authHeader>;
  let noProducts: ReturnType<typeof authHeader>;
  let observer: ReturnType<typeof authHeader>;
  let scoped: ReturnType<typeof authHeader>;
  let productId: string;
  let otherProductId: string;
  let pipeId: string;
  let looseId: string;
  let supplierA: string;
  let supplierB: string;
  let orgA: ReturnType<typeof authHeader>;
  let orgB: ReturnType<typeof authHeader>;
  const pipeRow = () => ({ materialId: pipeId, qty: 5, unit: 'м', supplierId: supplierA, note: 'Резка для изделия',
    orderLengthM: 4, pipe: { unitMode: 'metres', lengthM: 4 } });
  const createBasket = async (rows: object[], metadata: object = {}) => (await http().post(baskets).set(admin)
    .send({ rows, ...metadata }).expect(201)).body;
  const get = async (id: string) => (await http().get(`${baskets}/${id}`).set(admin).expect(200)).body;
  const save = (id: string, revision: number, baseQty: number, auth = admin) =>
    http().post(`${baskets}/${id}/save-template`).set(auth).send({ revision, baseQty });
  const order = (id: string, command: object, auth = admin) => http().post(`${templates}/${id}/order`).set(auth).send(command);
  const counts = () => Promise.all(['supplybaskets', 'supplyrequests', 'supplyinvoices', 'stockmovements', 'supplyinvoicepayments']
    .map(name => db().collection(name).countDocuments()));

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    productId = (await http().post('/api/products').set(admin)
      .send({ sku: 'C305-P', name: 'Учебное изделие C305', kind: 'good', unit: 'шт' }).expect(201)).body.id;
    otherProductId = (await http().post('/api/products').set(admin)
      .send({ sku: 'C305-P2', name: 'Второе изделие C305', kind: 'good', unit: 'шт' }).expect(201)).body.id;
    pipeId = (await http().post('/api/stock/items').set(admin).send({ name: 'Труба C305', categoryName: 'Металл C305', unit: 'м' }).expect(201)).body.id;
    looseId = (await http().post('/api/stock/items').set(admin).send({ name: 'Винт C305', categoryName: 'Крепёж C305', unit: 'шт' }).expect(201)).body.id;
    const suppliers = await db().collection('organizations').insertMany([
      { name: 'Поставщик A C305', inn: '9900030501' }, { name: 'Поставщик B C305', inn: '9900030502' },
    ]);
    supplierA = String(suppliers.insertedIds[0]);
    supplierB = String(suppliers.insertedIds[1]);
    const material = await db().collection('materials').findOne({ _id: oid(pipeId) });
    const role = async (username: string, body: object, organizationId?: string) => {
      const { body: role } = await http().post('/api/roles').set(admin).send({ label: username, appSections: ['requests', 'products'], ...body }).expect(201);
      const password = 'c305-isolated-user';
      await http().post('/api/admin/users').set(admin).send({ username, password, role: role.name }).expect(201);
      if (organizationId) await db().collection('users').updateOne({ username }, { $set: { organizationId: oid(organizationId) } });
      return authHeader((await http().post('/api/auth/login').send({ username, password }).expect(200)).body.access);
    };
    observer = await role('c305-observer', { baseRole: 'user', requestCartCreate: true });
    manager = await role('c305-manager', { baseRole: 'manager' });
    scoped = await role('c305-scoped', { baseRole: 'manager', stockCategoryIds: [String(material!.categoryId)] });
    noProducts = await role('c305-no-products', { baseRole: 'manager', appSections: ['requests'] });
    const shared = { baseRole: 'manager', stockCategoryIds: [String(material!.categoryId)], appSections: ['requests', 'products', 'salesorders'] };
    orgA = await role('c305-org-a', shared, supplierA);
    orgB = await role('c305-org-b', shared, supplierB);
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('поддерживает метаданные старой корзины и сохраняет скрытую связь при правке названия', async () => {
    const old = await createBasket([]);
    expect(old).toMatchObject({ name: null, productId: null });
    const { body: named } = await http().patch(`${baskets}/${old.id}`).set(admin)
      .send({ revision: old.revision, rows: [], name: '  Загрузка C305  ', productId }).expect(200);
    expect(named).toMatchObject({ name: 'Загрузка C305', productId, productName: 'Учебное изделие C305', productSku: 'C305-P' });
    const { body: changed } = await http().patch(`${baskets}/${old.id}`).set(noProducts)
      .send({ revision: named.revision, rows: [], name: null }).expect(200);
    expect(changed).toMatchObject({ name: null, productId: null });
    expect(await get(old.id)).toMatchObject({ name: null, productId });
    await http().patch(`${baskets}/${old.id}`).set(noProducts)
      .send({ revision: changed.revision, rows: [], productId: null }).expect(403);
    await http().patch(`${baskets}/${old.id}`).set(admin).send({ revision: named.revision, rows: [], productId: null }).expect(409);
    expect((await http().patch(`${baskets}/${old.id}`).set(admin)
      .send({ revision: changed.revision, rows: [], productId: null }).expect(200)).body.productId).toBeNull();
    const found = (await http().get(`${templates}/products`).set(manager).query({ search: 'C305-P', limit: 1 }).expect(200)).body;
    expect(found).toMatchObject({ page: 1, limit: 1, total: 2 });
    expect(Object.keys(found.items[0]).sort()).toEqual(['id', 'name', 'sku']);
    await http().get(`${templates}/products`).set(noProducts).expect(403);
    await http().get(templates).set(noProducts).expect(403);
    await db().collection('products').updateOne({ _id: oid(otherProductId) }, { $unset: { name: '' } });
    const skuOnly = await createBasket([pipeRow()], { productId: otherProductId });
    expect((await save(skuOnly.id, skuOnly.revision, 1).expect(200)).body.name).toBe('C305-P2');
  });

  it('сохраняет неизменяемый снимок смешанной корзины и дважды закупает его с разными UUID', async () => {
    const own = await createBasket([pipeRow(), { materialId: looseId, qty: 3, unit: 'шт' }], { name: 'Состав C305', productId });
    const source = (await http().post('/api/supply/requests').set(admin)
      .send({ materialId: pipeId, title: 'Нескопированная заявка C305', qty: 5, unit: 'м', supplierId: supplierB, priceHint: 991, notes: 'Ручная пометка' }).expect(201)).body;
    await http().post(`${baskets}/request-move`).set(admin)
      .send({ requestIds: [source.id], target: { id: own.id, revision: own.revision } }).expect(200);
    const draft = await get(own.id);
    const rawSource = () => db().collection('supplyrequests').findOne({ _id: oid(source.id) });
    const before = await Promise.all([counts(), rawSource()]);
    await save(own.id, draft.revision, 2, observer).expect(403);
    await save(own.id, draft.revision, 2, scoped).expect(403);
    const responses = await Promise.all([save(own.id, draft.revision, 2).expect(200), save(own.id, draft.revision, 2).expect(200)]);
    const template = responses[0].body;
    expect(responses[1].body).toEqual(template);
    expect(template).toMatchObject({ productId, name: 'Состав C305', baseQty: 2, revision: 1, sourceRevision: draft.revision });
    expect(template.rows).toHaveLength(3);
    expect(template.rows).toContainEqual(expect.objectContaining({ materialId: pipeId, qty: 5, supplierId: supplierB, note: 'Ручная пометка' }));
    expect(template.rows.every((row: Record<string, unknown>) => !('requestId' in row || 'priceHint' in row || 'status' in row))).toBe(true);
    expect(await Promise.all([counts(), rawSource()])).toEqual(before);
    expect((await http().get(templates).set(admin).query({ productId }).expect(200)).body).toMatchObject({ items: [{ id: template.id }], total: 1 });
    expect((await http().get(templates).set(scoped).query({ productId }).expect(200)).body.total).toBe(0);
    await http().get(`${templates}/${template.id}`).set(scoped).expect(403);
    await http().patch(`${baskets}/${own.id}`).set(admin).send({ revision: draft.revision, rows: [], name: 'Остаток C305' }).expect(200);
    expect((await save(own.id, draft.revision, 2).expect(200)).body).toEqual(template);
    const preview = (await http().get(`${templates}/${template.id}/preview`).set(admin).query({ qty: 4 }).expect(200)).body;
    expect(preview).toMatchObject({ templateRevision: 1, qty: 4 });
    expect(preview.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ materialId: pipeId, supplierId: supplierA, qty: 12, unit: 'м', openQty: 5 }),
      expect.objectContaining({ materialId: pipeId, supplierId: supplierB, qty: 10, unit: 'м' }),
      expect.objectContaining({ materialId: looseId, qty: 6, unit: 'шт', onHand: 0, free: 0 }),
    ]));
    expect(preview.warnings).toEqual(expect.arrayContaining([expect.stringContaining('распределение')]));
    const command = { templateRevision: 1, qty: 4, operationId: randomUUID(), mode: 'all' };
    await order(template.id, { ...command, mode: 'shortage' }).expect(409);
    await order(template.id, command, observer).expect(403);
    await order(template.id, command, scoped).expect(403);
    const start = await counts();
    const orders = await Promise.all([order(template.id, command).expect(200), order(template.id, command).expect(200)]);
    const receipt = orders[0].body;
    expect(orders[1].body).toEqual(receipt);
    expect(receipt.requestIds).toHaveLength(3);
    expect(receipt.invoiceIds).toHaveLength(2);
    await order(template.id, { ...command, qty: 5 }).expect(409);
    await order(template.id, command, manager).expect(403);
    expect(await counts()).toEqual([start[0] + 1, start[1] + 3, start[2] + 2, start[3], start[4]]);
    const made = await db().collection('supplyrequests').find({ _id: { $in: receipt.requestIds.map(oid) } }).toArray();
    expect(made).toEqual(expect.arrayContaining([
      expect.objectContaining({ supplierId: oid(supplierA), qty: 12, status: 'ordered', notes: expect.stringContaining('Хлысты: 3 шт × 4 м') }),
      expect.objectContaining({ supplierId: oid(supplierB), qty: 10, status: 'ordered' }),
      expect.objectContaining({ materialId: oid(looseId), qty: 6, status: 'ordered' }),
    ]));
    expect(made.find(row => String(row.materialId) === looseId)).not.toHaveProperty('invoiceId');
    const second = (await order(template.id, { ...command, operationId: randomUUID() }).expect(200)).body;
    expect(second.basketId).not.toBe(receipt.basketId);
    expect(second.requestIds.some((id: string) => receipt.requestIds.includes(id))).toBe(false);
    expect(await rawSource()).toEqual(before[1]);
    expect((await http().get(`${templates}/${template.id}`).set(admin).expect(200)).body).toEqual(template);
  });

  it('не сохраняет заявку без номенклатуры и не оставляет частичный заказ при сбое', async () => {
    const basket = await createBasket([pipeRow()], { productId });
    const source = (await http().post('/api/supply/requests').set(admin)
      .send({ title: 'Ручная без склада C305', qty: 1, unit: 'шт' }).expect(201)).body;
    await db().collection('supplyrequests').updateOne({ _id: oid(source.id) }, { $unset: { materialId: '' } });
    await http().post(`${baskets}/request-move`).set(admin).send({ requestIds: [source.id], target: { id: basket.id, revision: basket.revision } }).expect(200);
    const mixed = await get(basket.id);
    expect((await save(basket.id, mixed.revision, 1).expect(400)).body.message).toContain(String(source.num));
    await db().collection('supplyrequests').updateOne({ _id: oid(source.id) }, { $set: { materialId: oid(pipeId), qty: -1 } });
    const savedBefore = await db().collection('supplybaskettemplates').countDocuments();
    expect((await save(basket.id, mixed.revision, 1).expect(400)).body.message).toMatch(/Проверьте количество/);
    expect(await db().collection('supplybaskettemplates').countDocuments()).toBe(savedBefore);

    const next = await createBasket([pipeRow()], { productId });
    const template = (await save(next.id, next.revision, 1).expect(200)).body;
    const command = { templateRevision: template.revision, qty: 2, operationId: randomUUID(), mode: 'all' };
    const before = await counts();
    const service = ctx!.app.get(SupplyInvoiceService);
    const writer = service.createDraftsInSession.bind(service);
    const fail = jest.spyOn(service, 'createDraftsInSession').mockImplementationOnce(async (...args) => {
      await writer(...args);
      throw new Error('Проверочный сбой после черновика C305');
    });
    try { await order(template.id, command).expect(500); } finally { fail.mockRestore(); }
    expect(await counts()).toEqual(before);
    await order(template.id, command).expect(200);
  });

  it('передаёт связанную позицию продажи в заявку и позволяет повторить квитанцию после закрытия заказа', async () => {
    const basket = await createBasket([pipeRow()], { productId });
    const template = (await save(basket.id, basket.revision, 1).expect(200)).body;
    const { insertedId: parent } = await db().collection('salesorders').insertOne({ stage: 'new', orderNo: 'C305-E2E' });
    const lines = await db().collection('incomes').insertMany([
      { productId: oid(productId), orderId: parent }, { productId: oid(otherProductId), orderId: parent },
    ]);
    const command = { templateRevision: template.revision, qty: 2, operationId: randomUUID(), mode: 'all',
      salesOrderLineId: String(lines.insertedIds[0]) };
    const before = await counts();
    await order(template.id, { ...command, salesOrderLineId: String(lines.insertedIds[1]) }).expect(409);
    await order(template.id, command, manager).expect(403);
    await order(template.id, command, orgA).expect(403);
    await db().collection('salesorders').updateOne({ _id: parent }, { $set: { companyId: oid(supplierA) } });
    await db().collection('incomes').updateOne({ _id: lines.insertedIds[0] }, { $set: { companyId: oid(supplierB) } });
    await order(template.id, command, orgA).expect(409);
    await db().collection('incomes').updateOne({ _id: lines.insertedIds[0] }, { $set: { companyId: oid(supplierA) } });
    expect(await counts()).toEqual(before);
    const { body: receipt } = await order(template.id, command, orgA).expect(200);
    expect(await db().collection('supplyrequests').findOne({ _id: oid(receipt.requestIds[0]) }))
      .toMatchObject({ salesOrderId: parent, salesOrderLineId: lines.insertedIds[0], paid: false, status: 'ordered' });
    await db().collection('salesorders').updateOne({ _id: parent }, { $set: { stage: 'closed' } });
    expect((await order(template.id, command, orgA).expect(200)).body).toEqual(receipt);
    await order(template.id, command, orgB).expect(403);
    await order(template.id, { ...command, operationId: randomUUID() }, orgA).expect(409);
  });

  it('сохраняет границу организации для корзины и исключения доски после очистки изделия', async () => {
    const legacy = await createBasket([pipeRow()]);
    await http().get(`${baskets}/${legacy.id}`).set(orgA).expect(200);
    await http().get(`${baskets}/${legacy.id}`).set(orgB).expect(200);
    const { body: basket } = await http().patch(`${baskets}/${legacy.id}`).set(orgA)
      .send({ rows: [pipeRow()], revision: legacy.revision, productId }).expect(200);
    expect((await db().collection('supplybaskets').findOne({ _id: oid(basket.id) }))?.organizationId).toEqual(oid(supplierA));
    const source = (await http().post('/api/supply/requests').set(admin)
      .send({ materialId: pipeId, qty: 2, unit: 'м', supplierId: supplierA, title: 'Граница C305' }).expect(201)).body;
    await http().post(`${baskets}/request-move`).set(orgA).send({ requestIds: [source.id], target: { id: basket.id, revision: basket.revision } }).expect(200);
    const owned = await get(basket.id);
    const board = (auth: typeof admin) => http().get('/api/supply/requests').set(auth).query({ status: 'requested', excludeBaskets: 1, search: 'Граница C305' }).expect(200);
    expect((await board(orgA)).body.items).toEqual([]);
    expect((await board(orgB)).body.items).toMatchObject([{ id: source.id }]);
    await http().get(`${baskets}/${owned.id}`).set(orgB).expect(404);
    await http().patch(`${baskets}/${owned.id}`).set(orgB).send({ rows: [], revision: owned.revision }).expect(404);
    await http().post(`${baskets}/request-move`).set(orgB).send({ requestIds: [source.id], source: { id: owned.id, revision: owned.revision } }).expect(404);
    await http().post(`${baskets}/${owned.id}/order`).set(orgB)
      .send({ operationId: randomUUID(), selection: 'all', revision: owned.revision, items: [], requestIds: [source.id] }).expect(404);
    await save(owned.id, owned.revision, 1, orgB).expect(404);
    const snapshot = (await save(owned.id, owned.revision, 1, orgA).expect(200)).body;
    await http().get(`${templates}/${snapshot.id}`).set(orgB).expect(404);
    const { body: detached } = await http().patch(`${baskets}/${owned.id}`).set(orgA)
      .send({ rows: [], revision: owned.revision, productId: null }).expect(200);
    expect(detached.productId).toBeNull();
    await http().get(`${baskets}/${detached.id}`).set(orgB).expect(404);
    await http().post('/api/supply/invoices').set(orgB).send({ requestIds: [source.id] }).expect(201);
    expect((await get(detached.id)).linkedRequests).toEqual([]);
  });

  it('пересчитывает распознанный раскрой, а неизвестный формат отклоняет при новом масштабе', async () => {
    const arrange = async (note: string) => {
      const basket = await createBasket([], { productId });
      const source = (await http().post('/api/supply/requests').set(admin)
        .send({ materialId: pipeId, qty: 12, unit: 'м', supplierId: supplierA, notes: note }).expect(201)).body;
      await http().post(`${baskets}/request-move`).set(admin)
        .send({ requestIds: [source.id], target: { id: basket.id, revision: basket.revision } }).expect(200);
      return (await save(basket.id, (await get(basket.id)).revision, 1).expect(200)).body;
    };
    const template = await arrange('Хлысты: 2 шт × 6 м\nСрочный раскрой');
    expect(template.rows).toMatchObject([{ qty: 12, orderLengthM: 6, pipe: { unitMode: 'metres' }, note: 'Срочный раскрой' }]);
    const command = { templateRevision: template.revision, qty: 2, operationId: randomUUID(), mode: 'all' };
    const { body: receipt } = await order(template.id, command).expect(200);
    const row = await db().collection('supplyrequests').findOne({ _id: oid(receipt.requestIds[0]) });
    expect(row).toMatchObject({ qty: 24, notes: 'Срочный раскрой\nХлысты: 4 шт × 6 м' });
    await http().delete(`/api/supply/invoices/${receipt.invoiceIds[0]}`).set(admin).expect(200);
    const basket = await createBasket([], { productId });
    await http().post(`${baskets}/request-move`).set(admin)
      .send({ requestIds: receipt.requestIds, target: { id: basket.id, revision: basket.revision } }).expect(200);
    const next = (await save(basket.id, (await get(basket.id)).revision, 1).expect(200)).body;
    expect(next.rows).toMatchObject([{ qty: 24, orderLengthM: 6, note: 'Срочный раскрой' }]);
    const second = (await order(next.id, { ...command, operationId: randomUUID() }).expect(200)).body;
    expect(await db().collection('supplyrequests').findOne({ _id: oid(second.requestIds[0]) }))
      .toMatchObject({ qty: 48, notes: 'Срочный раскрой\nХлысты: 8 шт × 6 м' });
    const ambiguous = await arrange('Хлысты: 12 м без указания длины');
    const before = await counts();
    expect((await order(ambiguous.id, command).expect(409)).body.message).toMatch(/нельзя пересчитать раскрой/);
    expect(await counts()).toEqual(before);
  });
});
