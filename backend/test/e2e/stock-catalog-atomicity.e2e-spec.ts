import { ForbiddenException } from '@nestjs/common';
import { createConnection, Types, type Connection, type mongo } from 'mongoose';
import { scopeOfZones } from '../../src/common/stock-scope';
import { CounterService } from '../../src/modules/counter/counter.service';
import { Material, MaterialSchema, type MaterialDocument } from '../../src/modules/material/material.schema';
import { MaterialPrice, MaterialPriceSchema, type MaterialPriceDocument } from '../../src/modules/material/material-price.schema';
import { MaterialPriceService } from '../../src/modules/material/material-price.service';
import { StorageItem, StorageItemSchema, type StorageItemDocument } from '../../src/modules/stock/schemas/storage-item.schema';
import { StockCatalogName, StockCatalogNameSchema, type StockCatalogNameDocument } from '../../src/modules/stock/stock-catalog-name.schema';
import { StockCatalogNameService } from '../../src/modules/stock/stock-catalog-name.service';
import { StockCatalogService } from '../../src/modules/stock/stock-catalog.service';
import type { StockCoreService } from '../../src/modules/stock/stock-core.service';
import type { StockSearchService } from '../../src/modules/stock/stock-search.service';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

async function waitForCommand(signal: Promise<void>, operation: Promise<unknown>, stage: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('T26 не дождался события: ' + stage)), 15_000);
  });
  try {
    await Promise.race([signal, deadline, operation.then(() => { throw new Error('Операция завершилась до события: ' + stage); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Отдельный opt-in, без AppModule, .env и test-db.ts; запуск только координатором на disposable rs0. */
// Нужна отдельная одноразовая БД (STOCK_CATALOG_TEST_DISPOSABLE=1 + URI): без неё набор пропускается,
// а не падает — иначе общий e2e всегда красный и настоящие сбои не видны (C049 T8).
const T26_ON = process.env.STOCK_CATALOG_TEST_DISPOSABLE === '1' && !!process.env.STOCK_CATALOG_TEST_URI;
(T26_ON ? describe : describe.skip)('T26: Mongo atomicity каталога', () => {
  let firstConnection: Connection;
  let secondConnection: Connection;
  const warehouseId = new Types.ObjectId();
  const schemaModels = (connection: Connection) => ({
    materials: connection.model<MaterialDocument>(Material.name, MaterialSchema.clone()),
    storage: connection.model<StorageItemDocument>(StorageItem.name, StorageItemSchema.clone()),
    names: connection.model<StockCatalogNameDocument>(StockCatalogName.name, StockCatalogNameSchema.clone()),
    prices: connection.model<MaterialPriceDocument>(MaterialPrice.name, MaterialPriceSchema.clone()),
  });
  let firstModels: ReturnType<typeof schemaModels>;
  let secondModels: ReturnType<typeof schemaModels>;
  const majority = { writeConcern: { w: 'majority' as const } };
  async function seedMaterial(name: string, article: string, deletedAt?: Date) {
    const row = { _id: new Types.ObjectId(), name, article, unit: 'шт', ...(deletedAt ? { deletedAt } : {}) };
    await firstModels.materials.collection.insertOne(row, majority);
    return row;
  }
  async function seedReservation(key: string) {
    await firstConnection.db!.collection<{ _id: string; revision: number }>(firstModels.names.collection.name)
      .insertOne({ _id: key, revision: 10 }, majority);
  }

  const make = (connection: Connection, models: ReturnType<typeof schemaModels>) => {
    const names = new StockCatalogNameService(connection, models.names);
    const core = {
      defaultWarehouse: async () => ({ _id: warehouseId }),
      markEdited: async (_id: Types.ObjectId) => { await connection.db!.collection('materials').updateOne({ _id }, { $set: { editedInApp: true } }); },
      setWeightG: async () => undefined,
    } as unknown as StockCoreService;
    const search = { getItem: async (id: string) => {
      const mat = await models.materials.findById(id).lean().exec();
      if (!mat) throw new Error('Material не найден после commit');
      return { ...mat, id: String(mat._id) };
    } } as unknown as StockSearchService;
    return { names, catalog: new StockCatalogService(connection, models.storage, models.materials, new CounterService(connection), core, search, names) };
  };

  beforeAll(async () => {
    const uri = process.env.STOCK_CATALOG_TEST_URI;
    if (process.env.STOCK_CATALOG_TEST_DISPOSABLE !== '1' || !uri) throw new Error('T26 требует явно выданный disposable URI и STOCK_CATALOG_TEST_DISPOSABLE=1');
    const parsed = new URL(uri);
    if (parsed.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname) || !/^\/datacore-test-t26-[a-z0-9-]+$/.test(parsed.pathname)) {
      throw new Error('T26 разрешён только на локальной disposable БД datacore-test-t26-<уникальный suffix>');
    }
    firstConnection = await createConnection(uri, { monitorCommands: true }).asPromise();
    secondConnection = await createConnection(uri, { monitorCommands: true }).asPromise();
    firstModels = schemaModels(firstConnection);
    secondModels = schemaModels(secondConnection);
    // Не предполагаем, что транзакция Mongo 4.4 может создать новую коллекцию.
    for (const model of Object.values(firstModels)) await model.createCollection();
    await firstConnection.db!.createCollection('counters');
    await firstConnection.db!.createCollection('categories');
    await Promise.all([firstModels.storage.init(), firstModels.materials.init(), firstModels.prices.init()]);
    await make(firstConnection, firstModels).names.onModuleInit();
    await make(secondConnection, secondModels).names.onModuleInit();
  });

  beforeEach(async () => {
    if (!firstConnection) return;
    // Только явная disposable БД, без dropDatabase/общего harness.
    for (const model of Object.values(firstModels)) await model.collection.deleteMany({}, majority);
    await firstConnection.db!.collection('counters').deleteMany({}, majority);

    const collectionNames = [firstModels.materials.collection.name, firstModels.names.collection.name];
    for (const connection of [firstConnection, secondConnection]) {
      const db = connection.db!;
      for (const collectionName of collectionNames) {
        const remaining = await db.collection(collectionName).findOne({}, {
          projection: { _id: 1 },
          readPreference: 'primary',
          readConcern: { level: 'majority' },
        });
        if (remaining) {
          throw new Error(`T26: после очистки в ${db.databaseName}.${collectionName} остался документ _id=${String(remaining._id)}`);
        }
      }
    }
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await secondConnection?.close();
    await firstConnection?.close();
  });

  async function race(options: { abortFirst?: boolean; renameId?: string; restoreId?: string; beforeFirstAcquire?: () => Promise<void> } = {}) {
    const first = make(firstConnection, firstModels);
    const second = make(secondConnection, secondModels);
    const locked = deferred();
    const attempted = deferred();
    const release = deferred();
    const acquireFirst = first.names.acquire.bind(first.names);
    let beforeFirstAcquire = options.beforeFirstAcquire;
    let firstEntry = true;
    // run([]) для rename: gate именно на непустом наборе ключей.
    jest.spyOn(first.names, 'acquire').mockImplementation(async (keys, session) => {
      if (!keys.length || !firstEntry) return acquireFirst(keys, session);
      if (beforeFirstAcquire) {
        const prepare = beforeFirstAcquire;
        beforeFirstAcquire = undefined;
        await prepare();
      }
      await acquireFirst(keys, session);
      firstEntry = false;
      locked.resolve();
      await release.promise;
      if (options.abortFirst) throw new Error('Управляемый abort первого запроса');
    });
    // Сигнал не до вызова: драйвер действительно начал вторую команду findAndModify.
    const client = secondConnection.getClient();
    const observe = (event: mongo.CommandStartedEvent) => {
      if (event.commandName === 'findAndModify' && event.command.findAndModify === 'stock_catalog_name_reservations'
        && event.command.query?._id === 'болт m8') attempted.resolve();
    };
    client.on('commandStarted', observe);
    const a = options.renameId
      ? first.catalog.updateItem(options.renameId, { name: 'Болт M8' })
      : options.restoreId ? first.catalog.restoreItem(options.restoreId)
      : first.catalog.createItem({ name: ' Болт\t  M8 ', article: 'A8' });
    let b: ReturnType<typeof second.catalog.createItem> | undefined;
    try {
      await waitForCommand(locked.promise, a, 'первая операция захватила имя');
      b = second.catalog.createItem({ name: 'болт  m8', article: 'A8' });
      await waitForCommand(attempted.promise, b, 'вторая операция отправила findAndModify общего имени');
      release.resolve();
      return await Promise.allSettled([a, b]);
    } finally {
      release.resolve();
      client.off('commandStarted', observe);
      await Promise.allSettled(b ? [a, b] : [a]);
    }
  }

  it.each([false, true])('два create: новая/существующая резервация (%s), один Material и один остаток', async (existingReservation) => {
    if (existingReservation) await seedReservation('болт m8');
    const results = await race();
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const ids = results.map((r) => r.status === 'fulfilled' ? (r.value as { id: string }).id : '');
    expect(new Set(ids).size).toBe(1);
    expect(await firstModels.materials.countDocuments({})).toBe(1);
    expect(await firstModels.storage.countDocuments({})).toBe(1);
    const reservation = await firstModels.names.findById('болт m8').lean().exec();
    expect(reservation?.revision).toBe(existingReservation ? 12 : 2);
  });

  it('abort первого: второй создаёт один Material; повтор первого переиспользует id', async () => {
    const results = await race({ abortFirst: true });
    expect(results[0].status).toBe('rejected');
    expect(results[1].status).toBe('fulfilled');
    const retry = await make(firstConnection, firstModels).catalog.createItem({ name: 'БОЛТ M8', article: 'A8' });
    expect(retry.id).toBe(results[1].status === 'fulfilled' ? (results[1].value as { id: string }).id : '');
    expect(await firstModels.materials.countDocuments({})).toBe(1);
  });

  it('ошибка rename до захвата имени возвращается сразу и не запускает соседний create', async () => {
    await expect(race({ renameId: String(new Types.ObjectId()) })).rejects.toMatchObject({ status: 404 });
    expect(await firstModels.materials.countDocuments({})).toBe(0);
    expect(await firstModels.names.countDocuments({})).toBe(0);
  });

  it('rename повторяет транзакцию после WriteConflict и удерживает имя перед соседним create', async () => {
    const existing = await seedMaterial('Винт', 'A8');
    const key = 'болт m8';
    await seedReservation(key);
    const failedCodes: number[] = [];
    const client = firstConnection.getClient();
    const observe = (event: mongo.CommandFailedEvent) => {
      if (event.commandName === 'findAndModify' && 'code' in event.failure) failedCodes.push(Number(event.failure.code));
    };
    client.on('commandFailed', observe);
    try {
      const results = await race({ renameId: String(existing._id), beforeFirstAcquire: async () => {
        // Снимок rename уже прочитал материал. Второе соединение меняет существующую резервацию.
        const changed = await secondModels.names.updateOne({ _id: key }, { $inc: { revision: 1 } }, { writeConcern: { w: 'majority' } }).exec();
        expect(changed.matchedCount).toBe(1);
      } });
      expect(failedCodes).toContain(112); // MongoDB WriteConflict
      for (const result of results) expect(result).toMatchObject({ status: 'fulfilled', value: { id: String(existing._id) } });
      expect((await firstModels.names.findById(key).lean().exec())?.revision).toBe(13);
      expect(await firstModels.materials.countDocuments({})).toBe(1);
    } finally {
      client.off('commandFailed', observe);
    }
  });

  it('rename/create разделяют ключ нового имени; конфликт rename не делает дубль', async () => {
    // Оба независимых snapshot должны видеть исходную карточку до гонки за новым именем.
    const existing = await seedMaterial('Винт', 'A8');
    const results = await race({ renameId: String(existing._id) });
    expect(results).toEqual([
      { status: 'fulfilled', value: expect.objectContaining({ id: String(existing._id) }) },
      { status: 'fulfilled', value: expect.objectContaining({ id: String(existing._id) }) },
    ]);
    expect(await firstModels.materials.countDocuments({})).toBe(1);
    const catalog = make(firstConnection, firstModels).catalog;
    const nut = await catalog.createItem({ name: 'Гайка', article: 'G8' });
    await expect(catalog.updateItem(String(existing._id), { name: 'ГАЙКА' })).rejects.toMatchObject({ status: 409 });
    expect((await firstModels.materials.findById(existing._id).lean().exec())?.name).toBe('Болт M8');
    expect((await firstModels.materials.findById(nut.id).lean().exec())?.name).toBe('Гайка');
    expect(await firstModels.materials.countDocuments({})).toBe(2);
  });

  it('restore/create: одно активное имя, тот же восстановленный Material', async () => {
    const existing = await seedMaterial('Болт M8', 'A8', new Date());
    const results = await race({ restoreId: String(existing._id) });
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await firstModels.materials.countDocuments({ deletedAt: null })).toBe(1);
    expect(await firstModels.materials.countDocuments({})).toBe(1);
  });

  it.each(['rename', 'restore'] as const)('%s видит позицию до начала транзакции, включая старые карточки без версии', async action => {
    const writer = firstConnection.getClient();
    const inserted: mongo.Document[] = [];
    const captureInsert = (event: mongo.CommandStartedEvent) => {
      if (event.command.insert === 'materials') inserted.push(event.command);
    };
    writer.on('commandStarted', captureInsert);
    const material = await seedMaterial('Исходная', 'V1', action === 'restore' ? new Date() : undefined)
      .finally(() => writer.off('commandStarted', captureInsert));
    expect(inserted).toHaveLength(1);
    expect(inserted[0].writeConcern?.w).toBe('majority');
    const id = String(material._id);
    const catalog = make(secondConnection, secondModels).catalog;
    const apply = () => action === 'rename' ? catalog.updateItem(id, { name: 'Новое имя' }) : catalog.restoreItem(id);
    const reads: mongo.CommandStartedEvent[] = [];
    const client = secondConnection.getClient();
    const capture = (event: mongo.CommandStartedEvent) => {
      if (event.command.find === 'materials' && String(event.command.filter?._id) === id) reads.push(event);
    };
    client.on('commandStarted', capture);
    try {
      expect((await apply()).id).toBe(id);
    } finally {
      client.off('commandStarted', capture);
    }
    const snapshot = reads.findIndex(event => event.command.startTransaction);
    expect(snapshot).toBeGreaterThan(0);
    expect(reads[snapshot].command.lsid).toEqual(reads[0].command.lsid);
    expect(reads[snapshot].command.readConcern.afterClusterTime).toBeDefined();

    // Транзакция по-прежнему проверяет актуальное состояние и возвращает настоящий 404.
    if (action === 'rename') await firstModels.materials.updateOne({ _id: material._id }, { $set: { deletedAt: new Date() } }, { writeConcern: { w: 'majority' } });
    await expect(apply()).rejects.toMatchObject({ status: 404 });
  });

  it.each([['Straße', 'STRAẞE'], ['Σ', 'ς'], ['ſ', 'S'], ['K', 'K']])('caseless %s/%s использует один Material', async (left, right) => {
    const catalog = make(firstConnection, firstModels).catalog;
    const first = await catalog.createItem({ name: left, article: 'A' });
    const second = await catalog.createItem({ name: right, article: 'A' });
    expect(first.id).toBe(second.id);
    expect(await firstModels.materials.countDocuments({})).toBe(1);
    expect(await firstModels.names.countDocuments({})).toBe(1);
  });

  it('чужой scope не перекатегоризирует дубль; разрешённая категория остаётся', async () => {
    const own = new Types.ObjectId();
    const foreign = new Types.ObjectId();
    const catalog = make(firstConnection, firstModels).catalog;
    const item = await catalog.createItem({ name: 'Болт', article: 'A', categoryId: String(foreign) });
    await expect(catalog.createItem({ name: 'БОЛТ', categoryId: String(own) }, scopeOfZones([{ id: 'own', categoryIds: [String(own)] }]))).rejects.toBeInstanceOf(ForbiddenException);
    expect(String((await firstModels.materials.findById(item.id).lean().exec())?.categoryId)).toBe(String(foreign));
  });

  it('post-commit сбой: повтор создаёт только недостающий остаток, не новый Material', async () => {
    const first = make(firstConnection, firstModels);
    jest.spyOn(firstModels.storage, 'updateOne').mockImplementationOnce(() => ({ exec: async () => { throw new Error('Управляемый post-commit сбой'); } }) as never);
    await expect(first.catalog.createItem({ name: 'Болт', article: 'A' })).rejects.toThrow('post-commit');
    expect(await firstModels.materials.countDocuments({})).toBe(1);
    expect(await firstModels.storage.countDocuments({})).toBe(0);
    const retry = await make(secondConnection, secondModels).catalog.createItem({ name: 'БОЛТ', article: 'A' });
    expect(await firstModels.storage.countDocuments({ materialId: new Types.ObjectId(retry.id) })).toBe(1);
    expect(await firstModels.materials.countDocuments({})).toBe(1);
  });

  it('разные имена не склеиваются, закупки одного Material остаются двумя фактами', async () => {
    const a = make(firstConnection, firstModels).catalog;
    const b = make(secondConnection, secondModels).catalog;
    const [bolt, nut] = await Promise.all([a.createItem({ name: 'Болт', article: 'A' }), b.createItem({ name: 'Гайка', article: 'G' })]);
    expect(bolt.id).not.toBe(nut.id);
    const materialId = new Types.ObjectId(bolt.id);
    const prices = new MaterialPriceService(firstModels.prices, firstModels.materials);
    const invoices = [new Types.ObjectId(), new Types.ObjectId()];
    const requests = [new Types.ObjectId(), new Types.ObjectId()];
    const suppliers = [new Types.ObjectId(), new Types.ObjectId()];
    await prices.record({ materialId, requestId: requests[0], invoiceId: invoices[0], supplierId: suppliers[0], qty: 2, lineTotalWithVat: 120, date: new Date(), source: 'invoice_paid' });
    await a.createItem({ name: 'БОЛТ', article: 'A' });
    await prices.record({ materialId, requestId: requests[1], invoiceId: invoices[1], supplierId: suppliers[1], qty: 5, lineTotalWithVat: 600, date: new Date(), source: 'invoice_paid' });
    const rows = await firstModels.prices.find({ materialId }).sort({ qty: 1 }).lean().exec();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.qty)).toEqual([2, 5]);
    expect(rows.map((r) => String(r.supplierId))).toEqual(suppliers.map(String));
    expect(rows.map((r) => String(r.invoiceId))).toEqual(invoices.map(String));
    expect(rows.map((r) => r.priceWithVat)).toEqual([60, 120]);
    expect(await firstModels.materials.countDocuments({})).toBe(2);
  });
});
