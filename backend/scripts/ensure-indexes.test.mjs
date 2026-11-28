import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import indexPlan from './ensure-indexes.js';

const model = name => ({ collection: { name } });

test('план отключает автоматическое создание коллекций и индексов в реальной модели Mongoose', () => {
  const registry = new mongoose.Mongoose();
  registry.plugin(indexPlan.disableAutomaticSchemaWrites);
  const schema = new registry.Schema({ name: { type: String, unique: true } }, { autoCreate: true, autoIndex: true });
  const Registered = registry.model('IndexesFixture', schema);
  assert.equal(Registered.schema.options.autoCreate, false);
  assert.equal(Registered.schema.options.autoIndex, false);
  assert.deepEqual(Registered.schema.indexes().map(([keys]) => keys), [{ name: 1 }]);
});

test('новые модели добавляются только для известных собственных коллекций', () => {
  const models = {
    NewApp: model('owned'), NewInternal: model('known-core'),
    NewCrm: model('old_crm'), NewShared: model('old_shared'), NewProduct: model('products'),
    Unclassified: model('unclassified'), SupplyRequest: model('supplyrequests'),
  };
  const collections = {
    owned: { kind: 'app' }, 'known-core': { kind: 'core' },
    old_crm: { kind: 'crm' }, old_shared: { kind: 'shared' },
    products: { kind: 'core' }, supplyrequests: { kind: 'shared' },
  };
  assert.deepEqual(indexPlan.schemaModels(models, collections).map(([name]) => name), ['NewApp', 'NewInternal', 'SupplyRequest']);
});

test('план отсутствующей коллекции использует схему, остальные ошибки видны', async () => {
  const keys = { name: 1 };
  const missing = Object.assign(new Error('namespace missing'), { code: 26 });
  const denied = Object.assign(new Error('forbidden'), { code: 13 });
  assert.deepEqual(await indexPlan.missingSchemaIndexes({ diffIndexes: async () => ({ toCreate: [keys] }) }), [keys]);
  assert.deepEqual(await indexPlan.missingSchemaIndexes({
    diffIndexes: async () => { throw missing; }, schema: { indexes: () => [[keys, { unique: true }]] },
  }), [keys]);
  await assert.rejects(indexPlan.missingSchemaIndexes({ diffIndexes: async () => { throw denied; } }), denied);
});
