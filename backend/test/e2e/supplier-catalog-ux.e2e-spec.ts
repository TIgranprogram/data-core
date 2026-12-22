import { Workbook } from 'exceljs';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin, type AuthTokens } from '../setup/admin.fixture';

/** Каталог поставщиков: фото позиции, дерево категорий, сортировка. */
describe('Supplier catalog UX', () => {
  let ctx: TestContext | undefined;
  let app: INestApplication;
  let token: AuthTokens;
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token.access);
  const root = new Types.ObjectId(), child = new Types.ObjectId(), sup = new Types.ObjectId(), photo = new Types.ObjectId();
  const ids: Types.ObjectId[] = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; token = await loginAsAdmin(app);
    for (const c of ['supplieritems', 'categories', 'photos']) await db().collection(c).deleteMany({});
    await db().collection('categories').insertMany([{ _id: root, name: 'Металл', skuPrefix: 'SCU1', type: 'material', slug: 'scu-metal', kind: 'material' }, { _id: child, name: 'Трубы', skuPrefix: 'SCU2', type: 'material', slug: 'scu-pipes', kind: 'material', parentId: root }]);
    await db().collection('photos').insertOne({ _id: photo, storageUrl: '/uploads/p.jpg' });
    const base = { supplierId: sup, deletedAt: null, priceHistory: [] };
    await db().collection('supplieritems').insertMany([
      { ...base, _id: ids[0], article: 'A', name: 'Труба', categoryId: child, priceHint: 300, priceDate: new Date('2026-01-01'), photoUrl: 'http://x/p.png' },
      { ...base, _id: ids[1], article: 'B', name: 'Лист', categoryId: root, priceHint: 100, priceDate: new Date('2026-05-01') },
      { ...base, _id: ids[2], article: 'C', name: 'Прочее', priceHint: 200, priceDate: new Date('2026-03-01') },
    ]);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('counts: дерево со счётчиком по поддереву и «Без категории»', async () => {
    const r = (await http().get('/api/supply/catalog/counts').set(auth()).expect(200)).body;
    expect(r.noCategory).toBe(1);
    expect(r.categories.find((c: { id: string }) => c.id === String(root))).toMatchObject({ parentId: null, count: 2, own: 1 });
    expect(r.categories.find((c: { id: string }) => c.id === String(child))).toMatchObject({ parentId: String(root), count: 1 });
  });

  it('фильтр categoryId: с потомками; none — без категории', async () => {
    const q = async (v: string) => (await http().get(`/api/supply/catalog/items?categoryId=${v}`).set(auth()).expect(200)).body.items.map((i: { article: string }) => i.article).sort();
    expect(await q(String(root))).toEqual(['A', 'B']);
    expect(await q(String(child))).toEqual(['A']);
    expect(await q('none')).toEqual(['C']);
  });

  it('сортировка по цене и дате цены', async () => {
    const q = async (s: string) => (await http().get(`/api/supply/catalog/items?${s}`).set(auth()).expect(200)).body.items.map((i: { article: string }) => i.article);
    expect(await q('sort=price')).toEqual(['B', 'C', 'A']);
    expect(await q('sort=price&dir=desc')).toEqual(['A', 'C', 'B']);
    expect(await q('sort=priceDate&dir=desc')).toEqual(['B', 'C', 'A']);
    expect(await q('view=offers&sort=-price')).toEqual(['A', 'C', 'B']);
    expect(await q('sort=-priceDate')).toEqual(['B', 'C', 'A']);
  });

  it('фото: добавить, thumb/photos в ответе, убрать; thumb запасом — photoUrl', async () => {
    const id = String(ids[0]);
    const before = (await http().get('/api/supply/catalog/items?search=Труба').set(auth()).expect(200)).body.items[0];
    expect(before).toMatchObject({ photos: [], thumb: 'http://x/p.png' });
    await http().post(`/api/supply/catalog/items/${id}/photos`).set(auth()).send({ photoId: String(new Types.ObjectId()) }).expect(404);
    const r = await http().post(`/api/supply/catalog/items/${id}/photos`).set(auth()).send({ photoId: String(photo) }).expect(200);
    expect(r.body.photos).toEqual([{ id: String(photo), url: '/uploads/p.jpg', thumb: '/uploads/p.jpg' }]);
    expect(r.body.thumb).toBe('/uploads/p.jpg');
    const d = await http().delete(`/api/supply/catalog/items/${id}/photos/${photo}`).set(auth()).expect(200);
    expect(d.body.photos).toEqual([]);
  });

  it('квадратные, прямоугольные и нержавеющие трубы: одинаковый отбор в списке, счётчиках и Excel', async () => {
    const categoryId = new Types.ObjectId(), square = new Types.ObjectId();
    const dimensions = (width: number, height: number) => [{ type: 'width', value: width }, { type: 'height', value: height }, { type: 'thickness', value: 2 }];
    await db().collection('categories').insertOne({ _id: categoryId, name: 'Профильная труба', type: 'material', kind: 'material', skuPrefix: 'E2PIPE', slug: 'e2pipe' });
    await db().collection('materials').insertMany([
      { _id: square, categoryId, article: 'М-КВ', name: 'Профиль 50×50×2', dimensions: dimensions(50, 50), materialGrade: 'AISI 304' },
      { categoryId, article: 'М-ПР', name: 'Труба 60×30×2', dimensions: dimensions(60, 30) },
    ]);
    await db().collection('supplieritems').insertMany([
      { supplierId: sup, article: 'П-КВ', name: 'Каталожный номер 111', categoryId, materialId: square },
      { supplierId: sup, article: 'П-20', name: 'Труба профильная 20×20×2', categoryId },
    ]);
    const counts = (await http().get('/api/supply/catalog/counts').set(auth()).expect(200)).body;
    const cases = [['pipe:square:stainless', 'П-КВ'], ['pipe:rect', 'М-ПР'], ['pipe:square', 'П-20']];
    for (const [id, article] of cases) {
      expect(counts.pipeCategories).toContainEqual(expect.objectContaining({ id, count: 1, noSupplier: article === 'М-ПР' ? 1 : 0 }));
      expect(counts.suppliers.find((s: { id: string }) => s.id === String(sup)).pipeCounts[id]).toBe(article === 'М-ПР' ? 0 : 1);
      const page = (await http().get('/api/supply/catalog/items').query({ view: 'all', categoryId: id }).set(auth()).expect(200)).body;
      expect(page.total).toBe(1);
      expect(page.items[0].article).toBe(article);
    }
    const legacy = (await http().get('/api/supply/catalog/items').query({ view: 'all', categoryId: String(categoryId) }).set(auth()).expect(200)).body;
    expect(legacy.total).toBe(3);
    const file = await http().get('/api/supply/catalog/export').query({ categoryId: cases[0][0] }).set(auth()).buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
    await db().collection('materials').insertOne({
      categoryId, article: 'М-НЕРЖ', name: 'Заготовка для цеха', dimensions: dimensions(50, 50), materialGrade: 'AISI 304',
    });
    const sized = (await http().get('/api/supply/catalog/items').query({ view: 'all', categoryId: 'pipe:square:stainless', search: '50x50x2' }).set(auth()).expect(200)).body;
    expect(sized.items.map((row: {article: string}) => row.article).sort()).toEqual(['М-НЕРЖ', 'П-КВ']);
    const wb = new Workbook();
    await wb.xlsx.load(file.body);
    expect(wb.worksheets[0].rowCount).toBe(2);
    expect(wb.worksheets[0].getCell('A2').value).toBe('П-КВ');
  });

  it('цена 0 и дата из истории сортируются до пустых, страницы устойчивы при равных значениях', async () => {
    const categoryId = new Types.ObjectId(), supplierId = new Types.ObjectId();
    const [zero, low, twin, absent, bad, fallback] = Array.from({ length: 6 }, (_, index) =>
      new Types.ObjectId((10 + index).toString(16).padStart(24, '0')),
    );
    await db().collection('categories').insertOne({ _id: categoryId, name: 'Порядок цен', type: 'material', skuPrefix: 'E2SORT', slug: 'e2sort' });
    const base = { supplierId, categoryId };
    const first = new Date('2026-01-01'), last = new Date('2026-02-01');
    await db().collection('supplieritems').insertMany([
      { ...base, _id: zero, article: 'ZERO', name: 'A', priceHint: 0, priceDate: null },
      { ...base, _id: low, article: 'LOW', name: 'B', priceHint: 10, priceDate: first },
      { ...base, _id: twin, article: 'TWIN', name: 'B', priceHint: 10, priceDate: first },
      { ...base, _id: absent, article: 'ABSENT', name: 'D' },
      { ...base, _id: bad, article: 'BAD', name: 'E', priceHint: '5', priceDate: '2026-05-01' },
      { ...base, _id: fallback, article: 'FALLBACK', name: 'C', priceHint: null, priceHistory: [{ price: 20, date: last }] },
    ]);
    // Одинаковый _id в разных коллекциях не меняет страницы объединённой выдачи.
    await db().collection('materials').insertOne({ _id: absent, categoryId, article: 'MAT', name: 'D' });
    const cases = [
      { sort: 'price', dir: 'asc', offers: ['ZERO', 'LOW', 'TWIN', 'FALLBACK', 'ABSENT', 'BAD'] },
      { sort: 'price', dir: 'desc', offers: ['LOW', 'TWIN', 'ZERO', 'FALLBACK', 'ABSENT', 'BAD'] },
      { sort: 'priceDate', dir: 'asc', offers: ['LOW', 'TWIN', 'FALLBACK', 'ZERO', 'ABSENT', 'BAD'] },
      { sort: 'priceDate', dir: 'desc', offers: ['FALLBACK', 'LOW', 'TWIN', 'ZERO', 'ABSENT', 'BAD'] },
    ];
    type Row = { id: string; article: string; priceHint: number | null; priceDate: string | null };
    for (const { sort, dir, offers } of cases) {
      for (const route of [{}, { view: 'all', supplierId: String(supplierId) }, { view: 'all' }]) {
        const query = { categoryId: String(categoryId), ...route, sort, dir };
        const expected = 'view' in route && !('supplierId' in route)
          ? offers.flatMap((article) => article === 'ABSENT' ? ['MAT', article] : [article])
          : offers;
        const full = (await http().get('/api/supply/catalog/items').query(query).set(auth()).expect(200)).body;
        expect(full.total).toBe(expected.length);
        expect(full.items.map((row: Row) => row.article)).toEqual(expected);
        expect(full.items.find((row: Row) => row.article === 'ZERO').priceHint).toBe(0);
        expect(full.items.find((row: Row) => row.article === 'FALLBACK').priceDate).toBe(last.toISOString());
        expect(full.items.find((row: Row) => row.article === 'BAD')).toMatchObject({ priceHint: null, priceDate: null });
        const pages: string[] = [];
        for (let page = 1; page <= Math.ceil(expected.length / 2); page++) {
          const result = (await http().get('/api/supply/catalog/items').query({ ...query, limit: 2, page }).set(auth()).expect(200)).body;
          expect(result.total).toBe(expected.length);
          pages.push(...result.items.map((row: Row) => row.id));
        }
        expect(pages).toEqual(full.items.map((row: Row) => row.id));
        expect(new Set(pages).size).toBe(expected.length);
      }
    }

    const workbook = await http().get('/api/supply/catalog/export').query({ supplierId: 'none', categoryId: String(categoryId) })
      .set(auth()).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
    const wb = new Workbook();
    await wb.xlsx.load(workbook.body);
    expect(wb.worksheets[0].rowCount).toBe(1);
    expect(wb.worksheets[0].getCell('A1').value).toBe('Артикул поставщика*');
  });

  it('флаги цены и счётчики учитывают ноль, неверный тип и видимую дату из истории', async () => {
    const supplierId = new Types.ObjectId();
    const counts = async () => (await http().get('/api/supply/catalog/counts').set(auth()).expect(200)).body;
    const before = await counts();
    const fresh = new Date(), old = new Date(fresh.getTime() - 365 * 86400000);
    const base = { supplierId, name: 'Флаги стоимости C309', categoryId: child };
    await db().collection('supplieritems').insertMany([
      { ...base, article: 'FLAGS-FRESH-ZERO', priceHint: 0, priceDate: null, priceHistory: [{ price: 0, date: fresh }] },
      { ...base, article: 'FLAGS-OLD', priceHint: 10, priceHistory: [{ price: 10, date: old }] },
      { ...base, article: 'FLAGS-NODATE', priceHint: 15 },
      { ...base, article: 'FLAGS-TEXT', priceHint: '5', priceDate: fresh },
      { ...base, article: 'FLAGS-INF', priceHint: Infinity },
      { ...base, article: 'FLAGS-NOPRICE', priceHint: null, priceDate: old },
    ]);
    const query = { search: base.name, categoryId: String(root), view: 'all', supplierId: String(supplierId), sort: 'priceDate' };
    const filtered = async (flags: object) => (await http().get('/api/supply/catalog/items').query({ ...query, ...flags })
      .set(auth()).expect(200)).body.items.map((row: { article: string }) => row.article).sort();
    expect(await filtered({ stale: '1' })).toEqual(['FLAGS-NODATE', 'FLAGS-OLD']);
    expect(await filtered({ noPrice: '1' })).toEqual(['FLAGS-INF', 'FLAGS-NOPRICE', 'FLAGS-TEXT']);
    expect(await filtered({ noPrice: '1', stale: '1' })).toEqual([]);
    const after = await counts();
    expect(after).toMatchObject({ noPrice: before.noPrice + 3, stale: before.stale + 2 });
  });

  it('переезд и удаление между выбором страницы и чтением не раскрывают строки', async () => {
    const categories = db().collection('materials'), offers = db().collection('supplieritems');
    const [linked, moved, connected, linkedOffer, removedOffer, stableOffer] = Array.from({ length: 6 }, () => new Types.ObjectId());
    const supplierId = new Types.ObjectId();
    const name = 'Граница области C309';
    await categories.insertMany([
      { _id: linked, name, categoryId: child, article: 'RACE-LINK' },
      { _id: moved, name, categoryId: child, article: 'RACE-MOVED' },
      { _id: connected, name, categoryId: child, article: 'RACE-CONNECTED' },
    ]);
    await offers.insertMany([
      { _id: linkedOffer, name, categoryId: child, supplierId, article: 'RACE-LINKED-OFFER', materialId: linked, priceHint: 0 },
      { _id: removedOffer, name, categoryId: child, supplierId, article: 'RACE-REMOVED-OFFER', priceHint: 10 },
      { _id: stableOffer, name, categoryId: child, supplierId, article: 'RACE-STABLE-OFFER', priceHint: 20 },
    ]);
    const zone = (await http().post('/api/stockzones').set(auth())
      .send({ name: 'Зона прайсов C309', categoryIds: [String(child)] }).expect(201)).body;
    const role = (await http().post('/api/roles').set(auth())
      .send({ label: 'Прайсы C309', baseRole: 'manager', warehouseIds: [zone.id] }).expect(201)).body;
    const credentials = { username: 'catalog-c309-test', password: 'catalog-c309-local-only' };
    await http().post('/api/admin/users').set(auth()).send({ ...credentials, role: role.name }).expect(201);
    const keeper = authHeader((await http().post('/api/auth/login').send(credentials).expect(200)).body.access);
    const query = { search: name, sort: 'price', view: 'all' };
    const prior = (await http().get('/api/supply/catalog/items').query(query).set(keeper).expect(200)).body;
    expect(prior.items).toHaveLength(5);

    const native = Object.getPrototypeOf(offers) as typeof offers;
    const original = native.aggregate;
    let intervened = false;
    const hook = jest.spyOn(native, 'aggregate').mockImplementation(function (this: typeof offers, pipeline, options) {
      const cursor = original.call(this, pipeline, options);
      if (this.collectionName === 'supplieritems' && pipeline?.some((stage) => '$unionWith' in stage)) {
        const read = cursor.toArray.bind(cursor);
        jest.spyOn(cursor, 'toArray').mockImplementationOnce(async () => {
          const selected = await read();
          intervened = true;
          await categories.updateMany({ _id: { $in: [linked, moved] } }, { $set: { categoryId: root } });
          await offers.updateOne({ _id: removedOffer }, { $set: { deletedAt: new Date() } });
          await offers.insertOne({ supplierId, categoryId: child, materialId: connected, name, article: 'RACE-NEW-OFFER' });
          return selected;
        });
      }
      return cursor;
    });
    try {
      const after = (await http().get('/api/supply/catalog/items').query(query).set(keeper).expect(200)).body;
      expect(intervened).toBe(true);
      expect(after.total).toBe(prior.total);
      expect(after.items.map((row: { id: string }) => row.id)).toEqual([String(stableOffer)]);
    } finally { hook.mockRestore(); }

    const next = (await http().get('/api/supply/catalog/items').query({ ...query, view: 'offers' }).set(keeper).expect(200)).body;
    expect(next.items.map((row: { article: string }) => row.article)).toEqual(['RACE-STABLE-OFFER', 'RACE-NEW-OFFER']);
  });

  it('C354 менеджер без денег не получает исходную цену при предпросмотре смены группы', async () => {
    const role = (await http().post('/api/roles').set(auth()).send({
      label: 'Каталог без цен C354', baseRole: 'manager', appSections: ['requests', 'suppliercatalog'], money: false,
    }).expect(201)).body;
    const person = { username: 'test-c354-catalog', password: require('node:crypto').randomBytes(18).toString('hex') + 'Z1!' };
    await http().post('/api/admin/users').set(auth()).send({ ...person, role: role.name }).expect(201);
    const login = (await http().post('/api/auth/login').send(person).expect(200)).body;
    expect(login.user).toMatchObject({ baseRole: 'manager', role: role.name, canMoney: false });
    expect(role.warehouseIds ?? []).toHaveLength(0);
    const supplierId = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: supplierId, name: 'Поставщик C354', deletedAt: null });
    const row = { _id: new Types.ObjectId(), supplierId, article: 'C354-A', name: 'Шнур', unit: 'м',
      optGroup: 'Первая', priceHint: 147.25, deletedAt: null, priceDate: new Date(2026, 10, 1), priceHistory: [{ price: 147.25 }] };
    const catalog = db().collection('supplieritems');
    await catalog.insertOne(row);
    const book = new Workbook();
    const sheet = book.addWorksheet('Прайс');
    sheet.addRow(['Артикул поставщика', 'Название у поставщика', 'Ед. изм.', 'Группа']);
    sheet.addRow([row.article, row.name, row.unit, 'Вторая']);
    const file = Buffer.from(await book.xlsx.writeBuffer());
    const upload = (access: string, data: Buffer, preview = true) => http().post('/api/supply/catalog/import')
      .query({ supplierId: String(supplierId), preview: preview ? '1' : '0' })
      .set(authHeader(access)).attach('file', data, 'price.xlsx');
    const control = await upload(token.access, file).expect(200);
    expect(control.body.rows).toMatchObject([{ article: row.article, status: 'update', oldPrice: row.priceHint }]);
    const hidden = await upload(login.access, file).expect(200);
    expect(hidden.body.rows).toMatchObject([{ article: row.article, status: 'update', oldPrice: null, optGroup: 'Вторая' }]);

    sheet.getCell('E1').value = 'Цена';
    sheet.addRow(['C354-B', 'Кольцо', 'шт', 'Вторая', 0]);
    const priced = Buffer.from(await book.xlsx.writeBuffer());
    const imports = db().collection('catalog_imports');
    const before = await imports.countDocuments();
    for (const preview of [true, false]) {
      await upload(login.access, priced, preview).expect(403);
      expect(await catalog.findOne({ _id: row._id })).toEqual(row);
      expect(await catalog.countDocuments({ supplierId })).toBe(1);
      expect(await imports.countDocuments()).toBe(before);
    }
    await upload(login.access, file, false).expect(200);
    expect(await catalog.findOne({ _id: row._id })).toMatchObject({
      optGroup: 'Вторая', priceHint: row.priceHint, priceDate: row.priceDate, priceHistory: row.priceHistory,
    });
  });
});
