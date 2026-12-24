import { Types } from 'mongoose';
import { StockMovementsService } from './stock-movements.service';

const a = String(new Types.ObjectId()), b = String(new Types.ObjectId()), c = String(new Types.ObjectId());
const actor = String(new Types.ObjectId());
const clientUid = 'receipt-c366-89';
const line = (materialId: string, qty: number) => ({ materialId, qty });
const first = line(a, 2), second = line(b, 5);
type Line = ReturnType<typeof line>;

// В гонке первый поиск ничего не находит. Когда захвачен склад, пакет конкурента уже виден.
function setup(saved: Line[], options: { race?: boolean; owner?: string; duplicate?: boolean; reserved?: boolean } = {}) {
  const batchId = new Types.ObjectId();
  const rows = saved.map(({ materialId, qty }, i) => ({
    type: 'in', batchId, materialId: new Types.ObjectId(materialId), qty, delta: qty,
    createdBy: options.owner ? new Types.ObjectId(options.owner) : undefined,
    clientUid: i === 0 ? clientUid : undefined,
  }));
  const session = { withTransaction: (run: () => Promise<void>) => run(), endSession: jest.fn() };
  const connection = { db: {}, startSession: async () => session };
  let committed = !options.race;
  const query = (value: unknown) => ({
    session(actual: unknown) {
      if (options.race && committed) expect(actual).toBe(session);
      return this;
    },
    limit() { return this; }, lean() { return this; }, exec: async () => value,
  });
  const core = {
    defaultWarehouse: async () => ({ _id: new Types.ObjectId() }),
    lockWarehouse: jest.fn(async () => { committed = true; }),
    loadStorage: jest.fn(async () => { throw new Error('Неожиданный доступ к остатку при повторе'); }),
  };
  const movements = {
    findOne: (filter: { clientUid: string }) => query(committed && filter.clientUid === clientUid ? rows[0] : null),
    find: (filter: { batchId?: unknown; clientUid?: string }) => {
      if (filter.batchId) return query(rows.filter(r => String(r.batchId) === String(filter.batchId)));
      if (!committed || filter.clientUid !== clientUid) return query([]);
      return query(options.duplicate ? [rows[0], { ...rows[0], batchId: new Types.ObjectId() }] : [rows[0]]);
    },
    distinct: () => query(rows.map(r => r.materialId)),
    create: jest.fn(),
  };
  const materials = {
    find: (filter: { _id: { $in: Types.ObjectId[] } }) => query(filter._id.$in.map(_id => ({ _id, name: 'Позиция' }))),
  };
  const search = { listItems: async () => ({ items: saved }) };
  const reservations = { findOne: () => query(options.reserved ? { clientUid } : null) };
  const service = new StockMovementsService(connection as never, movements as never, reservations as never,
    materials as never, core as never, search as never, {} as never, { isEnabled: async () => true } as never);
  const receive = (lines: Line[], extra: { isReturn?: boolean; salesOrderLineId?: string; issuedTo?: string; documentRef?: string } = {}, userId?: string) =>
    service.batch({ type: 'in', clientUid, lines, ...extra }, userId);
  const batchAs = (userId: string | undefined, ...lines: Line[]) => receive(lines, {}, userId);
  const batch = (...lines: Line[]) => batchAs(undefined, ...lines);
  const unchanged = () => {
    expect(core.loadStorage).not.toHaveBeenCalled();
    expect(movements.create).not.toHaveBeenCalled();
    if (options.race) expect(core.lockWarehouse).toHaveBeenCalledWith(session);
  };
  return { batch, batchAs, rows, receive, unchanged, result: { batchId: String(batchId), type: 'in', items: saved } };
}

describe('C366 · 89 · повтор пакетного прихода без HTTP-кеша', () => {
  it('возвращает исходный пакет при точном повторе', async () => {
    const { batch, unchanged, result } = setup([first]);
    await expect(batch(first)).resolves.toMatchObject(result);
    unchanged();
  });

  it('обычный приход не сохраняет получателя и при повторе тоже его игнорирует', async () => {
    const { receive, unchanged, result } = setup([first]);
    await expect(receive([first], { issuedTo: 'Цех' })).resolves.toMatchObject(result);
    unchanged();
  });

  it.each([
    ['количество', line(a, 3)], ['материал', line(c, 2)],
  ] as const)('возвращает 409, если изменено поле «%s»', async (_, changed) => {
    const { batch, unchanged } = setup([first]);
    await expect(batch(changed)).rejects.toMatchObject({ status: 409 });
    unchanged();
  });

  it('сверяет весь пакет после объединения строк, в том числе строку без собственного ключа', async () => {
    const { batch, unchanged, result } = setup([first, second]);
    await expect(batch(line(b, 2), first, line(b, 3))).resolves.toMatchObject(result);
    for (const lines of [[first], [first, line(b, 4)], [first, line(c, 5)], [first, second, line(c, 1)]]) {
      await expect(batch(...lines)).rejects.toMatchObject({ status: 409 });
    }
    unchanged();
  });

  it('отказывает другому автору и не приписывает старую запись без автора', async () => {
    const own = setup([first], { owner: actor });
    await expect(own.batchAs(actor, first)).resolves.toMatchObject(own.result);
    await expect(own.batchAs(c, first)).rejects.toMatchObject({ status: 409 });
    await expect(own.batch(first)).rejects.toMatchObject({ status: 409 });
    own.unchanged();
    const old = setup([first]);
    await expect(old.batchAs(actor, first)).rejects.toMatchObject({ status: 409 });
    old.unchanged();
  });

  it.each([{ duplicate: true }, { reserved: true }])('отклоняет неоднозначный ключ %j', async options => {
    const { batch, unchanged } = setup([first], options);
    await expect(batch(first)).rejects.toMatchObject({ status: 409 });
    unchanged();
  });

  it.each(['cancelledAt', 'deletedAt'])('не подтверждает пакет, если вторая строка помечена %s', async field => {
    const { rows, batch, unchanged } = setup([first, second]);
    Object.assign(rows[1], { [field]: new Date() });
    await expect(batch(first, second)).rejects.toMatchObject({ status: 409 });
    unchanged();
  });

  it('отказывает, если у прежней строки отсутствуют и материал, и количество', async () => {
    const { rows, batch, unchanged } = setup([first]);
    Object.assign(rows[0], { materialId: undefined, qty: undefined });
    await expect(batch(first)).rejects.toMatchObject({ status: 409 });
    unchanged();
  });

  it('сверяет документ и не принимает обычный приход за возврат', async () => {
    const { rows, receive, unchanged, result } = setup([first]);
    const original = { documentRef: 'Накладная-1' };
    Object.assign(rows[0], original);
    await expect(receive([first], original)).resolves.toMatchObject(result);
    await expect(receive([first], { documentRef: 'Накладная-2' })).rejects.toMatchObject({ status: 409 });
    const returned = { ...original, isReturn: true, salesOrderLineId: b, issuedTo: 'Цех' };
    await expect(receive([first], returned)).rejects.toMatchObject({ status: 409 });
    Object.assign(rows[0], { ...returned, salesOrderLineId: new Types.ObjectId(b), salesOrderId: new Types.ObjectId(c) });
    await expect(receive([first], returned)).resolves.toMatchObject(result);
    await expect(receive([first], { ...returned, issuedTo: 'Монтаж' })).rejects.toMatchObject({ status: 409 });
    unchanged();
  });

  it('под блокировкой возвращает результат конкурента при совпадении', async () => {
    const { batch, unchanged, result } = setup([first], { race: true });
    await expect(batch(first)).resolves.toMatchObject(result);
    unchanged();
  });

  it('под блокировкой отклоняет несовпадающий пакет до записи остатка', async () => {
    const { batch, unchanged } = setup([first, second], { race: true });
    await expect(batch(first, line(b, 6))).rejects.toMatchObject({ status: 409 });
    unchanged();
  });
});
