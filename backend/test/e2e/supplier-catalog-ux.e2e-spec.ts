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
});
