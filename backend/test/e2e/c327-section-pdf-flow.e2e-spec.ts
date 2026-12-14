import { randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { isAbsolute, join } from 'path';
import { Types } from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import PdfKit from 'pdfkit';
import request from 'supertest';
import { uploadsRoot } from '../../src/common/uploads/safe-path';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { makeC327PassportArt } from '../setup/c327-passport-art';
import { createTestApp, type TestContext } from '../setup/test-db';

const dimensions = { length: 430, width: 430, height: 501, unit: 'мм' };
const pair = { length: 328, width: 328 };
const caption = 'Д — 328 мм, Ш — 328 мм';
const corrected = { length: 412.5, width: 269 };
const revisedCaption = 'Д — 412,5 мм, Ш — 269 мм';
const short = { presentationVersion: 1, variant: 'short' } as const;
const full = { ...short, variant: 'full' } as const;
const id = (record: { id?: string; _id?: string }) => String(record.id ?? record._id);

function assertIsolated() {
  const { MONGO_DB_TEST: db, MONGO_URI: uri, MONGO_PORT: port, UPLOAD_DIR: uploads } = process.env;
  const mongo = uri ? new URL(uri) : null;
  const owned = db === 'datacore-test-c327' || /^datacore-test-[a-f0-9]{24}-[1-4]-night$/.test(db ?? '');
  if (process.env.DC_NIGHT_E2E !== '1' || !owned || mongo?.protocol !== 'mongodb:' ||
      mongo.hostname !== '127.0.0.1' || mongo.port !== port || !port || Number(port) < 1024 ||
      [3000, 3001, 3002, 27017, 27018, 27118].includes(Number(port)) ||
      ![`/${db}`, '/x'].includes(mongo.pathname) || mongo.searchParams.get('replicaSet') !== 'rs0' ||
      mongo.searchParams.get('directConnection') !== 'true' || !uploads || !isAbsolute(uploads)) {
    throw new Error('C327 требует отдельную MongoDB rs0 на loopback и свой каталог загрузок');
  }
}

describe('C327. Размеры разреза из Inventor в реальной печати', () => {
  let ctx: TestContext | undefined;
  let token: string;
  const org = new Types.ObjectId();
  const installation = new Types.ObjectId();
  const db = () => ctx!.connection.db!;
  const http = () => request(ctx!.app.getHttpServer());
  const auth = () => authHeader(token);
  const passports = () => db().collection('productpassports');
  const products = () => db().collection('products');

  beforeAll(async () => {
    assertIsolated();
    await mkdir(uploadsRoot(), { recursive: true });
    ctx = await createTestApp({ strictValidation: true });
    expect(ctx.connection.name).toBe(process.env.MONGO_DB_TEST);
    token = (await loginAsAdmin(ctx.app)).access;
    await db().collection('organizations').insertOne({
      _id: org, name: 'Учебное производство', shortName: 'Учебное производство', isOurCompany: true, deletedAt: null,
    });
    await db().collection('dict_values').insertMany([
      { dict: 'passportCategories', code: 'BLG', name: 'Благоустройство', serviceLifeYears: 5, warrantyMonths: 12, requiredImages: 'mounting', deletedAt: null },
      { dict: 'passportInstall', _id: installation, code: 'ON_SURFACE', name: 'На поверхности', deletedAt: null },
    ]);
    const section = { key: 'general', title: 'Правила безопасности', paragraphs: ['Прекратить использование при повреждении.'] };
    await db().collection('passporttemplates').insertMany(['ALL_V2', 'BLG'].map(category => ({
      category, version: 1, isActive: true, deletedAt: null, sections: [section], tables: [],
    })));
  });
  afterAll(async () => { await ctx?.cleanup(); });

  async function makeProduct(name: string) {
    return (await products().insertOne({
      name, sku: 'C327-' + randomUUID(), dimensions, weightKg: 73.8, deletedAt: null,
      purpose: 'Учебная фикстура измерений.',
      passportDefaults: {
        passportCategory: 'BLG', installationTypeId: installation,
        simpleDescription: { text: 'Учебное изделие с читаемой схемой установки.', partIds: [] },
      },
    })).insertedId;
  }

  async function upload(bytes: Buffer) {
    const { body } = await http().post('/api/photos/upload').set(auth())
      .attach('file', bytes, { filename: 'c327.png', contentType: 'image/png' }).expect(201);
    return id(body);
  }

  async function verifyPdf(name: string, render: () => Promise<request.Response>, expectedCaption: string, otherCaption: string) {
    const text = jest.spyOn(PdfKit.prototype, 'text');
    let response: request.Response;
    let lines: string;
    try {
      response = await render();
      lines = text.mock.calls.map(([value]) => String(value)).join('\n');
    } finally {
      text.mockRestore();
    }
    expect(response.header['content-type']).toMatch(/application\/pdf/);
    expect((await PDFDocument.load(response.body)).getPageCount()).toBeGreaterThan(0);
    expect(lines.split(expectedCaption)).toHaveLength(2);
    expect(lines).not.toContain(otherCaption);
    expect(lines).toMatch(/430\s*×\s*430\s*×\s*501/);
    expect(lines).toContain('73,8');
    const output = process.env.C327_EVIDENCE_DIR;
    if (output) {
      if (!isAbsolute(output)) throw new Error('C327_EVIDENCE_DIR должен быть абсолютным');
      await mkdir(output, { recursive: true });
      await writeFile(join(output, name + '.pdf'), response.body, { flag: 'wx' });
    }
  }

  it('подтверждает отдельные Д и Ш, сохраняет историю при правке и печатает заказ с исходной парой', async () => {
    const product = await makeProduct('Учебная урна C327');
    const neighbor = await makeProduct('Соседняя учебная позиция');
    const art = await makeC327PassportArt();
    const overviewId = await upload(art.overview);
    const dimensionsId = await upload(art.overall);
    const sectionPhotoId = await upload(art.first);
    const importPath = `/api/products/${product}/passport-import`;
    const { body: context } = await http().get(importPath + '-context').set(auth()).expect(200);
    expect(context.supportsSectionDimensions).toBe(true);
    const { body: imported } = await http().post(importPath).set(auth()).send({
      contextToken: context.contextToken,
      images: [
        { kind: 'overview', photoId: overviewId },
        { kind: 'dimensions', photoId: dimensionsId },
        { kind: 'foundation', photoId: sectionPhotoId },
      ],
      confirmed: { installationTypeId: String(installation), sectionDimensions: pair },
    }).expect(200);
    expect(imported.confirmedFields).toContain('passportDefaults.sectionDimensions');
    expect(await products().findOne({ _id: product })).toMatchObject({ dimensions, weightKg: 73.8 });
    const binding = { ...pair, photoId: sectionPhotoId };
    const target = { photoId: sectionPhotoId, kind: 'mounting', installationTypeId: String(installation) };
    const template = async () => (await http().get(`/api/showcase/${product}/passport-template?variant=short`).set(auth()).expect(200)).body;
    expect(await template()).toMatchObject({
      defaults: { sectionDimensions: binding },
      document: { sectionDimensions: binding, sectionDimensionsTarget: target },
    });

    const preview = (presentation: typeof short | typeof full) => http().post('/api/passports/preview').set(auth())
      .send({ productId: String(product), ...presentation, mode: 'pages', pack: 'passport' }).expect(201);
    await verifyPdf('short', async () => preview(short), caption, revisedCaption);
    await verifyPdf('full', async () => preview(full), caption, revisedCaption);

    const created = (await http().post('/api/passports').set(auth()).send({
      productId: String(product), supplierOrgId: String(org), creationKey: randomUUID(), ...short,
    }).expect(201)).body;
    const passport = id(created);
    const path = `/api/passports/${passport}`;
    const issued = (await http().post(path + '/issue').set(auth()).send(short).expect(200)).body;
    const first = await passports().findOne({ _id: new Types.ObjectId(passport) });
    const print = async () => http().get(path + '/pdf').query({ mode: 'pages', pack: 'passport', readOnly: 1 }).set(auth()).expect(200);
    await verifyPdf('issued-before-revision', print, caption, revisedCaption);
    const read = (await http().get(path).set(auth()).expect(200)).body;
    expect(read).toMatchObject({ sectionDimensions: binding, sectionDimensionsTarget: target });
    const revision = {
      expectedUpdatedAt: read.updatedAt,
      expectedSectionDimensionsTarget: read.sectionDimensionsTarget,
      sectionDimensions: { ...corrected, photoId: sectionPhotoId },
    };
    const saveRevision = () => http().patch(path + '?newRevision=1').set(auth()).send(revision);
    const next = (await saveRevision().expect(200)).body;
    expect(next.passportNumber).toBe(issued.passportNumber);
    expect(next.revision).toBe(issued.revision + 1);
    await saveRevision().expect(409);
    const revised = await passports().findOne({ _id: new Types.ObjectId(passport) });
    expect(revised?.revision).toBe(next.revision);
    expect(revised?.revisions.at(-1)?.data.printSnapshot.sectionDimensions).toEqual(first?.printSnapshot.sectionDimensions);
    await verifyPdf('issued-after-revision', print, revisedCaption, caption);
    expect((await template()).document.sectionDimensions).toEqual(binding);

    const { insertedId: order } = await db().collection('salesorders').insertOne({
      orderNo: randomUUID(), companyId: org, customer: 'Учебный заказчик', deletedAt: null,
    });
    const { insertedIds } = await db().collection('incomes').insertMany([product, neighbor].map((productId, i) => ({
      orderId: order, productId, title: `Учебная позиция ${i + 1}`, lineNo: i + 1, qty: i + 2, deletedAt: null,
    })));
    const orderPath = `/api/passports/order/${order}`;
    const neighborBefore = await db().collection('incomes').findOne({ _id: insertedIds[1] });
    const batch = (await http().post(orderPath + '/issue').set(auth()).send({
      ...short, lines: [String(insertedIds[0])],
    }).expect(200)).body;
    expect(batch).toMatchObject({ issued: [{ incomeId: String(insertedIds[0]), passportId: expect.any(String) }], skipped: [] });
    await verifyPdf('order-booklet', async () => http().get(orderPath + '/pdf').query({
      ids: batch.issued[0].passportId, mode: 'print', readOnly: 1,
    }).set(auth()).expect(200), caption, revisedCaption);
    expect(await db().collection('incomes').findOne({ _id: insertedIds[1] })).toEqual(neighborBefore);
    expect(await passports().countDocuments({ incomeId: insertedIds[1] })).toBe(0);
  });
});
