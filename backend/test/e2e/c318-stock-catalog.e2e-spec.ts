import request from 'supertest';
import { Types } from 'mongoose';
import { StockCoreService } from '../../src/modules/stock/stock-core.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { assertC318TestDb } from '../setup/c318-db';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C318 — поиск и каскад Остатков по HTTP', () => {
  let ctx: TestContext;
  let admin: string, manager: string, ownCategory: string, pipeCategory: string, ownZone: string, foreignZone: string;
  const http = () => request(ctx.app.getHttpServer());
  const get = (query: Record<string, unknown>, access = manager) => http().get('/api/stock/items').set(authHeader(access)).query(query);

  beforeAll(async () => {
    assertC318TestDb(process.env.MONGO_DB_TEST, process.env.MONGO_URI);
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const db = ctx.connection.db!;
    const wh = await ctx.module.get(StockCoreService).defaultWarehouse();
    const own = new Types.ObjectId(), foreign = new Types.ObjectId(), pipe = new Types.ObjectId();
    ownCategory = String(own);
    pipeCategory = String(pipe);
    await db.collection('categories').insertMany([
      { _id: own, name: 'Метизы C318', slug: 'c318-fasteners', skuPrefix: 'C318F', type: 'material', deletedAt: null },
      { _id: foreign, name: 'Метизы чужого склада C318', slug: 'c318-foreign', skuPrefix: 'C318X', type: 'material', deletedAt: null },
      { _id: pipe, name: 'Труба C318', slug: 'c318-pipes', skuPrefix: 'C318P', type: 'material', deletedAt: null },
    ]);
    ownZone = (await http().post('/api/stockzones').set(authHeader(admin))
      .send({ name: 'Метизы C318', categoryIds: [ownCategory, pipeCategory], isDefault: true }).expect(201)).body.id;
    foreignZone = (await http().post('/api/stockzones').set(authHeader(admin))
      .send({ name: 'Метизы чужого склада C318', categoryIds: [String(foreign)] }).expect(201)).body.id;
    const role = (await http().post('/api/roles').set(authHeader(admin))
      .send({ label: 'Кладовщик C318', baseRole: 'manager', warehouseIds: [ownZone] }).expect(201)).body.name;
    const account = { username: 'test-c318-stock', password: 'synthetic-c318-local-pass' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...account, role }).expect(201);
    manager = (await http().post('/api/auth/login').send(account).expect(200)).body.access;

    const fixtures = [
      ...[...Array.from({ length: 42 }, (_, i) => i + 11), 300].map(length => ({
        article: `C318-B-${length}`, name: `Болт шестигранный М10×${length}, DIN 933`,
        ...(length === 30 ? { dimensions: [{ type: 'diameter', value: 10 }] } : {}),
      })),
      { article: 'C318-N-A', name: 'Гайка самоконтрящаяся М10×1,25 ГОСТ 5927-70' },
      { article: 'C318-N-B', name: 'Гайка самоконтрящаяся М10×1,25 ГОСТ 5927-70' },
      { article: 'C318-N-C', name: 'Гайка шестигранная M10 DIN 934' },
      { article: 'C318-N-X', name: 'Гайка без остатка М10 DIN 935' },
      { article: 'C318-N-100', name: 'Гайка M100 DIN 934' },
      { article: 'C318-N-10DEC', name: 'Гайка M10,5 DIN 934' },
      { article: 'C318-N-REF', name: 'Гайка M12', standardRef: 'DIN 6334' },
      { article: 'C318-N-14A', name: 'Гайка M14', typeName: 'Гайка низкая A', standardRef: 'DIN 934A' },
      { article: 'C318-N-14B', name: 'Гайка M14', typeName: 'Гайка низкая А', standardRef: 'DIN 934А' },
      { article: 'C318-N-FOREIGN', name: 'Гайка чужая М10 DIN 345', categoryId: foreign },
      { article: 'C318-P-CUT', name: 'Труба профильная, обрезок', categoryId: pipe, materialKind: 'raw', assortment: 'Труба 40х20х2' },
      { article: 'C318-P-6000', name: 'Труба профильная', categoryId: pipe, materialKind: 'raw', assortment: 'Труба 40х20х2', dimensions: [{ type: 'length', value: 6000 }] },
      { article: 'C318-P-STAINLESS', name: 'Труба нержавеющая, обрезок', categoryId: pipe, materialKind: 'raw', assortment: 'Труба 40х20х2' },
    ].map(row => ({ _id: new Types.ObjectId(), categoryId: own, unit: 'шт', materialKind: 'fastener', deletedAt: null, ...row, sku: row.article }));
    await db.collection('materials').insertMany(fixtures);
    await db.collection('storageitems').insertMany(fixtures.filter(row => row.article !== 'C318-N-X').map(row => ({
      materialId: row._id, warehouseId: wh._id, quantity: 3, minQuantity: 0, reservedQty: 0, deletedAt: null,
    })));
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('проверяет точный контур C318, в том числе URI с учётными данными', () => {
    const database = 'datacore-test-c318-fixture';
    const uri = `mongodb://fixture:synthetic@127.0.0.1:21567/${database}?authSource=admin&directConnection=true&replicaSet=rs0`;
    expect(() => assertC318TestDb(database, uri)).not.toThrow();
    expect(() => assertC318TestDb(database, uri.replace('127.0.0.1', 'localhost'))).toThrow(/IPv4 loopback/);
    expect(() => assertC318TestDb(database, uri.replace(database, 'datacore'))).toThrow(/одноразовая БД/);
    expect(() => assertC318TestDb(database, uri.replace('21567', '27118'))).toThrow(/IPv4 loopback/);
    expect(() => assertC318TestDb(database, uri.replace('directConnection=true', 'directConnection=false'))).toThrow(/IPv4 loopback/);
    expect(() => assertC318TestDb(database, uri + '&directConnection=true')).toThrow(/IPv4 loopback/);
    expect(() => assertC318TestDb(database, uri + '&replicaSet=rs0')).toThrow(/IPv4 loopback/);
    expect(() => assertC318TestDb(database, uri.replace('replicaSet=rs0', 'replicaSet=rs1'))).toThrow(/IPv4 loopback/);
  });

  it('показывает группы по полному отбору, сохраняет варианты и права на следующей странице', async () => {
    const q = { search: 'М10', categoryId: ownCategory, catalogFacets: '1', status: 'ok', availability: 'in', limit: 30, zoneId: ownZone };
    const first = (await get(q).expect(200)).body;
    const second = (await get({ ...q, page: 2 }).expect(200)).body;
    expect(first).toMatchObject({ total: 46, page: 1, catalogFacets: { family: [{ id: 'bolt', count: 43 }, { id: 'nut', count: 3 }] } });
    expect(first.items).toHaveLength(30);
    expect(second.items).toHaveLength(16);
    expect(second.catalogFacets).toEqual(first.catalogFacets);
    await get({ ...q, zoneId: foreignZone }).expect(403);
    const foreign = (await get({ ...q, categoryId: '', zoneId: foreignZone }, admin).expect(200)).body;
    expect(foreign).toMatchObject({ total: 1, catalogFacets: { family: [{ id: 'nut', count: 1 }] } });
    expect(foreign.items[0].article).toBe('C318-N-FOREIGN');
    const legacy = (await get({ ...q, catalogFacets: undefined }).expect(200)).body;
    expect(legacy).not.toHaveProperty('catalogFacets');
    expect(legacy.counts.all).toBe(47);
    expect(first.counts.all).toBe(46);
  });

  it('два пути к гайке М10 совпадают, после стандарта возможна смена семейства', async () => {
    const q = { categoryId: ownCategory, catalogFacets: '1', availability: 'in' };
    const byFamily = (await get({ ...q, catalogFamily: 'nut', catalogThread: 'M10' }).expect(200)).body;
    const bySearch = (await get({ ...q, search: 'М10', catalogFamily: 'nut' }).expect(200)).body;
    const byWords = (await get({ ...q, search: 'гайки м 10' }).expect(200)).body;
    const ids = (body: { items: { id: string }[] }) => body.items.map(row => row.id);
    expect(ids(byFamily)).toEqual(ids(bySearch));
    expect(ids(byFamily)).toEqual(ids(byWords));
    expect(new Set(ids(byWords)).size).toBe(3);
    expect(byFamily.catalogFacets.length).toEqual([]);
    expect(byFamily.catalogFacets.standard).toHaveLength(2);
    expect(byFamily.catalogFacets.standard).toEqual(expect.arrayContaining([
      { id: 'DIN 934', label: 'DIN 934', count: 1 },
      { id: 'ГОСТ 5927-70', label: 'ГОСТ 5927-70', count: 2 },
    ]));
    const picked = (await get({ ...q, catalogFamily: 'nut', catalogThread: 'M10', catalogStandard: 'ГОСТ 5927-70' }).expect(200)).body;
    expect(picked.items.map((row: { article: string }) => row.article).sort()).toEqual(['C318-N-A', 'C318-N-B']);
    expect(picked.counts).toMatchObject({ all: 2, ok: 2, none: 0 });
    expect(picked.catalogFacets.family.find((row: { id: string }) => row.id === 'bolt')).toEqual({ id: 'bolt', label: 'Болты и анкеры', count: 43 });
    const changed = (await get({ ...q, catalogFamily: 'bolt', catalogThread: 'M10' }).expect(200)).body;
    expect(changed.catalogFacets.length.map(({ id }: { id: string }) => Number(id))).toEqual([...Array.from({ length: 42 }, (_, i) => i + 11), 300]);
    const exact = (await get({ ...q, search: 'M10 x 30' }).expect(200)).body;
    expect(exact.items.map((row: { article: string }) => row.article)).toEqual(['C318-B-30']);
  });

  it('принимает точные специальные ключи трубы и диаметра без списка ID', async () => {
    const cut = (await get({ categoryId: pipeCategory, catalogPipe: 'rect|Труба 40х20х2|0' }).expect(200)).body;
    expect(cut.items.map((row: { article: string }) => row.article)).toEqual(['C318-P-CUT']);
    const whole = (await get({ categoryId: pipeCategory, catalogPipe: 'rect|Труба 40х20х2|6000' }).expect(200)).body;
    expect(whole.items.map((row: { article: string }) => row.article)).toEqual(['C318-P-6000']);
    const diameter = (await get({ categoryId: ownCategory, catalogDiameter: '10' }).expect(200)).body;
    expect(diameter.items.map((row: { article: string }) => row.article)).toEqual(['C318-B-30']);
  });

  it('передаёт отдельный стандарт нетрубной позиции только в разрешённой витрине', async () => {
    const lookup = (catalog?: string) => http().get('/api/stock/lookup').set(authHeader(admin))
      .query(catalog ? { catalog } : {});
    const plain = (await lookup().expect(200)).body.items;
    const enhanced = (await lookup('1').expect(200)).body.items;
    expect(plain.find(({ article }: { article: string }) => article === 'C318-N-REF')).not.toHaveProperty('standardRef');
    expect(enhanced.find(({ article }: { article: string }) => article === 'C318-N-REF'))
      .toMatchObject({ name: 'Гайка M12', standardRef: 'DIN 6334' });
  });

  it('объединяет совпадающие типы и стандарты с похожими буквами, сохраняя обе позиции', async () => {
    const q = { search: 'М14', categoryId: ownCategory, catalogFacets: '1', availability: 'in', limit: 1 };
    const result = (await get(q).expect(200)).body;
    expect(result.catalogFacets.standard.map(({ count }: { count: number }) => count)).toEqual([2]);
    expect(result.catalogFacets.type.map(({ count }: { count: number }) => count)).toEqual([2]);
    for (const suffix of ['A', 'А']) {
      const selected = (await get({ ...q, limit: 10, catalogStandard: 'DIN 934' + suffix,
        catalogType: 'гайка низкая ' + suffix.toLowerCase() }).expect(200)).body;
      expect(selected.total).toBe(2);
      expect(selected.counts).toMatchObject({ all: 2, ok: 2 });
      expect(selected.items.map(({ article }: { article: string }) => article).sort()).toEqual(['C318-N-14A', 'C318-N-14B']);
    }
  });
});
