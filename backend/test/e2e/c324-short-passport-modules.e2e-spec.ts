import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { isAbsolute, join } from 'path';
import { Types } from 'mongoose';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import { safeUploadPath, uploadsRoot } from '../../src/common/uploads/safe-path';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

type ModuleRow = { name: string; qty: number; dims?: string; photoId?: string };
const short = { presentationVersion: 1, variant: 'short' } as const;
const formats = [
  { width: 240, height: 85, color: '#8e442e', art: '<path d="M12 61 85 23 228 23 155 61Z M27 53H170 M42 45H185 M57 37H200 M72 29H215 M12 61v9h143l73-38v-9"/>' },
  { width: 140, height: 155, color: '#336d40', art: '<path d="M120 32H72a53 53 0 0 0-53 53v49h38V85a15 15 0 0 1 15-15h48Z M19 125h38 M19 110h38 M20 95h37 M20 81l38 8 M28 62l32 17 M44 44l22 27 M62 33l11 37 M81 32v38 M96 32v38 M111 32v38"/>' },
  { width: 218, height: 136, color: '#264c91', art: '<path d="M12 104h194 M26 104c18-64 148-64 166 0 M22 87v25m22-50v36m24-52v41m31-52v47m24-47v47m31-36v40m24-22v34m17-12v25 M22 87c21-69 152-69 173 0"/>' },
  { width: 93, height: 196, color: '#a26e18', art: '<path d="M8 169h20v-30h17v-30h17V79h17V49h10 M8 159V45m81-6v10 M8 45l81-32 M17 159v-12m19-8v-16m18-14V94m17-15V63m14-14V34 M24 169v9h65V49"/>' },
];
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const id = (data: { id?: string; _id?: string }) => String(data.id ?? data._id);

function assertIsolated() {
  const { MONGO_DB_TEST: db, MONGO_URI: uri, MONGO_PORT: port, UPLOAD_DIR: uploads } = process.env;
  const target = uri ? new URL(uri) : null;
  const ownedDb = db === 'datacore-test-c324' || /^datacore-test-[a-f0-9]{24}-[1-4]-night$/.test(db ?? '');
  if (process.env.DC_NIGHT_E2E !== '1' || !ownedDb || target?.protocol !== 'mongodb:' ||
      target.hostname !== '127.0.0.1' || target.port !== port || !port || Number(port) < 1024 ||
      [3000, 3001, 3002, 27017, 27018, 27118].includes(Number(port)) ||
      ![`/${db}`, '/x'].includes(target.pathname) || target.searchParams.get('replicaSet') !== 'rs0' ||
      target.searchParams.get('directConnection') !== 'true' || !uploads || !isAbsolute(uploads)) {
    throw new Error('C324 требует выделенную MongoDB rs0 на loopback и свой каталог загрузок');
  }
}

async function pdfEvidence(bytes: Buffer) {
  expect(Buffer.isBuffer(bytes)).toBe(true);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map(page => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref)) : [contents];
    const drawing = streams.filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream)
      .map(stream => hash(decodePDFRawStream(stream).decode()));
    const resources = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    const images = (resources?.entries() ?? []).flatMap(([name, ref]) => {
      const object = doc.context.lookup(ref);
      if (!(object instanceof PDFRawStream) || object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return [];
      return [{ name: name.toString(), size: [
        object.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber(),
        object.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber(),
      ], pixels: hash(object.getContents()) }];
    });
    expect(drawing.length).toBeGreaterThan(0);
    return { size: page.getSize(), drawing, images };
  });
}

describe('C324. Модули в упрощённом паспорте', () => {
  let ctx: TestContext | undefined;
  let token: string;
  let reader: string;
  let overview: string;
  const our = new Types.ObjectId();
  const install = new Types.ObjectId();
  const db = () => ctx!.connection.db!;
  const http = () => request(ctx!.app.getHttpServer());
  const auth = () => authHeader(token);
  const products = () => db().collection('products');
  const passports = () => db().collection('productpassports');
  const counters = () => db().collection('counters').find({ entity: 'passport' }).sort({ prefix: 1 }).toArray();
  const template = (product: Types.ObjectId) => `/api/showcase/${product}/passport-template?variant=short`;
  const view = (product: Types.ObjectId) => http().get(template(product)).set(auth()).expect(200).then(res => res.body);
  const save = (product: Types.ObjectId, modules: ModuleRow[], expected: ModuleRow[] | null) =>
    http().patch(template(product)).set(auth()).send({ changes: { modules }, expected: { modules: expected } });
  const issue = (passport: string) => http().post(`/api/passports/${passport}/issue`).set(auth()).send(short);
  const preview = (product: Types.ObjectId, mode = 'pages', presentation: object = short) =>
    http().post('/api/passports/preview').set(auth()).send({ productId: String(product), ...presentation, mode, pack: 'passport' });
  const download = (passport: string, query: Record<string, string | number> = {}) =>
    http().get(`/api/passports/${passport}/pdf`).query({ mode: 'pages', pack: 'passport', readOnly: 1, ...query }).set(auth());
  const create = async (product: Types.ObjectId, presentation: object = short, extra = {}) => id((await http().post('/api/passports')
    .set(auth()).send({ productId: String(product), supplierOrgId: String(our), creationKey: randomUUID(), ...presentation, ...extra }).expect(201)).body);
  const stored = (passport: string) => passports().findOne({ _id: new Types.ObjectId(passport) });

  async function savePdf(name: string, bytes: Buffer) {
    const folder = process.env.C324_EVIDENCE_DIR;
    if (folder) {
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(join(folder, name + '.pdf'), bytes);
    }
    return pdfEvidence(bytes);
  }

  async function upload(width: number, height: number, color: string, art?: string) {
    const png = await (art
      ? sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/><g fill="none" stroke="${color}" stroke-width="2">${art}</g></svg>`))
      : sharp({ create: { width, height, channels: 3, background: color } })).png().toBuffer();
    const { body } = await http().post('/api/photos/upload').set(auth()).attach('file', png, { filename: 'c324.png', contentType: 'image/png' }).expect(201);
    const disk = safeUploadPath(body.storageUrl);
    expect(disk).toBeTruthy();
    return { photoId: id(body), disk: disk!, digest: hash(png) };
  }

  async function attach(product: Types.ObjectId, photoId: string, kind = 'module') {
    const res = await http().post(`/api/products/${product}/photos`).set(auth())
      .send({ photoId, purpose: 'passport', kind }).expect(201);
    return id(res.body);
  }

  async function makeProduct(modules?: ModuleRow[]) {
    const { insertedId } = await products().insertOne({
      name: 'Учебная экотропа C324', sku: 'C324-' + randomUUID(), deletedAt: null, weightKg: 25,
      dimensions: { length: 2400, width: 700, height: 450, unit: 'мм' }, purpose: 'Для кратковременного отдыха.',
      composition: [{ lineType: 'module', refId: new Types.ObjectId(), quantity: 3 }],
      passportDefaults: { passportCategory: 'BLG', installationTypeId: install,
        simpleDescription: { text: 'Учебный образец с опорами.', partIds: [] }, ...(modules ? { modules } : {}) },
    });
    await attach(insertedId, overview, 'overview');
    return insertedId;
  }

  async function orderOf(product: Types.ObjectId, neighbor: Types.ObjectId) {
    const { insertedId: order } = await db().collection('salesorders').insertOne({
      orderNo: randomUUID(), companyId: our, customer: 'Учебный заказчик', deletedAt: null,
    });
    const incomes = db().collection('incomes');
    const { insertedIds } = await incomes.insertMany([product, neighbor].map((productId, i) => ({
      orderId: order, productId, title: `Учебная позиция ${i + 1}`, lineNo: i + 1, qty: i + 2, deletedAt: null,
    })));
    return { order, line: insertedIds[0], neighbor: insertedIds[1] };
  }

  beforeAll(async () => {
    assertIsolated();
    await fs.mkdir(uploadsRoot(), { recursive: true });
    ctx = await createTestApp({ strictValidation: true });
    expect(ctx.connection.name).toBe(process.env.MONGO_DB_TEST);
    token = (await loginAsAdmin(ctx.app)).access;
    const password = 'c324-test-reader';
    await http().post('/api/admin/users').set(auth()).send({ username: 'c324-reader', password, role: 'user' }).expect(201);
    reader = (await http().post('/api/auth/login').send({ username: 'c324-reader', password }).expect(200)).body.access;
    await db().collection('organizations').insertOne({
      _id: our, name: 'Учебный изготовитель «ЭкоКонтур»', shortName: 'ЭкоКонтур',
      isOurCompany: true, deletedAt: null,
    });
    await db().collection('dict_values').insertMany([
      { dict: 'passportCategories', code: 'BLG', name: 'Благоустройство', serviceLifeYears: 5, warrantyMonths: 12, requiredImages: 'mounting', deletedAt: null },
      { dict: 'passportInstall', _id: install, code: 'anchor', name: 'Анкерное крепление', deletedAt: null },
    ]);
    const mounting = (await upload(64, 46, '#344054',
      '<path d="M5 19 14 12h44l-9 7v5H5Z M5 19h44m0 5 9-7v-5 M14 13V6h6v7m24 0V6h6v7 M15 25v15h5V25m23 0v15h5V25 M12 40h11m17 0h11 M7 32h5m12 0h13m14 0h6"/>',
    )).photoId;
    overview = (await upload(224, 97, '#344054',
      '<path d="M8 77 32 64h52l18-21h32q20-25 43 0h21l18-26 M8 85l24-13h56l19-21h29q19-22 39 0h26l15-22 M8 77v8m24-21v8m11-8v8m12-8v8m12-8v8m12-8v8m8-11 5 5m0-12 6 6m1-14 6 6m8-9v8m11-8v8 M136 41v16m10-26v17m12-19v16m12-10v18m9-10v16m10-16v8M201 39l7 6m-2-13 7 6m-2-14 7 6 M33 72v8m47-8v8m27-29v12m71-12v12m23-12v12"/>',
    )).photoId;
    await db().collection('dict_values').updateOne({ _id: install }, { $set: { schemesMounting: [new Types.ObjectId(mounting)] } });
    const section = { key: 'general', title: 'Правила безопасности', paragraphs: ['Прекратить использование при повреждении.'] };
    await db().collection('passporttemplates').insertMany(['ALL_V2', 'BLG'].map(category => ({
      category, version: 1, isActive: true, deletedAt: null, sections: [section], tables: [],
    })));
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('шаблон читает и сохраняет порядок, CAS, очистку последней строки и права', async () => {
    const p = await makeProduct();
    const neighbor = await makeProduct([{ name: 'Сосед', qty: 6 }]);
    const before = await products().findOne({ _id: neighbor });
    const { composition } = (await products().findOne({ _id: p }))!;
    const picture = await upload(80, 52, '#985806');
    await attach(p, picture.photoId);
    const rows = [{ name: 'Площадка', qty: 2 }, { name: 'Площадка', dims: '1000 × 550 мм', qty: 10, photoId: picture.photoId }];
    const no = await http().patch(template(p)).set(authHeader(reader)).send({
      changes: { modules: rows }, expected: { modules: null },
    });
    expect(no.status).toBe(403);
    expect((await view(p)).defaults.modules ?? []).toEqual([]);
    await save(p, rows, null).expect(200);
    const historical = rows.map(row => ({ qty: row.qty, ...(row.photoId ? { photoId: row.photoId } : {}),
      name: row.name, ...(row.dims ? { dims: row.dims } : {}) }));
    await products().updateOne({ _id: p }, { $set: { 'passportDefaults.modules': historical } });
    expect(Object.keys((await products().findOne({ _id: p }))!.passportDefaults.modules[1]))
      .toEqual(['qty', 'photoId', 'name', 'dims']);
    expect((await view(p)).defaults.modules).toEqual(rows);
    const reordered = [rows[1], rows[0]];
    await save(p, reordered, rows).expect(200);
    const reopened = await view(p);
    expect(reopened).toMatchObject({ defaults: { modules: reordered }, document: { shortModules: true, modules: reordered } });
    await save(p, [{ name: 'Устаревшая вкладка', qty: 1 }], rows).expect(409);
    await save(p, [{ name: 'Некорректное количество', qty: 1.5 }], reordered).expect(400);
    expect((await view(p)).defaults.modules).toEqual(reordered);
    await save(p, [reordered[1]], reordered).expect(200);
    await save(p, [], [reordered[1]]).expect(200);
    expect((await view(p)).defaults.modules ?? []).toEqual([]);
    expect((await products().findOne({ _id: p }))?.composition).toEqual(composition);
    expect(await products().findOne({ _id: neighbor })).toEqual(before);
  });

  it.each(['foreign', 'missing', 'undecodable', 'malformed'] as const)('рисунок %s блокирует готовность, образец и номер без утечки пути', async kind => {
    const p = await makeProduct();
    const neighbor = await makeProduct();
    const draft = await create(p);
    const picture = await upload(80, 46, '#a2b3c4');
    await attach(kind === 'foreign' ? neighbor : p, picture.photoId);
    if (kind === 'foreign') {
      await http().post(`/api/products/${p}/photos`).set(auth())
        .send({ photoId: picture.photoId, purpose: 'passport', kind: 'module' }).expect(400);
      expect(await db().collection('productphotos').countDocuments({
        productId: p, photoId: new Types.ObjectId(picture.photoId), deletedAt: null,
      })).toBe(0);
    }
    if (kind === 'missing') await fs.unlink(picture.disk);
    if (kind === 'undecodable') await fs.writeFile(picture.disk, 'C324: содержимое не декодируется как изображение');
    const rows = [{ name: 'Первая строка', qty: 2 }, {
      name: 'Контрольный модуль', qty: 9, photoId: kind === 'malformed' ? 'некорректная-ссылка' : picture.photoId,
    }];
    // Историческое или утраченное после сохранения значение. Используем сырую фикстуру, не контракт сохранения.
    await products().updateOne({ _id: p }, { $set: { 'passportDefaults.modules': rows } });
    const baseline = await counters();
    const snapshot = await stored(draft);
    const opened = await view(p);
    expect(opened.readiness.missing).toContainEqual(expect.objectContaining({
      key: 'modules:2', label: expect.stringContaining('Контрольный модуль'),
    }));
    expect(opened.readiness.ready).toBe(false);
    const declined = [await preview(p).expect(400), await issue(draft).expect(400)];
    for (const response of declined) {
      expect(response.headers['content-type']).not.toMatch(/pdf/);
      expect(JSON.stringify(response.body)).toContain('Контрольный модуль');
      expect(JSON.stringify(response.body)).not.toContain('/uploads/');
      expect(JSON.stringify(response.body)).not.toContain(uploadsRoot());
    }
    const order = await orderOf(p, neighbor);
    const path = `/api/passports/order/${order.order}`;
    const res = await http().get(path + '/plan').query(short).set(auth()).expect(200);
    expect(res.body.lines.find((line: { incomeId: string }) => line.incomeId === String(order.line)))
      .toMatchObject({ state: 'blocked', missing: [expect.stringContaining('Контрольный модуль')] });
    const batch = await http().post(path + '/issue').set(auth()).send({ ...short, lines: [String(order.line)] }).expect(200);
    expect(batch.body).toMatchObject({ issued: [], skipped: [{ incomeId: String(order.line), reason: expect.stringContaining('Контрольный модуль') }] });
    expect(await passports().countDocuments({ incomeId: order.line })).toBe(0);
    expect(await counters()).toEqual(baseline);
    expect(await stored(draft)).toEqual(snapshot);
  });

  it('HTTP: четыре рисунка, одно число, неизменная повторная печать и новый состав заказа', async () => {
    const p = await makeProduct();
    const neighbor = await makeProduct();
    const { composition } = (await products().findOne({ _id: p }))!;
    const files = [];
    for (const format of formats) {
      const picture = await upload(format.width, format.height, format.color, format.art);
      files.push({ ...picture, linkId: await attach(p, picture.photoId) });
    }
    const long = 'Поворотная секция с дополнительной поперечной опорой и узлом соединения для прохода вдоль учебной площадки';
    const rows = [{ name: 'Прямой настил', qty: 17, dims: '1200 × 950 × 435 мм', photoId: files[0].photoId },
      { name: long, qty: 3, dims: '900 × 850 мм', photoId: files[1].photoId },
      { name: 'Арочный мостик', qty: 5, dims: '1800 × 670 × 450 мм', photoId: files[2].photoId },
      { name: 'Лестница', qty: 1, dims: '75 × 45 см', photoId: files[3].photoId }];
    const draft = await create(p);
    await save(p, rows, null).expect(200); // Шаблон изменился уже после создания черновика.
    const count = await passports().countDocuments();
    const before = await counters();
    const ids = files.map(file => new Types.ObjectId(file.photoId));
    const photoFlags = () => db().collection('photos').find({ _id: { $in: ids } }, {
      projection: { sourceDeleting: 1, sourceProtected: 1, sourceDeleteClaim: 1 },
    }).sort({ _id: 1 }).toArray();
    const flagsBefore = await photoFlags();
    const sample = await preview(p, 'print').expect(201).expect('Content-Type', /pdf/);
    const samplePages = await savePdf('sample-booklet', sample.body);
    expect(samplePages.length).toBeGreaterThan(1);
    expect(await passports().countDocuments()).toBe(count);
    expect(await counters()).toEqual(before);
    expect(await photoFlags()).toEqual(flagsBefore);

    const issued = (await issue(draft).expect(200)).body;
    expect(issued.status).toBe('issued');
    expect(issued.passportNumber).toBeTruthy();
    expect((await issue(draft).expect(200)).body.passportNumber).toBe(issued.passportNumber);
    const snapshot = await stored(draft);
    expect(snapshot).toMatchObject({ shortModules: true, modules: rows, presentationVersion: 1, variant: 'short' });
    const first = await download(draft).expect(200).expect('Content-Type', /pdf/);
    const layout = await savePdf('issued-four-images', first.body);
    const seen = new Set(layout.flatMap(page => page.images.map(image => image.size.join('x'))));
    for (const format of formats) expect(seen).toContain(format.width + 'x' + format.height);

    const order = await orderOf(p, neighbor);
    const orderPath = `/api/passports/order/${order.order}`;
    const otherLineBefore = await db().collection('incomes').findOne({ _id: order.neighbor });
    const batch = await http().post(orderPath + '/issue').set(auth()).send({ ...short, lines: [String(order.line)] }).expect(200);
    expect(batch.body).toMatchObject({ issued: [{ incomeId: String(order.line), passportId: expect.any(String) }], skipped: [] });
    const orderId = batch.body.issued[0].passportId;
    expect(await stored(orderId)).toMatchObject({ shortModules: true, modules: rows });
    const orderPdf = () => http().get(orderPath + '/pdf').query({ ids: orderId, mode: 'pages', readOnly: 1 }).set(auth()).expect(200);
    const mergedLayout = await savePdf('order', (await orderPdf()).body);
    const orderImages = new Set(mergedLayout.flatMap(page => page.images.map(image => image.size.join('x'))));
    for (const format of formats) expect(orderImages).toContain(format.width + 'x' + format.height);

    await http().delete(`/api/products/${p}/photos/${files[0].linkId}`).set(auth()).expect(204);
    const other = [{ name: 'Новый состав без габаритов и рисунка', qty: 11 }];
    await save(p, other, rows).expect(200);
    await http().delete(`/api/photos/${files[0].photoId}`).set(auth()).expect(409);
    expect(hash(await fs.readFile(files[0].disk))).toBe(files[0].digest);
    const reread = await download(draft).expect(200);
    expect(await savePdf('issued-after-replacement', reread.body)).toEqual(layout);

    const freshId = await create(p);
    await issue(freshId).expect(200);
    expect(await stored(freshId)).toMatchObject({ shortModules: true, modules: other });
    expect((await stored(freshId))?.passportNumber).not.toBe(issued.passportNumber);
    const fresh = await download(freshId).expect(200);
    expect(await savePdf('new-number-new-modules', fresh.body)).not.toEqual(layout);
    await save(p, [], other).expect(200);
    expect(await savePdf('order-after-clear', (await orderPdf()).body)).toEqual(mergedLayout);
    expect(await savePdf('issued-after-clear', (await download(draft).expect(200)).body)).toEqual(layout);
    expect(await stored(draft)).toEqual(snapshot);
    expect(await db().collection('incomes').findOne({ _id: order.neighbor })).toEqual(otherLineBefore);
    expect(await passports().countDocuments({ incomeId: order.neighbor })).toBe(0);
    expect((await products().findOne({ _id: p }))?.composition).toEqual(composition);

    const newName = 'Новое название только в редакции паспорта';
    const edited = await http().patch(`/api/passports/${draft}`).set(auth()).send({ name: newName }).expect(200);
    expect(edited.body).toMatchObject({ name: newName, revision: 2, passportNumber: issued.passportNumber, modules: rows });
    const editedSnapshot = (await stored(draft))!;
    const sources = (value: Record<string, string>) => Object.fromEntries(ids.map(photo => [String(photo), value[String(photo)]]));
    const originalSources = sources(snapshot!.printSnapshot.photoUrls);
    expect(Object.values(originalSources).every(Boolean)).toBe(true);
    expect(sources(editedSnapshot.printSnapshot.photoUrls)).toEqual(originalSources);
    expect(sources(editedSnapshot.revisions[0].data.printSnapshot.photoUrls)).toEqual(originalSources);
    const editedPages = await savePdf('issued-new-revision', (await download(draft).expect(200)).body);
    const imageDigests = (pages: typeof layout) => pages.flatMap(page =>
      page.images.filter(image => seen.has(image.size.join('x'))).map(({ size, pixels }) => ({ size, pixels })));
    expect(imageDigests(editedPages)).toEqual(imageDigests(layout));
  });

  it('пустой состав фиксируется, прежний short остаётся скрытым, legacy и full сохраняют свой вывод', async () => {
    const p = await makeProduct();
    const photo = await upload(118, 79, '#58607b');
    await attach(p, photo.photoId);
    const rows = [{ name: 'Уже существующий состав', qty: 4, dims: '90 × 40 см', photoId: photo.photoId }];
    const empty = await create(p);
    await issue(empty).expect(200);
    const state = await stored(empty);
    expect(state).toMatchObject({ shortModules: true, modules: [] });
    const emptyLayout = await savePdf('without-modules', (await download(empty).expect(200)).body);
    await save(p, rows, null).expect(200);
    expect(await pdfEvidence((await download(empty).expect(200)).body)).toEqual(emptyLayout);

    // Старый short имеет снимок прежней версии и непечатные C095-строки.
    const oldShape = Object.fromEntries(Object.entries(state!).filter(([key]) =>
      !['_id', 'passportNumber', 'warrantyCode', 'productCode'].includes(key)));
    const clone = async (data: object) => String((await passports().insertOne({
      ...oldShape, creationScopeKey: 'fixture/' + randomUUID(), ...data,
    })).insertedId);
    const legacyShape = { modules: rows };
    const hidden = await clone({ ...legacyShape, passportNumber: '33104' });
    await passports().updateOne({ _id: new Types.ObjectId(hidden) }, { $unset: { shortModules: '' } });
    const hiddenPdf = await savePdf('preserved-short', (await download(hidden).expect(200)).body);
    await passports().updateOne({ _id: new Types.ObjectId(hidden) }, { $set: { modules: [] } });
    expect(await pdfEvidence((await download(hidden).expect(200)).body)).toEqual(hiddenPdf);
    const pictureUrl = (await db().collection('photos').findOne({ _id: new Types.ObjectId(photo.photoId) }))!.storageUrl;
    const full = await clone({ ...legacyShape, variant: 'full', passportNumber: '33105',
      printSnapshot: { ...state!.printSnapshot, photoUrls: { ...state!.printSnapshot.photoUrls, [photo.photoId]: pictureUrl } },
    });
    const preVersion = await clone({ ...legacyShape, presentationVersion: null, variant: null, passportNumber: '33106' });
    const fullPdf = await savePdf('preserved-full', (await download(full).expect(200)).body);
    const legacyPdf = await savePdf('preserved-legacy', (await download(preVersion).expect(200)).body);
    await save(p, [{ name: 'Другой шаблон', qty: 2 }], rows).expect(200);
    expect(await pdfEvidence((await download(hidden).expect(200)).body)).toEqual(hiddenPdf);
    expect(hiddenPdf.flatMap(page => page.images.map(image => image.size.join('x')))).not.toContain('118x79');
    for (const [passport, pdf] of [[full, fullPdf], [preVersion, legacyPdf]] as const) {
      expect(pdf.flatMap(page => page.images.map(image => image.size.join('x')))).toContain('118x79');
      expect(await pdfEvidence((await download(passport).expect(200)).body)).toEqual(pdf);
      await passports().updateOne({ _id: new Types.ObjectId(passport) }, { $set: { modules: [] } });
      expect(await pdfEvidence((await download(passport).expect(200)).body)).not.toEqual(pdf);
    }
  });

  it('два одновременных прикрепления и повтор возвращают одну связь модуля', async () => {
    const p = await makeProduct();
    const photo = await upload(92, 63, '#714e72');
    const [first, second] = await Promise.all([attach(p, photo.photoId), attach(p, photo.photoId)]);
    expect(first).toMatch(/^[a-f0-9]{24}$/);
    expect(second).toBe(first);
    expect(await attach(p, photo.photoId)).toBe(first);
    const links = await db().collection('productphotos').find({
      productId: p, photoId: new Types.ObjectId(photo.photoId), purpose: 'passport', kind: 'module', deletedAt: null,
    }).toArray();
    expect(links.map(link => String(link._id))).toEqual([first]);
  });

  it('групповая печать с готовым PDF целиком отклоняется из-за испорченного рисунка short', async () => {
    const p = await makeProduct();
    const neighbor = await makeProduct();
    const picture = await upload(125, 72, '#305293');
    await attach(p, picture.photoId);
    await save(p, [{ name: 'Повреждённая после выдачи секция', qty: 1, photoId: picture.photoId }], null).expect(200);
    const order = await orderOf(p, neighbor);
    const orderPath = `/api/passports/order/${order.order}`;
    const batch = await http().post(orderPath + '/issue').set(auth()).send({ ...short, lines: [String(order.line)] }).expect(200);
    expect(batch.body.issued).toHaveLength(1);
    const generated = batch.body.issued[0].passportId;
    const sample = await preview(neighbor).expect(201).expect('Content-Type', /pdf/);
    const file = (await http().post('/api/passports/ready').set(auth())
      .field('productId', String(neighbor)).field('incomeId', String(order.neighbor))
      .field('salesOrderId', String(order.order)).field('supplierOrgId', String(our))
      .attach('file', sample.body, { filename: 'c324-ready.pdf', contentType: 'application/pdf' }).expect(201)).body;
    expect(file).toMatchObject({ status: 'issued', printSource: 'file' });
    const groupPdf = () => http().get(orderPath + '/pdf').query({ mode: 'pages', readOnly: 1 }).set(auth());
    const group = await groupPdf().expect(200).expect('Content-Type', /pdf/);
    const attached = await download(id(file)).expect(200).expect('Content-Type', /pdf/);
    expect((await pdfEvidence(group.body)).length).toBeGreaterThan((await pdfEvidence(attached.body)).length);
    const bytes = await fs.readFile(picture.disk);
    await fs.writeFile(picture.disk, 'C324: повреждение после выдачи');
    try {
      const bad = await groupPdf().expect(400);
      expect(bad.headers['content-type']).not.toMatch(/pdf/);
      expect(JSON.stringify(bad.body)).toContain('Повреждённая после выдачи секция');
      expect(JSON.stringify(bad.body)).not.toContain('/uploads/');
      await download(generated).expect(400);
      await download(id(file)).expect(200).expect('Content-Type', /pdf/);
    } finally { await fs.writeFile(picture.disk, bytes); }

    // Ошибка прежнего вида (обязательный общий рисунок) по C112 пропускает только один паспорт.
    const unready = { $set: { 'printSnapshot.readiness.requiredImages': ['safety_zone'] } };
    await passports().updateOne({ _id: new Types.ObjectId(generated) }, unready);
    const partial = await groupPdf().expect(200).expect('Content-Type', /pdf/);
    expect(partial.headers['x-failed-passports']).toBeTruthy();
    expect((await pdfEvidence(partial.body)).length).toBe((await pdfEvidence(attached.body)).length);
  });

  it('пересечение HTTP выдачи и DELETE никогда не оставляет выпущенный паспорт без рисунка', async () => {
    const p = await makeProduct();
    const picture = await upload(98, 76, '#745a28');
    await attach(p, picture.photoId);
    await save(p, [{ name: 'Рисунок при одновременной операции', qty: 5, photoId: picture.photoId }], null).expect(200);
    const passport = await create(p);
    const before = await counters();
    const [printed, deleted] = await Promise.all([
      issue(passport),
      http().delete(`/api/photos/${picture.photoId}`).set(auth()),
    ]);
    if (printed.status === 200) {
      expect(deleted.status).toBe(409);
      await expect(fs.stat(picture.disk)).resolves.toBeDefined();
      await download(passport).expect(200);
      expect((await stored(passport))?.status).toBe('issued');
    } else {
      expect([400, 409]).toContain(printed.status);
      expect(deleted.status).toBe(204);
      expect((await stored(passport))?.status).toBe('draft');
      expect(await counters()).toEqual(before);
      await issue(passport).expect(400);
    }
  });
});
