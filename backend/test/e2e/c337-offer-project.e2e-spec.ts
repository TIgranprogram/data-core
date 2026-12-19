import { createHash } from 'node:crypto';
import archiver from 'archiver';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import { zipEntries } from '../../src/modules/offers/project-import-zip';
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
  const approve = (url: string, i: number, version: number, token = admin) =>
    post(url + '/approve/' + companies[i].companyId, token).send({ version });
  const upload = (bytes: Buffer, token = admin) => post(base, token)
    .attach('file', bytes, 'project.zip').attach('documents', original, 'Ведомость.pdf');
  const edit = (version: number) => ({
    version, customer: 'Заказчик C337', companies,
    lines: [{ ...first, productId: products[0] }, { ...second, productId: products[1] }],
  });

  async function archive(projectKey: string, revision = 1, title = 'Проект C337',
    custom?: (typeof first)[], secondPhoto = png) {
    const archive = archiver('zip');
    const data = buffer(archive);
    const lines = custom?.map((row, i) => ({ ...row, article: '', sourceNo: '9', image: 'images/00' + (i + 1) + '.png' })) ?? [
      { ...first, article: sku[0], sourceNo: '9', image: 'images/001.png' },
      { ...second, article: projectKey === 'foreign' ? sku[0] : '', sourceNo: '9', image: 'images/002.png', basePrice: null, review: 'Сверить' },
    ];
    archive.append(JSON.stringify({ schema: 'tiit.offer.v1', projectKey, title, revision, lines }), { name: 'manifest.json' });
    archive.append(png, { name: 'images/001.png' });
    archive.append(secondPhoto, { name: 'images/002.png' });
    await archive.finalize();
    return data;
  }

  function readBinary(call: request.Test) {
    return call.buffer(true).parse((res, callback) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => callback(null, Buffer.concat(parts)));
    }).expect(200);
  }

  async function binary(url: string, type: string, query: object = {}): Promise<Buffer> {
    const response = await readBinary(get(url).query(query));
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
      { sourceNo: '9', sourceKey: first.sourceKey, productId: null, article: sku[0] },
      { sourceNo: '9', sourceKey: second.sourceKey, basePrice: null, review: 'Сверить' },
    ]);
    expect(project.lines[0].candidates).toContainEqual(expect.objectContaining({ id: products[0], sku: sku[0] }));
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

  it('C347 · проверяет права и шаблон для пробного PDF без изменения согласований, бланков и проекта', async () => {
    const project = (await upload(await archive('preview-template')).expect(201)).body;
    const url = base + '/' + project.id;
    const ready = (await patch(url, edit(project.version)).expect(200)).body;
    const agreed = (await approve(url, 0, ready.version).expect(201)).body;
    const companyId = companies[0].companyId;
    const savedTemplate = (await get(base + '/templates/' + companyId).expect(200)).body;
    const template = { ...agreed.companies[0].template, layout: 'photo', payment: 'По счёту', accent: '#117733' };
    const dto = { version: agreed.version, companyId, template };
    const preview = url + '/preview-pdf';
    await post(preview, noMoney).send(dto).expect(403);
    await post(preview, scoped).send(dto).expect(404);
    await post(preview).send({ ...dto, version: ready.version }).expect(409);
    await post(preview).send({ ...dto, companyId: new Types.ObjectId().toHexString() }).expect(400);
    await post(preview).send({ ...dto, template: { ...template, fontSize: 13 } }).expect(400);
    await post(preview).send({ ...dto, template: { ...template, markupPct: 0 } }).expect(400);
    const result = await readBinary(post(preview).send(dto));
    expect(result.headers['content-type']).toContain('application/pdf');
    expect(result.headers['cache-control']).toContain('no-store');
    expect((await PDFDocument.load(result.body)).getPageCount()).toBeGreaterThan(0);
    expect(result.body.includes(blanks[0])).toBe(true);
    expect(result.body.includes(blanks[1])).toBe(false);
    expect((await get(url).expect(200)).body).toEqual(agreed);
    expect((await get(base + '/templates/' + companyId).expect(200)).body).toEqual(savedTemplate);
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
    expect(selected.worksheets[0].getCell('A5').text).toContain('1 из 2');
    expect(selected.worksheets[0].getCell('G8').fill).toMatchObject({ fgColor: { argb: 'FFFFF0C2' } });
    const partialZip = zipEntries(await binary(url + '/zip', 'application/zip', { version: incomplete.version }), 4, 8 * 1024 * 1024);
    expect(partialZip.size).toBe(4);
    for (const name of partialZip.keys()) expect(name).toMatch(/КП для проверки\.(pdf|xlsx)$/);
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
    await approve(url, 0, flagged.version).expect(409);
    const ready = (await patch(url, edit(flagged.version)).expect(200)).body;
    await get(url + '/client-excel').query({ ...preview, version: ready.version }).expect(409);
    await issue(url, incomplete.version).expect(409);
    await issue(url, ready.version).expect(409);
    const partial = (await approve(url, 0, ready.version).expect(201)).body;
    await get(url + '/product-drafts').expect(409);
    await post(url + '/product-drafts').send({ version: partial.version, planHash: '0'.repeat(64), sourceKeys: [first.sourceKey] }).expect(409);
    await issue(url, partial.version).expect(409);
    const agreed = (await approve(url, 1, partial.version).expect(201)).body;
    expect(agreed.companies).toMatchObject([{ approved: true, total: 520 }, { approved: true, total: 546 }]);
    const responses = await Promise.all([issue(url, agreed.version).expect(201), issue(url, agreed.version).expect(201)]);
    const done = responses[0].body;
    expect(done.version).toBe(agreed.version + 1);
    expect(done.issued.packId).toBeTruthy();
    expect(done.issued.items).toHaveLength(2);
    await get(url + '/product-drafts').expect(409);
    expect(responses[1].body.issued).toEqual(done.issued);
    expect((await issue(url, agreed.version).expect(201)).body.issued).toEqual(done.issued);
    await approve(url, 1, done.version).expect(409);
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
    const agreed = (await approve(url, 1, ready.version).expect(201)).body;
    const issued = (await issue(url, agreed.version).expect(201)).body;
    const offerUrl = '/api/offers/' + issued.issued.items[0].id;
    await post(offerUrl + '/preview').send({ customer: 'Подмена' }).expect(409);
    await post(offerUrl + '/preview', scoped).send({ customer: 'Чужая фирма' }).expect(404);
    await get(offerUrl + '/pdf', scoped).expect(404);
    const pdf = await binary(offerUrl + '/pdf', 'application/pdf');
    expect(pdf.includes(blanks[1])).toBe(true);
    expect(pdf.includes(blanks[0])).toBe(false);
    const query = { version: issued.version, companyId: companies[1].companyId };
    await workbook(url + '/client-excel', query);
    await binary(url + '/client-pdf', 'application/pdf', query);
    await binary(url + '/zip', 'application/zip', { version: issued.version });
    const items = (await get(offerUrl).expect(200)).body.items.map((line: Record<string, string>, i: number) => ({
      productId: line.productId, productName: line.productName, productSku: line.productSku, description: line.description,
      unit: line.unit, quantity: line.quantity, unitPrice: i ? 315 : 116,
    }));
    await patch(offerUrl, { items }).expect(409);
    await workbook(url + '/client-excel', query);
    // Имитируем рассинхронизацию старых данных только в тестовой базе.
    const drift = await db().collection('commercialoffers').updateOne(
      { _id: new Types.ObjectId(issued.issued.items[0].id) }, { $set: { 'items.0.unitPrice': 116 } });
    expect(drift.modifiedCount).toBe(1);
    await get(url + '/client-excel').query(query).expect(409);
    await get(url + '/client-pdf').query(query).expect(409);
    await get(offerUrl + '/pdf').expect(409);
    await get(url + '/zip').query({ version: issued.version }).expect(409);
  });

  it('C339 · закрывает чужое КП и его копии во всех представлениях до изменения или отправки', async () => {
    const customer = 'Доступ к КП C339';
    const project = (await upload(await archive('access')).expect(201)).body;
    const url = base + '/' + project.id;
    const ready = (await patch(url, { ...edit(project.version), customer, companies: [companies[1]] }).expect(200)).body;
    const agreed = (await approve(url, 1, ready.version).expect(201)).body;
    const issued = (await issue(url, agreed.version).expect(201)).body;
    const offerUrl = '/api/offers/' + issued.issued.items[0].id;
    const other = { companyId: companies[0].companyId };
    const batch = { companies: [other] };
    const rows = () => db().collection('commercialoffers').find({ customer }).sort({ _id: 1 }).toArray();
    const before = await rows();
    expect(before).toHaveLength(1);
    await get(offerUrl, noMoney).expect(404);
    await get(offerUrl, scoped).expect(404);
    await get(offerUrl + '/check', scoped).expect(404);
    await patch(offerUrl, { notes: 'Чужое' }, scoped).expect(404);
    await post(offerUrl + '/to-order', scoped).expect(404);
    await post(offerUrl + '/create-order', scoped).send({}).expect(404);
    await post(offerUrl + '/status', scoped).send({ status: 'sent' }).expect(404);
    await post(offerUrl + '/copy', scoped).send(other).expect(404);
    await post(offerUrl + '/copies', scoped).send(batch).expect(404);
    await http().delete(offerUrl).set(authHeader(scoped)).expect(404);
    expect(await rows()).toEqual(before);

    const copies = (await post(offerUrl + '/copies').send(batch).expect(201)).body;
    const copyUrl = '/api/offers/' + copies.items[0].id;
    expect((await post(offerUrl + '/copies').send(batch).expect(201)).body.items[0].id).toBe(copies.items[0].id);
    await binary(url + '/zip', 'application/zip', { version: issued.version });
    await get(copyUrl).expect(200);
    await get(copyUrl, scoped).expect(404);
    await get(copyUrl + '/pdf', scoped).expect(404);
    await post(copyUrl + '/copy', scoped).send(other).expect(404);
    const pack = await rows();
    expect(pack).toHaveLength(2);
    await post('/api/offers/packs/' + copies.packId + '/send', scoped).expect(404);
    expect(await rows()).toEqual(pack);
    const list = (token: string, deleted = 0) => get('/api/offers', token).query({ q: customer, deleted }).expect(200);
    expect((await list(admin)).body).toMatchObject({ total: 2, counts: { all: 2 } });
    expect((await list(scoped)).body).toMatchObject({ total: 0, counts: { all: 0 }, items: [] });
    expect((await get('/api/offers/last', scoped).query({ customer }).expect(200)).body?.offerId).toBeUndefined();
    await http().delete(offerUrl).set(authHeader(admin)).expect(200);
    expect((await list(scoped, 1)).body.total).toBe(0);
    await post(offerUrl + '/restore', scoped).expect(404);
    expect((await list(admin, 1)).body.total).toBe(1);
    await post(offerUrl + '/restore').expect(200);
  });

  it('C339 · хранит снимки и согласования фирм отдельно, проверяет роли, версии и повтор', async () => {
    const managerToken = await manager('c339-manager', true);
    const endpoint = base + '/templates/' + companies[0].companyId;
    const saveTemplate = (body: object, token = admin) => http().put(endpoint).set(authHeader(token)).send(body);
    const initial = (await get(endpoint).expect(200)).body;
    expect(initial).toMatchObject({ version: 0, canSave: true, template: { layout: 'classic' } });
    expect((await get(endpoint, managerToken).expect(200)).body.canSave).toBe(false);
    await get(endpoint, noMoney).expect(403);
    await get(base + '/templates/' + companies[1].companyId, scoped).expect(404);
    const template = { ...initial.template, layout: 'photo', payment: 'По счёту', delivery: 'Самовывоз' };
    const spec = { version: 0, template };
    await saveTemplate(spec, managerToken).expect(403);
    await saveTemplate({ ...spec, template: { ...template, details: '<b>фирма</b>' } }).expect(400);
    const concurrent = await Promise.all([saveTemplate(spec), saveTemplate(spec)]);
    expect(concurrent.map(r => r.status).sort()).toEqual([200, 409]);
    const project = (await upload(await archive('approve')).expect(201)).body;
    const url = base + '/' + project.id;
    const selected = [{ ...companies[0], markupPct: 0.2 }, { ...companies[1], markupPct: 0.3 }];
    const changes = { ...edit(project.version), companies: selected };
    await patch(url, { ...changes, companies: [{ ...selected[0], approved: true }] }).expect(400);
    await patch(url, { ...changes, companies: [{ ...selected[0], template: { layout: 'photo' } }] }).expect(400);
    const saved = (await patch(url, changes, managerToken).expect(200)).body;
    expect(saved.companies).toMatchObject([
      { template, canApprove: false, approved: false, total: 521.04 },
      { template: initial.template, canApprove: false, approved: false, total: 521.56 },
    ]);
    await saveTemplate({ version: 1, template: initial.template }).expect(200);
    await saveTemplate({ version: 1, template }).expect(409);
    await approve(url, 0, saved.version, managerToken).expect(403);
    await get(url + '/zip', scoped).query({ version: saved.version }).expect(404);
    await get(url + '/zip').query({ version: project.version }).expect(409);
    await get(url + '/client-pdf').query({ version: saved.version, companyId: companies[0].companyId }).expect(409);
    await binary(url + '/zip', 'application/zip', { version: saved.version });
    const approvals = await Promise.all([approve(url, 0, saved.version), approve(url, 0, saved.version)]);
    expect(approvals.map(r => r.status).sort()).toEqual([201, 409]);
    const one = (await get(url).expect(200)).body;
    expect(one.companies[0]).toMatchObject({ template, approved: true, approval: {
      username: expect.any(String), by: expect.any(String), at: expect.any(String),
    } });
    expect((await approve(url, 0, one.version).expect(201)).body.version).toBe(one.version);
    const both = (await approve(url, 1, one.version).expect(201)).body;
    const updated = (await patch(url, { ...changes, version: both.version, customer: 'Заказчик C339' }).expect(200)).body;
    expect(updated.companies).toMatchObject([{ approved: false, template }, { approved: false }]);
    await issue(url, updated.version).expect(409);
    const a = (await approve(url, 0, updated.version).expect(201)).body;
    const b = (await approve(url, 1, a.version).expect(201)).body;
    const result = (await post(url + '/issue', managerToken).send({ version: b.version }).expect(201)).body;
    expect(result.issued.items).toHaveLength(2);
    const records = await db().collection('commercialoffers').find({ customer: 'Заказчик C339' }).toArray();
    expect(records).toHaveLength(2);
    expect(records.find(r => String(r.companyId) === companies[0].companyId))
      .toMatchObject({ total: 521.04, terms: 'Оплата: По счёту\nПоставка: Самовывоз' });
    expect(records.find(r => String(r.companyId) === companies[1].companyId)?.terms).toBeFalsy();
    await binary(url + '/zip', 'application/zip', { version: result.version });
  });

  async function draftProject(key: string, a: string, b: string, variant = '') {
    const rows = [
      { ...first, name: a, description: a + ' 115 см' + variant },
      { ...second, name: b, description: b + ' 84 см', review: 'АНАЛОГ · закрыто' },
    ];
    const photo = await sharp(png).negate().png().toBuffer();
    const project = (await upload(await archive('c350-' + key, 1, 'Проект C350', rows, photo)).expect(201)).body;
    const url = base + '/' + project.id;
    const route = url + '/product-drafts';
    const plan = async () => (await get(route).expect(200)).body;
    const submit = ({ version, planHash }: { version: number; planHash: string }, sourceKeys: string[], token = admin) =>
      post(route, token).send({ version, planHash, sourceKeys });
    return { project, url, route, plan, submit, rows };
  }

  it('C350 · полные цены без заказчика и реестра дают чистые файлы без выпуска и потери замечаний', async () => {
    const { project, url, rows } = await draftProject('client', 'Навес', 'Пергола');
    const count = await db().collection('commercialoffers').countDocuments();
    const saved = (await patch(url, { version: project.version, companies, customer: '',
      lines: rows.map(row => ({ ...row, productId: null })) }).expect(200)).body;
    const query = { version: saved.version, companyId: companies[0].companyId };
    const yellow = { fgColor: { argb: 'FFFFF0C2' } };
    const clean = (sheet: ExcelJS.Worksheet, price: number) => {
      expect(sheet.getCell('A2').text).toBe('Коммерческое предложение');
      expect(sheet.getCell('A4').text).toBe('');
      expect(sheet.getCell('A5').text).toBe('Цены и суммы указаны в рублях');
      expect(sheet.getCell('G8').value).toBe(price);
      expect(sheet.getImages()).toHaveLength(2);
      expect(JSON.stringify([sheet.headerFooter, sheet.getSheetValues()]))
        .not.toMatch(/для проверки|ориентировочно|аналог|закрыто|заказчик|Закупка-C337|example\.org|наценка/iu);
      for (const cell of ['G8', 'H8']) expect(sheet.getCell(cell).fill).not.toMatchObject(yellow);
    };
    clean((await workbook(url + '/preview-excel', query)).worksheets[0], 300);
    const pdf = await binary(url + '/preview-pdf', 'application/pdf', query);
    expect(pdf.includes(blanks[0])).toBe(true);
    const files = zipEntries(await binary(url + '/zip', 'application/zip', { version: saved.version }), 4, 8 * 1024 * 1024);
    expect(files.size).toBe(4);
    for (const i of [0, 1]) {
      const name = '0' + (i + 1) + ' — Фирма C337 ' + (i + 1) + ' — КП';
      const bytes = await files.get(name + '.pdf')!.read();
      expect(bytes.includes(blanks[i])).toBe(true);
      expect(bytes.includes(blanks[1 - i])).toBe(false);
      const book = await new ExcelJS.Workbook().xlsx.read(Readable.from([await files.get(name + '.xlsx')!.read()]));
      clean(book.worksheets[0], i ? 315 : 300);
    }
    const internal = (await workbook(url + '/excel', { version: saved.version })).worksheets[0];
    expect(internal.getCell('G8').fill).toMatchObject(yellow);
    expect(internal.getCell('L8').text).toContain(rows[1].review);
    await approve(url, 0, saved.version).expect(409);
    await issue(url, saved.version).expect(409);
    await get(url + '/client-excel').query(query).expect(409);
    const reopened = (await get(url).expect(200)).body;
    expect(reopened).toMatchObject({ customer: '', version: saved.version, lines: saved.lines });
    expect(reopened.issued).toBeFalsy();
    expect(await db().collection('commercialoffers').countDocuments()).toBe(count);
  });

  it('C361 · два №9, запрет создания даже при гонке и доступ к фото старого черновика', async () => {
    const catalog = db().collection('products');
    const before = await catalog.countDocuments();
    const { project, url, route, plan, submit, rows } = await draftProject('photos', 'Трамплин', 'Беседка');
    const p = await plan();
    expect(p).toMatchObject({ version: project.version, planHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      items: rows.map(r => ({ sourceKey: r.sourceKey, sourceNo: '9', action: 'review', reason: expect.any(String) })) });
    for (const item of p.items) expect(item.sku).toBeFalsy();
    expect(await plan()).toEqual(p);
    for (const token of [noMoney, scoped]) {
      await get(route, token).expect(403);
      await submit(p, [second.sourceKey], token).expect(403);
    }
    await submit(p, [second.sourceKey, second.sourceKey]).expect(400);
    await submit(p, [first.sourceKey, 'нет']).expect(409);
    await submit({ ...p, planHash: '0'.repeat(64) }, [second.sourceKey]).expect(409);
    expect(await catalog.countDocuments()).toBe(before);
    const apply = () => submit(p, [second.sourceKey]);
    const results = await Promise.all([apply(), apply()]);
    expect(results.map(r => r.status)).toEqual([409, 409]);
    await apply().expect(409);
    expect(await catalog.countDocuments()).toBe(before);
    expect((await get(url).expect(200)).body.lines).toEqual(project.lines);
    // Старое изделие с фотографией во второй строке №9 существовало до изменения правила.
    const row = rows[1], draftIdentity = 'e'.repeat(64);
    const { insertedId } = await catalog.insertOne({ status: 'draft', sku: 'КП-EEEEEEEEEEEEEEEE',
      name: row.name, description: row.description, unit: row.unit, draftIdentity,
      draftOrigin: { projectId: new Types.ObjectId(project.id), sourceKey: row.sourceKey } });
    const id = String(insertedId);
    const link = await plan();
    expect(link.items[1]).toMatchObject({ action: 'link', sourceKey: row.sourceKey });
    await submit(p, [row.sourceKey]).expect(409);
    await submit(link, [row.sourceKey]).expect(200);
    const saved = (await get(url).expect(200)).body;
    expect(saved.version).toBe(project.version + 1);
    expect(saved.lines[0]).toEqual(project.lines[0]);
    expect(saved.lines[1]).toMatchObject(rows[1]);
    expect(saved.lines[1].productId).toBe(id);
    const photo = '/api/showcase/' + id + '/draft-photo';
    const jpg = await binary(photo, 'image/jpeg');
    expect(jpg.equals(await binary(url + '/images/1', 'image/jpeg'))).toBe(true);
    expect(jpg.equals(await binary(url + '/images/0', 'image/jpeg'))).toBe(false);
    expect((await sharp(await binary(photo, 'image/jpeg', { thumb: 1 })).raw().toBuffer()).length).toBeGreaterThan(0);
    await http().get(photo).expect(401);
    await get(photo, scoped).expect(403);
    await get(photo, noMoney).expect(403);
    await get('/api/showcase/' + products[0] + '/draft-photo').expect(404);
    await get(photo).query({ thumb: 2 }).expect(400);
    const next = await plan();
    expect(next.items[1].action).toBe('bound');
    await submit(next, [second.sourceKey]).expect(409);
    expect(await catalog.countDocuments()).toBe(before + 1);
  });

  it('C361 · выпускает свободные строки с фото без создания изделий и служебных кодов', async () => {
    const catalog = db().collection('products');
    const before = await catalog.countDocuments();
    const { project, url, rows } = await draftProject('free', 'Скалодром', 'Фонтан');
    const ready = (await patch(url, { version: project.version, companies: [companies[0]], customer: 'Заказчик C361',
      lines: rows.map(row => ({ ...row, review: '', productId: null })) }).expect(200)).body;
    expect(ready.lines).toMatchObject([{ issues: [] }, { issues: [] }]);
    await issue(url, ready.version).expect(409);
    const approved = (await approve(url, 0, ready.version).expect(201)).body;
    const done = (await issue(url, approved.version).expect(201)).body;
    expect((await issue(url, approved.version).expect(201)).body.issued).toEqual(done.issued);
    const offerUrl = '/api/offers/' + done.issued.items[0].id;
    const offer = (await get(offerUrl).expect(200)).body;
    expect(offer.items).toHaveLength(2);
    for (const [i, row] of rows.entries()) {
      expect(offer.items[i]).toMatchObject({ productName: row.name, description: row.description, quantity: row.quantity });
      expect(offer.items[i].productId).toBeFalsy();
      expect(offer.items[i].productSku).toBeFalsy();
    }
    const query = { version: done.version, companyId: companies[0].companyId };
    const sheet = (await workbook(url + '/client-excel', query)).worksheets[0];
    expect(sheet.getImages()).toHaveLength(2);
    expect(sheet.getCell('H9').result).toBe(520);
    const content = JSON.stringify(sheet.getSheetValues());
    for (const row of rows) expect(content).toContain(row.name);
    expect(content).not.toMatch(/КП-[A-F0-9]{16}|Закупка-C337|example\.org|наценка/iu);
    expect((await binary(url + '/client-pdf', 'application/pdf', query)).includes(blanks[0])).toBe(true);
    expect((await binary(offerUrl + '/pdf', 'application/pdf')).includes(blanks[0])).toBe(true);
    await binary(url + '/zip', 'application/zip', { version: done.version });
    expect(await catalog.countDocuments()).toBe(before);
  });

  it('C361 · два КП вручную связываются с одним изделием без дублей и частичных записей', async () => {
    const projects = await Promise.all(['one', 'two'].map(key => draftProject(key, 'Песочница', 'Зонт')));
    const row = projects[0].rows[0];
    const { insertedId } = await db().collection('products').insertOne({
      name: row.name, description: row.description, unit: row.unit, sku: 'C361-one' });
    const plans = await Promise.all(projects.map(p => p.plan()));
    for (const plan of plans) expect(plan.items[0]).toMatchObject({ action: 'link', sourceKey: row.sourceKey });
    await projects[0].submit(plans[0], [first.sourceKey, second.sourceKey]).expect(409);
    expect(await projects[0].plan()).toEqual(plans[0]);
    const results = await Promise.all(projects.map((p, i) => p.submit(plans[i], [first.sourceKey]).expect(200)));
    for (const result of results) expect(result.body.lines[0].productId).toBe(String(insertedId));
    expect(await db().collection('products').countDocuments({ name: 'Песочница' })).toBe(1);
  });

  it('C350 · останавливает разные исполнения и скрытые совпадения без частичной записи', async () => {
    const a = await draftProject('small', 'Качели', 'Вазон');
    const b = await draftProject('large', 'Качели', 'Горка', ' со спинкой');
    const pa = await a.plan(), pb = await b.plan();
    const results = await Promise.all([a.submit(pa, [first.sourceKey]), b.submit(pb, [first.sourceKey])]);
    expect(results.map(r => r.status)).toEqual([409, 409]);
    const sample = a.rows[0];
    await db().collection('products').insertOne({ name: sample.name, description: sample.description,
      sku: 'C361-size', unit: sample.unit });
    const other = b;
    const p = await other.plan();
    expect(p.items[0].action).toBe('review');
    await other.submit(p, [first.sourceKey, second.sourceKey]).expect(409);
    const row = other.rows[1];
    await db().collection('products').insertOne({ name: row.name, description: row.description, sku: 'C350-hidden',
      unit: row.unit, deletedAt: new Date() });
    await other.submit(p, [second.sourceKey]).expect(409);
    expect((await other.plan()).items[1].action).toBe('review');
    expect(await db().collection('products').countDocuments({ name: row.name })).toBe(1);
    expect((await get(other.url).expect(200)).body.version).toBe(other.project.version);
  });
});
