import { createHash, randomUUID } from 'crypto';
import { request as httpRequest } from 'http';
import { promises as fs } from 'fs';
import { isAbsolute, join } from 'path';
import PDFKit from 'pdfkit';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import request from 'supertest';
import sharp from 'sharp';
import { Types } from 'mongoose';
import { uploadsRoot } from '../../src/common/uploads/safe-path';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

function assertIsolated() {
  const name = process.env.MONGO_DB_TEST ?? '';
  const uri = process.env.MONGO_URI;
  const target = uri && URL.canParse(uri) ? new URL(uri) : null;
  if (process.env.DC_NIGHT_E2E !== '1' || !/^datacore-test-(?:c378-qa|c173|[a-f0-9]{24}-[1-4]-night)$/.test(name) ||
      target?.protocol !== 'mongodb:' || target.hostname !== '127.0.0.1' ||
      !target.port || target.port !== process.env.MONGO_PORT || Number(target.port) < 1024 || [3000, 3001, 3002, 27017, 27018, 27118].includes(Number(target.port)) ||
      !['/' + name, '/x'].includes(target.pathname) ||
      target.searchParams.get('directConnection') !== 'true' || target.searchParams.get('replicaSet') !== 'rs0' || !isAbsolute(process.env.UPLOAD_DIR ?? '')) {
    throw new Error('C173: требуется учебная MongoDB на отдельном loopback-порту и свой UPLOAD_DIR');
  }
}

function loseIssueBody(port: number, path: string, token: string, variant: string): Promise<number | undefined> {
  const body = JSON.stringify({ presentationVersion: 1, variant });
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'POST', headers: {
      ...authHeader(token), 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
    } }, response => {
      // Получены только заголовки: транзакция выпуска завершилась, тело клиент не читает.
      response.destroy();
      resolve(response.statusCode);
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('Таймаут учебного POST выпуска')));
    req.end(body);
  });
}

describe('C173: адресное дополнение приёмки выпуска', () => {
  let ctx: TestContext, access: string;
  const firm = new Types.ObjectId(), install = new Types.ObjectId(), material = new Types.ObjectId(), element = new Types.ObjectId();
  const files: string[] = [];
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const auth = () => authHeader(access);
  const counters = () => db().collection('counters').find().sort({ _id: 1 }).toArray();
  const rows = () => db().collection('productpassports');
  const id = (value: string) => new Types.ObjectId(value);
  const card = (passport: string) => '/api/passports/' + passport;

  beforeAll(async () => {
    assertIsolated();
    ctx = await createTestApp({ strictValidation: true });
    access = (await loginAsAdmin(ctx.app)).access;
    await db().collection('organizations').insertOne({ _id: firm, name: 'Учебная фирма C173', isOurCompany: true, deletedAt: null });
    await db().collection('dict_values').insertMany([
      { dict: 'passportMaterials', _id: material, code: 'C173_STEEL', name: 'Сталь контрольная', madeOf: 'стали контрольной', deletedAt: null },
      { dict: 'passportElements', _id: element, code: 'C173_PLAY', name: 'Игровая площадка', category: 'DIO', purpose: 'Для игры', deletedAt: null },
      { dict: 'passportInstall', _id: install, code: 'ANCHORS', name: 'Учебное анкерное крепление', deletedAt: null },
    ]);
    const dict = db().collection('dict_values');
    for (const [code, requiredImages] of [['BLG', 'mounting'], ['DIO', 'safety_zone']]) {
      await dict.updateOne({ dict: 'passportCategories', code, deletedAt: null }, {
        $set: { requiredImages, serviceLifeYears: 5, warrantyMonths: 12 },
        $setOnInsert: { name: code, deletedAt: null },
      }, { upsert: true });
    }
    const templates = db().collection('passporttemplates');
    for (const category of ['ALL_V2', 'BLG', 'DIO']) {
      const current = await templates.findOne({ category, isActive: true, deletedAt: null });
      if (!current) await templates.insertOne({ category, version: 1, isActive: true, deletedAt: null,
        sections: [{ key: 'general', title: 'Безопасность', paragraphs: ['Учебное правило безопасности.'] }], tables: [],
      });
    }
    await fs.mkdir(uploadsRoot(), { recursive: true });
  });

  afterAll(async () => {
    await ctx?.cleanup();
    await Promise.all(files.map(file => fs.unlink(file)));
  });

  async function photo(productId: Types.ObjectId, kind: string, width: number, background: string) {
    const file = 'c173-completeness-' + randomUUID() + '.png';
    const target = join(uploadsRoot(), file);
    await sharp({ create: { width, height: 24, channels: 3, background } }).png().toFile(target);
    files.push(target);
    const photoId = (await db().collection('photos').insertOne({
      storageUrl: '/uploads/' + file, mimeType: 'image/png', deletedAt: null,
    })).insertedId;
    await db().collection('productphotos').insertOne({ productId, photoId, kind, purpose: 'passport', sortOrder: 0, deletedAt: null });
    return { id: photoId, file: target };
  }

  async function product(category: 'BLG' | 'DIO', composition: object[] = []) {
    const productId = (await db().collection('products').insertOne({
      sku: 'C173-' + randomUUID(), name: category === 'DIO' ? 'Площадка учебная' : 'Учебный комплект C173', deletedAt: null,
      dimensions: { length: 1500, width: 900, height: 1100, unit: 'мм' }, weightKg: 12.5, purpose: 'Для учебной проверки.',
      description: 'Подробное описание учебного комплекта.',
      materialsSpec: { rows: [{ materialId: material, sizes: [], partIds: [], passportText: 'Сталь контрольная С173' }], coatingIds: [] },
      ...(composition.length ? { composition } : {}),
      passportDefaults: {
        passportCategory: category, materialIds: [material], installationTypeId: install, serviceLifeYears: 5, warrantyMonths: 12,
        joints: ['solid'], simpleDescription: { text: 'Учебный образец.', partIds: [] },
        ...(category === 'DIO' ? { elements: [element], ageFrom: 5, ageTo: 9, maxUsers: 2, fallHeight: 420, siteLength: 3000, siteWidth: 2500 } : {}),
      },
    })).insertedId;
    await photo(productId, 'overview', 30, '#b32222');
    await photo(productId, 'dimensions', 32, '#225db3');
    await photo(productId, 'mounting', 34, '#118044');
    return productId;
  }

  async function draft(productId: Types.ObjectId, variant: 'short' | 'full') {
    const response = await http().post('/api/passports').set(auth()).send({
      productId: String(productId), supplierOrgId: String(firm), presentationVersion: 1, variant, creationKey: randomUUID(),
    });
    expect({ status: response.status, message: response.body?.message }).toMatchObject({ status: 201 });
    return response.body;
  }

  async function issue(passport: string, variant: 'short' | 'full', status = 200) {
    const response = await http().post(card(passport) + '/issue').set(auth()).send({ presentationVersion: 1, variant });
    expect({ status: response.status, message: response.body?.message, missing: response.body?.missing }).toMatchObject({ status });
    return response;
  }

  async function pdf(passport: string) {
    const text = jest.spyOn(PDFKit.prototype, 'text');
    try {
      const response = await http().get(card(passport) + '/pdf').set(auth()).query({ mode: 'pages', readOnly: '1' })
        .buffer(true).parse((stream, done) => {
          const chunks: Buffer[] = [];
          stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
          stream.on('end', () => done(null, Buffer.concat(chunks)));
          stream.on('error', error => done(error, Buffer.alloc(0)));
        }).expect('Content-Type', /pdf/).expect(200);
      const document = await PDFDocument.load(response.body);
      // Проверяем изображения, которые попали на страницы возвращённого PDF.
      const drawn = document.getPages().flatMap(page => {
        const resources = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
        return (resources?.entries() ?? []).flatMap(([, ref]) => {
          const image = document.context.lookup(ref);
          if (!(image instanceof PDFRawStream) || image.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return [];
          return [{
            width: image.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber(),
            filter: image.dict.get(PDFName.of('Filter'))?.toString(),
            sha256: sha256(image.getContents()),
          }];
        });
      });
      return { pages: document.getPageCount(), text: text.mock.calls.map(([value]) => String(value)).join('\n'), drawn };
    } finally { text.mockRestore(); }
  }

  it('ПС-01/02: потеря тела ответа после выдачи самостоятельного паспорта, один номер и талон', async () => {
    const before = await counters();
    const productId = await product('BLG');
    const created = await draft(productId, 'short');
    expect(created).toMatchObject({ status: 'draft', productId: String(productId) });
    expect(created.incomeId ?? null).toBeNull();
    expect(await counters()).toEqual(before);
    const port = (ctx.app.getHttpServer().address() as { port: number }).port;
    expect(await loseIssueBody(port, card(created.id) + '/issue', access, 'short')).toBe(200);
    const committed = await rows().findOne({ _id: id(created.id) });
    expect(committed).toMatchObject({ status: 'issued', revision: 1, passportNumber: expect.stringMatching(/^\d+$/), warrantyCode: expect.stringMatching(/^[0-9]+-[0-9]+$/) });
    expect(String(committed!.warrantyCode).split('-').at(-1)).toBe(committed!.passportNumber);
    const after = await counters();
    expect(after).not.toEqual(before);
    const retry = (await issue(created.id, 'short')).body;
    expect(retry).toMatchObject({ id: created.id, passportNumber: committed!.passportNumber, warrantyCode: committed!.warrantyCode, status: 'issued', revision: 1 });
    expect(await counters()).toEqual(after);
    expect(await rows().countDocuments({ productId, deletedAt: null })).toBe(1);
  });

  it('ПС-03/04/11: DIO требует зону безопасности своего изделия и печатает её в PDF', async () => {
    const productId = await product('DIO');
    await photo(await product('DIO'), 'safety_zone', 42, '#119922');
    const created = await draft(productId, 'full');
    const before = await counters();
    const blocked = await issue(created.id, 'full', 400);
    expect(blocked.body.missing).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'img_safety' })]));
    expect(await counters()).toEqual(before);
    const zone = await photo(productId, 'safety_zone', 38, '#c522b4');
    const zonePng = await fs.readFile(zone.file);
    // readPassportImage подготавливает рабочую копию для рендера, исходный PNG остаётся на диске.
    const expectedZoneJpeg = await sharp(zonePng).rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
    const issued = (await issue(created.id, 'full')).body;
    expect(issued.images).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'safety_zone', photoId: String(zone.id) })]));
    const printed = await pdf(issued.id);
    expect(printed.pages).toBeGreaterThan(1);
    expect(printed.text).toContain('Зона безопасности');
    expect(printed.drawn).toEqual(expect.arrayContaining([
      expect.objectContaining({ width: 30 }),
      // Печатная копия габаритов 32 px получает по 4 px белого поля и кодируется в JPEG.
      expect.objectContaining({ width: 40, filter: '/DCTDecode' }),
      expect.objectContaining({ width: 34 }),
      expect.objectContaining({ width: 38, filter: '/DCTDecode', sha256: sha256(expectedZoneJpeg) }),
    ]));
    expect(sha256(await fs.readFile(zone.file))).toBe(sha256(zonePng));
  });

  it('ПС-03/05/11: выпускаемый full берёт дерево модуля и материалы изделия, short не печатает подробный состав', async () => {
    const part = (await db().collection('materials').insertOne({ name: 'Деталь контрольная С173', materialKind: 'part', unit: 'шт', deletedAt: null })).insertedId;
    const module = (await db().collection('productmodules').insertOne({ name: 'Рама контрольная С173', unit: 'шт', composition: [
      { lineType: 'material', refId: part, quantity: 3, unit: 'шт' },
    ] })).insertedId;
    const productId = await product('BLG', [{ lineType: 'module', refId: module, quantity: 2, unit: 'шт' }]);
    const created = await draft(productId, 'full');
    const issued = (await issue(created.id, 'full')).body;
    expect(issued.compositionSheet).toMatchObject([{
      kind: 'module', label: 'Рама контрольная С173', qty: 2, unit: 'шт',
      children: [{ kind: 'part', label: 'Деталь контрольная С173', qty: 3, unit: 'шт' }],
    }]);
    expect(issued.materialsSpec.rows).toEqual(expect.arrayContaining([expect.objectContaining({ materialId: String(material), passportText: 'Сталь контрольная С173' })]));
    const printed = await pdf(issued.id);
    expect(printed.text).toMatch(/Модуль: Рама контрольная С173[^\n]*2 шт/);
    expect(printed.text).toMatch(/Деталь: Деталь контрольная С173[^\n]*3 шт/);
    expect(printed.text).toContain('Сталь контрольная С173');
    const brief = await draft(productId, 'short');
    const briefIssued = (await issue(brief.id, 'short')).body;
    expect(briefIssued.id).not.toBe(issued.id);
    const briefPdf = await pdf(briefIssued.id);
    expect(briefPdf.text).not.toMatch(/Рама контрольная С173|Деталь контрольная С173/);
  });
});
