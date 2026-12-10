import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ModuleWorkRelease, moduleWorkKey } from './module-work-release';

type Row = Record<string, unknown>;

function fixture() {
  const id = () => new Types.ObjectId();
  const order = { _id: id(), stage: 'new', activeArchiveVersion: null as number | null };
  const next = { _id: id(), stage: 'new' };
  const row = { _id: id(), lineType: 'module', refId: id(), quantity: 1 };
  const product = { _id: id(), composition: [row] };
  const line = { _id: id(), orderId: order._id, productId: product._id };
  const task = { _id: id(), orderId: order._id as unknown, incomeId: line._id as unknown, productId: product._id, status: 'queue' };
  const writeOrder = jest.fn(async () => ({ matchedCount: order.activeArchiveVersion == null ? 1 : 0 }));
  const writeTask = jest.fn(async () => ({ matchedCount: 1 }));
  const writeProduct = jest.fn(async () => ({ matchedCount: 1 }));
  const insertWork = jest.fn();
  const state: { missing: boolean; job?: Row } = { missing: false };
  const works = {
    find: () => ({ lean: () => ({ exec: async () => state.job ? [state.job] : [] }) }),
    findOne: () => ({ lean: () => ({ exec: async () => state.job ?? null }) }),
    exists: () => ({ session: async () => null }), create: insertWork,
  };
  const findOne = (rows: Row[]) => async (filter: Row) => rows.find((record) => Object.entries(filter).every(([key, value]) =>
    value == null ? record[key] == null : String(record[key]) === String(value))) ?? null;
  const collections = {
    designtasks: { findOne: findOne([task]), updateOne: writeTask },
    incomes: { findOne: (f: Row) => findOne(state.missing ? [] : [line])(f) },
    products: { findOne: findOne([product]), updateOne: writeProduct },
    salesorders: { findOne: findOne([order, next]), updateOne: writeOrder },
    productmodules: { find: () => ({ toArray: async () => [{ _id: row.refId, workTypes: [] }] }) },
    worktypes: { find: () => ({ toArray: async () => [] }) },
  };
  const session = { withTransaction: (write: () => Promise<unknown>) => write(), endSession: async () => undefined };
  const connection = { db: { collection: (name: keyof typeof collections) => collections[name] }, startSession: async () => session };
  const service = new ModuleWorkRelease(connection as never, works as never, {} as never);
  return { service, state, order, next, row, product, line, task, writeOrder, writeTask, writeProduct, insertWork };
}

describe('ModuleWorkRelease · связь с договором', () => {
  it.each(['перенос', 'отсутствие'] as const)('%s позиции закрывает просмотр изделия и все записи через прежнюю задачу', async (mode) => {
    const f = fixture();
    const task = String(f.task._id), row = String(f.row._id);
    expect(await f.service.list(task)).toMatchObject({ editable: true, productId: String(f.product._id), items: [{ lineId: row }] });
    if (mode === 'перенос') f.line.orderId = f.next._id;
    else f.state.missing = true;
    expect(await f.service.list(task)).toMatchObject({ editable: false, productId: null, items: [] });
    await expect(f.service.setReady(task, row, true)).rejects.toBeInstanceOf(ConflictException);
    await expect(f.service.launch(task, row)).rejects.toBeInstanceOf(ConflictException);
    await expect(f.service.compose(task, { action: 'reorder', order: [row] })).rejects.toBeInstanceOf(ConflictException);
    expect(f.writeOrder).not.toHaveBeenCalled();
    expect(f.writeTask).not.toHaveBeenCalled();
    expect(f.writeProduct).not.toHaveBeenCalled();
    expect(f.insertWork).not.toHaveBeenCalled();
  });

  it('действующий договор допускает правку, архив запрещает её, самостоятельная задача сохраняет состав', async () => {
    const f = fixture();
    const task = String(f.task._id), row = String(f.row._id);
    await expect(f.service.compose(task, { action: 'reorder', order: [row] })).resolves.toEqual({ ok: true });
    f.order.activeArchiveVersion = 1;
    expect(await f.service.list(task)).toMatchObject({ editable: false, productId: String(f.product._id) });
    await expect(f.service.compose(task, { action: 'reorder', order: [row] })).rejects.toBeInstanceOf(ConflictException);
    f.task.orderId = undefined;
    f.task.incomeId = undefined;
    expect(await f.service.list(task)).toMatchObject({ editable: false, productId: String(f.product._id) });
    await expect(f.service.compose(task, { action: 'reorder', order: [row] })).resolves.toEqual({ ok: true });
    await expect(f.service.launch(task, row)).rejects.toThrow('Сопоставьте действующую позицию');
  });

  it('новая задача после переноса видит конфликт ключа прежнего договора, а собственный повтор возвращает W', async () => {
    const f = fixture();
    const task = String(f.task._id), row = String(f.row._id), workId = new Types.ObjectId();
    f.state.job = { _id: workId, orderId: f.order._id, status: 'work', seq: 49, moduleKey: moduleWorkKey(f.line._id, f.row._id), moduleWork: { lineId: f.row._id } };
    expect((await f.service.list(task)).items).toMatchObject([{ task: { id: String(workId), code: 'W-49' } }]);
    await expect(f.service.launch(task, row)).resolves.toBe(String(workId));
    f.line.orderId = f.next._id;
    f.task.orderId = f.next._id;
    expect((await f.service.list(task)).items).toMatchObject([{ task: null, ready: false, blockedByWork: { code: 'W-49', orderId: String(f.order._id) } }]);
    await expect(f.service.setReady(task, row, true)).rejects.toThrow('W-49 прежнего договора');
    await expect(f.service.launch(task, row)).rejects.toThrow('W-49 прежнего договора');
    expect(f.state.job.orderId).toBe(f.order._id);
    expect(f.insertWork).not.toHaveBeenCalled();
  });
});
