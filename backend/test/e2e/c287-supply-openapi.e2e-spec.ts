import { SwaggerModule } from '@nestjs/swagger';
import { Workbook } from 'exceljs';
import { Types } from 'mongoose';
import request from 'supertest';
import { SupplyModule } from '../../src/modules/supply/supply.module';
import { buildSwaggerConfig } from '../../src/swagger.config';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const catalogPath = '/api/supply/catalog/items';
const exportPath = '/api/supply/catalog/export';
const requestPath = '/api/supply/requests/';
const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('C287 — каталог, Excel и PATCH заявки в OpenAPI и HTTP', () => {
  let ctx: TestContext;
  let admin: string;
  let reader: string;
  const supplierId = new Types.ObjectId();
  const requestId = new Types.ObjectId();
  const http = () => request(ctx.app.getHttpServer());

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const login = { username: 'test-c287-api-reader', password: 'synthetic-only-c287-supply' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...login, role: 'user' }).expect(201);
    reader = (await http().post('/api/auth/login').send(login).expect(200)).body.access;
    const db = ctx.connection.db!;
    const second = new Types.ObjectId();
    await db.collection('supplieritems').insertMany([
      { supplierId, article: 'C287-A', name: 'Учебная деталь A', unit: 'шт', deletedAt: null },
      { supplierId, article: 'C287-B', name: 'Учебная деталь B', unit: 'шт', priceHint: 125, deletedAt: null },
      { supplierId: second, article: 'C287-C', name: 'Учебная деталь другого поставщика', unit: 'шт', deletedAt: null },
    ]);
    await db.collection('supplyrequests').insertOne({
      _id: requestId, title: 'Несвязанная заявка C287', unit: 'шт', qty: 7, status: 'requested', deletedAt: null,
    });
  });

  afterAll(async () => { await ctx?.cleanup(); });

  it('публикует схемы страницы каталога, бинарного файла, обновлённой заявки и ошибку STALE', () => {
    const doc = SwaggerModule.createDocument(ctx.app, buildSwaggerConfig(), { include: [SupplyModule] });
    const catalog = doc.paths[catalogPath].get!;
    const exportOp = doc.paths[exportPath].get!;
    const patch = doc.paths[requestPath + '{id}'].patch!;
    expect(catalog.parameters).toEqual(expect.arrayContaining(
      ['sort', 'dir', 'withParts'].map(name => expect.objectContaining({ name, in: 'query' })),
    ));
    expect(exportOp.parameters).toEqual(expect.arrayContaining(
      ['supplierId', 'categoryId', 'materialId', 'search', 'unmatched', 'noPrice', 'stale']
        .map(name => expect.objectContaining({ name, in: 'query' })),
    ));
    expect(catalog.responses[200]).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/SupplierCatalogPageDto' } } },
    });
    expect(exportOp.responses[200]).toMatchObject({
      headers: { 'Content-Disposition': expect.any(Object) },
      content: { [xlsx]: { schema: { type: 'string', format: 'binary' } } },
    });
    expect(patch.responses[200]).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/SupplyRequestPatchResultDto' } } },
    });
    expect(patch.responses[409]).toMatchObject({
      content: { 'application/json': { examples: { stale: { value: { code: 'STALE' } } } } },
    });
    for (const [operation, statuses] of [[catalog, [401, 403]], [exportOp, [401, 403]], [patch, [400, 401, 403, 404]]] as const) {
      expect(operation.security).toContainEqual({ bearer: [] });
      for (const status of statuses) expect(operation.responses[status]).toMatchObject({
        content: { 'application/json': { schema: { $ref: '#/components/schemas/HttpErrorResponseDto' } } },
      });
    }
  });

  it('возвращает страницу, а выгрузка XLSX учитывает фильтры и сохраняет имя файла', async () => {
    const query = { supplierId: String(supplierId), noPrice: 1, search: 'Учебная' };
    const page = (await http().get(catalogPath).set(authHeader(admin)).query(query).expect(200)).body;
    expect(page).toMatchObject({ total: 1, page: 1, limit: 100, items: [{ article: 'C287-A', priceHint: null }] });
    const exportResult = await http().get(exportPath).set(authHeader(admin)).query(query)
      .buffer(true).parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect('Content-Type', new RegExp(xlsx.replaceAll('.', '\\.')))
      .expect('Content-Disposition', /attachment; filename\*=UTF-8''.+\.xlsx/).expect(200);
    const workbook = new Workbook();
    await workbook.xlsx.load(exportResult.body);
    const sheet = workbook.worksheets[0];
    expect(sheet.rowCount).toBe(2);
    expect(sheet.getCell('A2').value).toBe('C287-A');
    await http().get(catalogPath).expect(401);
    await http().get(exportPath).expect(401);
  });

  it('отличает успешную правку заявки от STALE, неверного тела и отказов доступа', async () => {
    const url = requestPath + requestId;
    const initial = { expectedQty: 7, qty: 8 };
    const updated = (await http().patch(url).set(authHeader(admin)).send(initial).expect(200)).body;
    expect(updated).toMatchObject({ id: String(requestId), qty: 8, title: 'Несвязанная заявка C287' });
    expect(updated).not.toHaveProperty('expectedQty');
    const stale = (await http().patch(url).set(authHeader(admin)).send({ ...initial, qty: 9 }).expect(409)).body;
    expect(stale).toMatchObject({ statusCode: 409, code: 'STALE', method: 'PATCH' });
    await http().patch(url).set(authHeader(admin)).send({ expectedQty: 8 }).expect(400);
    await http().patch(url).send(initial).expect(401);
    await http().patch(url).set(authHeader(reader)).send(initial).expect(403);
    await http().patch(requestPath + new Types.ObjectId()).set(authHeader(admin)).send(initial).expect(404);
    const fresh = await http().get(url).set(authHeader(admin)).expect(200);
    expect(fresh.body.qty).toBe(8);
  });
});
