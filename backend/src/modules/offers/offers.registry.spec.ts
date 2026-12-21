import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { OffersService } from './offers.service';

function setup(matchedCount = 1) {
  const cur = { _id: new Types.ObjectId(), status: 'draft', updatedAt: new Date(), title: 'Было', items: [] };
  const query = {
    setOptions: jest.fn().mockReturnThis(), sort: jest.fn().mockReturnThis(), skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(), lean: jest.fn().mockReturnThis(), exec: async () => [],
  };
  const model = {
    find: jest.fn().mockReturnValue(query), countDocuments: jest.fn(() => query),
    aggregate: jest.fn().mockReturnValueOnce(query).mockReturnValueOnce({ exec: async () => [
      { _id: ' ЗАО ' }, { _id: 'зао' }, { _id: '' }, { _id: 'Банк' },
    ] }),
    findOne: () => ({ lean: () => ({ exec: async () => cur }) }),
    updateOne: jest.fn(() => ({ exec: async () => ({ matchedCount }) })),
  };
  const svc = new OffersService({} as never, model as never, {} as never, {} as never, {} as never, {} as never);
  jest.spyOn(svc, 'get').mockResolvedValue({} as never);
  return { cur, model, svc };
}

describe('Реестр КП и история черновика', () => {
  it('объект, позиция, точное имя, фирма, период и список заказчиков с теми же правами', async () => {
    const { svc, model } = setup();
    const companyId = new Types.ObjectId();
    const result = await svc.list({ q: 'стул', companyId: String(companyId), customer: 'ООО +', period: '7', includeCustomers: '1' });
    expect(result.customers).toEqual(['Банк', 'зао']);
    const filter = model.find.mock.calls[0][0];
    expect(filter.companyId).toEqual(companyId);
    expect(filter.customer.test('ооо +')).toBe(true);
    expect(filter.customer.test('ооо + 2')).toBe(false);
    expect(filter.date.$lt - filter.date.$gte).toBe(7 * 86400000);
    expect(filter.$or).toEqual(expect.arrayContaining([{ objectName: expect.any(RegExp) }, { 'items.productName': expect.any(RegExp) }]));
    expect(model.aggregate.mock.calls[1][0][0].$match).toEqual({ deletedAt: null, $and: filter.$and });
    expect(filter.$and[0]).toMatchObject({ offerProjectId: null, sourceOfferProjectId: null });
    await expect(svc.list({ period: '1' })).rejects.toThrow(BadRequestException);
  });

  it('при сохранении черновика одним запросом записывает предыдущее состояние', async () => {
    const { cur, model, svc } = setup();
    await svc.update(String(cur._id), { title: 'Стало' });
    expect(model.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ updatedAt: cur.updatedAt, deletedAt: null }),
      expect.objectContaining({ $set: { title: 'Стало' }, $push: { versions: expect.objectContaining({
        snapshot: expect.objectContaining({ title: 'Было' }),
      }) } }),
    );
  });

  it('не перезаписывает правку другого пользователя', async () => {
    const { cur, model, svc } = setup(0);
    await expect(svc.update(String(cur._id), { title: 'Стало', expectedUpdatedAt: new Date(0).toISOString() })).rejects.toThrow(ConflictException);
    expect(model.updateOne).not.toHaveBeenCalled();
    await expect(svc.update(String(cur._id), { title: 'Стало' })).rejects.toThrow(ConflictException);
    expect(svc.get).not.toHaveBeenCalled();
  });
});
