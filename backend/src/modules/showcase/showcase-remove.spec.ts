import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ShowcaseService } from './showcase.service';

function setup(used: Record<string, number>) {
  const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
  const queries: Record<string, unknown>[] = [];
  const coll = (n: string) => ({
    findOne: async (q: Record<string, unknown>) => { queries.push({ coll: n, ...q }); return used[n] ? { name: 'Площадка' } : null; },
    countDocuments: async (q: Record<string, unknown>) => { queries.push({ coll: n, ...q }); return used[n] ?? 0; },
    updateOne,
  });
  const svc = new ShowcaseService({ db: { collection: coll }, collection: coll } as never, {} as never);
  return { svc, updateOne, queries };
}

describe('HARDEN-1 п.15: удаление изделия', () => {
  const id = String(new Types.ObjectId());
  it('C344 защищает и основное изделие варианта, и замену, и действующий состав', async () => {
    const t = setup({ products: 1 });
    await expect(t.svc.remove(id)).rejects.toBeInstanceOf(ConflictException);
    const refId = new Types.ObjectId(id);
    expect(t.queries[0]).toEqual({ coll: 'products', deletedAt: null, $or: expect.arrayContaining([
      { composition: { $elemMatch: { lineType: 'product', refId } } },
      { composition: { $elemMatch: { lineType: 'product', 'placements.alternativeIds': refId } } },
      { baseProductId: refId },
    ]) });
    expect(t.updateOne).not.toHaveBeenCalled();
  });
  it.each([['incomes', 'позициях заказов'], ['productpassports', 'паспортах'], ['designtasks', 'заданиях проектирования']])('ссылается %s — 409 с причиной', async (coll, what) => {
    const t = setup({ [coll]: 2 });
    await expect(t.svc.remove(id)).rejects.toThrow(new RegExp(what));
    expect(t.updateOne).not.toHaveBeenCalled();
  });
  it('без ссылок удаляется', async () => {
    const t = setup({});
    await expect(t.svc.remove(id)).resolves.toEqual({ id, deleted: true });
  });
  it('тип ошибки — Conflict', async () => {
    await expect(setup({ worktasks: 1 }).svc.remove(id)).rejects.toBeInstanceOf(ConflictException);
  });
  it('аннулированный паспорт в проверке не считается', async () => {
    const t = setup({});
    await t.svc.remove(id);
    expect(t.queries.find((q) => q.coll === 'productpassports')).toMatchObject({ status: { $ne: 'annulled' } });
  });
});
