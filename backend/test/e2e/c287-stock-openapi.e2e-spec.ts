import { SwaggerModule } from '@nestjs/swagger';
import { Types } from 'mongoose';
import request from 'supertest';
import { StockModule } from '../../src/modules/stock/stock.module';
import { buildSwaggerConfig } from '../../src/swagger.config';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C287 — складской OpenAPI и фактический HTTP', () => {
  let ctx: TestContext;
  let admin: string;
  let manager: string;
  let reader: string;
  let ownZone: string;
  let otherZone: string;
  const article = 'C287-OPENAPI-PIPE';
  const plainArticle = 'C287-OPENAPI-OTHER';
  const itemsPath = '/api/stock/items';
  const lookupPath = '/api/stock/lookup';
  const http = () => request(ctx.app.getHttpServer());

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const db = ctx.connection.db!;
    const pipe = new Types.ObjectId();
    const other = new Types.ObjectId();
    const foreign = new Types.ObjectId();
    await db.collection('categories').insertMany([
      { _id: pipe, name: 'Трубы C287', slug: 'c287-openapi-pipes', skuPrefix: 'C287P', type: 'material', deletedAt: null },
      { _id: other, name: 'Комплектующие C287', slug: 'c287-openapi-other', skuPrefix: 'C287O', type: 'material', deletedAt: null },
      { _id: foreign, name: 'Чужой склад C287', slug: 'c287-openapi-foreign', skuPrefix: 'C287F', type: 'material', deletedAt: null },
    ]);
    ownZone = (await http().post('/api/stockzones').set(authHeader(admin))
      .send({ name: 'Доступный склад C287', categoryIds: [String(pipe), String(other)] }).expect(201)).body.id;
    otherZone = (await http().post('/api/stockzones').set(authHeader(admin))
      .send({ name: 'Чужой склад C287', categoryIds: [String(foreign)] }).expect(201)).body.id;

    const login = async (label: string, baseRole: string, username: string, appSections: string[]) => {
      const { body: role } = await http().post('/api/roles').set(authHeader(admin))
        .send({ label, baseRole, warehouseIds: [ownZone], appSections }).expect(201);
      const credentials = { username, password: 'synthetic-c287-stock-contract' };
      await http().post('/api/admin/users').set(authHeader(admin))
        .send({ ...credentials, role: role.name }).expect(201);
      return (await http().post('/api/auth/login').send(credentials).expect(200)).body.access as string;
    };
    manager = await login('Менеджер C287', 'manager', 'c287-stock-doc-manager', ['stock', 'requests']);
    reader = await login('Наблюдатель C287', 'user', 'c287-stock-doc-user', ['stock']);

    const materialId = new Types.ObjectId();
    await db.collection('materials').insertMany([
      { _id: materialId, categoryId: pipe, name: 'Труба C287 учебная', article, sku: article, unit: 'м',
        standardRef: 'ГОСТ 8639-82', materialGrade: null, washed: false,
        dimensions: [{ type: 'length', value: 6000 }], deletedAt: null },
      { categoryId: other, name: 'Учебное комплектующее C287', article: plainArticle, sku: plainArticle,
        unit: 'шт', deletedAt: null },
      { _id: new Types.ObjectId(), categoryId: foreign, name: 'Чужая труба C287', article: 'C287-FOREIGN', sku: 'C287-FOREIGN',
        unit: 'м', deletedAt: null },
    ]);
    await db.collection('supplyrequests').insertOne({
      materialId, title: 'Учебная заявка', qty: 3, unit: 'м', status: 'ordered', deletedAt: null,
    });
  });

  afterAll(async () => { await ctx?.cleanup(); });

  it('публикует только фактические параметры, схемы ответов и статусы отказа', () => {
    const docs = SwaggerModule.createDocument(ctx.app, buildSwaggerConfig(), { include: [StockModule] });
    const items = docs.paths[itemsPath].get!;
    const lookup = docs.paths[lookupPath].get!;
    expect(items.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'limit', schema: { type: 'integer', minimum: 1, maximum: 10000, default: 1000 } }),
      expect.objectContaining({ name: 'status', description: expect.stringContaining('ordered') }),
      ...['noGrade', 'pipeLength', 'wash'].map(name => expect.objectContaining({ name, in: 'query' })),
    ]));
    expect(lookup.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'zoneId', in: 'query' })]));
    for (const [operation, schema] of [[items, 'StockItemsPageDto'], [lookup, 'StockLookupResultDto']] as const) {
      expect(operation.security).toContainEqual({ bearer: [] });
      expect(operation.responses[200]).toMatchObject({
        content: { 'application/json': { schema: { $ref: '#/components/schemas/' + schema } } },
      });
      for (const status of [400, 401, 403]) {
        expect(operation.responses[status]).toMatchObject({
          content: { 'application/json': { schema: { $ref: '#/components/schemas/HttpErrorResponseDto' } } },
        });
      }
    }
    const schemas = docs.components!.schemas!;
    const metal = { type: 'string', nullable: true, enum: ['pipe', 'sheet', null] };
    const nullableRef = (schema: string) => ({
      anyOf: [{ $ref: '#/components/schemas/' + schema }, { type: 'object', nullable: true, enum: [null] }],
    });
    expect(schemas.StockItemsRowDto).toMatchObject({ properties: { metal } });
    expect(schemas.StockLookupRowDto).toMatchObject({ properties: { metal } });
    expect(schemas.StockLookupRowDto).toHaveProperty('properties.photo', nullableRef('StockPhotoLinksDto'));
    expect(schemas.StockLookupRowDto).toHaveProperty('properties.lastPurchase', nullableRef('StockLastPurchaseDto'));
    expect(schemas.StockPhotoLinksDto).toBeDefined();
    expect(schemas.StockLastPurchaseDto).toBeDefined();
  });

  it('выдаёт страницу с верхним пределом 10000 и расширяет lookup только при доступе к заявкам', async () => {
    const q = { zoneId: ownZone, limit: 15000, search: article, status: 'ordered', noGrade: 1,
      pipeLength: 6000, wash: 0, catalogFacets: 1 };
    const page = (await http().get(itemsPath).set(authHeader(manager)).query(q).expect(200)).body;
    expect(page).toMatchObject({ total: 1, page: 1, limit: 10000, counts: { ordered: 1 },
      catalogFacets: { family: expect.any(Array) }, warehouseId: expect.any(String), warehouseName: expect.any(String),
      items: [{ article, ordered: 3, washed: false, dims: { length: 6000 }, countMode: 'single' }] });
    await http().get(itemsPath).set(authHeader(manager)).query({ ...q, wash: 1 }).expect(200, {
      ...page, total: 0, items: [], counts: { all: 0, ok: 0, low: 0, none: 0, reserved: 0, ordered: 0 },
      catalogFacets: { family: [], type: [], thread: [], length: [], pitch: [], standard: [] },
    });
    const lookup = (token: string) => http().get(lookupPath).set(authHeader(token)).query({ zoneId: ownZone, catalog: 1 });
    const enhanced = (await lookup(manager).expect(200)).body.items;
    const ordinary = (await lookup(reader).expect(200)).body.items;
    expect(enhanced).toHaveLength(2);
    expect(enhanced).toEqual(expect.arrayContaining([
      expect.objectContaining({ article, standardRef: 'ГОСТ 8639-82',
        openPurchases: [{ status: 'ordered', paid: false, qty: 3, unit: 'м' }] }),
      expect.objectContaining({ article: plainArticle, photo: null, lastPurchase: null, metal: null, openPurchases: [] }),
    ]));
    const ordinaryPipe = ordinary.find((row: { article: string }) => row.article === article);
    expect(ordinary).toHaveLength(2);
    expect(ordinaryPipe).toMatchObject({ article, unit: 'м' });
    expect(ordinaryPipe).not.toHaveProperty('standardRef');
    expect(ordinaryPipe).not.toHaveProperty('openPurchases');
    const { body: plainPage } = await http().get(itemsPath).set(authHeader(manager))
      .query({ zoneId: ownZone, search: plainArticle }).expect(200);
    expect(plainPage.items).toMatchObject([{ article: plainArticle, metal: null }]);
  });

  it('сохраняет JSON-ошибки для неверного фильтра, отсутствующего входа и чужой зоны', async () => {
    const cases = [
      [http().get(itemsPath).set(authHeader(admin)).query({ sort: 'unsupported' }), 400],
      [http().get(itemsPath).set(authHeader(admin)).query({ availability: 'unsupported' }), 400],
      [http().get(lookupPath).set(authHeader(admin)).query({ zoneId: String(new Types.ObjectId()) }), 400],
      [http().get(itemsPath), 401],
      [http().get(lookupPath), 401],
      [http().get(itemsPath).set(authHeader(manager)).query({ zoneId: otherZone }), 403],
      [http().get(lookupPath).set(authHeader(reader)).query({ zoneId: otherZone, catalog: 1 }), 403],
    ] as const;
    for (const [req, status] of cases) {
      const { body } = await req.expect('Content-Type', /json/).expect(status);
      expect(body).toMatchObject({ statusCode: status, timestamp: expect.any(String),
        method: 'GET', path: expect.stringMatching(/^\/api\/stock\/(items|lookup)/), message: expect.any(String) });
      expect(body).not.toHaveProperty('items');
    }
  });
});
