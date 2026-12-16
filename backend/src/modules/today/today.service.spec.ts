import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { setRoleSections } from '../../common/app-sections';
import { setRoleStockScope } from '../../common/stock-scope';
import { TodayService } from './today.service';

/** Поддельная база: каждая коллекция отдаёт заданные строки, любой запрос — как есть. */
function fakeDb(data: Record<string, Array<Record<string, unknown>>>) {
  const coll = (name: string) => ({
    find: () => ({ toArray: async () => data[name] ?? [] }),
    aggregate: () => ({ toArray: async () => [] }),
    countDocuments: async () => 0,
  });
  return { db: { collection: coll } } as never;
}

const NOW = new Date('2026-10-28T06:00:00Z');
const data = {
  supplyrequests: [{ _id: 's1', num: 7, title: 'Болт', neededBy: new Date('2026-10-26T00:00:00Z') }],
  salesorders: [{ _id: 'o1', orderNo: '34', customer: 'ООО', shipDate: new Date('2026-10-29T00:00:00Z') }],
};

function make() {
  const forecast = jest.fn().mockResolvedValue({ days: [{ date: '2026-10-28', expense: 1000, income: 0, closing: -1000 }, { date: '2026-10-29', expense: 0, income: 0, closing: -1000 }] });
  const stock = { listItems: jest.fn().mockResolvedValue({ counts: { ok: 5, low: 2, none: 0 } }) };
  const svc = new TodayService(fakeDb(data), { forecast } as never, stock as never);
  return { svc, forecast, stock };
}

describe('TodayService', () => {
  it('без активного склада скрывает только его метрику и счётчик, прочие ошибки передаёт вызывающему', async () => {
    const { svc, stock } = make();
    const user = { role: 'admin' };
    const expected = new ConflictException({ code: 'STOCK_DEFAULT_REQUIRED' });
    stock.listItems.mockRejectedValue(expected);
    const today = await svc.get(user, {}, NOW);
    expect(today.metrics).toHaveProperty('orders');
    expect(today.metrics).not.toHaveProperty('stock');
    const counters = await svc.counters(user);
    expect(counters).toHaveProperty('salesorders');
    expect(counters).not.toHaveProperty('stockLow');
    const unexpected = new ConflictException({ code: 'UNEXPECTED' });
    stock.listItems.mockRejectedValue(unexpected);
    await expect(svc.counters(user)).rejects.toBe(unexpected);
  });

  it('счётчик меню, метрика и лента исключают только старую неприсвоенную очередь услуг', async () => {
    const ids = Array.from({ length: 14 }, () => new Types.ObjectId());
    const [hidden, assigned, catalogTask, standalone, physical, line, product, orderId, oldOrder, historical, deadTask, deadLine, legacyWork, archived] = ids;
    const catalogLine = new Types.ObjectId(), productLine = new Types.ObjectId();
    const source = [
      { _id: hidden, incomeId: line, orderId }, { _id: assigned, incomeId: line, orderId, assigneeId: new Types.ObjectId() },
      { _id: catalogTask, incomeId: catalogLine, orderId }, { _id: standalone }, { _id: physical, incomeId: productLine, orderId },
      { _id: historical, incomeId: line, orderId: oldOrder }, { _id: deadTask, incomeId: deadLine, orderId },
      { _id: legacyWork, incomeId: archived, orderId },
    ].map((task) => ({ ...task, status: 'queue', manual: { deadline: new Date('2026-10-28T00:00:00Z') } }));
    type Filter = { assigneeId?: null; incomeId?: { $ne?: null; $in?: Types.ObjectId[] }; _id?: { $in: Types.ObjectId[] }; $and?: Filter[]; $nor?: Filter[] };
    const cursor = (rows: object[]) => ({ toArray: async () => rows });
    const match = (task: typeof source[number], filter: Filter): boolean =>
      (filter.assigneeId !== null || task.assigneeId == null)
      && (filter.incomeId?.$ne !== null || task.incomeId != null)
      && (filter.incomeId?.$in?.some((id) => String(id) === String(task.incomeId)) ?? true)
      && (filter._id?.$in.some((id) => String(id) === String(task._id)) ?? true)
      && (filter.$and?.every((clause) => match(task, clause)) ?? true)
      && !filter.$nor?.some((clause) => match(task, clause));
    const selected = (filter: Filter) => source.filter((task) => match(task, filter));
    const tasks = {
      find: jest.fn((filter: Filter) => cursor(selected(filter))),
      aggregate: ([{ $match }]: Array<{ $match: Filter }>) => cursor([{ _id: 'queue', n: selected($match).length }]),
      countDocuments: async (filter: Filter & { status: unknown }) => filter.status === 'done' ? 0 : selected(filter).length,
    };
    const empty = { find: () => cursor([]), aggregate: () => cursor([]), countDocuments: async () => 0 };
    const collections: Record<string, unknown> = {
      designtasks: tasks,
      incomes: { ...empty, find: (filter: { deletedAt?: null }) => cursor([
        { _id: line, orderId, lineType: 'service' }, { _id: catalogLine, orderId, productId: product }, { _id: productLine, orderId, lineType: 'product' },
        { _id: deadLine, orderId, lineType: 'service', deletedAt: new Date() }, { _id: archived, orderId, productId: archived },
      ].filter((row) => filter.deletedAt !== null || row.deletedAt == null)) },
      products: { ...empty, find: (filter: { deletedAt?: null }) => cursor([
        { _id: product, kind: 'work' }, { _id: archived, kind: 'work', deletedAt: new Date() },
      ].filter((row) => filter.deletedAt !== null || row.deletedAt == null)) },
    };
    const forecast = { forecast: async () => ({ days: [] }) };
    const stock = { listItems: async () => ({ counts: { ok: 0, low: 0, none: 0 } }) };
    const svc = new TodayService({ db: { collection: (name: string) => collections[name] ?? empty } } as never, forecast as never, stock as never);
    const role = { role: 'admin' };
    expect((await svc.counters(role)).design).toBe(6);
    const today = await svc.get(role, { scope: 'all' }, NOW);
    expect(today.metrics.design).toMatchObject({ counts: { queue: 6, work: 0 } });
    expect(today.feed.filter((item) => item.kind === 'design').map((item) => item.id).sort()).toEqual([assigned, standalone, physical, historical, deadTask, legacyWork].map(String).sort());
    expect(tasks.find).toHaveBeenCalledWith(expect.objectContaining({ $nor: expect.any(Array) }), expect.objectContaining({ limit: 300 }));
  });

  it('вопросы без живой родительской задачи не занимают первые 50 строк ленты', async () => {
    const liveId = new Types.ObjectId(), deletedId = new Types.ObjectId();
    const createdAt = new Date('2026-10-26T00:00:00Z');
    const live = { _id: new Types.ObjectId(), taskId: liveId, text: 'Действующий вопрос', createdAt };
    const rows = Array.from({ length: 50 }, (_, i) => ({ _id: new Types.ObjectId(), taskId: i % 2 ? deletedId : new Types.ObjectId(), text: 'Старый вопрос', createdAt }));
    const aggregate = jest.fn((pipeline: Array<Record<string, unknown>>) => {
      const liveFilter = pipeline.findIndex((stage) => (stage.$match as Record<string, unknown> | undefined)?.['task.deletedAt'] === null);
      expect(liveFilter).toBeGreaterThan(pipeline.findIndex((stage) => stage.$unwind === '$task'));
      expect(liveFilter).toBeLessThan(pipeline.findIndex((stage) => stage.$sort));
      expect(liveFilter).toBeLessThan(pipeline.findIndex((stage) => stage.$limit === 50));
      return { toArray: async () => [{ ...live, task: { seq: 14, title: 'Чертёж' } }] };
    });
    const empty = { find: () => ({ toArray: async () => [] }), aggregate: () => ({ toArray: async () => [] }), countDocuments: async () => 0 };
    const db = { collection: (name: string) => name === 'designnotes' ? { ...empty, aggregate, find: () => ({ toArray: async () => rows }) } : empty };
    const forecasts = { forecast: async () => ({ days: [] }) };
    const stock = { listItems: async () => ({ counts: { ok: 0, low: 0, none: 0 } }) };
    const svc = new TodayService({ db } as never, forecasts as never, stock as never);
    const result = await svc.get({ role: 'admin' }, {}, NOW);
    expect(result.feed.filter((item) => item.kind === 'question')).toMatchObject([{ id: String(live._id), taskId: String(liveId), sub: 'Чертёж' }]);
    expect(aggregate).toHaveBeenCalledTimes(1);
  });

  it('денежная роль: лента с просрочкой, платежом и деньги в метриках', async () => {
    const { svc, forecast } = make();
    const r = await svc.get({ role: 'admin' }, {}, NOW);
    expect(forecast).toHaveBeenCalledWith({ days: 14, today: '2026-10-28' });
    expect(r.feed[0]).toMatchObject({ kind: 'delivery', tone: 'danger', overdueDays: 2 });
    expect(r.feed.map((f) => f.kind)).toEqual(expect.arrayContaining(['delivery', 'payment', 'shipment']));
    expect(r.metrics.money).toEqual({ days: [{ date: '2026-10-28', balance: -1000 }, { date: '2026-10-29', balance: -1000 }] });
    expect(r.metrics.stock).toEqual({ ok: 5, low: 2, none: 0 });
    expect(r.week).toHaveLength(7);
  });

  it('не денежная роль: денег нет ни в ленте, ни в метриках, прогноз не считается', async () => {
    const { svc, forecast } = make();
    const r = await svc.get({ role: 'user' }, {}, NOW);
    expect(forecast).not.toHaveBeenCalled();
    expect(r.metrics.money).toBeUndefined();
    expect(r.feed.some((f) => f.kind === 'payment')).toBe(false);
    expect(r.week.some((d) => d.events.some((e) => e.kind === 'payment'))).toBe(false);
  });

  it('счётчики меню: все разделы админу; без денег — нет «ждём оплату»', async () => {
    const { svc, stock } = make();
    // в make() один salesorder без stage → «new» → 1 активный заказ производства
    expect(await svc.counters({ role: 'admin' })).toEqual({ requests: 0, stockLow: 2, awaiting: 0, salesorders: 1, design: 0, work: 0 });
    expect(stock.listItems).toHaveBeenCalledWith({ limit: 1, held: '1' }, null);
    expect(await svc.counters({ role: 'user' })).not.toHaveProperty('awaiting');
  });

  it('одна складская область применяется к поставкам, группировке статусов и счётчику заявок', async () => {
    const role = 'r-today-stock';
    const categoryId = new Types.ObjectId();
    const materialId = new Types.ObjectId();
    const asCursor = (rows: object[]) => ({ toArray: async () => rows });
    const materials = { find: jest.fn(() => asCursor([{ _id: materialId }])) };
    const supplyrequests = {
      aggregate: jest.fn(() => asCursor([{ _id: 'ordered', n: 1 }])),
      find: jest.fn(() => asCursor(data.supplyrequests)),
      countDocuments: jest.fn().mockResolvedValue(1),
    };
    const collection = jest.fn((name: string) => ({ materials, supplyrequests })[name as 'materials' | 'supplyrequests']);
    const service = new TodayService({ db: { collection } } as never, {} as never, {} as never);
    setRoleStockScope(role, { stockCategoryIds: [String(categoryId)] });
    setRoleSections(role, ['requests']);
    try {
      const filter = { deletedAt: null, maxHistory: { $ne: true }, $and: [{ $or: [
        { materialId: { $in: [materialId] } },
        { materialId: null, categoryId: { $in: [categoryId, String(categoryId)] } },
      ] }] };
      const today = await service.get({ role }, { scope: 'all' }, NOW);
      expect(today.feed).toHaveLength(1);
      expect(today.metrics.supply).toEqual({ counts: { requested: 0, in_progress: 0, ordered: 1, received: 0 } });
      expect(supplyrequests.aggregate).toHaveBeenCalledWith([
        { $match: filter }, { $group: { _id: '$status', n: { $sum: 1 } } },
      ]);
      expect(supplyrequests.find).toHaveBeenCalledWith({ ...filter, status: 'ordered', neededBy: { $lte: expect.any(Date) } }, expect.objectContaining({
        sort: { neededBy: 1 }, limit: 300,
      }));
      expect(await service.counters({ role })).toEqual({ requests: 1 });
      expect(supplyrequests.countDocuments).toHaveBeenCalledWith({ ...filter, status: { $in: ['requested', 'in_progress', 'ordered', null] } }, undefined);

      collection.mockClear();
      setRoleSections(role, ['home']);
      expect((await service.get({ role }, {}, NOW)).metrics).not.toHaveProperty('supply');
      expect(await service.counters({ role })).not.toHaveProperty('requests');
      expect(collection).not.toHaveBeenCalled();
    } finally {
      setRoleSections(role, null);
      setRoleStockScope(role, null);
    }
  });

  it('счётчик Заказов — группы производства в active, не число договоров', async () => {
    const oid = () => new Types.ObjectId();
    const a = oid(), b = oid(), c = oid();
    const svc = new TodayService(fakeDb({
      salesorders: [
        { _id: a, productionNo: '21-26', stage: 'production' },
        { _id: b, productionNo: '21-26', stage: 'new' }, // один заказ, два договора
        { _id: c, productionNo: '22-26', stage: 'shipped' }, // не active
      ],
    }), { forecast: jest.fn() } as never, { listItems: jest.fn().mockResolvedValue({ counts: { ok: 0, low: 0, none: 0 } }) } as never);
    expect((await svc.counters({ role: 'admin' })).salesorders).toBe(1);
  });

  it('неверный горизонт — 400', async () => {
    await expect(make().svc.get({ role: 'admin' }, { days: '99' }, NOW)).rejects.toThrow('Горизонт');
  });
  describe('«В работе»', () => {
    const oid = () => new Types.ObjectId();
    const ord = oid(), noDl = oid();
    const mk = (extra: Record<string, unknown>) => ({ _id: oid(), seq: 1, status: 'work', route: [{ name: 'Сварка' }, { name: 'Покраска' }], stepIndex: 0, incomeId: oid(), ...extra });
    const wdata = {
      salesorders: [
        { _id: ord, orderNo: '34', productionNo: '77', customer: 'ООО Ромашка', shipDate: new Date('2026-10-29T00:00:00Z') },
        { _id: noDl, orderNo: '35', customer: 'ООО' },
      ],
      worktasks: [mk({ orderId: ord, assigneeId: 'p1' }), mk({ orderId: ord, assigneeId: 'p2' }), mk({ orderId: noDl, assigneeId: 'p1' })],
    };
    const build = () => {
      const zones = { scopeOf: jest.fn().mockResolvedValue({ personId: 'p1', zoneCodes: [], management: false }) };
      const svc = new TodayService(fakeDb(wdata), { forecast: jest.fn() } as never, { listItems: jest.fn().mockResolvedValue({ counts: { ok: 0, low: 0, none: 0 } }) } as never, zones as never);
      return svc;
    };

    it('задание со сроком заказа — дело work с исполнителем; без срока — нет', async () => {
      const r = await build().get({ role: 'admin' }, { scope: 'all' }, NOW);
      const w = r.feed.filter((f) => f.kind === 'work');
      expect(w).toHaveLength(2);
      expect(w[0]).toMatchObject({ kind: 'work', personId: 'p1', due: '2026-10-29', actions: [], sub: 'ООО Ромашка · заказ № 77' });
      expect(w[0].title).toContain('· Сварка');
      expect(r.metrics.work).toBe(0);
    });

    it('«Моё» оставляет только свои задания', async () => {
      const r = await build().get({ role: 'user' }, { scope: 'mine' }, NOW);
      expect(r.feed.filter((f) => f.kind === 'work').map((f) => f.personId)).toEqual(['p1']);
    });
  });
});
