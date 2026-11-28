/* Скорость С6 (2026-10-22): на проде autoIndex выключен — индексы, описанные в схемах позже первой выкладки, не созданы
 * (incomes, photos, auditlogs — только _id). Скрипт только СОЗДАЁТ недостающие индексы своих коллекций; ничего не удаляет
 * (syncIndexes не используем: он удалил бы индексы CRM на общих коллекциях).
 *
 * Внутри контейнера backend:
 *   docker cp backend/scripts/ensure-indexes.js datacore-backend:/app/scripts/
 *   План:      docker exec datacore-backend node scripts/ensure-indexes.js
 *   Создать:   docker exec datacore-backend node scripts/ensure-indexes.js --apply
 */
const path = require('path');
const root = require('fs').existsSync(path.join(__dirname, '..', 'node_modules')) ? path.join(__dirname, '..') : process.cwd(); // через stdin (пульт, run-script.sh) __dirname = «.» — берём /app
/** Существующая область скрипта сохранена для старых моделей и общих коллекций. */
const PREVIOUS_MODELS = new Set(['CommercialOffer', 'Income', 'SalesOrder', 'Shipment', 'DesignTask', 'DesignOrder', 'DesignSticker', 'DesignNote', 'WorkTask', 'OrderLinePlan', 'ProductPassport', 'Photo', 'AuditLog', 'ClientError', 'SupplierItem', 'SupplyRequest', 'SupplyInvoice', 'SupplyInvoicePayment', 'SupplierContract', 'MaterialPrice', 'Notification', 'Message', 'ProductAlias', 'DevlogRelease', 'DevlogCommit', 'DevlogSession', 'DevlogItem', 'DevlogDoc', 'DevlogKit', 'Person', 'Zone', 'ZoneAssignment', 'Handoff', 'StockMovement', 'Reservation', 'StorageItem', 'Material', 'ProductRequest', 'ProductPhoto', 'QrCode', 'StockZone', 'ProductAttachment', 'Expense', 'FinancialArticle', 'PdmFile', 'PdmImport']);
const SHARED_CORE = new Set(['incomes', 'products', 'salesorders']);
const OWNED_KINDS = new Set(['app', 'core', 'link']);

function disableAutomaticSchemaWrites(schema) {
  schema.set('autoCreate', false);
  schema.set('autoIndex', false);
}

function schemaModels(models, collections) {
  return Object.entries(models).filter(([name, model]) => {
    const collection = model.collection.name;
    return PREVIOUS_MODELS.has(name)
      || (!SHARED_CORE.has(collection) && OWNED_KINDS.has(collections[collection]?.kind));
  });
}

async function missingSchemaIndexes(model) {
  try {
    const { toCreate } = await model.diffIndexes();
    return toCreate;
  } catch (error) {
    if (error.code !== 26) throw error;
    return model.schema.indexes().map(([keys]) => keys);
  }
}
/** Индексы без схемы (коллекции читаются напрямую): частые запросы. */
const RAW = [
  ['photos', { parentPhotoId: 1, variant: 1 }],
  ['payroll_timesheets', { personId: 1, month: 1 }, { unique: true }], // ФОТ: один табель на сотрудника и месяц
  ['payroll_payments', { month: 1, deletedAt: 1 }], // ФОТ: выплаты месяца
  ['payroll_payments', { date: 1 }], // ФОТ: выплаты периода
  ['finance_settings', { key: 1 }, { unique: true }], // Старт учёта
  ['dict_values', { dict: 1, deletedAt: 1 }],
  ['reservations', { salesOrderId: 1 }, { sparse: true }], // SK-6: брони заказа
  ['stockmovements', { salesOrderId: 1 }, { sparse: true }], // SK-5: выдано по заказу (lines-lookup)
  ['stockmovements', { salesOrderLineId: 1 }, { sparse: true }], // SK-7: состав изделия из выдач под позицию
  ['materials', { 'passportSpec.materialId': 1 }, { sparse: true }], // МЦ-2: позиции склада по материалу паспорта
  ['workhours', { stepId: 1, date: 1 }, { unique: true }], // C041 Э3: факт-часы шага по дням (одна запись на день)
  ['workhours', { personId: 1, date: 1 }], // C041 Э3: часы человека по дням (медианы, аналитика)
  ['workhours', { incomeId: 1 }], // C041 Э3: факт позиции заказа
  ['products', { deletedAt: 1, name: 1, _id: 1 }], // скорость 2026-11-01: витрина — список по названию без сортировки в памяти (общая с CRM, только индекс)
  ['products', { facetValueIds: 1 }, { sparse: true }], // C028: воронка паспорта — изделия по значениям признаков (multikey)
  ['productpassports', { productId: 1, deletedAt: 1 }], // скорость: витрина — число и обложки паспортов изделий страницы
];

async function main() {
  const { NestFactory } = require(require.resolve('@nestjs/core', { paths: [root] }));
  const { getConnectionToken } = require(require.resolve('@nestjs/mongoose', { paths: [root] }));
  const mongoose = require(require.resolve('mongoose', { paths: [root] }));
  mongoose.plugin(disableAutomaticSchemaWrites);
  const apply = process.argv.includes('--apply');
  const { AppModule } = require(path.join(root, 'dist/src/app.module'));
  const { COLLECTIONS } = require(path.join(root, 'dist/src/modules/admin/collections-admin.controller'));
  // DI привязывает модели, а init/listen запускали бы прикладные сиды и фоновые задачи.
  const app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
  try {
    const conn = app.get(getConnectionToken());
    console.log(apply ? 'СОЗДАНИЕ' : 'ПЛАН, ничего не меняется');
    for (const [, m] of schemaModels(conn.models, COLLECTIONS)) {
      const toCreate = await missingSchemaIndexes(m);
      console.log(`  ${m.collection.name}: недостаёт ${toCreate.length}${toCreate.length ? ' — ' + toCreate.map((x) => JSON.stringify(x)).join(', ') : ''}`);
      if (apply && toCreate.length) await m.createIndexes().catch((e) => console.log(`    ошибка: ${e.message}`));
    }
    for (const [coll, key, opts] of RAW) {
      const have = (await conn.collection(coll).indexes().catch(() => [])).some((i) => JSON.stringify(i.key) === JSON.stringify(key));
      console.log(`  ${coll} ${JSON.stringify(key)}: ${have ? 'есть' : 'недостаёт'}`);
      if (apply && !have) await conn.collection(coll).createIndex(key, opts || {}).catch((e) => console.log(`    ошибка: ${e.message}`));
    }
  } finally { await app.close(); }
}

module.exports = { disableAutomaticSchemaWrites, schemaModels, missingSchemaIndexes };

if (require.main === module || module.id === '[stdin]') {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
