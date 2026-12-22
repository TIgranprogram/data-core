import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { StockMovementsService } from './stock-movements.service';

const a = String(new Types.ObjectId()), b = String(new Types.ObjectId());
const dto = { type: 'out' as const, qty: 2, clientUid: 'key', issuedTo: 'Цех' };
const row = { ...dto, materialId: a };

function setup(rows: Record<string, unknown>[], race = false) {
  const query = (value: unknown) => ({
    session() { return this; }, lean() { return this; }, exec: async () => value,
  });
  const session = { withTransaction: (run: () => Promise<void>) => run(), endSession: jest.fn() };
  const connection = { db: {}, startSession: async () => session };
  const core = { lockWarehouse: jest.fn(), defaultWarehouse: async () => ({}), loadStorage: jest.fn() };
  let first = race;
  const movements = {
    exists: async () => !race,
    findOne: () => { const result = first ? null : rows[0]; first = false; return query(result); },
    find: () => query(rows),
  };
  const svc = new StockMovementsService(connection as never, movements as never, { findOne: () => query(null) } as never,
    { exists: async () => true } as never, core as never, { getItem: async () => a } as never, {} as never, { isEnabled: async () => true } as never);
  return { svc, core };
}

describe('C356 · повтор списания', () => {
  it('возвращает прежний результат только для совпадающего списания', async () => {
    const { svc } = setup([row]);
    await expect(svc.move(a, dto)).resolves.toBe(a);
    await expect(svc.move(b, dto)).rejects.toBeInstanceOf(ConflictException);
    for (const change of [{ qty: 3 }, { issuedTo: 'Склад' }, { salesOrderId: b }, { personId: b }]) {
      await expect(svc.move(a, { ...dto, ...change })).rejects.toBeInstanceOf(ConflictException);
    }
    await expect(setup([{ ...row, type: 'in' }]).svc.move(a, dto)).rejects.toBeInstanceOf(ConflictException);
  });

  it.each([undefined, new Types.ObjectId()])('отклоняет смену списания на приход, пакет %s', async batchId => {
    const { svc } = setup([{ ...row, batchId }]);
    const incoming = { type: 'in' as const, qty: 2, clientUid: dto.clientUid };
    await expect(svc.move(a, incoming)).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.batch({ ...incoming, lines: [{ materialId: a, qty: 2 }] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('после блокировки видит победителя гонки до загрузки остатка', async () => {
    const { svc, core } = setup([row], true);
    await expect(svc.move(b, dto)).rejects.toBeInstanceOf(ConflictException);
    expect(core.lockWarehouse).toHaveBeenCalledTimes(1);
    expect(core.loadStorage).not.toHaveBeenCalled();
  });

  it('сверяет вторую строку пакета и допускает перестановку', async () => {
    const batchId = new Types.ObjectId();
    const { svc } = setup([{ ...row, batchId }, { ...row, batchId, materialId: b, clientUid: undefined }]);
    const result = jest.spyOn(svc, 'batchResult').mockResolvedValue({} as never);
    const batch = (qty: number) => svc.batch({ ...dto, lines: [{ materialId: b, qty }, { materialId: a, qty: 2 }] });
    await batch(2);
    await expect(batch(3)).rejects.toBeInstanceOf(ConflictException);
    await expect(svc.move(a, dto)).rejects.toBeInstanceOf(ConflictException);
    expect(result).toHaveBeenCalledTimes(1);
  });
});
