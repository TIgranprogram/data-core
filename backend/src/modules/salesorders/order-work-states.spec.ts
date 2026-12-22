import type { KeyScope } from '../../common/guards/key-scope';
import { Types } from 'mongoose';
import { deleteRoleSections, setRoleSections } from '../../common/app-sections';
import { ProductionOrdersController } from './production-orders.controller';
import { ProductionOrdersService } from './production-orders.service';

describe('C365: задания в раскрытии заказа', () => {
  const orderId = new Types.ObjectId(), incomeId = new Types.ObjectId();
  const lines = [incomeId, new Types.ObjectId()].map(id => ({ id: String(id), title: 'Стол', qty: 5, productId: 'same' }));
  const find = jest.fn();
  const svc = new ProductionOrdersService(
    { db: { collection: () => ({ find }) } } as never,
    { find: () => ({ lean: () => ({ exec: async () => [{ _id: orderId, productionNo: '365', stage: 'production' }] }) }) } as never,
    { get: async () => ({ id: String(orderId), lines }) } as never, {} as never, {} as never,
  );
  const controller = new ProductionOrdersController(svc);
  const read = async (work: boolean, keyScope?: KeyScope) => {
    setRoleSections('user', work ? ['salesorders', 'work'] : ['salesorders']);
    return (await controller.get('365', { id: '1', username: 'test', role: 'user', keyScope })).orders[0].lines;
  };
  afterEach(() => { deleteRoleSections('user'); find.mockReset(); });

  it('исключает старое изделие после замены в той же позиции', async () => {
    find.mockReturnValue({ toArray: async () => [{ orderId, incomeId, productId: new Types.ObjectId(), status: 'done', seq: 1 }] });
    for (const line of await read(true)) expect(line).not.toHaveProperty('workState');
  });

  it('ключ приложения не читает задания, ключ чтения ограничен разделами роли', async () => {
    find.mockReturnValue({ toArray: async () => [{ orderId, incomeId, productId: 'same', status: 'work', seq: 1 }] });
    for (const line of await read(true, { access: 'app', apps: ['test'] })) expect(line).not.toHaveProperty('workState');
    for (const line of await read(false, { access: 'read' })) expect(line).not.toHaveProperty('workState');
    expect(find).not.toHaveBeenCalled();
    expect(await read(true, { access: 'read' })).toContainEqual(expect.objectContaining({ workState: 'work' }));
  });

  it.each(['waiting', 'work', 'done', 'cancelled'])('%s только для точной пары, повтор и закрытие доступа', async status => {
    find.mockReturnValue({ toArray: async () => [
      { orderId, incomeId, status, seq: 1 },
      { orderId, incomeId, status: 'cancelled', seq: 2 },
      { orderId: new Types.ObjectId(), incomeId: lines[1].id, status: 'done', seq: 3 },
      { incomeId: lines[1].id, status: 'work', seq: 4 },
    ] });
    for (let i = 0; i < 2; i++) {
      const result = await read(true);
      expect(result.find(l => l.id === String(incomeId))).toMatchObject({ workState: status });
      expect(result.find(l => l.id === lines[1].id)).not.toHaveProperty('workState');
    }
    for (const line of await read(false)) expect(line).not.toHaveProperty('workState');
    expect(find).toHaveBeenCalledTimes(2);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ deletedAt: null, moduleWork: null, moduleKey: null }), expect.anything());
  });
});
