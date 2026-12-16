import { createHash } from 'node:crypto';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const base = '/api/offers/projects';
const first = { sourceKey: 'row-1', name: 'Скамья C337', description: 'Ширина 1200 мм', unit: 'шт', quantity: 2,
  basePrice: 100, markupPct: 10, priceSource: 'Закупка-C337', priceUrl: 'https://example.org/c337', review: '' };
const second = { ...first, sourceKey: 'row-2', name: 'Урна C337', description: 'Объём 40 л', quantity: 1, basePrice: 300, markupPct: 0 };
const sku = ['C337-01', 'C337-02'];

describe('C337 · проект КП из комплекта Hermes', () => {
  let ctx: TestContext;
  let admin: string, noMoney: string, scoped: string;
  let png: Buffer, original: Buffer;
  const companies: { companyId: string; markupPct: number }[] = [];
  const products: string[] = [];
  const blanks: Buffer[] = [];
  const http = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const get = (url: string, token = admin) => http().get(url).set(authHeader(token));
  const post = (url: string, token = admin) => http().post(url).set(authHeader(token));
  const patch = (url: string, body: object, token = admin) => http().patch(url).set(authHeader(token)).send(body);
  const issue = (url: string, version: number) => post(url + '/issue').send({ version });
  const upload = (bytes: Buffer, token = admin) => post(base, token)
    .attach('file', bytes, 'project.zip').attach('documents', original, 'Ведомость.pdf');
  const edit = (version: number) => ({
    version, customer: 'Заказчик C337', companies,
    lines: [{ ...first, productId: products[0] }, { ...second, productId: products[1] }],
  });

  async function archive(projectKey: string, revision = 1, title = 'Проект C337') {
    const archive = archiver('zip');
    const data = buffer(archive);
    const lines = [
      { ...first, article: sku[0], sourceNo: '9', image: 'images/001.png' },
      { ...second, article: projectKey === 'foreign' ? sku[0] : '', sourceNo: '9', image: 'images/002.png', basePrice: null, review: 'Сверить' },
    ];
    archive.append(JSON.stringify({ schema: 'tiit.offer.v1', projectKey, title, revision, lines }), { name: 'manifest.json' });
    archive.append(png, { name: 'images/001.png' });
    archive.append(png, { name: 'images/002.png' });
    await archive.finalize();
    return data;
  }

  async function binary(url: string, type: string, query: object = {}): Promise<Buffer> {
    const response = await get(url).query(query).buffer(true).parse((res, callback) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => callback(null, Buffer.concat(parts)));
    }).expect(200);
    expect(response.headers['content-type']).toContain(type);
    return response.body;
  }

  async function workbook(url: string, query: object) {
    const bytes = await binary(url, 'spreadsheetml.sheet', query);
    return new ExcelJS.Workbook().xlsx.read(Readable.from([bytes]));
  }

  async function manager(username: string, money: boolean, organizationId?: string) {
    const role = money ? 'manager' :
      (await post('/api/roles').send({ label: username, appSections: ['offers'], baseRole: 'manager', money }).expect(201)).body.name;
    const user = { username, password: 'c337-fixture-password' };
    await post('/api/admin/users').send({ ...user, role }).expect(201);
    if (organizationId) await db().collection('users').updateOne({ username }, { $set: { organizationId: new Types.ObjectId(organizationId) } });
    return (await http().post('/api/auth/login').send(user).expect(200)).body.access;
  }

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const doc = await PDFDocument.create();
    doc.addPage([210, 297]);
    original = Buffer.from(await doc.save());
    png = await sharp({ create: { width: 150, height: 110, channels: 3, background: '#829baa' } }).png().toBuffer();
    for (const [i, line] of [first, second].entries()) {
      const name = 'Фирма C337 ' + (i + 1);
      const companyId = String((await db().collection('organizations').insertOne({
        name, isOurCompany: true, inn: '231000003' + i, vatRate: 22, deletedAt: null,
      })).insertedId);
      companies.push({ companyId, markupPct: i * 5 });
      const blank = await sharp({ create: { width: 210, height: 297, channels: 3, background: i ? '#12ad55' : '#dd2266' } }).png().toBuffer();
      blanks.push(await sharp(blank).flatten({ background: '#ffffff' }).resize({ width: 1654, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer());
      await post('/api/offers/backgrounds').field('name', name).field('page', '1').field('companyId', companyId)
        .attach('file', blank, 'blank.png').expect(201);
      const product = (await post('/api/showcase').send({ sku: sku[i], name: line.name, type: 'МАФ', unit: 'шт', price: 999 }).expect(201)).body;
      products.push(product.id);
    }
    noMoney = await manager('c337-no-money', false);
    scoped = await manager('c337-scoped', true, companies[0].companyId);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('проверяет деньги и область компании, закрывает чужие файлы и запись по ID', async () => {
    const key = 'scope';
    const bytes = await archive(key);
    await http().get(base).expect(401);
    await get(base, noMoney).expect(403);
    await upload(bytes, noMoney).expect(403);
    const project = (await upload(bytes).expect(201)).body;
    const url = base + '/' + project.id;
    await patch(url, edit(project.version)).expect(200);
    for (const suffix of ['', '/documents/0', '/images/0', '/original']) {
      await get(url + suffix, noMoney).expect(403);
      await get(url + suffix, scoped).expect(404);
    }
    await patch(url, edit(project.version), scoped).expect(404);
    expect((await get(base, scoped).query({ projectKey: key }).expect(200)).body.items).toHaveLength(0);
    const own = (await upload(await archive('scope-own'), scoped).expect(201)).body;
    const ownUrl = base + '/' + own.id;
    await patch(ownUrl, edit(own.version), scoped).expect(400);
    await patch(ownUrl, { ...edit(own.version), companies: [companies[0]] }, scoped).expect(200);
  });

  it('импортирует одну копию при гонке, сохраняет оригинал и разные №9, защищает ревизию', async () => {
    const key = 'versions';
    await upload(Buffer.from('не ZIP')).expect(400);
    const bytes = await archive(key);
    const [a, b] = await Promise.all([upload(bytes).expect(201), upload(bytes).expect(201)]);
    expect(a.body.id).toBe(b.body.id);
    expect([a.body.repeated, b.body.repeated].sort()).toEqual([false, true]);
    await upload(bytes).query({ createOnly: 1 }).expect(409);
    const project = a.body;
    const url = base + '/' + project.id;
    expect(project.documents).toEqual([expect.objectContaining({ name: 'Ведомость.pdf', index: 0 })]);
    expect(await binary(url + '/documents/0', 'application/pdf')).toEqual(original);
    expect(await binary(url + '/original', 'application/zip')).toEqual(bytes);
    const photo = await binary(url + '/images/0', 'image/jpeg');
    expect(await sharp(photo).metadata()).toMatchObject({ format: 'jpeg', width: 150, height: 110 });
    expect(project.lines).toMatchObject([
      { sourceNo: '9', sourceKey: first.sourceKey, productId: products[0], article: sku[0] },
      { sourceNo: '9', sourceKey: second.sourceKey, basePrice: null, review: 'Сверить' },
    ]);
    expect(project.lines[1].productId).toBeFalsy();
    expect(project.lines[1].issues.length).toBeGreaterThan(0);
    const invalid = edit(project.version);
    await patch(url, { ...invalid, lines: [...invalid.lines].reverse() }).expect(400);
    await patch(url, { ...invalid, lines: [{ ...invalid.lines[0], article: sku[1] }, invalid.lines[1]] }).expect(400);
    const updates = await Promise.all([patch(url, edit(project.version)), patch(url, edit(project.version))]);
    expect(updates.map(r => r.status).sort()).toEqual([200, 409]);
    const saved = updates.find(r => r.status === 200)!.body;
    expect(saved.version).toBe(project.version + 1);
    expect(saved.lines[1]).toMatchObject({ productId: products[1], article: sku[1], basePrice: 300, markupPct: 0 });
    await patch(url, edit(project.version)).expect(409);
    await get(url + '/excel').query({ version: project.version }).expect(409);
    expect((await upload(bytes).expect(201)).body).toMatchObject({ id: project.id, version: saved.version });
    await upload(await archive(key, 1, 'Другой проект')).expect(409);
    const next = (await upload(await archive(key, 2)).expect(201)).body;
    expect(next.id).not.toBe(project.id);
    const list = (await get(base).query({ projectKey: key }).expect(200)).body.items;
    expect(list.map((p: { revision: number }) => p.revision).sort()).toEqual([1, 2]);
    const opened = (await get(url).expect(200)).body;
    expect(opened.lines).toEqual(saved.lines);
    expect(opened.customer).toBe('Заказчик C337');
    expect((await get('/api/showcase').expect(200)).body.total).toBe(2);
  });

  it('не подтверждает совпадение по одному коду и не позволяет выбрать чужой артикул', async () => {
    const project = (await upload(await archive('foreign')).expect(201)).body;
    const url = base + '/' + project.id;
    expect(project.lines[1].productId).toBeFalsy();
    expect(project.lines[1].candidates).toContainEqual(expect.objectContaining({ id: products[1], sku: sku[1] }));
    await patch(url, edit(project.version)).expect(400);
    expect((await get(url).expect(200)).body.version).toBe(project.version);
  });

  it('открывает проверочные документы, разделяет фирмы и выдаёт при гонке один пакет без отправки', async () => {
    const project = (await upload(await archive('issue')).expect(201)).body;
    const url = base + '/' + project.id;
    const draft = edit(project.version);
    const incomplete = (await patch(url, {
      ...draft, lines: [draft.lines[0], { ...draft.lines[1], basePrice: null, review: 'Сверить' }],
    }).expect(200)).body;
    const preview = { version: incomplete.version, companyId: companies[1].companyId };
    await issue(url, incomplete.version).expect(409);
    await get(url + '/client-excel').query(preview).expect(409);
    expect(await db().collection('commercialoffers').countDocuments({ customer: draft.customer })).toBe(0);
    const check = await workbook(url + '/excel', { version: incomplete.version });
    expect(check.worksheets).toHaveLength(2);
    for (const [i, sheet] of check.worksheets.entries()) {
      expect(sheet.getImages()).toHaveLength(2);
      expect(sheet.getCell('A5').text).toContain('Для проверки');
      expect(sheet.getCell('G7').formula).toContain('ROUND');
      expect(sheet.getCell('G7').result).toBe(i ? 115.5 : 110);
      expect(sheet.getCell('I8').value).toBeNull();
      expect(sheet.getCell('H9').result).toBe(i ? 231 : 220);
    }
    const pdf = await PDFDocument.load(await binary(url + '/pdf', 'application/pdf', { version: incomplete.version }));
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(2);
    const selected = await workbook(url + '/preview-excel', preview);
    expect(selected.worksheets).toHaveLength(1);
    expect(selected.worksheets[0].getCell('A5').text).toContain('Для проверки');
    expect(selected.worksheets[0].getCell('G7').value).toBe(115.5);
    expect(selected.worksheets[0].getCell('G8').value).toBeNull();
    const selectedBytes = await binary(url + '/preview-pdf', 'application/pdf', preview);
    const selectedPdf = await PDFDocument.load(selectedBytes);
    expect(selectedPdf.getPageCount()).toBe(1);
    expect(selectedBytes.includes(blanks[1])).toBe(true);
    expect(selectedBytes.includes(blanks[0])).toBe(false);

    const flagged = (await patch(url, {
      ...edit(incomplete.version), lines: [draft.lines[0], { ...draft.lines[1], review: 'Ещё не подтверждено' }],
    }).expect(200)).body;
    await issue(url, flagged.version).expect(409);
    const ready = (await patch(url, edit(flagged.version)).expect(200)).body;
    await get(url + '/client-excel').query({ ...preview, version: ready.version }).expect(409);
    await issue(url, incomplete.version).expect(409);
    const responses = await Promise.all([issue(url, ready.version).expect(201), issue(url, ready.version).expect(201)]);
    const done = responses[0].body;
    expect(done.version).toBe(ready.version + 1);
    expect(done.issued.packId).toBeTruthy();
    expect(done.issued.items).toHaveLength(2);
    expect(responses[1].body.issued).toEqual(done.issued);
    expect((await issue(url, ready.version).expect(201)).body.issued).toEqual(done.issued);
    expect((await get(url).expect(200)).body.issued).toEqual(done.issued);
    await patch(url, edit(done.version)).expect(409);
    const offers = await db().collection('commercialoffers').find({ customer: draft.customer }).toArray();
    expect(offers).toHaveLength(2);
    expect(new Set(offers.map(o => o.number)).size).toBe(2);
    for (const [i, company] of companies.entries()) {
      const offer = offers.find(o => String(o.companyId) === company.companyId)!;
      expect(offer).toMatchObject({ status: 'draft', packId: done.issued.packId, total: i ? 546 : 520 });
      expect(done.issued.items).toContainEqual(expect.objectContaining({ id: String(offer._id), number: offer.number }));
      const offerPdf = await binary('/api/offers/' + offer._id + '/pdf', 'application/pdf');
      expect((await PDFDocument.load(offerPdf)).getPageCount()).toBeGreaterThan(0);
      expect(offerPdf.includes(blanks[i])).toBe(true);
      expect(offerPdf.includes(blanks[1 - i])).toBe(false);
      const client = await workbook(url + '/client-excel', { version: done.version, companyId: company.companyId });
      expect(client.worksheets).toHaveLength(1);
      const sheet = client.worksheets[0];
      expect(sheet.getImages()).toHaveLength(2);
      expect(sheet.getCell('A5').text).not.toContain('Для проверки');
      expect(sheet.getCell('G7').value).toBe(i ? 115.5 : 110);
      expect(sheet.getCell('H9').result).toBe(offer.total);
      expect(sheet.columnCount).toBe(8);
      expect(JSON.stringify(sheet.getSheetValues())).not.toContain(first.priceSource);
    }
  });

  it('проверяет все части до импорта, владельца, повтор и запрет дубля createOnly', async () => {
    const bytes = await archive('parts');
    const uploadId = 'c337'.repeat(8);
    const parts = base + '/parts/' + uploadId;
    const assemble = base + '/assemble?createOnly=1';
    const input = { uploadId, files: [{ name: 'offer.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }] };
    const part = () => post(parts + '/0').attach('file', bytes, 'part.bin').expect(201);
    await part();
    await part();
    await post(parts + '/0').attach('file', Buffer.from('другая версия'), 'part.bin').expect(409);
    await post(assemble, scoped).send(input).expect(409);
    await post(assemble).send({ ...input, files: [{ ...input.files[0], sha256: '0'.repeat(64) }] }).expect(400);
    expect((await get(base).query({ projectKey: 'parts' })).body.items).toHaveLength(0);
    const created = (await post(assemble).send(input).expect(201)).body;
    expect(created.created).toBe(true);
    await part();
    await post(assemble).send(input).expect(409);
    expect((await get(base).query({ projectKey: 'parts' })).body.items).toHaveLength(1);
  });

  it('для одной фирмы печатает её бланк и запрещает выдачу устаревшего Excel после правки КП', async () => {
    const project = (await upload(await archive('single')).expect(201)).body;
    const url = base + '/' + project.id;
    const ready = (await patch(url, { ...edit(project.version), companies: [companies[1]] }).expect(200)).body;
    const issued = (await issue(url, ready.version).expect(201)).body;
    const offerUrl = '/api/offers/' + issued.issued.items[0].id;
    const pdf = await binary(offerUrl + '/pdf', 'application/pdf');
    expect(pdf.includes(blanks[1])).toBe(true);
    expect(pdf.includes(blanks[0])).toBe(false);
    const query = { version: issued.version, companyId: companies[1].companyId };
    await workbook(url + '/client-excel', query);
    const items = (await get(offerUrl).expect(200)).body.items.map((line: Record<string, string>, i: number) => ({
      productId: line.productId, productName: line.productName, productSku: line.productSku, description: line.description,
      unit: line.unit, quantity: line.quantity, unitPrice: i ? 315 : 116,
    }));
    await patch(offerUrl, { items }).expect(200);
    await get(url + '/client-excel').query(query).expect(409);
  });
});
