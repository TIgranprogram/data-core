import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function session() {
  const S = { customer: '', partyId: '', last: null, prices: new Map(), lines: [] };
  const input = new EventTarget();
  let select, search, pick, tick, next;
  const pending = [];
  const ctx = vm.createContext({
    setTimeout: fn => { tick = fn; return 1; }, clearTimeout: () => { tick = undefined; },
    attachCombo: (_, opts) => { select = opts.onPick; },
    textInput: () => ({ input }), hint: () => ({}), section: x => x,
    button: x => { if (x.label === 'Дальше — изделия') next = x.onClick; return x; },
    stack: () => ({ replaceChildren() {} }), partyOptions: () => [],
    loadOfferParties: async () => ({}),
    fetchLastOffer: data => new Promise(resolve => pending.push({ data, resolve })),
    searchBox: opts => { search = opts.onSearch; return { input: { value: 'Мост' }, clear() {} }; },
    api: async () => ({ items: [{ id: 'one', name: 'Мост', price: 250 }] }),
    row: opts => { if (opts.onClick) pick = opts.onClick; return opts; },
    qtyInput: () => ({}), iconButton: () => ({}), money: String,
  });
  for (const file of ['customer-step.js', 'items-step.js', 'api.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      .replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '');
    vm.runInContext(source, ctx);
  }
  ctx.customerStep(S, { onDone() {},onPrices:()=>items.refreshPrices() });
  const items=ctx.itemsStep(S, { onChange() {}, onDone() {} });
  return {
    S, pending, select: label => select({ label }),
    type(value) { input.value = value; input.dispatchEvent(new Event('input')); },
    run: () => tick(), next,
    async body() { await search('Мост'); pick(); return ctx.packBody(S, [{ id: 'firm', pct: 0 }]); },
  };
}

const old = { number: 'A', objectName: 'Объект А', productionDays: 12, prices: [{ productId: 'one', unitPrice: 100 }] };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('КП нового заказчика не наследует условия и цены предыдущего до ответа для нового', async () => {
  const f = session();
  f.select('А'); f.pending[0].resolve(old); await flush();
  assert.equal(f.S.prices.get('one'), 100);
  f.select('Б'); f.next();
  const body = await f.body();
  assert.deepEqual([body.customer, body.objectName, body.productionDays, body.items[0].unitPrice], ['Б', undefined, undefined, 250]);
});

test('Запоздалый ответ при наборе другого заказчика не возвращает старые цены', async () => {
  const f = session();
  f.select('А'); f.type('Б'); f.pending[0].resolve(old); await flush();
  assert.equal(f.S.last, null);
  assert.equal(f.S.prices.size, 0);
  const loaded = f.run();
  f.pending.at(-1).resolve({ ...old, number: 'Б', prices: [{ productId: 'one', unitPrice: 180 }] });
  await loaded;
  assert.equal((await f.body()).items[0].unitPrice, 180);
});

test('Переход без смены клиента сохраняет условия и индивидуальную цену', async () => {
  const f = session();
  f.select('А'); f.pending[0].resolve(old); await flush();
  f.next();
  const body = await f.body();
  assert.deepEqual([body.customer, body.objectName, body.productionDays, body.items[0].unitPrice], ['А', 'Объект А', 12, 100]);
});

test('Смена заказчика после добавления товара не переносит его индивидуальную цену', async () => {
  const f = session();
  f.select('А'); f.pending[0].resolve(old); await flush(); f.next();
  assert.equal((await f.body()).items[0].unitPrice,100);
  f.select('Б'); f.pending.at(-1).resolve(null); await flush(); f.next();
  assert.equal(f.S.last,null);
  assert.equal(f.S.lines.length,1); assert.equal(f.S.lines[0]?.price,250);
});

test('Действующая цена Б применяется к ранее добавленному товару, ручная цена и количество остаются', async () => {
  const f=session(); f.select('А'); f.pending[0].resolve(old); await flush(); f.next(); await f.body();
  f.S.lines[0].qty=4;
  f.S.lines.push({id:'two',name:'Крепёж',qty:3,price:155,manualPrice:true,askPrice:true});
  f.select('Б'); f.pending.at(-1).resolve({ prices:[{productId:'one',unitPrice:180},{productId:'two',unitPrice:300}] }); await flush();
  assert.equal(f.S.lines[0].price,180); assert.equal(f.S.lines[0].qty,4); assert.equal(f.S.lines[1].price,155);
});
