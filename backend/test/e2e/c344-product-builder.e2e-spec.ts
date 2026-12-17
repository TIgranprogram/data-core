import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

type Row = {
  key: string; partId: string; lineType: 'module' | 'product' | 'material';
  refId: string; quantity: number; alternatives: { refId: string }[];
};
type Builder = {
  id: string; version: string; parts: { id: string; name: string; optionId?: string }[];
  rows: Row[]; options: { id: string; name: string; source: string }[];
};
const oid = () => new Types.ObjectId();
const row = (refId: string, partId = '', quantity = 1, lineType: Row['lineType'] = 'material', alternative?: string): Row =>
  ({ key: `tmp-${oid()}`, partId, lineType, refId, quantity, alternatives: alternative ? [{ refId: alternative }] : [] });
const path = (id: string) => `/api/showcase/${id}/builder`;

describe('C344 · Конструктор изделия через HTTP', () => {
  let ctx: TestContext, admin: string, reader: string;
  let bolt: string, spare: string, plate: string, mod: string, neighbour: string, deleted: string;
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const insert = async (name: string, doc: Record<string, unknown>) =>
    String((await db().collection(name).insertOne({ deletedAt: null, ...doc })).insertedId);
  const product = (extra: Record<string, unknown> = {}) => insert('products', {
    name: 'Беседка', sku: `С344-${oid()}`, kind: 'good', unit: 'шт', updatedAt: new Date(), composition: [], ...extra,
  });
  const raw = (id: string, collection = 'products') => db().collection(collection).findOne({ _id: new Types.ObjectId(id) });
  const read = async (id: string, token = admin): Promise<Builder> =>
    (await http().get(path(id)).set(authHeader(token)).expect(200)).body;
  const save = ({ id, version, parts, rows }: Builder, token = admin) =>
    http().put(path(id)).set(authHeader(token)).send({
      version, parts: parts.map(({ id, name, optionId }) => ({ id, name, optionId })),
      rows: rows.map(({ key, partId, lineType, refId, quantity, alternatives }) =>
        ({ key, partId, lineType, refId, quantity, alternatives: alternatives.map(({ refId }) => ({ refId })) })),
    });
  const variant = ({ id, version }: Builder, choices: { key: string; refId: string }[], token = admin) =>
    http().post(path(id) + '/variant').set(authHeader(token)).send({ version, choices });

  beforeAll(async () => {
    const uri = new URL(process.env.MONGO_URI ?? 'http://invalid');
    const name = process.env.MONGO_DB_TEST ?? 'datacore-test';
    if (!/^datacore-test(?:-[a-z0-9-]+)?$/.test(name) || uri.protocol !== 'mongodb:' ||
      !['localhost', '127.0.0.1'].includes(uri.hostname) || uri.searchParams.get('directConnection') !== 'true')
      throw new Error('C344 требует отдельную локальную тестовую MongoDB');
    ctx = await createTestApp({ strictValidation: true });
    expect(ctx.connection.name).toBe(name);
    admin = (await loginAsAdmin(ctx.app)).access;
    const login = { username: 'c344-reader', password: 'c344-test-reader' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...login, role: 'user' }).expect(201);
    reader = (await http().post('/api/auth/login').send(login).expect(200)).body.access;
    const category = await insert('categories', { type: 'material', name: 'Метизы', slug: 'c344-fasteners' });
    const material = (article: string, pricePerUnit: number) => insert('materials', {
      name: 'Болт М8', article, pricePerUnit, unit: 'шт', materialKind: 'fastener', categoryId: new Types.ObjectId(category),
    });
    bolt = await material('М8-40', 12);
    spare = await material('М8-45', 15);
    deleted = await insert('materials', { name: 'Удалённый болт', article: 'М8-50', unit: 'шт', deletedAt: new Date() });
    plate = await insert('materials', { name: 'Пластина', article: 'ПЛ-1', unit: 'шт', materialKind: 'part' });
    mod = await insert('productmodules', { name: 'Рама', sku: 'РАМ-344', unit: 'шт', composition: [
      { _id: oid(), lineType: 'material', refId: new Types.ObjectId(plate), quantity: 3 },
    ] });
    neighbour = await product({ name: 'Скамья' });
  });
  afterAll(async () => { await ctx?.cleanup(); });

  async function split() {
    const b = await read(await product());
    const option = b.options.find(o => o.name === 'Метизы');
    expect(option).toMatchObject({ id: expect.any(String), source: expect.any(String) });
    b.parts = [{ id: 'tmp-a', name: 'Метизы', optionId: option!.id }, { id: 'tmp-b', name: 'Крепление рамы ' + b.id }];
    b.rows = [row(bolt, 'tmp-a', 2, 'material', spare), row(bolt, 'tmp-b', 3), row(mod, 'tmp-b', 1, 'module')];
    const saved = (await save(b).expect(200)).body;
    const reopened = await read(b.id);
    expect(reopened).toEqual(saved);
    return reopened;
  }

  it('Создание · общая строка и цена, перенос детали, отвязка изделия без удаления карточки', async () => {
    const before = await raw(neighbour);
    const b = await split();
    expect(b).toMatchObject({ canEdit: true, canSelect: true, version: expect.any(String) });
    const first = b.parts.find(p => p.name === 'Метизы')!.id;
    const second = b.parts.find(p => p.name === 'Крепление рамы ' + b.id)!.id;
    expect(first).not.toBe(second);
    expect(b.rows).toHaveLength(3);
    expect(new Set(b.rows.map(r => r.key)).size).toBe(3);
    expect(b.rows.find(r => r.partId === first)).toMatchObject({ refId: bolt, quantity: 2, alternatives: [{ refId: spare }] });
    const card = (await http().get(`/api/showcase/${b.id}`).set(authHeader(admin)).expect(200)).body;
    expect(card.usesBuilder).toBe(true);
    expect(card.composition).toHaveLength(2);
    expect(card.composition).toContainEqual(expect.objectContaining({ refId: bolt, quantity: 5 }));
    expect(card.cost.total).toBe(60);
    b.rows.push(row(plate, first), row(neighbour, second, 1, 'product'));
    await save(b).expect(200);
    const next = await read(b.id);
    expect(next.rows).toHaveLength(5);
    next.rows = next.rows.filter(r => r.refId !== neighbour);
    Object.assign(next.rows.find(r => r.refId === plate)!, { partId: second, quantity: 4 });
    await save(next).expect(200);
    const result = await read(b.id);
    expect(result.rows).toHaveLength(4);
    expect(result.rows.find(r => r.refId === plate)).toMatchObject({ partId: second, quantity: 4 });
    expect(result.rows.some(r => r.refId === neighbour)).toBe(false);
    expect(await raw(neighbour)).toEqual(before);
  });

  it('Старая связь · сохраняются идентификаторы, данные PDM, работа и её часть', async () => {
    const lineId = oid(), partRowId = oid();
    const line = { _id: lineId, refId: new Types.ObjectId(plate), lineType: 'material', quantity: 2, notes: 'Резка',
      sourcePosition: '4.1', sourceCode: 'ПЛ-1', overrideDimensions: { length: 42, unit: 'мм' }, unitPriceOverride: 37 };
    const workTypeId = new Types.ObjectId(await insert('worktypes', { name: 'Резка', isActive: true, hourlyRate: 0 }));
    const workTypes = [{ workTypeId, partRowId, lineId, hours: 2, checked: true }];
    const part = { _id: partRowId, name: 'Опора', lineId, qty: 3, checked: true };
    const id = await product({ composition: [line], parts: [part], workTypes });
    const b = await read(id);
    expect(b.rows).toMatchObject([{ partId: String(partRowId), refId: plate }]);
    b.rows[0].quantity = 7;
    await save(b).expect(200);
    const saved = await raw(id);
    expect(saved).toMatchObject({ composition: [{ ...line, quantity: 7 }], workTypes });
    expect(saved!.parts[0]).toMatchObject({ _id: partRowId, qty: 3, checked: true });
    const route = (await http().get(`/api/work-routes/${id}`).set(authHeader(admin)).expect(200)).body;
    expect(route.steps).toMatchObject([{ partName: 'Опора', partRowId: String(partRowId), lineId: String(lineId), hours: 2 }]);
    expect([400, 409]).toContain((await save({ ...await read(id), parts: [], rows: [] })).status);
    expect(await raw(id)).toEqual(saved);
  });

  it('Старая связь · две части с одним lineId не дают молча распределить количество', async () => {
    const lineId = oid();
    const id = await product({
      composition: [{ _id: lineId, refId: new Types.ObjectId(bolt), lineType: 'material', quantity: 6 }],
      parts: ['Опора', 'Основание'].map(name => ({ _id: oid(), name, lineId, qty: 1 })),
    });
    const before = await raw(id);
    const b = await read(id);
    expect(b.rows).toMatchObject([{ partId: '', quantity: 6 }]);
    await save(b).expect(409);
    expect(await raw(id)).toEqual(before);
  });

  it('Старый модуль · повторное чтение не записывает, после переноса одна строка в обоих представлениях', async () => {
    const id = await product({ productModuleIds: [new Types.ObjectId(mod)] });
    const before = await raw(id);
    const b = await read(id);
    expect(b.rows).toMatchObject([{ lineType: 'module', refId: mod, quantity: 1 }]);
    expect((await read(id)).rows).toEqual(b.rows);
    expect(await raw(id)).toEqual(before);
    b.rows[0].quantity = 2;
    await save(b).expect(200);
    const line = { refId: mod, lineType: 'module', quantity: 2 };
    expect((await read(id)).rows).toMatchObject([line]);
    const card = await http().get(`/api/products/${id}/composition`).set(authHeader(admin)).expect(200);
    expect(card.body).toMatchObject([line]);
  });

  it('Откат · недоступная позиция не оставляет новую часть в справочнике, успешный повтор не дублирует', async () => {
    const b = await read(await product());
    const name = 'Козырёк C344';
    const count = () => db().collection('dict_values').countDocuments({ dict: 'productParts', name });
    b.parts.push({ id: 'tmp-roof', name });
    b.rows = [row(deleted, 'tmp-roof')];
    await save(b).expect(400);
    expect(await count()).toBe(0);
    expect((await read(b.id)).parts).toEqual([]);
    b.rows = [row(plate, 'tmp-roof')];
    await save(b).expect(200);
    await save(b).expect(409);
    expect(await count()).toBe(1);
    const reopened = await read(b.id);
    expect(reopened.parts).toMatchObject([{ name }]);
    expect(reopened.rows).toMatchObject([{ refId: plate, partId: reopened.parts[0].id }]);
  });

  it('Отказы · дубль в части, удалённое, неверная часть и количество, прямой и косвенный циклы', async () => {
    const b = await read(await product());
    const child = await product({ composition: [{ _id: oid(), refId: new Types.ObjectId(b.id), lineType: 'product', quantity: 1 }] });
    const before = await raw(b.id);
    await save({ ...b, rows: [row(bolt), row(bolt)] }).expect(400);
    for (const rows of [[row(deleted)], [row(bolt, String(oid()))], [row(bolt, '', 0)],
      [row(b.id, '', 1, 'product')], [row(child, '', 1, 'product')], [row(bolt, '', 1, 'material', deleted)]]) {
      const response = await save({ ...b, rows });
      expect([400, 404, 409]).toContain(response.status);
      expect(await raw(b.id)).toEqual(before);
    }
  });

  it('Отказы · только чтение, подмена выбора фиксированного места и несогласованная замена', async () => {
    const b = await split();
    const allowed = b.rows.find(r => r.alternatives.length)!.key;
    const fixed = b.rows.find(r => r.refId === bolt && !r.alternatives.length)!.key;
    const before = await raw(b.id);
    await http().get(path(b.id)).expect(401);
    expect(await read(b.id, reader)).toMatchObject({ canEdit: false });
    await save(b, reader).expect(403);
    await variant(b, [{ key: allowed, refId: spare }], reader).expect(403);
    for (const choices of [[], [{ key: fixed, refId: spare }], [{ key: allowed, refId: plate }],
      [{ key: allowed, refId: spare }, { key: allowed, refId: spare }]]) {
      expect([400, 409]).toContain((await variant(b, choices)).status);
    }
    expect(await raw(b.id)).toEqual(before);
    expect(await db().collection('products').countDocuments({ baseProductId: before!._id })).toBe(0);
  });

  it('Права · менеджер без раздела продукции не открывает конструктор и не пишет в него', async () => {
    const role = (await http().post('/api/roles').set(authHeader(admin))
      .send({ label: 'Только склад C344', baseRole: 'manager', appSections: ['stock'] }).expect(201)).body;
    const login = { username: 'c344-stock', password: 'c344-test-stock' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...login, role: role.name }).expect(201);
    const stock = (await http().post('/api/auth/login').send(login).expect(200)).body.access;
    const b = await split();
    const key = b.rows.find(r => r.alternatives.length)!.key;
    await http().get(path(b.id)).set(authHeader(stock)).expect(403);
    await save(b, stock).expect(403);
    await variant(b, [{ key, refId: spare }], stock).expect(403);
    expect(await read(b.id)).toEqual(b);
  });

  it('Два автора · одна запись, 409 проигравшему и устаревшему выбору, защита от перезаписи через старый состав', async () => {
    const b = await split();
    const key = b.rows.find(r => r.alternatives.length)!.key;
    const responses = await Promise.all([7, 9].map(quantity => save({ ...b,
      rows: b.rows.map(r => r.key === key ? { ...r, quantity } : r) })));
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const current = await read(b.id);
    expect(current.rows.find(r => r.alternatives.length)!.quantity).toBe(responses[0].status === 200 ? 7 : 9);
    await variant(b, [{ key, refId: spare }]).expect(409);
    const legacy = await http().put(`/api/showcase/${b.id}/composition`).set(authHeader(admin))
      .send({ types: ['material'], lines: [{ materialId: bolt, quantity: 1 }] });
    expect(legacy.status).toBe(409);
    expect(await read(b.id)).toEqual(current);
  });

  it('Другие редакторы · изменение работ сохраняет категорию, правка общей строки не обходит защиту', async () => {
    const b = await split();
    const fasteners = b.parts.find(p => p.name === 'Метизы')!;
    const category = await db().collection('categories').findOne({ slug: 'c344-fasteners' });
    const workTypeId = await insert('worktypes', { name: 'Сборка C344', isActive: true, hourlyRate: 0 });
    const url = `/api/work-routes/${b.id}`;
    await http().put(url).set(authHeader(admin))
      .send({ steps: [{ workTypeId, partRowId: fasteners.id, hours: 1 }] }).expect(200);
    const after = await raw(b.id);
    expect(after!.parts).toContainEqual(expect.objectContaining({
      _id: new Types.ObjectId(fasteners.id), categoryId: category!._id,
    }));
    expect((await read(b.id)).rows).toEqual(b.rows);
    const lineId = after!.composition.find((l: { refId: Types.ObjectId }) => String(l.refId) === bolt)._id;
    const old = `/api/products/${b.id}/composition/${lineId}`;
    await http().patch(old).set(authHeader(admin)).send({ quantity: 1 }).expect(409);
    await http().delete(old).set(authHeader(admin)).expect(409);
    await http().put(url).set(authHeader(admin)).send({ steps: [], parts: [] }).expect(409);
    expect(await raw(b.id)).toEqual(after);
  });

  it('Отклонённое самовложение не переносит старые модули в состав', async () => {
    const id = await product({ productModuleIds: [new Types.ObjectId(mod)] });
    const before = await raw(id);
    await http().post('/api/products/' + id + '/composition').set(authHeader(admin))
      .send({ lineType: 'product', refId: id, quantity: 1 }).expect(400);
    expect(await raw(id)).toEqual(before);
  });

  it.each(['builder', 'composition', 'products'])('Встречная запись через builder и %s не создаёт цикл', async route => {
    const left = await read(await product()), right = await read(await product());
    const attempts = await Promise.all([
      save({ ...left, rows: [row(right.id, '', 1, 'product')] }),
      route === 'builder' ? save({ ...right, rows: [row(left.id, '', 1, 'product')] })
        : route === 'products' ? http().post('/api/products/' + right.id + '/composition').set(authHeader(admin))
          .send({ lineType: 'product', refId: left.id, quantity: 1 })
        : http().put(`/api/showcase/${right.id}/composition`).set(authHeader(admin))
          .send({ types: ['product'], lines: [{ lineType: 'product', refId: left.id, quantity: 1 }] }),
    ]);
    expect(attempts.map(r => r.status === 201 ? 200 : r.status).sort()).toEqual([200, 400]);
    const [winner, loser] = attempts[0].status === 200 ? [left, right] : [right, left];
    expect((await read(winner.id)).rows).toMatchObject([{ refId: loser.id, quantity: 1 }]);
    expect((await read(loser.id)).rows).toEqual([]);
  });

  it('Обратная замена одной доли возвращает исходное изделие без копии и изменения работ', async () => {
    const b = await split();
    const fixed = b.rows.find(r => r.refId === bolt && !r.alternatives.length)!;
    const workTypeId = await insert('worktypes', { name: 'Крепление C344', isActive: true, hourlyRate: 0 });
    const route = `/api/work-routes/${b.id}`;
    const step = { workTypeId, partRowId: fixed.partId, hours: 2 };
    await http().put(route).set(authHeader(admin)).send({ steps: [step] }).expect(200);
    const original = await read(b.id);
    const before = await raw(b.id);
    const key = original.rows.find(r => r.alternatives.length)!.key;
    const created = (await variant(original, [{ key, refId: spare }]).expect(201)).body;
    expect(created.repeated).toBe(false);
    const saved = await read(created.id);
    const changed = saved.rows.find(r => r.refId === spare)!;
    expect(changed).toMatchObject({ quantity: 2, alternatives: [{ refId: bolt }] });
    const reverse = await variant(saved, [{ key: changed.key, refId: bolt }]).expect(201);
    expect(reverse.body).toMatchObject({ id: b.id, sku: before!.sku, repeated: true });
    expect(await db().collection('products').countDocuments({ baseProductId: before!._id })).toBe(1);
    expect(await raw(b.id)).toEqual(before);
    expect((await http().get(route).set(authHeader(admin)).expect(200)).body.steps).toMatchObject([step]);
    expect(await read(created.id)).toEqual(saved);
  });

  it('Выбор · параллельный повтор создаёт один вариант, меняет только согласованное место, не затрагивает оригинал и модуль', async () => {
    const b = await split();
    const [before, shared, adjacent] = await Promise.all([raw(b.id), raw(mod, 'productmodules'), raw(neighbour)]);
    const document = await insert('productpassports', { productId: before!._id, name: 'Беседка', compositionSheet: [{ qty: 5 }] });
    const passport = await raw(document, 'productpassports');
    const target = b.rows.find(r => r.alternatives.length)!;
    const submit = () => variant(b, [{ key: target.key, refId: spare }]);
    const pair = await Promise.all([submit(), submit()]);
    for (const result of pair) expect([200, 201]).toContain(result.status);
    expect(pair.map(r => r.body.repeated).sort()).toEqual([false, true]);
    const { id, sku } = pair[0].body;
    expect(id).not.toBe(b.id);
    expect(pair[1].body.id).toBe(id);
    expect((await submit()).body).toMatchObject({ id, sku, repeated: true });
    const variants = await db().collection('products').find({ baseProductId: before!._id }).toArray();
    expect(variants).toHaveLength(1);
    expect(String(variants[0]._id)).toBe(id);
    const saved = await read(id);
    expect(saved.rows).toHaveLength(3);
    expect(saved.rows.find(r => r.refId === spare)).toMatchObject({ quantity: 2, partId: target.partId });
    expect(saved.rows.find(r => r.refId === bolt)).toMatchObject({ quantity: 3 });
    expect(saved.rows.find(r => r.refId === mod)).toMatchObject({ quantity: 1 });
    expect(await raw(b.id)).toEqual(before);
    expect(await raw(mod, 'productmodules')).toEqual(shared);
    expect(await raw(neighbour)).toEqual(adjacent);
    expect(await raw(document, 'productpassports')).toEqual(passport);
    saved.rows.find(r => r.refId === spare)!.quantity = 9;
    await save(saved).expect(200);
    await submit().expect(409);
    expect((await read(id)).rows.find(r => r.refId === spare)!.quantity).toBe(9);
    expect(await db().collection('products').countDocuments({ baseProductId: before!._id })).toBe(1);
    // После изменения основы новый выбор совпал с уже отредактированным вариантом.
    target.quantity = 9;
    await save(b).expect(200);
    const updated = await read(b.id);
    const key = updated.rows.find(r => r.partId === target.partId && r.refId === bolt)!.key;
    const repeated = await variant(updated, [{ key, refId: spare }]).expect(201);
    expect(repeated.body).toMatchObject({ id, sku, repeated: true });
    // Ранее созданное исполнение без технической метки уже содержит нужный состав.
    await db().collection('products').updateOne({ _id: variants[0]._id }, { $unset: { builderSelectionHash: '' } });
    const earlier = await variant(updated, [{ key, refId: spare }]).expect(201);
    expect(earlier.body).toMatchObject({ id, sku, repeated: true });
    expect(await db().collection('products').countDocuments({ baseProductId: before!._id })).toBe(1);
    expect(await read(b.id)).toEqual(updated);
  });
});
