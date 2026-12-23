import { Types } from 'mongoose';
import { IncomesService } from '../incomes';
import { ProductionOrdersService, SalesOrdersService } from '../salesorders';
import { OffersService } from './offers.service';

type Row = Record<string, unknown>;
const id = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));
const url = '/uploads/c366-line.jpg', thumb = '/uploads/c366-line-thumb.jpg';
const companyId = id(1), otherCompanyId = id(2);
const actor = { id: String(id(3)), username: 'test', role: 'manager', organizationId: String(companyId) };

function matches(row: Row, filter: Row) {
  return Object.entries(filter).every(([key, value]) => {
    const actual = row[key];
    if (value == null) return actual == null;
    if (typeof value === 'object' && '$in' in value) return (value.$in as unknown[]).map(String).includes(String(actual));
    return String(actual) === String(value);
  });
}

// В памяти только хранение. Отбор строк, конверсия, создание договора и позиции, чтение заказа — настоящие сервисы.
function fixture() {
  const item = { productName: 'Качели', quantity: 2, unit: 'шт', unitPrice: 100 };
  const offer = (n: number, company: Types.ObjectId, photoUrl?: string): Row => ({
    _id: id(n), number: 'КП-' + n, customer: 'Север', companyId: company, status: 'accepted', items: [{ ...item, photoUrl }],
  });
  const data: Record<string, Row[]> = {
    salesorders: [], incomes: [],
    organizations: [{ _id: companyId, name: 'Фирма А', isOurCompany: true }, { _id: otherCompanyId, name: 'Фирма Б', isOurCompany: true }],
    commercialoffers: [offer(101, companyId), offer(102, companyId, url), offer(103, otherCompanyId)],
    photos: [
      { _id: id(10), storageUrl: url, variant: 'original', mimeType: 'image/jpeg' },
      { _id: id(11), parentPhotoId: id(10), storageUrl: thumb, variant: 'thumb', mimeType: 'image/jpeg' },
    ],
  };
  const photoReads: Row[] = [];
  const collection = (name: string) => {
    const find = (filter: Row) => (data[name] || []).filter(r => matches(r, filter)).map(r => ({ ...r }));
    return {
      find: (filter: Row) => {
        if (name === 'photos') photoReads.push(filter);
        const cursor = { sort: () => cursor, toArray: async () => find(filter) };
        return cursor;
      },
      findOne: async (filter: Row) => find(filter)[0] || null,
      updateOne: async (filter: Row) => ({ matchedCount: find(filter).length }),
      aggregate: () => ({ toArray: async () => data.incomes.map(l => ({ _id: l.orderId, lines: 1, amount: l.amount })) }),
    };
  };
  const query = (value: unknown) => {
    const q = { lean: () => q, setOptions: () => q, session: () => q, exec: async () => value };
    return q;
  };
  const model = (name: string, start: number) => ({
    findOne: (filter: Row) => query(data[name].find(r => matches(r, filter))),
    find: (filter: Row) => query(data[name].filter(r => matches(r, filter))),
    exists: async (filter: Row) => data[name].some(r => matches(r, filter)),
    create: async (input: Row | Row[]) => {
      const row = { ...(Array.isArray(input) ? input[0] : input), _id: id(start + data[name].length) };
      data[name].push(row);
      return Array.isArray(input) ? [row] : { ...row, toObject: () => row };
    },
    updateOne: (filter: Row, update: { $set: Row }) => {
      const row = data[name].find(r => matches(r, filter));
      if (row) Object.assign(row, update.$set);
      return query({ matchedCount: row ? 1 : 0 });
    },
  });
  const connection = { db: { collection }, startSession: async () => ({
    withTransaction: async (fn: () => Promise<void>) => fn(), endSession: async () => undefined,
  }) } as never;
  const orderModel = model('salesorders', 201) as never;
  const orders = new SalesOrdersService(connection, orderModel);
  const production = new ProductionOrdersService(connection, orderModel, orders, null as never, null as never);
  const incomes = new IncomesService(connection, model('incomes', 301) as never,
    { get: () => ({ autoFromOrderIfReady: async () => undefined }) } as never);
  const lineReads = jest.spyOn(incomes, 'get');
  const offers = new OffersService(connection, model('commercialoffers', 101) as never, null as never, null as never, orders, incomes);
  const convert = async () => {
    await offers.createOrder(String(id(101)), { productionNo: '201-26' }, actor);
    await offers.createOrder(String(id(102)), { productionNo: '201-26' }, actor);
    await offers.createOrder(String(id(103)), { productionNo: '202-26' }, { ...actor, organizationId: String(otherCompanyId) });
  };
  const read = async () => ({
    withPhoto: await production.get('201-26', { requests: false, stock: false }),
    withoutPhoto: await production.get('202-26', { requests: false, stock: false }),
  });
  return { data, offers, incomes, convert, read, photoReads, lineReads };
}

describe('C366 · Фото одноимённых позиций из разных КП без изделия', () => {
  it('сохраняет собственный снимок только у строки второго договора, не переносит его в другую фирму', async () => {
    const f = fixture();
    await f.convert();
    const result = await f.read();
    const lines = result.withPhoto.orders.map(o => o.lines[0]);
    expect(lines.map(l => l.title)).toEqual(['Качели', 'Качели']);
    expect(lines.every(l => !l.productId)).toBe(true);
    expect(result.withoutPhoto.orders[0].lines[0].photo).toBeNull();
    expect(lines.map(l => l.photo)).toEqual([null, { url, thumb }]);
    expect(f.data.incomes[1].photoIds).toEqual([id(10)]);
  });

  it('актуальное фото позиции важнее исходного КП, даже если изменилось название', async () => {
    const f = fixture();
    await f.convert();
    const updated = '/uploads/new-line.jpg';
    f.data.photos.push({ _id: id(12), storageUrl: updated, variant: 'original' });
    Object.assign(f.data.incomes[1], { title: 'Новое название', photoIds: [id(12)] });
    const result = await f.read();
    expect(result.withPhoto.orders.map(o => o.lines[0].photo)).toEqual([null, { url: updated, thumb: updated }]);
    expect(result.withoutPhoto.orders[0].lines[0].photo).toBeNull();
  });

  it('после возобновления конверсии в договоре другой фирмы собственное фото КП не появляется', async () => {
    const f = fixture();
    f.data.salesorders.push({ _id: id(280), offerId: id(102), companyId: otherCompanyId,
      clientUid: 'offer-order-' + id(102), productionNo: '201-26', stage: 'new' });
    await f.offers.createOrder(String(id(102)), { productionNo: '201-26' }, actor);
    expect(f.data.incomes).toHaveLength(1);
    expect(f.data.incomes[0].companyId).toEqual(otherCompanyId);
    expect(f.data.incomes[0].photoIds).toBeUndefined();
    expect(f.photoReads).toHaveLength(0);
  });

  it('повтор после обрыва связи не возвращает снятое фото. Обычная выдача дохода остаётся полной', async () => {
    const f = fixture();
    const create = () => f.offers.createOrder(String(id(102)), { productionNo: '201-26' }, actor);
    await create();
    const line = f.data.incomes[0];
    line.photoIds = [];
    // Договор и позиция уже записаны, отметка на КП ещё не сохранена.
    delete f.data.commercialoffers[1].orderId;
    await create();
    expect(f.data.incomes).toHaveLength(1);
    expect(line.photoIds).toEqual([]);
    expect(f.lineReads).not.toHaveBeenCalled();
    const card = await f.incomes.create({ title: 'Качели', clientUid: String(line.clientUid) }, actor.id, actor);
    expect(card).toMatchObject({ id: String(line._id), photos: [] });
  });

  it('одноимённые строки одного КП не обмениваются фото, загрузка пакетная', async () => {
    const f = fixture();
    const [item] = f.data.commercialoffers[1].items as Row[];
    f.data.commercialoffers[1].items = [item, { ...item, scopeState: 'excluded' },
      { ...item, photoUrl: undefined }, { ...item }];
    await f.offers.createOrder(String(id(102)), { productionNo: '201-26' }, actor);
    expect(f.data.incomes.map(l => l.photoIds)).toEqual([[id(10)], undefined, [id(10)]]);
    expect(f.photoReads).toHaveLength(1);
    expect(f.lineReads).not.toHaveBeenCalled();
  });
});
