import { randomUUID } from 'node:crypto';
import { SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import { Types } from 'mongoose';
import { SupplyBasketLinksService } from '../../src/modules/supply/supply-basket-links.service';
import { SupplyInvoiceService } from '../../src/modules/supply/supply-invoice.service';
import { SupplyService } from '../../src/modules/supply/supply.service';
import { buildSwaggerConfig } from '../../src/swagger.config';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const base = '/api/supply/baskets';
const oid = (id: string) => new Types.ObjectId(id);

describe('C303: перевод корзины в «Заказать»', () => {
  let ctx: TestContext | undefined;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  let admin: ReturnType<typeof authHeader>;
  let supplierA: string;
  let supplierB: string;
  let materialA: string;
  let materialB: string;
  let materialC: string;
  const create = async (rows: object[]) => (await http().post(base).set(admin).send({ rows }).expect(201)).body;
  const order = (id: string, body: object, auth = admin) => http().post(`${base}/${id}/order`).set(auth).send(body);
  const user = async (label: string, properties: object) => {
    const { body: role } = await http().post('/api/roles').set(admin).send({ label, ...properties }).expect(201);
    const username = `test-${randomUUID()}`;
    const password = 'c303-order-only';
    await http().post('/api/admin/users').set(admin).send({ username, password, role: role.name }).expect(201);
    return authHeader((await http().post('/api/auth/login').send({ username, password }).expect(200)).body.access);
  };

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const suppliers = await db().collection('organizations').insertMany([
      { name: 'Поставщик A C303', shortName: 'Короткое имя A', inn: '9900030311' },
      { name: 'Поставщик B C303', inn: '9900030312' },
    ]);
    supplierA = String(suppliers.insertedIds[0]);
    supplierB = String(suppliers.insertedIds[1]);
    const makeMaterial = async (name: string, categoryName: string) => (await http().post('/api/stock/items').set(admin)
      .send({ name, categoryName, unit: 'м' }).expect(201)).body.id as string;
    materialA = await makeMaterial('Труба A C303', 'Металл C303');
    materialB = await makeMaterial('Труба B C303', 'Металл C303');
    materialC = await makeMaterial('Труба C C303', 'Другой склад C303');
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('покупает только выбранную группу, хранит исходную квитанцию после следующей команды', async () => {
    const first = { materialId: materialA, qty: 6, supplierId: supplierA };
    const second = { materialId: materialB, qty: 2, supplierId: supplierB };
    const unassigned = { materialId: materialC, qty: 1 };
    const basket = await create([
      { ...first, qty: 2, orderLengthM: 2 }, { ...first, qty: 4, orderLengthM: 4 }, second, unassigned,
    ]);
    const other = await create([first]);
    const manual = (await http().post('/api/supply/requests').set(admin)
      .send({ title: 'Отдельная заявка C303', ...first }).expect(201)).body;
    const notify = jest.spyOn(ctx!.app.get(SupplyService), 'notifyBasketRequests');
    try {
      const all = { revision: basket.revision, operationId: randomUUID(), selection: 'all', items: [first, second] };
      await order(basket.id, all).expect(400);
      expect(await db().collection('supplyinvoices').countDocuments()).toBe(0);
      const one = { revision: basket.revision, operationId: randomUUID(), selection: 'supplier', supplierId: supplierA,
        items: [{ ...first, note: 'Два отрезка' }] };
      await order(basket.id, { ...one, items: [first, second] }).expect(400);
      const responses = await Promise.all([order(basket.id, one).expect(200), order(basket.id, one).expect(200)]);
      const receipt = responses[0].body;
      expect(responses[1].body).toEqual(receipt);
      expect(receipt).toMatchObject({ operationId: one.operationId, revision: basket.revision + 1, remaining: 2 });
      expect(receipt.requestIds).toHaveLength(1);
      expect(receipt.invoiceIds).toHaveLength(1);
      expect(await db().collection('supplyrequests').findOne({ _id: oid(receipt.requestIds[0]) })).toMatchObject({
        qty: 6, unit: 'м', invoiceId: oid(receipt.invoiceIds[0]), status: 'ordered', paid: false,
        notes: expect.stringContaining('Два отрезка'),
      });
      expect(await db().collection('supplyinvoices').findOne({ _id: oid(receipt.invoiceIds[0]) })).toMatchObject({
        status: 'draft', supplierId: oid(supplierA), supplierName: 'Короткое имя A',
      });
      expect((await http().get(`${base}/${basket.id}`).set(admin).expect(200)).body).toMatchObject({
        id: basket.id, revision: receipt.revision, rows: [second, { ...unassigned, supplierId: null }],
      });
      await order(basket.id, { ...one, items: [first] }).expect(409);
      await order(basket.id, { ...one, operationId: randomUUID() }).expect(409);
      const competing = await Promise.all([randomUUID(), randomUUID()].map(operationId =>
        order(basket.id, { revision: receipt.revision, operationId, selection: 'supplier', supplierId: supplierB, items: [second] })));
      expect(competing.map(response => response.status).sort()).toEqual([200, 409]);
      expect((await order(basket.id, one).expect(200)).body).toEqual(receipt);
      const remainder = (await http().get(`${base}/${basket.id}`).set(admin).expect(200)).body;
      expect(remainder.rows).toMatchObject([{ ...unassigned, supplierId: null }]);
      await http().delete(`${base}/${basket.id}?revision=${remainder.revision}`).set(admin).expect(204);
      expect((await order(basket.id, one).expect(200)).body).toEqual(receipt);
      expect((await http().get(`${base}/${other.id}`).set(admin).expect(200)).body).toMatchObject({ revision: other.revision, rows: [first] });
      const original = await db().collection('supplyrequests').findOne({ _id: oid(manual.id) });
      expect(original).toMatchObject({ status: 'requested', supplierId: oid(supplierA) });
      expect(original).not.toHaveProperty('invoiceId');
      expect(notify).not.toHaveBeenCalled();
    } finally { notify.mockRestore(); }
  });

  it('откатывает корзину, заявки и счета при сбое после взаимной привязки и повторяет тот же ключ', async () => {
    const items = [{ materialId: materialA, qty: 15, supplierId: supplierA }, { materialId: materialB, qty: 16, supplierId: supplierB },
      { materialId: materialC, qty: 17, supplierId: null }];
    const basket = await create(items);
    const body = { revision: basket.revision, operationId: randomUUID(), selection: 'all', items };
    const counts = () => Promise.all(['supplyrequests', 'supplyinvoices', 'stockmovements', 'supplyinvoicepayments']
      .map(name => db().collection(name).countDocuments()));
    const before = await counts();
    const service = ctx!.app.get(SupplyInvoiceService);
    const writer = service.createDraftsInSession.bind(service);
    const fail = jest.spyOn(service, 'createDraftsInSession').mockImplementationOnce(async (...args) => {
      expect(await writer(...args)).toHaveLength(2);
      throw new Error('Проверочный сбой после записи двух счетов');
    });
    try {
      await order(basket.id, body).expect(500);
      expect(fail).toHaveBeenCalledTimes(1);
    } finally { fail.mockRestore(); }
    expect(await counts()).toEqual(before);
    expect((await http().get(`${base}/${basket.id}`).set(admin).expect(200)).body).toMatchObject({ revision: basket.revision, rows: items });
    const { body: receipt } = await order(basket.id, body).expect(200);
    expect(receipt).toMatchObject({ revision: basket.revision + 1, remaining: 0 });
    expect(new Set(receipt.invoiceIds).size).toBe(2);
    expect(new Set(receipt.requestIds).size).toBe(3);
    expect(await counts()).toEqual([before[0] + 3, before[1] + 2, before[2], before[3]]);
    const noSupplier = await db().collection('supplyrequests').findOne({ _id: { $in: receipt.requestIds.map(oid) }, materialId: oid(materialC) });
    expect(noSupplier).toMatchObject({ status: 'ordered', paid: false, qty: 17 });
    expect(noSupplier).not.toHaveProperty('supplierId');
    expect(noSupplier).not.toHaveProperty('invoiceId');
    expect((await http().get(base).set(admin).expect(200)).body.items).not.toContainEqual(expect.objectContaining({ id: basket.id }));
    await http().get(`${base}/${basket.id}`).set(admin).expect(404);
    expect((await order(basket.id, body).expect(200)).body).toEqual(receipt);
  });

  it('поставщика можно снять до заказа, затем указать и открыть черновик счёта существующим маршрутом', async () => {
    const line = { materialId: materialA, qty: 41, supplierId: supplierA };
    const other = { materialId: materialB, qty: 1, supplierId: supplierB };
    const basket = await create([line, other]);
    // Удаление поставщика из строки с известным ранее поставщиком.
    const unassigned = { ...line, supplierId: null, supplierName: null };
    const { body: edited } = await http().patch(`${base}/${basket.id}`).set(admin)
      .send({ revision: basket.revision, rows: [unassigned, other] }).expect(200);
    expect(edited.rows[0]).toMatchObject({ supplierId: null, supplierName: null });
    const { body: receipt } = await order(basket.id, { revision: edited.revision, operationId: randomUUID(), selection: 'unassigned',
      items: [{ materialId: line.materialId, qty: line.qty }] }).expect(200);
    expect(receipt).toMatchObject({ remaining: 1, invoiceIds: [] });
    const [requestId] = receipt.requestIds;
    expect((await http().get(`/api/supply/requests/${requestId}`).set(admin).expect(200)).body).toMatchObject({ status: 'ordered' });
    await http().post('/api/supply/invoices').set(admin).send({ requestIds: [requestId] }).expect(400);
    await http().patch(`/api/supply/requests/${requestId}`).set(admin).send({ supplierId: supplierB }).expect(200);
    const { body: invoices } = await http().post('/api/supply/invoices').set(admin).send({ requestIds: [requestId] }).expect(201);
    expect(invoices.items).toMatchObject([{ supplierId: supplierB, status: 'draft' }]);
    expect(await db().collection('supplyrequests').findOne({ _id: oid(requestId) })).toMatchObject({
      supplierId: oid(supplierB), invoiceId: oid(invoices.items[0].id), status: 'ordered', paid: false,
    });
    expect((await http().get(`${base}/${basket.id}`).set(admin).expect(200)).body.rows).toMatchObject([other]);
  });

  it('не создаёт черновик счёта по частично принятой отдельной заявке', async () => {
    const item = { materialId: materialA, qty: 6 };
    const draft = await create([item]);
    const { body: receipt } = await order(draft.id, {
      revision: draft.revision, operationId: randomUUID(), selection: 'all', items: [item],
    }).expect(200);
    const [requestId] = receipt.requestIds;
    const path = `/api/supply/requests/${requestId}`;
    await http().patch(path).set(admin).send({ supplierId: supplierA }).expect(200);
    await http().post(`${path}/receive`).set(admin).send({ qty: 2, partial: true }).expect(200);
    const requests = db().collection('supplyrequests');
    const snapshot = () => Promise.all([
      requests.findOne({ _id: oid(requestId) }),
      db().collection('stockmovements').find({ documentRef: `SupplyRequest:${requestId}` }).toArray(),
      db().collection('supplyinvoices').countDocuments(),
      db().collection('supplyinvoicepayments').countDocuments(),
    ]);
    const reject = () => http().post('/api/supply/invoices').set(admin).send({ requestIds: [requestId] }).expect(400);
    const before = await snapshot();
    expect(before[0]).toMatchObject({ status: 'ordered', qty: 4, receivedQty: 2, paid: false });
    expect(before[0]).not.toHaveProperty('invoiceId');
    expect(before[1]).toHaveLength(1);
    await reject();
    expect(await snapshot()).toEqual(before);

    // У исторической строки факт может остаться только в складском движении.
    await requests.updateOne({ _id: oid(requestId) }, { $unset: { receivedQty: '' } });
    const legacy = await snapshot();
    expect((await reject()).body.message).toMatch(/действующей приёмкой/);
    expect(await snapshot()).toEqual(legacy);
  });

  it('проверяет раздел, право создания, базовую роль и складскую область корзины и квитанции', async () => {
    const common = { baseRole: 'manager', appSections: ['requests'], requestCartCreate: true };
    const closed = await user('Закрытые заявки C303', { ...common, appSections: ['stock'] });
    const noCreate = await user('Запрет создания C303', { ...common, requestCartCreate: false });
    const observer = await user('Наблюдатель C303', { ...common, baseRole: 'user' });
    const material = await db().collection('materials').findOne({ _id: oid(materialA) });
    const scoped = await user('Ограниченный менеджер C303', { ...common, stockCategoryIds: [String(material!.categoryId)] });
    const allowed = { materialId: materialA, qty: 10, supplierId: supplierA };
    const excluded = { materialId: materialC, qty: 10, supplierId: supplierB };
    const basket = await create([allowed, excluded]);
    const body = { revision: basket.revision, operationId: randomUUID(), selection: 'supplier', supplierId: supplierA, items: [allowed] };
    for (const auth of [closed, noCreate, observer, scoped]) await order(basket.id, body, auth).expect(403);
    await order(basket.id, { ...body, selection: 'all', items: [allowed, excluded] }).expect(400);
    await order(basket.id, { ...body, supplierId: undefined }).expect(400);
    const outOfScope = { ...body, supplierId: supplierB, items: [excluded] };
    await order(basket.id, outOfScope).expect(200);
    await order(basket.id, outOfScope, scoped).expect(403);
    const inScope = { ...body, operationId: randomUUID(), revision: basket.revision + 1 };
    await order(basket.id, inScope, scoped).set('Idempotency-Key', inScope.operationId).expect(200);
    const other = await db().collection('materials').findOne({ _id: oid(materialC) });
    await db().collection('materials').updateOne({ _id: oid(materialA) }, { $set: { categoryId: other!.categoryId } });
    await order(basket.id, inScope, scoped).set('Idempotency-Key', inScope.operationId).expect(403);
  });

  it('C287 — OpenAPI описывает состав черновика, ответ, версию и повтор команды', () => {
    const doc = SwaggerModule.createDocument(ctx!.app, buildSwaggerConfig());
    const patch = doc.paths['/api/supply/invoices/{id}/draft-basket'].patch!;
    const schemas = doc.components!.schemas!;
    expect(patch.security).toContainEqual({ bearer: [] });
    expect(patch.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'id', in: 'path', required: true }),
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: false }),
    ]));
    expect(patch.requestBody).toMatchObject({
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/PatchInvoiceDraftBasketDto' } } },
    });
    expect(schemas.PatchInvoiceDraftBasketDto).toMatchObject({
      required: expect.arrayContaining(['basketId', 'operationId', 'version']),
      properties: {
        version: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 },
        edits: { type: 'array', nullable: true, items: { $ref: '#/components/schemas/DraftBasketQuantityDto' } },
        removeIds: { type: 'array', nullable: true },
        items: { type: 'array', nullable: true, items: { $ref: '#/components/schemas/DraftBasketNewLineDto' } },
      },
    });
    expect(schemas.DraftBasketQuantityDto).toMatchObject({
      required: expect.arrayContaining(['requestId', 'expectedQty', 'qty']),
      properties: { expectedQty: { type: 'number', minimum: 0, exclusiveMinimum: true } },
    });
    expect(Object.keys(patch.responses).sort()).toEqual(['200', '400', '401', '403', '404', '409']);
    expect(patch.responses['200']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/SupplyInvoiceDraftBasketResult' } } },
    });
    expect(schemas.SupplyInvoiceDraftBasketResult).toMatchObject({
      required: expect.arrayContaining(['id', 'version', 'status', 'partial', 'requests']),
      properties: {
        id: { type: 'string' },
        version: { type: 'integer' },
        partial: { type: 'boolean' },
        basketContext: { oneOf: expect.arrayContaining([
          expect.objectContaining({ required: ['kind', 'basketId', 'operationId'] }),
          expect.objectContaining({ required: ['kind'] }),
        ]) },
        requests: { type: 'array', items: { $ref: '#/components/schemas/SupplyInvoiceDraftBasketRequest' } },
      },
    });
    expect(schemas.SupplyInvoiceDraftBasketRequest).toMatchObject({
      required: expect.arrayContaining(['id', 'status', 'qty', 'orderedQty', 'unitPrice', 'lineAmount']),
      properties: {
        qty: { type: 'number' }, orderedQty: { type: 'number', nullable: true },
        unitPrice: { type: 'number', nullable: true }, lineAmount: { type: 'number' },
      },
    });
  });

  it('сохраняет правки в корзине выбранного счёта одной транзакцией и не меняет исходную квитанцию', async () => {
    // Индекс нужен и при отключённом autoIndex. Его поднимает onModuleInit корзин.
    expect(await db().collection('supplybaskets').indexes()).toContainEqual(expect.objectContaining({
      key: { 'orderDraftChanges.added.requestId': 1 }, sparse: true,
    }));
    await db().collection('supplieritems').insertMany([
      { materialId: oid(materialA), supplierId: oid(supplierA), article: 'C309-OVERFLOW-A', priceHint: 25 },
      { materialId: oid(materialB), supplierId: oid(supplierA), article: 'C309-OVERFLOW-B', priceHint: 12 },
    ]);
    const items = [
      { materialId: materialA, qty: 6, supplierId: supplierA },
      { materialId: materialB, qty: 2, supplierId: supplierA },
      { materialId: materialC, qty: 4, supplierId: supplierB },
    ];
    const basket = await create(items);
    const operationId = randomUUID();
    const orderBody = { revision: basket.revision, operationId, selection: 'all', items };
    const { body: receipt } = await order(basket.id, orderBody).expect(200);
    const invoicesBase = '/api/supply/invoices';
    const invoices = await Promise.all(receipt.invoiceIds.map(async (id: string) =>
      (await http().get(invoicesBase + '/' + id).set(admin).expect(200)).body));
    const selected = invoices.find(inv => inv.supplierId === supplierA);
    const adjacent = invoices.find(inv => inv.supplierId === supplierB);
    const [edited, removed] = selected.requests;
    const url = invoicesBase + '/' + selected.id + '/draft-basket';
    const origin = { kind: 'order', basketId: basket.id, operationId };
    const body = { basketId: basket.id, operationId, version: selected.version,
      edits: [{ requestId: edited.id, expectedQty: edited.qty, qty: 13 }],
      removeIds: [removed.id], items: [{ materialId: removed.materialId, qty: 19, notes: 'Добавлено в редакторе' }] };

    const snapshot = () => Promise.all([
      db().collection('supplyinvoices').find({ _id: { $in: [oid(selected.id), oid(adjacent.id)] } }).sort({ _id: 1 }).toArray(),
      db().collection('supplyrequests').find().sort({ _id: 1 }).toArray(),
      db().collection('supplybaskets').findOne({ _id: oid(basket.id) }),
    ]);
    const before = await snapshot();
    const noMoney = await user('Черновик без денег C287', {
      baseRole: 'manager', appSections: ['requests'], requestCartCreate: true, money: false,
    });
    await http().get(invoicesBase + '/' + selected.id).set(noMoney).expect(200);
    await http().patch(url).send(body).expect(401);
    const forbidden = await http().patch(url).set(noMoney).send(body).expect(403);
    expect(forbidden.body.message).toMatch(/нужен доступ к деньгам/);
    await http().patch(invoicesBase + '/000000000000000000000000/draft-basket').set(admin).send(body).expect(404);
    await http().patch(url).set(admin).send({ ...body, removeIds: [adjacent.requests[0].id] }).expect(409);
    const wrongQty = await http().patch(url).set(admin).send({ ...body, edits: [{ ...body.edits[0], expectedQty: 999 }] }).expect(409);
    expect(wrongQty.body.message).toMatch(/Количество изменилось/);
    expect(await snapshot()).toEqual(before);
    const count = before[1].length;
    expect(edited.lineAmount).toBeGreaterThan(0);
    for (const payload of [
      { ...body, edits: [{ ...body.edits[0], qty: 1e308 }] },
      { ...body, items: [{ ...body.items[0], qty: 1e308 }] },
    ]) {
      const badAmount = await http().patch(url).set(admin).send(payload).expect(400);
      expect(badAmount.body.message).toMatch(/сумма корзины выходит за допустимый диапазон/);
    }
    const links = ctx!.app.get(SupplyBasketLinksService);
    const originalWrite = links.writeInvoiceBasketDraft.bind(links);
    const fail = jest.spyOn(links, 'writeInvoiceBasketDraft').mockImplementationOnce(async (...args) => {
      await originalWrite(...args);
      throw new Error('Проверочный сбой после правки состава черновика');
    });
    try {
      await http().patch(url).set(admin).send(body).expect(500);
    } finally { fail.mockRestore(); }
    expect(await snapshot()).toEqual(before);
    expect((await http().get(invoicesBase + '/' + selected.id).set(admin).expect(200)).body).toEqual(selected);
    expect((await http().get(base + '/' + basket.id + '/orders/' + operationId).set(admin).expect(200)).body.requests)
      .toHaveLength(3);
    const replies = await Promise.all([body, body].map(payload => http().patch(url).set(admin).send(payload)));
    expect(replies.map(result => result.status).sort()).toEqual([200, 409]);
    const saved = replies.find(result => result.status === 200)!.body;
    expect(saved).toMatchObject({ basketContext: origin, supplierId: supplierA, requests: [
      expect.objectContaining({ id: edited.id, qty: 13, lineAmount: Math.round(edited.lineAmount / edited.qty * 1300) / 100 }),
      expect.objectContaining({ materialId: removed.materialId, supplierId: supplierA, qty: 19 }),
    ] });
    const newId = saved.requests[1].id;
    expect(saved.requests).toHaveLength(2);
    expect(newId).not.toBe(removed.id);
    expect(saved.version).toBeGreaterThan(selected.version);
    expect((await http().get(invoicesBase + '/' + selected.id).set(admin).expect(200)).body).toEqual(saved);
    expect((await http().get(invoicesBase + '/' + adjacent.id).set(admin).expect(200)).body).toEqual(adjacent);
    expect((await http().get(base + '/' + basket.id + '/orders/' + operationId).set(admin).expect(200)).body.requests.map((row: { id: string }) => row.id).sort())
      .toEqual([edited.id, newId, adjacent.requests[0].id].sort());
    expect((await http().get('/api/supply/requests?status=ordered&basketOrigins=1&limit=100').set(admin).expect(200)).body.items
      .find((row: { id: string }) => row.id === newId)).toMatchObject({ basketOrder: {
        id: basket.id, operationId, canReturn: false, returnBlockedReason: expect.stringMatching(/Состав счёта изменён/),
      } });
    expect((await http().get('/api/supply/requests/' + removed.id).set(admin).expect(200)).body).toMatchObject({ status: 'requested' });
    expect(await db().collection('supplyrequests').countDocuments()).toBe(count + 1);
    expect((await order(basket.id, orderBody).expect(200)).body).toEqual(receipt);
    const returned = await http().post(base + '/' + basket.id + '/return-order').set(admin).send({ operationId }).expect(409);
    expect(returned.body.message).toMatch(/Состав счёта изменён/);
    await http().patch(url).set(admin).send({ ...body, edits: [], items: [], version: saved.version, removeIds: [edited.id, newId] }).expect(400);

    const afterSave = await snapshot();
    const stale = await http().patch(url).set(admin).send(body).expect(409);
    expect(stale.body.message).toMatch(/Счёт изменился/);
    expect(await snapshot()).toEqual(afterSave);

    const idempotencyKey = randomUUID();
    const repeatBody = { basketId: basket.id, operationId, version: saved.version,
      edits: [{ requestId: edited.id, expectedQty: 13, qty: 14 }] };
    const sendWithKey = (payload: object) => http().patch(url).set(admin).set('Idempotency-Key', idempotencyKey).send(payload);
    const keyed = (await sendWithKey(repeatBody).expect(200)).body;
    expect(keyed.version).toBeGreaterThan(saved.version);
    expect(keyed).toMatchObject({ requests: [expect.objectContaining({ id: edited.id, qty: 14 }),
      expect.objectContaining({ id: newId, qty: 19 })] });
    expect((await http().get(invoicesBase + '/' + selected.id).set(admin).expect(200)).body).toEqual(keyed);
    const afterKeyedSave = await snapshot();
    expect((await sendWithKey(repeatBody).expect(200)).body).toEqual(keyed);
    const reused = await sendWithKey({ ...repeatBody, edits: [{ ...repeatBody.edits[0], qty: 15 }] }).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await snapshot()).toEqual(afterKeyedSave);
    expect((await http().get(invoicesBase + '/' + adjacent.id).set(admin).expect(200)).body).toEqual(adjacent);

    await http().patch(invoicesBase + '/' + selected.id).set(admin).send({ no: 'Номер C309' }).expect(200);
    const numbered = (await http().get(invoicesBase + '/' + selected.id).set(admin).expect(200)).body;
    await http().patch(url).set(admin).send({ ...body, edits: [], items: [], version: numbered.version, removeIds: [newId] }).expect(409);
  });

});
