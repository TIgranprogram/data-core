import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMax, registerMax, resolveMaxParties } from './max-registration.mjs';

const buyer = { inn: '7707083893', name: 'Фирма' };
const seller = { inn: '7702070139', name: 'ООО «Детали»' };
const bill = { seller, buyer };
const ours = { ...buyer, id: 'a'.repeat(24), isOurCompany: true };
const vendor = { ...seller, id: 'b'.repeat(24), type: ['supplier'], name: 'ООО "Детали"' };
const source = { source: 'MAX_WEB', companyId: ours.id, sha256: 'c'.repeat(64), sourceId: 'd'.repeat(64) };

function mock(create, ...items) {
  const orgs = [ours, ...items];
  const writes = [];
  return {
    writes,
    async get(path, query) {
      assert.equal(path, '/organizations');
      const items = orgs.filter(v => v.inn === query.search);
      return { items, total: items.length };
    },
    async post(path, body) {
      assert.equal(path, '/supply/imports/register');
      writes.push(body);
      return create(orgs, body);
    },
  };
}

test('MAX · новый ИНН и повтор после потери ответа используют одну карточку и тот же источник', async () => {
  const api = mock((orgs, body) => {
    if (!body.supplierId) { orgs.push(vendor); throw Error('timeout'); }
    return { id: vendor.id, repeated: true };
  });
  await assert.rejects(registerMax(api, source, bill), /timeout/);
  const parties = await resolveMaxParties(api, bill);
  assert.equal(parties.supplierId, vendor.id);
  assert.deepEqual(await registerMax(api, { ...source, supplierId: vendor.id }, bill), parties);
  assert.equal(api.writes.length, 2);
  assert.deepEqual(api.writes[0], { ...source, supplierName: seller.name, supplierInn: seller.inn });
  assert.deepEqual(api.writes[1], { ...api.writes[0], supplierId: vendor.id });
});

test('MAX · сомнения, неверная фирма, подменённый ID или конфликт справочника до записи', async () => {
  for (const [s, b, items] of [
    [source, { ...bill, doubts: ['ИНН'] }, []],
    [{ ...source, companyId: vendor.id }, bill, []],
    [{ ...source, supplierId: ours.id }, bill, [vendor]],
    [source, bill, [vendor, vendor]], [source, bill, [{ ...vendor, isOurCompany: true }]],
    [source, bill, [{ ...vendor, isActive: false }]], [source, bill, [{ ...vendor, name: 'Другой' }]],
  ]) {
    const api = mock(null, ...items);
    await assert.rejects(registerMax(api, s, b));
    assert.deepEqual(api.writes, []);
  }
});

test('MAX · одно имя при разных ИНН, потеря видимости и сверка после регистрации', async () => {
  const api = mock(orgs => { orgs.push(vendor); return { id: ours.id }; }, { ...vendor, id: ours.id, inn: '123' });
  assert.equal((await registerMax(api, source, bill)).supplierId, vendor.id);
  for (const receipt of [{ id: ours.id, supplierPending: true }, { id: ours.id }, {}]) {
    const pending = mock(() => receipt);
    await assert.rejects(registerMax(pending, source, bill), /supplier-review|supplier-recheck/);
    assert.equal(pending.writes.length, 1);
  }
});

test('MAX · один повтор только для временной ошибки чтения', async () => {
  for (const code of [401, 403, 409, 429, 502, 503, 504]) {
    let count = 0;
    await assert.rejects(readMax(async () => { count++; throw Error('http-' + code); }, async () => {}));
    assert.equal(count, code >= 502 ? 2 : 1);
  }
  let n = 0;
  assert.equal(await readMax(async () => { if (!n++) throw Error('fetch', { cause: { code: 'ECONNRESET' } }); return 42; }, async () => {}), 42);
});
