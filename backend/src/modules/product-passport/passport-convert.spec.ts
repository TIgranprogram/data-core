import { Types } from 'mongoose';
import { ConflictException } from '@nestjs/common';
import { ProductPassportService } from './product-passport.service';

/** C141: старый образец → книжный вид — явное действие, номер и статус сохраняются. */
function setup(initial: Record<string, unknown>) {
  const state: Record<string, unknown> = { _id: new Types.ObjectId(), status: 'issued', ...initial };
  const doc = { get _id() { return state._id; }, toObject: () => ({ ...state }) };
  const query = (value: unknown) => ({ exec: async () => value, setOptions: () => query(value), select: () => query(value), lean: () => query(value), session: () => query(value) });
  const writes: Array<Record<string, unknown>> = [];
  const model = {
    findById: () => query(doc),
    updateOne: (filter: unknown, update: Record<string, unknown>) => {
      writes.push(update);
      Object.assign(state, update.$set as Record<string, unknown>);
      return query({ matchedCount: 1 });
    },
  };
  const cursor = () => ({ toArray: async () => [], sort: () => cursor(), limit: () => cursor() });
  const collection = () => ({
    findOne: async () => ({ incomeId: undefined, salesOrderId: undefined }),
    find: () => cursor(), countDocuments: async () => 0, updateOne: async () => ({ matchedCount: 1 }),
  });
  const startSession = async () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => {} });
  const svc = new ProductPassportService(model as never, {} as never, { db: { collection }, collection, startSession } as never);
  return { svc, state, writes };
}

it('C141: старый образец переводится в книжный вид, ручные тексты остаются флагами экземпляра', async () => {
  const { svc, state, writes } = setup({ textSnapshot: { sections: [] }, manualText: ['name', 'rules'] });
  await svc.convertToBook(String(state._id)).catch(() => null);
  expect(writes).toHaveLength(1);
  expect(state).toMatchObject({ presentationVersion: 1, variant: 'full', instanceManualText: ['name'] });
});

it('C141: паспорт в книжном виде не переводится повторно', async () => {
  const { svc, state, writes } = setup({ presentationVersion: 1, variant: 'short', textSnapshot: { sections: [] } });
  await svc.convertToBook(String(state._id));
  expect(writes).toHaveLength(0);
  expect(state.variant).toBe('short');
});

it.each([
  ['аннулированный', { status: 'annulled', textSnapshot: { sections: [] } }],
  ['с прикреплённым PDF', { textSnapshot: { sections: [] }, printFile: { hasFile: true } }],
  ['без сохранённого текста', {}],
])('C141: %s не переводится', async (_label, extra) => {
  const { svc, state } = setup(extra);
  await expect(svc.convertToBook(String(state._id))).rejects.toBeInstanceOf(ConflictException);
});