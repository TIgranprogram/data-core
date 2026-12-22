import request from 'supertest';
import { Workbook } from 'exceljs';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { assertC318TestDb } from '../setup/c318-db';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C318 — каталог поставщиков: подбор по всей доступной выборке', () => {
  let ctx: TestContext | undefined;
  let admin: string, manager: string, noMoney: string;
  const ids = {
    own: new Types.ObjectId(), foreign: new Types.ObjectId(), pipe: new Types.ObjectId(),
    supplier: new Types.ObjectId(), secondSupplier: new Types.ObjectId(), linked: new Types.ObjectId(),
    tube: new Types.ObjectId(),
  };
  const path = '/api/supply/catalog/items';
  const http = () => request(ctx!.app.getHttpServer());
  const get = async (q: Record<string, unknown>, access = manager) =>
    (await http().get(path).set(authHeader(access)).query(q).expect(200)).body;
  const articles = (page: { items: { article: string }[] }) => page.items.map(row => row.article);
  const opt = { catalogFacets: '1' };

  beforeAll(async () => {
    assertC318TestDb(process.env.MONGO_DB_TEST, process.env.MONGO_URI);
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const db = ctx.connection.db!;
    await db.collection('categories').insertMany([
      { _id: ids.own, name: 'Метизы C318', type: 'material', slug: 's318-own', skuPrefix: 'S318O', deletedAt: null },
      { _id: ids.foreign, name: 'Отдельный склад C318', type: 'material', slug: 's318-other', skuPrefix: 'S318X', deletedAt: null },
      { _id: ids.pipe, name: 'Профильная труба C318', type: 'material', slug: 's318-pipe', skuPrefix: 'S318P', deletedAt: null },
    ]);
    const zone = await http().post('/api/stockzones').set(authHeader(admin))
      .send({ name: 'Зона каталога C318', categoryIds: [String(ids.own), String(ids.pipe)] }).expect(201);
    const role = await http().post('/api/roles').set(authHeader(admin))
      .send({ label: 'Кладовщик каталога C318', baseRole: 'manager', warehouseIds: [zone.body.id] }).expect(201);
    const person = { username: 'test-c318-supplier', password: 'synthetic-c318-local-pass' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...person, role: role.body.name }).expect(201);
    manager = (await http().post('/api/auth/login').send(person).expect(200)).body.access;
    const limited = await http().post('/api/roles').set(authHeader(admin))
      .send({ label: 'Каталог C354 без сумм', baseRole: 'manager', appSections: ['suppliercatalog'],
        money: false, warehouseIds: [zone.body.id] }).expect(201);
    const observer = { ...person, username: 'test-c354-supplier' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...observer, role: limited.body.name }).expect(201);
    const login = await http().post('/api/auth/login').send(observer).expect(200);
    expect(login.body.user.canMoney).toBe(false);
    noMoney = login.body.access;
    const dims = [{ type: 'width', value: 40 }, { type: 'height', value: 20 }, { type: 'thickness', value: 2 }];
    await db.collection('materials').insertMany([
      { _id: ids.linked, categoryId: ids.own, name: 'Гайка М10', sku: 'SP318-LNK', article: 'SP318-LNK' },
      { categoryId: ids.own, name: 'Гайка М10 ISO 4032', sku: 'SP318-ISO', article: 'SP318-ISO' },
      { categoryId: ids.foreign, name: 'Гайка М10 ГОСТ 5927-70', sku: 'SP318-HM', article: 'SP318-HM' },
      { _id: ids.tube, categoryId: ids.pipe, name: 'Инвентарная заготовка', sku: 'SP318-LP', article: 'SP318-LP', dimensions: dims },
      { categoryId: ids.pipe, name: 'Заготовка для цеха', sku: 'SP318-MP', article: 'SP318-MP', dimensions: dims },
    ]);
    const base = { supplierId: ids.supplier, categoryId: ids.own, deletedAt: null };
    await db.collection('supplieritems').insertMany([
      ...Array.from({ length: 41 }, (_, i) => ({ ...base, article: `SP318-B-${i}`, name: `Болт М10×${i + 11} DIN 933`, priceHint: 20 + i })),
      { ...base, article: '000318A', name: 'Гайка М10 DIN 934', materialId: ids.linked, priceHint: 0 },
      { ...base, article: '000318B', name: 'Гайка М10×1,25 ГОСТ 5927-70', materialId: ids.linked, priceHint: 10 },
      { ...base, article: '000318C', name: 'Гайка М10 DIN 935', supplierId: ids.secondSupplier },
      { ...base, article: 'SP318-N100', name: 'Гайка М100 DIN 934' },
      { ...base, article: 'SP318-B300', name: 'Болт М10×300 DIN 933' },
      { ...base, article: 'SP318-DELETED', name: 'Гайка М10 DIN 934 ИЗ КОРЗИНЫ', deletedAt: new Date() },
      { ...base, article: 'SP318-HIDDEN', name: 'Гайка М10 DIN 699', categoryId: ids.foreign },
      { ...base, article: 'SP318-OP', name: 'Позиция трубы поставщика', categoryId: ids.pipe, materialId: ids.tube },
    ]);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('считает все страницы и сохраняет строки вариантов одного материала', async () => {
    const q = { ...opt, view: 'all', search: 'М10', categoryId: String(ids.own), limit: 30 };
    const first = await get(q);
    const next = await get({ ...q, page: 2 });
    expect(first.total).toBe(46);
    expect(first.items).toHaveLength(30);
    expect(next.items).toHaveLength(16);
    expect(first.catalogFacets).toEqual(next.catalogFacets);
    expect(first.catalogFacets.family).toEqual([
      { id: 'bolt', label: 'Болты и анкеры', count: 42 }, { id: 'nut', label: 'Гайки', count: 4 },
    ]);
    const selected = await get({ ...q, catalogFamily: 'nut' });
    for (const search of ['гайки М10', 'М10 гайка', 'гайка M 10']) {
      expect(articles(await get({ ...q, search }))).toEqual(articles(selected));
    }
    expect(articles(selected).sort()).toEqual(['000318A', '000318B', '000318C', 'SP318-ISO']);
    expect(selected.catalogFacets.length).toEqual([]);
    expect(selected.catalogFacets.pitch).toContainEqual({ id: '1.25', label: '1,25', count: 1 });
    expect(articles(await get({ ...q, search: 'М10 х 30' }))).toEqual(['SP318-B-19']);
    expect(articles(await get({ ...q, search: '000318B' }))).toEqual(['000318B']);
    expect(articles(await get({ ...q, catalogFamily: 'nut', catalogStandard: 'DIN 934' }))).toEqual(['000318A']);
  });

  it('применяет поставщика, цену, права и режим выдачи до счётчиков', async () => {
    const q = { ...opt, search: 'гайка М10', sort: 'price' };
    const supplier = await get({ ...q, supplierId: String(ids.supplier), limit: 1 });
    expect(supplier.total).toBe(2);
    expect(articles(supplier)).toEqual(['000318A']);
    expect(supplier.items[0].priceHint).toBe(0);
    expect(supplier.items[0]).not.toHaveProperty('kind');
    expect(articles(await get({ ...q, supplierId: String(ids.supplier), limit: 1, page: 2 }))).toEqual(['000318B']);
    const noPrice = await get({ ...q, view: 'all', noPrice: '1' });
    expect(articles(noPrice)).toEqual(['000318C']);
    expect(noPrice.catalogFacets.family[0].count).toBe(1);
    expect(articles(await get({ ...q, view: 'all', supplierId: 'none' }))).toEqual(['SP318-ISO']);
    expect(articles(await get({ ...q, view: 'all' }, admin))).toEqual(expect.arrayContaining(['SP318-HIDDEN', 'SP318-HM']));
  });

  it('сохраняет старый режим, поиск по категории и точный структурный размер', async () => {
    const q = { view: 'all', sort: 'priceDate', categoryId: String(ids.own), limit: 20 };
    const old = await get(q);
    const { catalogFacets, ...current } = await get({ ...q, ...opt });
    expect(current).toEqual(old);
    expect(catalogFacets.family).toBeDefined();
    expect(articles(await get({ ...opt, view: 'all', search: 'Метизы C318' }))).toContain('SP318-ISO');
    const size = { ...opt, view: 'all', search: '40 x 20 x 2', categoryId: String(ids.pipe) };
    expect(articles(await get(size)).sort()).toEqual(['SP318-MP', 'SP318-OP']);
    expect(articles(await get({ ...size, search: '40x20x20' }))).toEqual([]);
  });

  async function exportSheet(access: string, query: Record<string, unknown>) {
    const result = await http().get('/api/supply/catalog/export').set(authHeader(access)).query(query).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const workbook = new Workbook();
    await workbook.xlsx.load(result.body);
    expect(workbook.worksheets).toHaveLength(1);
    return workbook.worksheets[0];
  }

  const exportQuery = { ...opt, view: 'all', search: 'гайка м10', catalogFamily: 'nut',
    supplierId: String(ids.supplier), page: 2, limit: 1 };

  it('выгружает только предложения из того же отбора, независимо от страницы списка', async () => {
    const sheet = await exportSheet(manager, exportQuery);
    expect(sheet.rowCount).toBe(3);
    expect([sheet.getCell('A2').value, sheet.getCell('A3').value]).toEqual(['000318A', '000318B']);
    expect(sheet.getCell('E2').value).toBe(0);
    expect(sheet.getCell('E3').value).toBe(10);
  });

  it('C354: без денег выгружает только доступные предложения без колонок цены и её даты', async () => {
    const full = await exportSheet(manager, exportQuery);
    for (const query of [exportQuery, { supplierId: String(ids.supplier), search: '000318' }, { supplierId: 'none' }]) {
      const sheet = await exportSheet(noMoney, query);
      expect(sheet.columnCount).toBe(11);
      expect(sheet.rowCount).toBe(query.supplierId === 'none' ? 1 : 3);
      for (let i = 1; i <= sheet.rowCount; i++) {
        const original = full.getRow(i);
        const expected = [1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13].map(n => original.getCell(n).value);
        expect(Array.from({ length: 11 }, (_, n) => sheet.getCell(i, n + 1).value)).toEqual(expected);
      }
    }
  });

  it('на 2400 предложениях возвращает 30 строк и считает группы целиком', async () => {
    const categoryId = new Types.ObjectId();
    const db = ctx!.connection.db!;
    await db.collection('categories').insertOne({
      _id: categoryId, name: 'Производительность С318', type: 'material', slug: 's318-sample', skuPrefix: 'S318S',
    });
    await db.collection('supplieritems').insertMany(Array.from({ length: 2400 }, (_, i) => ({
      categoryId, supplierId: ids.supplier, article: `SP318-LOAD-${i}`, priceHint: (i % 7) * 10,
      name: i % 2 ? 'Болт М10×30 DIN 933' : 'Гайка М10 DIN 934',
    })));
    const q = { categoryId: String(categoryId), supplierId: String(ids.supplier), limit: 30, page: 10, sort: 'price' };
    const measure = async (filters: Record<string, unknown>) => {
      const start = performance.now();
      const startHeap = process.memoryUsage().heapUsed;
      let peakHeap = startHeap;
      const sample = setInterval(() => { peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed); }, 5);
      try {
        const result = await get(filters, admin);
        peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
        return { result, ms: Math.round(performance.now() - start), heapKiB: Math.round((peakHeap - startHeap) / 1024) };
      } finally { clearInterval(sample); }
    };
    const old = await measure(q);
    const current = await measure({ ...q, ...opt });
    expect(articles(current.result)).toEqual(articles(old.result));
    expect(current.result.items).toHaveLength(30);
    expect(current.result.total).toBe(2400);
    expect(current.result.catalogFacets.family.map((group: { count: number }) => group.count)).toEqual([1200, 1200]);
    console.info(`C318 supplier 2400 offers: legacy ${old.ms} ms +${old.heapKiB} KiB sampled heap; opt-in ${current.ms} ms +${current.heapKiB} KiB sampled heap`);
  });
});
