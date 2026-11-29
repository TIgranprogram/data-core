import { BadRequestException } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import { ShowcaseService } from './showcase.service';

describe('фильтр продукции по значению признака', () => {
  function subject() {
    const cursor = { toArray: async () => [], sort: () => cursor, skip: () => cursor, limit: () => cursor };
    const products = {
      find: jest.fn(() => cursor), countDocuments: jest.fn(async () => 0), aggregate: jest.fn(() => cursor),
    };
    const db = { collection: (name: string) => name === 'products' ? products : { find: () => cursor } };
    return { service: new ShowcaseService({ db } as unknown as Connection, {} as never), products };
  }

  it('применяет условие до страницы, к total и к счётчикам серий, поддерживает BSON и историческую строку', async () => {
    const id = new Types.ObjectId();
    const { service, products } = subject();
    await service.list({ facetValueId: String(id), series: 'А', status: 'active', facets: '1' });
    const base = { deletedAt: null, status: { $nin: ['draft', 'archived'] }, facetValueIds: { $in: [id, String(id)] } };
    expect(products.find).toHaveBeenCalledWith({ ...base, series: 'А' }, expect.anything());
    expect(products.countDocuments).toHaveBeenCalledWith({ ...base, series: 'А' });
    expect(products.aggregate).toHaveBeenCalledWith(expect.arrayContaining([{ $match: { ...base, series: { $nin: [null, ''] } } }]));
  });

  it('без выбранного значения сохраняет прежний список, неверный id останавливает до запроса', async () => {
    const { service, products } = subject();
    await expect(service.list({ facetValueId: 'ошибка' })).rejects.toThrow(BadRequestException);
    expect(products.find).not.toHaveBeenCalled();
    await service.list({});
    expect(products.countDocuments).toHaveBeenCalledWith({ deletedAt: null, status: { $ne: 'archived' } });
  });
});
