import archiver from 'archiver';
import { Types } from 'mongoose';
import { buffer } from 'node:stream/consumers';
import sharp from 'sharp';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C355 · согласование вложенного состава КП', () => {
  let ctx: TestContext;
  let admin: string, manager: string, productId: string, child: string, nested: string;
  const companies: { companyId: string; markupPct: number }[] = [];
  const base = '/api/offers/projects';
  const line = { sourceKey: 'row-1', name: 'Скамья C355', description: 'Ширина 1200 мм', unit: 'шт', quantity: 2,
    basePrice: 100, markupPct: 10, priceSource: '', priceUrl: '', review: '' };
  const http = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const get = (url: string, token = admin) => http().get(url).set(authHeader(token));
  const post = (url: string, token = admin) => http().post(url).set(authHeader(token));
  const patch = (url: string, body: object) => http().patch(url).set(authHeader(admin)).send(body);
  const issue = (url: string, version: number) => post(url + '/issue').send({ version });
  const approve = (url: string, i: number, version: number, token = admin) =>
    post(url + '/approve/' + companies[i].companyId, token).send({ version });

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const user = { username: 'c355-manager', password: 'c355-fixture-password' };
    await post('/api/admin/users').send({ ...user, role: 'manager' }).expect(201);
    manager = (await http().post('/api/auth/login').send(user).expect(200)).body.access;
    for (const i of [0, 1]) {
      const name = 'Фирма C355 ' + (i + 1);
      const companyId = String((await db().collection('organizations').insertOne({
        name, isOurCompany: true, inn: '231000003' + i, vatRate: 22, deletedAt: null,
      })).insertedId);
      companies.push({ companyId, markupPct: i * 5 });
      const blank = await sharp({ create: { width: 210, height: 297, channels: 3, background: '#dd2266' } }).png().toBuffer();
      await post('/api/offers/backgrounds').field('name', name).field('page', '1').field('companyId', companyId)
        .attach('file', blank, 'blank.png').expect(201);
    }
    productId = (await post('/api/showcase').send({ sku: 'C355-01', name: line.name, type: 'МАФ', unit: 'шт', price: 999 }).expect(201)).body.id;
    const categoryId = (await post('/api/categories').send({ name: 'C355', slug: 'c355-cat', type: 'module', skuPrefix: 'T355' }).expect(201)).body.id;
    const mod = async (article: string) => (await post('/api/modules').send({ name: article, article, categoryId, workTypes: [] }).expect(201)).body.id;
    const parent = await mod('Mod355-A');
    child = await mod('Mod355-B');
    const composition = '/api/modules/' + parent + '/composition';
    const childLine = (await post(composition).send({ lineType: 'module', refId: child, quantity: 2 }).expect(201)).body[0];
    nested = composition + '/' + childLine._id;
    await http().put('/api/showcase/' + productId + '/composition').set(authHeader(admin))
      .send({ lines: [{ lineType: 'module', moduleId: parent, quantity: 1 }] }).expect(200);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  async function agreed(projectKey: string) {
    const archive = archiver('zip');
    const data = buffer(archive);
    const lines = [{ ...line, article: 'C355-01', sourceNo: '9', image: 'images/001.png' }];
    archive.append(JSON.stringify({ schema: 'tiit.offer.v1', projectKey, title: 'КП C355', revision: 1, lines }), { name: 'manifest.json' });
    const png = await sharp({ create: { width: 150, height: 110, channels: 3, background: '#829baa' } }).png().toBuffer();
    archive.append(png, { name: 'images/001.png' });
    await archive.finalize();
    const project = (await post(base).attach('file', await data, 'project.zip').expect(201)).body;
    const url = base + '/' + project.id;
    const edit = { customer: 'Заказчик C355', companies, version: project.version, lines: [{ ...line, productId }] };
    const ready = (await patch(url, edit).expect(200)).body;
    await approve(url, 0, ready.version, manager).expect(403);
    const first = (await approve(url, 0, ready.version).expect(201)).body;
    const both = (await approve(url, 1, first.version).expect(201)).body;
    expect(both.companies).toMatchObject([{ approved: true, total: 220 }, { approved: true, total: 231 }]);
    expect(JSON.stringify(both)).not.toContain(child);
    const cards = () => db().collection('commercialoffers').countDocuments({ offerProjectId: new Types.ObjectId(project.id) });
    return { url, version: both.version, cards };
  }

  it('выпускает неизменённый состав и повторяет прежний пакет после правки модуля', async () => {
    const { url, version, cards } = await agreed('c355-same');
    const done = (await issue(url, version).expect(201)).body;
    expect(done.issued.items).toHaveLength(2);
    await patch(nested, { quantity: 3 }).expect(200);
    expect((await issue(url, version).expect(201)).body.issued).toEqual(done.issued);
    expect(await cards()).toBe(2);
  });

  it('останавливает выпуск при изменении 2 → 4 до нового согласования обеих фирм', async () => {
    await patch(nested, { quantity: 2 }).expect(200);
    const { url, version, cards } = await agreed('c355-changed');
    await patch(nested, { quantity: 4 }).expect(200);
    const message = (await issue(url, version).expect(409)).body.message;
    expect(message).toMatch(/Строка 9.*количество.*2 → 4.*заново/);
    expect(message).not.toContain(child);
    await issue(url, version).expect(409);
    expect(await cards()).toBe(0);
    const stale = (await get(url).expect(200)).body;
    expect(stale.issues).toContain(message);
    expect(stale.companies).toMatchObject([{ approved: false, canApprove: true }, { approved: false, canApprove: true }]);
    const restricted = (await get(url, manager).expect(200)).body;
    expect(JSON.stringify(restricted)).not.toContain(child);
    expect(restricted.issues.join(' ')).not.toContain('2 → 4');
    const first = (await approve(url, 0, version).expect(201)).body;
    expect(first.companies).toMatchObject([{ approved: true }, { approved: false }]);
    await issue(url, first.version).expect(409);
    const both = (await approve(url, 1, first.version).expect(201)).body;
    const done = (await issue(url, both.version).expect(201)).body;
    expect(done.companies).toMatchObject([{ total: 220 }, { total: 231 }]);
    expect(done.issued.items).toHaveLength(2);
    expect(await cards()).toBe(2);
  });
});
