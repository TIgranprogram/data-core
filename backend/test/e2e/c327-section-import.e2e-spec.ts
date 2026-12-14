import type { INestApplication } from '@nestjs/common';
import { promises as fs } from 'fs';
import { Types } from 'mongoose';
import { join } from 'path';
import PdfKit from 'pdfkit';
import sharp from 'sharp';
import request from 'supertest';
import { uploadsRoot } from '../../src/common/uploads/safe-path';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C327: размеры только своей схемы А–А', () => {
  let ctx: TestContext | undefined, app: INestApplication, token: string;
  const files: string[] = [];
  const model = { length: 430, width: 430, height: 501, unit: 'мм' };
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token);
  const oid = (id: string) => new Types.ObjectId(id);
  const kinds = ['overview', 'dimensions', 'foundation'];

  beforeAll(async () => {
    if (process.env.MONGO_DB_TEST !== 'datacore-test-c327' || !['localhost', '127.0.0.1'].includes(new URL(process.env.MONGO_URI!).hostname)) {
      throw new Error('Только одноразовая локальная БД C327');
    }
    ctx = await createTestApp({ strictValidation: true });
    expect(ctx.connection.name).toBe(process.env.MONGO_DB_TEST);
    app = ctx.app;
    token = (await loginAsAdmin(app)).access;
    await fs.mkdir(uploadsRoot(), { recursive: true });
    await db().collection('dict_values').insertOne({
      dict: 'passportCategories', code: 'BLG', name: 'Благоустройство', serviceLifeYears: 5, warrantyMonths: 12, deletedAt: null,
    });
    await db().collection('passporttemplates').insertMany(['ALL_V2', 'BLG'].map(category => ({
      category, version: 1, isActive: true, deletedAt: null,
      sections: [{ key: 'general', title: 'Безопасность', paragraphs: ['Прекратить использование при повреждении.'] }], tables: [],
    })));
  });

  afterAll(async () => {
    await ctx?.cleanup();
    await Promise.all(files.map(file => fs.unlink(file).catch(() => undefined)));
  });

  async function images(color: string) {
    return Promise.all(kinds.map(async (kind, index) => {
      const _id = new Types.ObjectId();
      const name = `c327-${_id}.png`;
      const file = join(uploadsRoot(), name);
      files.push(file);
      await sharp({ create: { width: 100 + 10 * index, height: 70, channels: 3, background: color } }).png().toFile(file);
      await db().collection('photos').insertOne({ _id, storageUrl: `/uploads/${name}`, mimeType: 'image/png', deletedAt: null });
      return { kind, photoId: String(_id) };
    }));
  }

  async function installation(code: string) {
    return (await db().collection('dict_values').insertOne({ dict: 'passportInstall', code, name: `C327 ${code}`, deletedAt: null })).insertedId;
  }

  async function fixture(code = 'EMBEDDED') {
    const installId = await installation(code);
    const productPictures = await images('#445500');
    const instancePictures = await images('#445500');
    const third = code === 'EMBEDDED' ? 'foundation' : 'mounting';
    const ownRows = (rows: typeof productPictures) => rows.map(row => ({ kind: row.kind === 'foundation' ? third : row.kind, photoId: oid(row.photoId) }));
    const productId = (await db().collection('products').insertOne({
      name: 'C327 Учебная урна', dimensions: model, weightKg: 73.8, deletedAt: null,
      passportDefaults: { installationTypeId: installId, passportCategory: 'BLG' },
    })).insertedId;
    await db().collection('productphotos').insertMany(ownRows(productPictures).map(row => ({ ...row, productId, purpose: 'passport', deletedAt: null })));
    const passport = {
      productId, installationTypeId: installId, name: 'C327 Учебная урна', status: 'issued', revision: 1,
      length: model.length, width: model.width, height: model.height, weight: 73.8,
      images: ownRows(instancePictures), deletedAt: null, updatedAt: new Date(),
    };
    const passportId = (await db().collection('productpassports').insertOne({ ...passport, passportNumber: `C327-${new Types.ObjectId()}` })).insertedId;
    const draftId = (await db().collection('productpassports').insertOne({ ...passport, status: 'draft', passportNumber: `draft-${new Types.ObjectId()}` })).insertedId;
    const closedOrderId = (await db().collection('salesorders').insertOne({ stage: 'closed', deletedAt: null })).insertedId;
    const closed = { ...passport, salesOrderId: closedOrderId, passportNumber: `C327-closed-${new Types.ObjectId()}` };
    const attached = { ...passport, printFile: { url: '/uploads/c327-untouched.pdf' }, passportNumber: `C327-file-${new Types.ObjectId()}` };
    const closedId = (await db().collection('productpassports').insertOne(closed)).insertedId;
    const attachedId = (await db().collection('productpassports').insertOne(attached)).insertedId;
    const priorClosed = await db().collection('productpassports').findOne({ _id: closedId });
    const priorAttached = await db().collection('productpassports').findOne({ _id: attachedId });
    const url = `/api/products/${productId}/passport-import`;
    const templateUrl = `/api/showcase/${productId}/passport-template?variant=short`;
    const context = async () => (await http().get(`${url}-context`).set(auth()).expect(200)).body;
    const product = () => db().collection('products').findOne({ _id: productId });
    const instance = (id = passportId) => db().collection('productpassports').findOne({ _id: id });
    const send = (body: object) => http().post(url).set(auth()).send(body);
    return { productId, installId, productPictures, instancePictures, passportId, draftId, closedId, attachedId,
      priorClosed, priorAttached, templateUrl, context, product, instance, send };
  }

  it('те же пиксели сохраняют различные ID, новое число даёт редакцию, закрытый и готовый PDF не меняются', async () => {
    const f = await fixture();
    const newIds = await images('#445500');
    const context = await f.context();
    expect(context.supportsSectionDimensions).toBe(true);
    const body = { contextToken: context.contextToken, images: newIds, confirmed: { sectionDimensions: { length: 328, width: 328 } } };
    expect((await f.send(body).expect(200)).body).toMatchObject({
      status: 'applied', updatedKinds: [], confirmedFields: ['passportDefaults.sectionDimensions'],
      issued: [{ id: String(f.passportId), fromRevision: 1, toRevision: 2 }],
      skipped: expect.arrayContaining([
        { id: String(f.closedId), reason: 'order_closed' },
        { id: String(f.attachedId), reason: 'printFile' },
      ]),
    });
    const productPhoto = f.productPictures[2].photoId;
    const issuedPhoto = f.instancePictures[2].photoId;
    expect(productPhoto).not.toBe(issuedPhoto);
    expect(await f.product()).toMatchObject({ dimensions: model, weightKg: 73.8, passportDefaults: { sectionDimensions: {
      length: 328, width: 328, photoId: productPhoto,
    } } });
    expect(await f.instance(f.draftId)).toMatchObject({ sectionDimensions: { length: 328, width: 328, photoId: productPhoto } });
    expect(await f.instance()).toMatchObject({ length: 430, width: 430, height: 501, weight: 73.8, revision: 2,
      sectionDimensions: { length: 328, width: 328, photoId: issuedPhoto },
      revisions: [{ revision: 1, data: { sectionDimensions: null } }],
    });
    expect((await f.send(body).expect(200)).body.status).toBe('unchanged');
    const next = { length: 328.5, width: 292.25 };
    await f.send({ ...body, confirmed: { sectionDimensions: next } }).expect(409);
    await f.send({ ...body, contextToken: (await f.context()).contextToken, confirmed: { sectionDimensions: next } }).expect(200);
    expect(await f.instance()).toMatchObject({ revision: 3, sectionDimensions: { ...next, photoId: issuedPhoto },
      revisions: [{ revision: 1, data: { sectionDimensions: null } }, { revision: 2, data: { sectionDimensions: { length: 328, width: 328, photoId: issuedPhoto } } }],
    });
    expect(await f.instance(f.closedId)).toEqual(f.priorClosed);
    expect(await f.instance(f.attachedId)).toEqual(f.priorAttached);
    const token2 = (await f.context()).contextToken;
    expect((await f.send({ contextToken: token2, images: newIds, confirmed: {} }).expect(200)).body.status).toBe('unchanged');
    await http().delete(`/api/photos/${issuedPhoto}`).set(auth()).expect(409);
    await f.send({ contextToken: token2, images: await images('#aa7700'), confirmed: {} }).expect(200);
    expect(await f.product()).toMatchObject({ passportDefaults: { sectionDimensions: null } });
    expect(await f.instance()).toMatchObject({ sectionDimensions: null });
    expect(await f.instance(f.closedId)).toEqual(f.priorClosed);
    expect(await f.instance(f.attachedId)).toEqual(f.priorAttached);
  });

  it('шаблон даёт цель даже без пары, прежняя установка с тем же фото даёт 409, чужое фото не подходит', async () => {
    const f = await fixture('ON_SURFACE');
    const target = { photoId: f.productPictures[2].photoId, kind: 'mounting', installationTypeId: String(f.installId) };
    expect((await http().get(f.templateUrl).set(auth()).expect(200)).body.document).toMatchObject({ sectionDimensions: null, sectionDimensionsTarget: target });
    const pair = { length: 328, width: 310.5, photoId: target.photoId };
    const patch = (sectionDimensionsTarget: object | null, dimensions: object | null, expected: object | null = null) =>
      http().patch(f.templateUrl).set(auth()).send({
        changes: { sectionDimensions: dimensions }, expected: { sectionDimensions: expected, sectionDimensionsTarget },
      });
    const second = await installation('ON_SURFACE');
    await db().collection('products').updateOne({ _id: f.productId }, { $set: { 'passportDefaults.installationTypeId': second } });
    await patch(target, pair).expect(409);
    const latest = { ...target, installationTypeId: String(second) };
    await patch(latest, { ...pair, photoId: f.instancePictures[2].photoId }).expect(409);
    const updated = (await patch(latest, pair).expect(200)).body.document;
    expect(updated).toMatchObject({ sectionDimensions: pair, sectionDimensionsTarget: latest });
    expect(updated).not.toHaveProperty('sectionDimensionsInstallationId');
    await http().delete(`/api/photos/${target.photoId}`).set(auth()).expect(409);
    await patch(latest, null, pair).expect(200);
    expect((await f.product())?.passportDefaults?.sectionDimensions).toBeUndefined();
  });

  it('болтовой узел и неполная или неположительная пара отклоняются без записи', async () => {
    const f = await fixture('BOLTED');
    const contextToken = (await f.context()).contextToken;
    const before = await f.product();
    for (const sectionDimensions of [{ length: 328, width: 328 }, { length: 330 }, { length: 0, width: 328 }]) {
      await f.send({ contextToken, images: f.productPictures, confirmed: { sectionDimensions } }).expect(400);
    }
    expect(await f.product()).toEqual(before);
  });

  it('в черновике на фото изделия видна свежая пара шаблона, на собственной схеме остаётся собственная', async () => {
    const f = await fixture();
    const productPhoto = f.productPictures[2].photoId;
    const first = { length: 328, width: 328 };
    const next = { length: 328.5, width: 290 };
    const old = { ...first, photoId: productPhoto };
    const corrected = { ...next, photoId: productPhoto };
    const target = { photoId: productPhoto, kind: 'foundation', installationTypeId: String(f.installId) };
    await f.send({ contextToken: (await f.context()).contextToken, images: f.productPictures,
      confirmed: { sectionDimensions: first },
    }).expect(200);
    await db().collection('productpassports').updateOne({ _id: f.draftId }, { $set: { presentationVersion: 1, variant: 'short', passportCategory: 'BLG' } });
    expect(await f.instance(f.draftId)).toMatchObject({ sectionDimensions: old });
    await http().patch(f.templateUrl).set(auth()).send({
      changes: { sectionDimensions: corrected }, expected: { sectionDimensions: old, sectionDimensionsTarget: target },
    }).expect(200);
    const updated = (await http().get(`/api/passports/${f.draftId}`).set(auth()).expect(200)).body;
    expect(updated).toMatchObject({ sectionDimensions: corrected, sectionDimensionsTarget: target });
    await http().patch(`/api/passports/${f.draftId}`).set(auth()).send({
      sectionDimensions: old, expectedSectionDimensionsTarget: target, expectedUpdatedAt: updated.updatedAt,
    }).expect(409);
    const ownInstallId = await installation('EMBEDDED');
    const own = { ...old, photoId: f.instancePictures[2].photoId };
    await db().collection('productpassports').updateOne({ _id: f.draftId }, { $set: {
      installationTypeId: ownInstallId, sectionDimensions: own, sectionDimensionsInstallationId: String(ownInstallId),
    } });
    expect((await http().get(`/api/passports/${f.draftId}`).set(auth()).expect(200)).body).toMatchObject({
      sectionDimensions: own, sectionDimensionsTarget: { photoId: own.photoId, kind: 'foundation', installationTypeId: String(ownInstallId) },
    });
  });

  it('первый импорт под nullable defaults не ломается, а корневой legacy-профиль связывает книжку, CAS и PDF', async () => {
    const f = await fixture('ON_SURFACE');
    await db().collection('products').updateOne({ _id: f.productId }, { $set: { installationTypeId: f.installId, passportDefaults: null } });
    const pair = { length: 328, width: 312 };
    const photoId = f.productPictures[2].photoId;
    const fullPair = { ...pair, photoId };
    const target = { photoId, kind: 'mounting', installationTypeId: String(f.installId) };
    await f.send({ contextToken: (await f.context()).contextToken, images: f.productPictures,
      confirmed: { installationTypeId: String(f.installId), sectionDimensions: pair },
    }).expect(200);
    expect(await f.product()).toMatchObject({ passportDefaults: { installationTypeId: f.installId, sectionDimensions: fullPair } });
    const first = (await http().get(f.templateUrl).set(auth()).expect(200)).body;
    expect(first.document).toMatchObject({ sectionDimensions: fullPair, sectionDimensionsTarget: target });
    const unrelated = await installation('BOLTED');
    await db().collection('products').updateOne({ _id: f.productId }, { $set: {
      'passportDefaults.installationTypeId': unrelated, 'passportDefaults.passportCategory': 'BLG',
      'passportDefaults.simpleDescription': { text: 'Учебная урна', partIds: [] },
    } });
    const second = (await http().get(f.templateUrl).set(auth()).expect(200)).body;
    expect(second.document).toMatchObject({ sectionDimensions: fullPair, sectionDimensionsTarget: target });
    const edited = { length: 331, width: 300, photoId };
    await http().patch(f.templateUrl).set(auth()).send({
      changes: { sectionDimensions: edited }, expected: { sectionDimensions: fullPair, sectionDimensionsTarget: target },
    }).expect(200);
    const spy = jest.spyOn(PdfKit.prototype, 'text');
    try {
      const pdf = await http().post('/api/passports/preview').set(auth()).send({ productId: String(f.productId), mode: 'pages', pack: 'passport' }).expect(201);
      expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
      const lines = spy.mock.calls.map(([value]) => String(value)).join('\n');
      expect(lines).toContain('Д — 331 мм, Ш — 300 мм');
      expect(lines).not.toContain('Д — 328 мм, Ш — 312 мм');
    } finally { spy.mockRestore(); }
  });

  it('старый импорт Г тоже сохраняет вложенные поля под nullable defaults', async () => {
    const f = await fixture();
    const concrete = await installation('CONCRETE_POSTS');
    await db().collection('products').updateOne({ _id: f.productId }, { $set: { installationTypeId: concrete, passportDefaults: null } });
    await f.send({ contextToken: (await f.context()).contextToken, images: f.productPictures,
      confirmed: { installationTypeId: String(concrete), foundationDepth: 630 },
    }).expect(200);
    expect(await f.product()).toMatchObject({ passportDefaults: { installationTypeId: concrete, foundationDepth: 630 } });
  });

  it.each([false, true])('ручная привязка конкурирует с DELETE источника (алиас: %s)', async (alias) => {
    const f = await fixture('ON_SURFACE');
    const photoId = f.productPictures[2].photoId;
    const source = await db().collection('photos').findOne({ _id: oid(photoId) });
    const deleteId = alias ? String((await db().collection('photos').insertOne({
      storageUrl: source!.storageUrl, mimeType: 'image/png', deletedAt: null,
    })).insertedId) : photoId;
    const expected = { sectionDimensions: null, sectionDimensionsTarget: { kind: 'mounting', photoId, installationTypeId: String(f.installId) } };
    const sectionDimensions = { length: 328, width: 327, photoId };
    const [set, del] = await Promise.all([
      http().patch(f.templateUrl).set(auth()).send({ changes: { sectionDimensions }, expected }),
      http().delete(`/api/photos/${deleteId}`).set(auth()),
    ]);
    expect([[200, 409], [409, 204]]).toContainEqual([set.status, del.status]);
    if (set.status === 200) {
      expect(await f.product()).toMatchObject({ passportDefaults: { sectionDimensions } });
      expect(await db().collection('photos').findOne({ _id: oid(photoId) })).toMatchObject({ sourceProtected: true });
    } else {
      expect((await f.product())?.passportDefaults?.sectionDimensions).toBeUndefined();
    }
  });
});
