import { Types } from 'mongoose';
import request from 'supertest';
import { COL_STATE, STATE_ID } from '../../src/modules/control/switch/switch.rules';
import { SwitchService } from '../../src/modules/control/switch/switch.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

function assertIsolated() {
  const { MONGO_DB_TEST: db, MONGO_URI: uri, MONGO_PORT: port, DC_NIGHT_E2E: run } = process.env;
  const mongo = uri ? new URL(uri) : null;
  const owned = db === 'datacore-test-c330-get-business-readonly' ||
    /^datacore-test-[a-f0-9]{24}-[1-4]-night$/.test(db ?? '');
  if (run !== '1' || !owned || mongo?.protocol !== 'mongodb:' || mongo.hostname !== '127.0.0.1' ||
      !port || mongo.port !== port || Number(port) < 1024 || [3000, 3001, 3002, 27017, 27018, 27118].includes(Number(port)) ||
      ![`/${db}`, '/x'].includes(mongo.pathname) || mongo.searchParams.get('replicaSet') !== 'rs0' ||
      mongo.searchParams.get('directConnection') !== 'true') {
    throw new Error('C330 требует отдельную MongoDB rs0 на loopback');
  }
}

describe('C330. Прикладные чтения на запасном сервере', () => {
  let ctx: TestContext | undefined;
  let admin: string;
  let orderId: string;
  let presentIncome: string;
  let missingIncome: string;
  let savedPlan: string;
  let switchService: SwitchService;
  const savedSelf = process.env.HA_SELF;
  const db = () => ctx!.connection.db!;
  const http = () => request(ctx!.app.getHttpServer());
  const auth = () => authHeader(admin);
  const plans = () => db().collection('orderlineplans');
  const warehouses = () => db().collection('warehouses');
  const planPath = (incomeId: string) => `/api/orderline-plans/by-income/${incomeId}`;
  const material = new Types.ObjectId();
  const snapshot = () => Promise.all([
    plans().find().sort({ _id: 1 }).toArray(),
    warehouses().find().sort({ _id: 1 }).toArray(),
    db().collection('stock_warehouse_guards').find().sort({ _id: 1 }).toArray(),
    db().collection('salesorders').findOne({ _id: new Types.ObjectId(orderId) }),
    db().collection('incomes').find({ orderId: new Types.ObjectId(orderId) }).sort({ _id: 1 }).toArray(),
    db().collection('storageitems').find({ materialId: material }).sort({ _id: 1 }).toArray(),
  ]);
  const date = (days: number) => new Date(Date.UTC(2026, 0, days));

  async function setRole(role: 'standby' | 'unknown' | 'main', mode: 'normal' | 'readonly' = 'normal') {
    process.env.HA_SELF = 'office';
    await db().collection<{ _id: string }>(COL_STATE).updateOne(
      { _id: STATE_ID }, { $set: { role, mode, job: null } }, { upsert: true },
    );
    await switchService.refresh();
  }

  async function addWarehouse(name: string, createdAt: Date, isDefault: boolean, isActive = true) {
    return (await warehouses().insertOne({
      name, type: 'main', isActive, isDefault, createdAt, updatedAt: createdAt, deletedAt: null,
    })).insertedId;
  }

  beforeAll(async () => {
    assertIsolated();
    process.env.HA_SELF = '';
    ctx = await createTestApp({ strictValidation: true });
    expect(ctx.connection.name).toBe(process.env.MONGO_DB_TEST);
    switchService = ctx.app.get(SwitchService);
    admin = (await loginAsAdmin(ctx.app)).access;
    orderId = (await http().post('/api/salesorders').set(auth())
      .send({ orderNo: 'C330-GET', productionNo: 'C330-GET', customer: 'Учебный покупатель' }).expect(201)).body.id;
    const createIncome = async (title: string) => (await http().post('/api/incomes').set(auth())
      .send({ orderId, title, qty: 1, unitPrice: 100 }).expect(201)).body.id;
    presentIncome = await createIncome('Готовый план');
    missingIncome = await createIncome('План ещё не создан');
    savedPlan = (await http().get(planPath(presentIncome)).set(auth()).expect(200)).body.id;
    await db().collection('materials').insertOne({ _id: material, name: 'Учебный материал', unit: 'шт', deletedAt: null });
  });

  afterEach(() => { process.env.HA_SELF = ''; });
  afterAll(async () => {
    try { await ctx?.cleanup(); }
    finally {
      if (savedSelf === undefined) delete process.env.HA_SELF;
      else process.env.HA_SELF = savedSelf;
    }
  });

  it.each([
    ['standby', 'normal', 'standby'],
    ['unknown', 'normal', 'initializing'],
    ['main', 'readonly', 'switching'],
  ] as const)('план и склад доступны без прикладных записей при %s/%s', async (role, mode, block) => {
    await warehouses().deleteMany({});
    await db().collection('storageitems').deleteMany({ materialId: material });
    const inactive = await addWarehouse('Неактивный', date(1), true, false);
    const oldest = await addWarehouse('Первый', date(2), false);
    const newer = await addWarehouse('Другой', date(3), false);
    await db().collection('storageitems').insertMany([
      { warehouseId: oldest, materialId: material, quantity: 7, reservedQty: 0, deletedAt: null },
      { warehouseId: newer, materialId: material, quantity: 99, reservedQty: 0, deletedAt: null },
    ]);
    await setRole(role, mode);
    expect(switchService.writeBlock()).toBe(block);

    const initial = await snapshot();
    await http().get(planPath(presentIncome)).set(auth()).expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ id: savedPlan, rev: 1 });
    });
    await http().get(planPath(missingIncome)).set(auth()).expect(409).expect(({ body }) => {
      expect(body).toMatchObject({ code: 'ORDER_LINE_PLAN_REQUIRED', message: expect.any(String) });
    });
    await http().get('/api/stock/warehouses').set(auth()).expect(200).expect(({ body }) => {
      expect(body.defaultId).toBe(String(oldest));
      expect(body.items.find((row: { id: string }) => row.id === String(oldest))).toMatchObject({ isDefault: false });
    });
    await http().get(`/api/stock/items/${material}`).set(auth()).expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ materialId: String(material), quantity: 7 });
    });
    expect(await snapshot()).toEqual(initial);

    // Наличие действующего default важнее возраста, в том числе при старых конфликтующих флагах.
    await warehouses().updateOne({ _id: newer }, { $set: { isDefault: true } });
    const conflicting = await snapshot();
    await http().get('/api/stock/warehouses').set(auth()).expect(200).expect(({ body }) => {
      expect(body.defaultId).toBe(String(newer));
    });
    expect(await snapshot()).toEqual(conflicting);
    await warehouses().deleteOne({ _id: inactive });
    const healthy = await snapshot();
    await http().get('/api/stock/warehouses').set(auth()).expect(200).expect(({ body }) => {
      expect(body.defaultId).toBe(String(newer));
    });
    expect(await snapshot()).toEqual(healthy);

    await warehouses().updateMany({}, { $set: { isActive: false } });
    const unavailable = await snapshot();
    await http().get('/api/stock/warehouses').set(auth()).expect(409).expect(({ body }) => {
      expect(body).toMatchObject({ code: 'STOCK_DEFAULT_REQUIRED', message: expect.any(String) });
    });
    await http().get(`/api/stock/items/${material}`).set(auth()).expect(409).expect(({ body }) => {
      expect(body.code).toBe('STOCK_DEFAULT_REQUIRED');
    });
    expect(await snapshot()).toEqual(unavailable);
  });

  it('чтение списка на резерве не скрывает штатное восстановление после повышения', async () => {
    await warehouses().deleteMany({});
    await db().collection('storageitems').deleteMany({ materialId: material });
    const fallback = await addWarehouse('Склад для переключения', date(2), false);
    await db().collection('storageitems').insertOne({
      warehouseId: fallback, materialId: material, quantity: 13, reservedQty: 0, deletedAt: null,
    });
    const list = () => http().get('/api/stock/items').query({ search: 'Учебный материал' }).set(auth());
    await setRole('standby');
    const before = await snapshot();
    for (let attempt = 0; attempt < 2; attempt++) {
      await list().expect(200).expect(({ body }) => {
        expect(body.items).toMatchObject([{ materialId: String(material), quantity: 13 }]);
      });
    }
    expect(await snapshot()).toEqual(before);
    await setRole('main');
    await list().expect(200).expect(({ body }) => {
      expect(body.items).toMatchObject([{ materialId: String(material), quantity: 13 }]);
    });
    expect(await warehouses().findOne({ _id: fallback })).toMatchObject({ isDefault: true });
  });

  it.each(['HA off', 'main'] as const)('%s сохраняет первоначальное создание плана и восстановление склада', async (mode) => {
    await plans().deleteOne({ incomeId: new Types.ObjectId(missingIncome) });
    await warehouses().deleteMany({});
    const fallback = await addWarehouse('Действующий без default', date(2), false);
    if (mode === 'main') await setRole('main');
    expect(switchService.writeBlock()).toBeNull();

    const before = await db().collection('salesorders').findOne({ _id: new Types.ObjectId(orderId) });
    const plan = (await http().get(planPath(missingIncome)).set(auth()).expect(200)).body;
    expect(plan).toMatchObject({ id: expect.any(String), rev: 1 });
    expect(await plans().countDocuments({ incomeId: new Types.ObjectId(missingIncome) })).toBe(1);
    expect(await db().collection('salesorders').findOne({ _id: new Types.ObjectId(orderId) })).toMatchObject({
      passportGuard: Number(before?.passportGuard ?? 0) + 1,
    });
    expect((await http().get(planPath(missingIncome)).set(auth()).expect(200)).body.id).toBe(plan.id);

    expect((await http().get('/api/stock/warehouses').set(auth()).expect(200)).body.defaultId).toBe(String(fallback));
    expect(await warehouses().findOne({ _id: fallback })).toMatchObject({ isDefault: true });
    // Как в C276, удаление тестового склада и смена ревизии составляют одну транзакцию.
    // Иначе восстановление может прочитать предыдущий default из более раннего снимка.
    const session = await ctx!.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const guards = db().collection<{ _id: string; revision: number }>('stock_warehouse_guards');
        const guard = await guards.updateOne({ _id: 'default' }, { $inc: { revision: 1 } }, { session });
        expect(guard.matchedCount).toBe(1);
        await warehouses().deleteMany({}, { session });
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    } finally { await session.endSession(); }
    expect(await warehouses().countDocuments({})).toBe(0);
    const stock = (await http().get('/api/stock/warehouses').set(auth()).expect(200)).body;
    expect(stock.items).toHaveLength(1);
    expect(stock.defaultId).not.toBe(String(fallback));
    expect(await warehouses().countDocuments({ isActive: true, isDefault: true })).toBe(1);
    expect((await http().get('/api/stock/warehouses').set(auth()).expect(200)).body.defaultId).toBe(stock.defaultId);
    expect(stock.items[0]).toMatchObject({ id: stock.defaultId, isDefault: true, isActive: true });
  });
});
