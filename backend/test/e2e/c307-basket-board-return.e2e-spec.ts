import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { SupplyBasketLinksService } from '../../src/modules/supply/supply-basket-links.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const baskets = '/api/supply/baskets';
const requests = '/api/supply/requests';
const invoices = '/api/supply/invoices';
const oid = (id: string) => new Types.ObjectId(id);

describe('C307: партии корзин на доске и возврат в «Формировать»', () => {
  let ctx: TestContext | undefined;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  let admin: ReturnType<typeof authHeader>;
  let observer: ReturnType<typeof authHeader>;
  let scoped: ReturnType<typeof authHeader>;
  let supplierA: string;
  let supplierB: string;
  let payer: string;
  let pipe: string;
  let bolt: string;
  let productId: string;
  const create = async (rows: object[] = [], extra: object = {}) => (await http().post(baskets).set(admin)
    .send({ rows, name: 'Эталон C307', ...extra }).expect(201)).body;
  const get = async (id: string) => (await http().get(`${baskets}/${id}`).set(admin).expect(200)).body;
  const line = async (title: string, extra: object = {}) => (await http().post(requests).set(admin)
    .send({ title, materialId: pipe, unit: 'м', qty: 6, priceHint: 125, ...extra }).expect(201)).body;
  const transfer = async (basket: { id: string; revision: number }, ids: string[]) => {
    await http().post(`${baskets}/request-move`).set(admin).send({ target: { id: basket.id, revision: basket.revision }, requestIds: ids }).expect(200);
    return get(basket.id);
  };
  const order = async (basket: { id: string; revision: number }, items: object[], requestIds: string[], extra: object = {}) =>
    (await http().post(`${baskets}/${basket.id}/order`).set(admin)
      .send({ revision: basket.revision, operationId: randomUUID(), selection: 'all', items, requestIds, ...extra }).expect(200)).body;
  const back = (id: string, operationId: string, auth = admin) => http().post(`${baskets}/${id}/return-order`).set(auth).send({ operationId });
  const board = async (status: 'ordered' | 'paid' | 'requested', search: string, auth = admin, origins = true, extra: object = {}) =>
    (await http().get(requests).set(auth).query({ status, search, ...(origins ? { basketOrigins: 1 } : {}), ...extra }).expect(200)).body;
  const snapshot = (ids: string[], invoiceIds: string[]) => Promise.all([
    db().collection('supplyrequests').find({ _id: { $in: ids.map(oid) } }).sort({ _id: 1 }).toArray(),
    db().collection('supplyinvoices').find({ _id: { $in: invoiceIds.map(oid) } }).sort({ _id: 1 }).toArray(),
    db().collection('supplyinvoicepayments').find({ invoiceId: { $in: invoiceIds.map(oid) } }).sort({ _id: 1 }).toArray(),
    db().collection('stockmovements').find({ documentRef: { $in: ids.map(id => `SupplyRequest:${id}`) } }).sort({ _id: 1 }).toArray(),
  ]);
  const stable = (row: Record<string, unknown>) => {
    const { _id, num, title, qty, unit, supplierId, priceHint, materialId, notes } = row;
    return { _id, num, title, qty, unit, supplierId, priceHint, materialId, notes };
  };

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const companies = await db().collection('organizations').insertMany([
      { name: 'Поставщик A C307', inn: '9900030701' }, { name: 'Поставщик B C307', inn: '9900030702' },
      { name: 'Плательщик C307', isOurCompany: true, inn: '9900030703' },
    ]);
    supplierA = String(companies.insertedIds[0]);
    supplierB = String(companies.insertedIds[1]);
    payer = String(companies.insertedIds[2]);
    pipe = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Труба C307', categoryName: 'Металл C307', unit: 'м' }).expect(201)).body.id;
    bolt = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Болт C307', categoryName: 'Крепёж C307', unit: 'шт' }).expect(201)).body.id;
    productId = (await http().post('/api/products').set(admin)
      .send({ sku: 'C307-TEST', name: 'Изделие C307', kind: 'good', unit: 'шт' }).expect(201)).body.id;
    const material = await db().collection('materials').findOne({ _id: oid(pipe) });
    const role = async (username: string, settings: object) => {
      const { body } = await http().post('/api/roles').set(admin).send({ label: username, appSections: ['requests'], ...settings }).expect(201);
      const password = 'c307-e2e-only';
      await http().post('/api/admin/users').set(admin).send({ username, password, role: body.name }).expect(201);
      return authHeader((await http().post('/api/auth/login').send({ username, password }).expect(200)).body.access);
    };
    observer = await role('c307-observer', { baseRole: 'user', requestCartCreate: true });
    scoped = await role('c307-scoped', { baseRole: 'manager', stockCategoryIds: [String(material!.categoryId)] });
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('обогащает строки корзины по точному ID без записи и сохраняет артикул с нулями', async () => {
    const make = async (name: string, article: string) => (await http().post('/api/stock/items').set(admin)
      .send({ name, article, categoryName: 'Металл C307', unit: 'шт' }).expect(201)).body.id as string;
    const exact = await make('Деталь C309 точная', '001245');
    const other = await make('Деталь C309 соседняя', '001246');
    const empty = await make('Деталь C309 пустая', '001247');
    const [main, thumb, fallback, own, ownThumb, deleted, neighbor, missing, deletedThumb] = Array.from({ length: 9 }, () => new Types.ObjectId());
    const photos = db().collection('photos');
    await photos.insertMany([
      { _id: main, storageUrl: '/uploads/c309-exact.png' },
      { _id: thumb, parentPhotoId: main, variant: 'thumb', storageUrl: '/uploads/c309-exact-thumb.png' },
      { _id: fallback, storageUrl: '/uploads/c309-gallery.png' },
      { _id: own, storageUrl: '/uploads/c309-own.png' },
      { _id: ownThumb, parentPhotoId: own, variant: 'thumb', storageUrl: '/uploads/c309-own-thumb.png' },
      { _id: deleted, deletedAt: new Date(), storageUrl: '/uploads/c309-deleted.png' },
      { _id: neighbor, storageUrl: '/uploads/c309-neighbor.png' },
      { _id: deletedThumb, deletedAt: new Date(), parentPhotoId: neighbor, variant: 'thumb', storageUrl: '/uploads/c309-neighbor-deleted-thumb.png' },
    ]);
    const materials = db().collection('materials');
    await materials.updateOne({ _id: oid(exact) }, { $set: { mainPhotoId: main, photoIds: [fallback], colors: ['Серый'] } });
    await materials.updateOne({ _id: oid(other) }, { $set: { mainPhotoId: deleted, photoIds: [missing, neighbor], colors: ['Чёрный', 'Белый'] } });
    await materials.updateOne({ _id: oid(empty) }, { $unset: { article: '' }, $set: { mainPhotoId: deleted, photoIds: [missing] } });
    const withOwn = await line('C309 своя фотография', { materialId: exact, unit: 'шт', supplierId: supplierA });
    const withFallback = await line('C309 точный fallback', { materialId: exact, unit: 'шт', supplierId: supplierA });
    const conflict = await line('C309 другой артикул без своего фото', { materialId: exact, unit: 'шт', supplierId: supplierA });
    const old = await line('C309 соседнее название', { materialId: empty, unit: 'шт', supplierId: supplierA });
    const docs = db().collection('supplyrequests');
    await docs.updateOne({ _id: oid(withOwn.id) }, { $set: { article: '000523', color: 'Чёрный', photoIds: [missing, own] } });
    await docs.updateOne({ _id: oid(conflict.id) }, { $unset: { color: '' }, $set: { article: '000524', photoIds: [missing] } });
    await docs.updateOne({ _id: oid(withFallback.id) }, { $unset: { article: '', color: '' }, $set: { photoIds: [deleted, missing] } });
    await docs.updateOne({ _id: oid(old.id) }, { $unset: { article: '', color: '' }, $set: { photoIds: [missing] } });
    const start = await create([{ materialId: exact, qty: 1, unit: 'шт', article: '000123' },
      { materialId: other, qty: 1, unit: 'шт' }]);
    const basket = await transfer(start, [withOwn.id, withFallback.id, conflict.id, old.id]);
    const rawBaskets = db().collection('supplybaskets');
    const rawBefore = await rawBaskets.findOne({ _id: oid(basket.id) });
    const rawRequests = await snapshot([withOwn.id, withFallback.id, conflict.id, old.id], []);
    const materialPhoto = { url: '/uploads/c309-exact.png', thumb: '/uploads/c309-exact-thumb.png' };
    const galleryPhoto = { url: '/uploads/c309-gallery.png', thumb: '/uploads/c309-gallery.png' };
    const neighborPhoto = { url: '/uploads/c309-neighbor.png', thumb: '/uploads/c309-neighbor.png' };
    const requestPhoto = { url: '/uploads/c309-own.png', thumb: '/uploads/c309-own-thumb.png' };
    await materials.updateOne({ _id: oid(exact) }, { $set: { name: 'Деталь C309 — актуальная позиция C335' } });
    const sequential = await get(basket.id);
    expect(sequential.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ materialId: exact, article: '000123', color: 'Серый', photo: materialPhoto, photos: [materialPhoto, galleryPhoto] }),
      expect.objectContaining({ materialId: other, article: '001246', photo: neighborPhoto, photos: [neighborPhoto] }),
    ]));
    expect(sequential.rows.find((row: { materialId: string }) => row.materialId === other)).not.toHaveProperty('color');
    expect(sequential.linkedRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: withOwn.id, article: '000523', color: 'Чёрный', photo: requestPhoto, photos: [requestPhoto] }),
      expect.objectContaining({ id: withFallback.id, catalogName: 'Деталь C309 — актуальная позиция C335', article: '001245', color: 'Серый', photo: materialPhoto }),
      expect.objectContaining({ id: conflict.id, article: '000524', photo: null }),
      expect.objectContaining({ id: old.id, photo: null }),
    ]));
    const conflictView = sequential.linkedRequests.find((row: { id: string }) => row.id === conflict.id);
    expect(conflictView).not.toHaveProperty('color');
    expect(conflictView).not.toHaveProperty('catalogName');
    expect(sequential.rows.find((row: { materialId: string }) => row.materialId === exact)).not.toHaveProperty('catalogName');
    expect(conflictView).not.toHaveProperty('photos');
    const oldView = sequential.linkedRequests.find((row: { id: string }) => row.id === old.id);
    expect(oldView).not.toHaveProperty('article');
    expect(oldView).not.toHaveProperty('color');
    const list = (await http().get(baskets).set(admin).expect(200)).body.items;
    expect(list.find((row: { id: string }) => row.id === basket.id)).toEqual(sequential);
    const catalog = (await http().get('/api/stock/lookup').query({ catalog: '1' }).set(scoped).expect(200)).body.items;
    expect(catalog.find((row: { materialId: string }) => row.materialId === exact))
      .toMatchObject({ article: '001245', color: 'Серый', photo: materialPhoto });
    const defaultLookup = (await http().get('/api/stock/lookup').set(scoped).expect(200)).body.items;
    expect(defaultLookup.find((row: { materialId: string }) => row.materialId === exact)).not.toHaveProperty('photo');
    const masked = (await http().get(baskets + '/' + basket.id).set(observer).expect(200)).body.linkedRequests;
    expect(masked.find((row: { id: string }) => row.id === withOwn.id)).toMatchObject({ article: '000523', photo: requestPhoto });
    expect(masked.find((row: { id: string }) => row.id === withOwn.id)).not.toHaveProperty('priceHint');
    expect(await rawBaskets.findOne({ _id: oid(basket.id) })).toEqual(rawBefore);
    expect(await snapshot([withOwn.id, withFallback.id, conflict.id, old.id], [])).toEqual(rawRequests);
    const otherRow = await line('C309 своя карточка без фотографии', { materialId: other, unit: 'шт', supplierId: supplierA });
    const standalone = (await http().get(requests + '/' + otherRow.id).set(admin).expect(200)).body;
    expect(standalone.materialPhoto).toMatchObject(neighborPhoto);
    const ownStandalone = (await http().get(requests + '/' + withOwn.id).set(admin).expect(200)).body;
    expect(ownStandalone.photo).toMatchObject(requestPhoto);
    expect(ownStandalone.materialPhoto).toBeNull();
    const conflictStandalone = (await http().get(requests + '/' + conflict.id).set(admin).expect(200)).body;
    expect(conflictStandalone).toMatchObject({ photo: null, materialPhoto: null, photos: [] });
    const stockItems = (await http().get('/api/stock/items').set(admin).query({ search: 'Деталь C309' }).expect(200)).body.items;
    expect(stockItems.find((row: { materialId: string }) => row.materialId === exact).photos[0]).toMatchObject(materialPhoto);
    expect(stockItems.find((row: { materialId: string }) => row.materialId === other).photos).toEqual([
      { id: String(neighbor), ...neighborPhoto },
    ]);
    const offers = '/api/supply/catalog/items';
    const offer = (await http().post(offers).set(admin).query({ createOnly: '1' })
      .send({ name: 'Фото оффера C309', article: 'C309-PHOTO-OFFER', materialId: exact, supplierId: supplierA }).expect(201)).body;
    await db().collection('supplieritems').updateOne({ _id: oid(offer.id) }, { $set: { photoIds: [deleted, neighbor] } });
    const offerView = (await http().get(offers + '/' + offer.id).set(admin).expect(200)).body;
    expect(offerView.photos).toEqual([{ id: String(neighbor), ...neighborPhoto }]);
    expect(offerView.thumb).toBe(neighborPhoto.thumb);
    const catalogMaterial = (await http().get(offers + '/m:' + exact).set(admin).expect(200)).body;
    expect(catalogMaterial.photos[0]).toMatchObject(materialPhoto);

    const receipt = await order(basket, [], [withOwn.id, withFallback.id, conflict.id], { selection: 'requests' });
    const ordered = (await http().get(`${baskets}/${basket.id}/orders/${receipt.operationId}`).set(admin).expect(200)).body.requests;
    expect(ordered).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: withOwn.id, article: '000523', color: 'Чёрный', photo: requestPhoto }),
      expect.objectContaining({ id: withFallback.id, article: '001245', color: 'Серый', photo: materialPhoto }),
    ]));
    expect(ordered).toHaveLength(3);
    const invoice = (await http().get(invoices + '/' + receipt.invoiceIds[0]).set(admin).expect(200)).body;
    expect(invoice.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: withOwn.id, photo: expect.objectContaining(requestPhoto), materialPhoto: null }),
      expect.objectContaining({ id: withFallback.id, photo: materialPhoto, materialPhoto }),
      expect.objectContaining({ id: conflict.id, photo: null, materialPhoto: null }),
    ]));
  });

  it('сохраняет количество и поставщика в корзине только со связанными заявками, отсоединяет строку и сохраняет исходные номера', async () => {
    const a = await line('Редактор C307 A', { supplierId: supplierA, priceHint: 125 });
    const b = await line('Редактор C307 B');
    const basket = await transfer(await create(), [a.id, b.id]);
    const edit = { revision: basket.revision, linkedEdits: [
      { requestId: a.id, expectedQty: 6, expectedSupplierId: supplierA, qty: 8, supplierId: supplierB },
      { requestId: b.id, expectedQty: 6, expectedSupplierId: null, detach: true },
    ] };
    await http().patch(`${baskets}/${basket.id}`).set(observer).send(edit).expect(403);
    const saved = (await http().patch(`${baskets}/${basket.id}`).set(admin).send(edit).expect(200)).body;
    expect(saved).toMatchObject({ rows: [], revision: basket.revision + 1,
      linkedRequests: [{ id: a.id, num: a.num, qty: 8, supplierId: supplierB, priceHint: 125 }] });
    await http().patch(`${baskets}/${basket.id}`).set(admin).send(edit).expect(409);
    expect(await get(basket.id)).toEqual(saved);
    await http().patch(`${baskets}/${basket.id}`).set(admin).send({ revision: saved.revision, rows: null }).expect(400);
    const detached = (await http().get(`${requests}/${b.id}`).set(admin).expect(200)).body;
    expect(detached).toMatchObject({ id: b.id, num: b.num, status: 'requested', qty: 6 });
  });

  it('при устаревшей заявке или раскрое откатывает изменения каталога и остальных строк', async () => {
    const a = await line('Редактор C307 обычная строка');
    const cutting = await line('Редактор C307 с раскроем', { notes: 'Хлысты: 1 шт × 6 м' });
    const basket = await transfer(await create([{ materialId: bolt, qty: 3 }]), [a.id, cutting.id]);
    expect(basket.linkedRequests).toEqual(expect.arrayContaining([expect.objectContaining({ id: cutting.id, cuttingLocked: true })]));
    const edited = { revision: basket.revision, rows: [{ materialId: bolt, qty: 17 }], linkedEdits: [
      { requestId: a.id, expectedQty: 6, qty: 9 },
      { requestId: cutting.id, expectedQty: 6, qty: 12 },
    ] };
    await http().patch(`${baskets}/${basket.id}`).set(admin).send(edited).expect(409);
    expect(await get(basket.id)).toEqual(basket);
    edited.linkedEdits[1].expectedQty = 4;
    await http().patch(`${baskets}/${basket.id}`).set(admin).send(edited).expect(409);
    expect(await get(basket.id)).toEqual(basket);
    const onlyLinked = { revision: basket.revision, linkedEdits: [{ requestId: a.id, expectedQty: 6, qty: 9 }] };
    const saved = (await http().patch(`${baskets}/${basket.id}`).set(admin).send(onlyLinked).expect(200)).body;
    expect(saved.rows).toEqual(basket.rows);
    expect(saved.linkedRequests).toEqual(expect.arrayContaining([expect.objectContaining({ id: a.id, qty: 9 })]));
  });

  it('показывает всю исходную партию, возвращает те же заявки один раз и заказывает их с новым ключом', async () => {
    const a = await line('Возврат C307 A', { supplierId: supplierA, notes: 'Исходная заметка' });
    const b = await line('Возврат C307 B', { supplierId: supplierB, priceHint: 211 });
    const c = await line('Возврат C307 C', { priceHint: 350 });
    const lone = await line('Возврат C307 Отдельная', { supplierId: supplierA });
    await http().post(invoices).set(admin).send({ requestIds: [lone.id] }).expect(201);
    const ids = [a.id, b.id, c.id];
    const basket = await transfer(await create(), ids);
    const receipt = await order(basket, [], ids);
    expect(receipt.invoiceIds).toHaveLength(2);
    const before = await snapshot(ids, receipt.invoiceIds);
    const tagged = await board('ordered', 'Возврат C307');
    expect(tagged.total).toBe(4);
    for (const id of ids) {
      expect(tagged.items.find((row: { id: string }) => row.id === id).basketOrder)
        .toEqual({ id: basket.id, operationId: receipt.operationId, name: 'Эталон C307', requestCount: 3, canReturn: true });
    }
    expect(tagged.items.find((row: { id: string }) => row.id === lone.id)).not.toHaveProperty('basketOrder');
    expect((await board('ordered', 'Возврат C307', admin, false)).items.every((row: object) => !('basketOrder' in row))).toBe(true);
    expect((await board('ordered', 'Возврат C307', observer)).items.find((row: { id: string }) => row.id === a.id).basketOrder.canReturn).toBe(false);
    const page = await board('ordered', 'Возврат C307', admin, true, { limit: 1, sort: 'num' });
    expect(page).toMatchObject({ total: 4, items: [{ id: a.id, basketOrder: { requestCount: 3 } }] });
    await back(basket.id, receipt.operationId, observer).expect(403);

    const responses = await Promise.all([back(basket.id, receipt.operationId).expect(200), back(basket.id, receipt.operationId).expect(200)]);
    expect(responses[0].body).toEqual({ basketId: expect.any(String), operationId: receipt.operationId, requestIds: receipt.requestIds });
    expect(responses[0].body.basketId).not.toBe(basket.id);
    await http().get(baskets + '/' + basket.id).set(admin).expect(404);
    expect(responses[1].body).toEqual(responses[0].body);
    expect(await db().collection('auditlogs').countDocuments({ action: 'supply.basket.order.returned', entityId: oid(basket.id),
      'details.meta.operationId': receipt.operationId })).toBe(1);
    const after = await snapshot(ids, receipt.invoiceIds);
    expect(after[0].map(stable)).toEqual(before[0].map(stable));
    expect(after[0].every(row => row.status === 'requested' && row.invoiceId === undefined)).toBe(true);
    expect(after[1].every(row => row.deletedAt instanceof Date)).toBe(true);
    expect(after.slice(2)).toEqual(before.slice(2));
    const restored = await get(responses[0].body.basketId);
    expect(restored.name).toBeNull();
    expect(new Set(restored.linkedRequests.map((row: { id: string }) => row.id))).toEqual(new Set(ids));
    expect((await board('requested', 'Возврат C307', admin, false, { excludeBaskets: 1 })).total).toBe(0);
    const repeated = await order(restored, [], ids);
    expect(repeated.operationId).not.toBe(receipt.operationId);
    expect((await board('ordered', 'Возврат C307')).items.find((row: { id: string }) => row.id === a.id).basketOrder.operationId).toBe(repeated.operationId);
    expect((await back(basket.id, receipt.operationId).expect(200)).body).toEqual(responses[0].body);
    expect((await snapshot(ids, repeated.invoiceIds))[0].every(row => row.status === 'ordered')).toBe(true);
  });

  it('возвращает шесть заявок одним действием и сохраняет их исходные номера при повторе', async () => {
    const rows: Array<{ id: string; num: number }> = [];
    for (let index = 1; index <= 6; index++) rows.push(await line('C307 Шесть строк ' + index, { supplierId: supplierA }));
    const ids = rows.map(row => row.id);
    const basket = await transfer(await create(), ids);
    const receipt = await order(basket, [], ids);
    const response = await back(basket.id, receipt.operationId).expect(200);
    expect(response.body.requestIds).toHaveLength(6);
    expect(new Set(response.body.requestIds)).toEqual(new Set(ids));
    expect((await back(basket.id, receipt.operationId).expect(200)).body).toEqual(response.body);
    const saved = await get(response.body.basketId);
    expect(saved.linkedRequests.map((row: { num: number }) => row.num).sort()).toEqual(rows.map(row => row.num).sort());
  });

  it('возвращает только заказанную часть и откатывает счета и заявки, если связывание не завершилось', async () => {
    const a = { materialId: pipe, supplierId: supplierA, qty: 4 };
    const b = { materialId: bolt, supplierId: supplierB, qty: 20 };
    const basket = await create([a, b]);
    const receipt = await order(basket, [a], [], { selection: 'supplier', supplierId: supplierA });
    const remainder = await get(basket.id);
    expect(remainder.rows).toMatchObject([b]);
    expect((await board('ordered', 'Труба C307', scoped)).items.find((row: { id: string }) => row.id === receipt.requestIds[0])).not.toHaveProperty('basketOrder');
    await back(basket.id, receipt.operationId, scoped).expect(403);
    const before = await snapshot(receipt.requestIds, receipt.invoiceIds);
    const service = ctx!.app.get(SupplyBasketLinksService);
    const fail = jest.spyOn(service, 'transfer').mockRejectedValueOnce(new Error('Проверочный сбой возврата'));
    try { await back(basket.id, receipt.operationId).expect(500); } finally { fail.mockRestore(); }
    expect(await snapshot(receipt.requestIds, receipt.invoiceIds)).toEqual(before);
    expect(await get(basket.id)).toEqual(remainder);
    await back(basket.id, receipt.operationId).expect(200);
    expect(await get(basket.id)).toMatchObject({ rows: [b], linkedRequests: [{ id: receipt.requestIds[0], supplierId: supplierA, qty: 4 }] });
  });

  it('при оплате одного из поставщиков показывает состав в двух колонках и запрещает вернуть всю партию', async () => {
    const a = await line('Оплаты C307 A', { supplierId: supplierA, priceHint: 100 });
    const b = await line('Оплаты C307 B', { supplierId: supplierB, priceHint: 200 });
    const ids = [a.id, b.id];
    const basket = await transfer(await create(), ids);
    const receipt = await order(basket, [], ids);
    const inv = await db().collection('supplyinvoices').findOne({ _id: { $in: receipt.invoiceIds.map(oid) }, supplierId: oid(supplierA) });
    const path = `${invoices}/${String(inv!._id)}`;
    await http().patch(path).set(admin).send({ no: 'C307-01', date: '2026-10-22', payerCompanyId: payer, issue: true }).expect(200);
    const pay = (amount: number) => http().post(path + '/payments').set(admin)
      .send({ clientUid: randomUUID(), date: '2026-10-22', amount }).expect(200);
    await pay(40);
    expect((await board('ordered', 'Оплаты C307')).items.map((row: { basketOrder: { canReturn: boolean } }) => row.basketOrder.canReturn)).toEqual([false, false]);
    await pay(60);
    const ordered = await board('ordered', 'Оплаты C307');
    const paid = await board('paid', 'Оплаты C307');
    const shared = { id: basket.id, operationId: receipt.operationId, requestCount: 2, canReturn: false };
    expect(ordered.items).toMatchObject([{ id: b.id, basketOrder: shared }]);
    expect(paid.items).toMatchObject([{ id: a.id, basketOrder: shared }]);
    const before = await snapshot(ids, receipt.invoiceIds);
    await back(basket.id, receipt.operationId).expect(409);
    expect(await snapshot(ids, receipt.invoiceIds)).toEqual(before);
  });

  it('блокирует складской факт и сторнированный платёж даже без текущих отметок об оплате и приёмке', async () => {
    const a = await line('Факты C307 A', { supplierId: supplierA });
    const basket = await transfer(await create(), [a.id]);
    const receipt = await order(basket, [], [a.id]);
    const movement = await db().collection('stockmovements').insertOne({ documentRef: `SupplyRequest:${a.id}`,
      type: 'in', materialId: oid(pipe), qty: 2 });
    const beforeReceipt = await snapshot([a.id], receipt.invoiceIds);
    expect((await board('ordered', 'Факты C307')).items[0].basketOrder.canReturn).toBe(false);
    await back(basket.id, receipt.operationId).expect(409);
    expect(await snapshot([a.id], receipt.invoiceIds)).toEqual(beforeReceipt);
    await db().collection('stockmovements').deleteOne({ _id: movement.insertedId });
    await db().collection('supplyinvoicepayments').insertOne({ invoiceId: oid(receipt.invoiceIds[0]), clientUid: randomUUID(), state: 'voided', amount: 125 });
    const beforePayment = await snapshot([a.id], receipt.invoiceIds);
    expect((await board('ordered', 'Факты C307')).items[0].basketOrder.canReturn).toBe(false);
    await back(basket.id, receipt.operationId).expect(409);
    expect(await snapshot([a.id], receipt.invoiceIds)).toEqual(beforePayment);
  });

  it('показывает поздний счёт отдельно после удаления остатка корзины', async () => {
    const a = await line('Поздний счёт C307', { priceHint: 125 });
    const b = { materialId: bolt, supplierId: supplierB, qty: 6 };
    const basket = await transfer(await create([b]), [a.id]);
    const receipt = await order(basket, [], [a.id], { selection: 'unassigned' });
    expect(receipt.invoiceIds).toEqual([]);
    const tag = { id: basket.id, operationId: receipt.operationId, requestCount: 1 };
    expect((await board('ordered', 'Поздний счёт C307')).items[0].basketOrder).toMatchObject({ ...tag, canReturn: true });
    await http().patch(`${requests}/${a.id}`).set(admin).send({ supplierId: supplierA }).expect(200);
    const { body: late } = await http().post(invoices).set(admin).send({ requestIds: [a.id] }).expect(201);
    expect((await board('ordered', 'Поздний счёт C307')).items[0].basketOrder).toMatchObject({ ...tag, canReturn: false });
    const leftover = await get(basket.id);
    await http().delete(`${baskets}/${basket.id}?revision=${leftover.revision}`).set(admin).expect(204);
    expect((await board('ordered', 'Поздний счёт C307')).items[0]).not.toHaveProperty('basketOrder');
    const path = `${invoices}/${late.items[0].id}`;
    await http().patch(path).set(admin).send({ no: 'C307-LATER', date: '2026-10-22', payerCompanyId: payer, issue: true }).expect(200);
    await http().post(path + '/payments').set(admin).send({ clientUid: randomUUID(), date: '2026-10-22', amount: 125 }).expect(200);
    expect((await board('paid', 'Поздний счёт C307')).items[0]).not.toHaveProperty('basketOrder');
    const before = await snapshot([a.id], [late.items[0].id]);
    await back(basket.id, receipt.operationId).expect(409);
    expect(await snapshot([a.id], [late.items[0].id])).toEqual(before);
  });

  it('при двух старых следах принимает единственное точное совпадение счёта и скрывает неоднозначный источник', async () => {
    const a = await line('Два следа C307', { supplierId: supplierA });
    const original = await transfer(await create(), [a.id]);
    const receipt = await order(original, [], [a.id]);
    const other = await create();
    const otherOperation = randomUUID();
    const setOldTrace = (invoiceIds: string[]) => db().collection('supplybaskets').updateOne({ _id: oid(other.id) }, {
      $set: { orderReceipts: [{ hash: 'историческая квитанция', materialIds: [oid(pipe)],
        result: { operationId: otherOperation, revision: 1, remaining: 0, requestIds: [a.id], invoiceIds } }] },
    });
    await setOldTrace([]);
    expect((await board('ordered', 'Два следа C307')).items[0].basketOrder).toMatchObject({
      id: original.id, operationId: receipt.operationId, canReturn: true,
    });
    await setOldTrace(receipt.invoiceIds);
    expect((await board('ordered', 'Два следа C307')).items[0]).not.toHaveProperty('basketOrder');
    const before = await snapshot([a.id], receipt.invoiceIds);
    await back(original.id, receipt.operationId).expect(409);
    expect(await snapshot([a.id], receipt.invoiceIds)).toEqual(before);
  });

  it('совпадает с проверкой возврата, когда фильтр скрывает строку с неоднозначной квитанцией', async () => {
    const first = await line('C307 Партия видимая');
    const hidden = await line('C307 Партия скрытая');
    const original = await transfer(await create(), [first.id, hidden.id]);
    const receipt = await order(original, [], [first.id, hidden.id]);
    const other = await create();
    const filteredBoard = () => board('ordered', 'C307 Партия видимая');
    expect(await filteredBoard()).toMatchObject({ total: 1, items: [{ id: first.id, num: first.num,
      basketOrder: { id: original.id, operationId: receipt.operationId, requestCount: 2, canReturn: true } }] });
    await db().collection('supplybaskets').updateOne({ _id: oid(other.id) }, {
      $set: { orderReceipts: [{ hash: 'неоднозначная историческая квитанция', materialIds: [oid(pipe)],
        result: { operationId: randomUUID(), revision: 1, remaining: 0, requestIds: [hidden.id], invoiceIds: [] } }] },
    });
    const full = await board('ordered', 'C307 Партия');
    expect(full.total).toBe(2);
    expect(full.items.find((row: { id: string }) => row.id === first.id).basketOrder.canReturn).toBe(false);
    expect(full.items.find((row: { id: string }) => row.id === hidden.id)).not.toHaveProperty('basketOrder');
    const before = await snapshot([first.id, hidden.id], []);
    await back(original.id, receipt.operationId).expect(409);
    expect(await snapshot([first.id, hidden.id], [])).toEqual(before);
    expect(await filteredBoard()).toMatchObject({ total: 1, items: [{ id: first.id, num: first.num,
      basketOrder: { id: original.id, operationId: receipt.operationId, requestCount: 2, canReturn: false } }] });
    expect(await board('ordered', 'C307 Партия', admin, true, { sort: 'num', limit: 1 })).toMatchObject({
      total: 2, items: [{ id: first.id, basketOrder: { id: original.id, canReturn: false } }],
    });
  });

  it('возвращает запуск сохранённой корзины изделия и хранит квитанцию после удаления остатка', async () => {
    const catalog = { materialId: pipe, supplierId: supplierA, qty: 4, unit: 'м' };
    const source = await create([catalog], { productId, name: 'Шаблон C307' });
    const { body: template } = await http().post(`${baskets}/${source.id}/save-template`).set(admin)
      .send({ revision: source.revision, baseQty: 1 }).expect(200);
    const url = `/api/supply/basket-templates/${template.id}`;
    const body = { templateRevision: template.revision, qty: 2, mode: 'all', operationId: randomUUID() };
    const { body: receipt } = await http().post(url + '/order').set(admin).send(body).expect(200);
    const tagged = (await board('ordered', 'Труба C307')).items.find((row: { id: string }) => row.id === receipt.requestIds[0]);
    expect(tagged.basketOrder).toMatchObject({ id: receipt.basketId, operationId: body.operationId, name: 'Шаблон C307', productId, requestCount: 1, canReturn: true });
    const { body: returned } = await back(receipt.basketId, body.operationId).expect(200);
    const restored = await get(returned.basketId);
    expect(restored).toMatchObject({ productId, templateId: template.id, linkedRequests: [{ id: receipt.requestIds[0], qty: 8 }] });
    await http().delete(`${baskets}/${returned.basketId}?revision=${restored.revision}`).set(admin).expect(204);
    expect((await back(receipt.basketId, body.operationId).expect(200)).body).toEqual(returned);
    expect((await http().post(url + '/order').set(admin).send(body).expect(200)).body).toEqual(receipt);
    expect((await http().get(url).set(admin).expect(200)).body).toEqual(template);
  });
});
