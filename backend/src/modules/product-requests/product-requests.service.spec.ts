import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ProductRequestsService } from './product-requests.service';
import { prepareProductRequestCollections, reserveProductRequestKey } from './product-request-key';

describe('заявки на создание изделия C310', () => {
  it.each([null, new Date()])('C348: устаревшая версия отклоняется до захвата договора, имени и записи заявки, отмена %s', async cancelledAt => {
    const line = { _id: new Types.ObjectId(), orderId: new Types.ObjectId(), version: 1, cancelledAt };
    const session = { withTransaction: (work: () => unknown) => work(), endSession: jest.fn() };
    const collection = { findOne: jest.fn(async () => line), updateOne: jest.fn() };
    const connection = { db: { collection: () => collection }, startSession: async () => session };
    const model = { create: jest.fn() };
    const service = new ProductRequestsService(connection as never, model as never, {} as never, {} as never);
    await expect(service.create({ incomeId: String(line._id), expectedVersion: 0 }))
      .rejects.toMatchObject({ status: 409, response: { code: 'STALE' } });
    expect(collection.findOne).toHaveBeenCalledWith({ _id: line._id, deletedAt: null }, { session });
    expect(collection.updateOne).not.toHaveBeenCalled();
    expect(model.create).not.toHaveBeenCalled();
  });

  it('отказывает при привязке ручного источника до создания заявки и записи позиции', async () => {
    const _id = new Types.ObjectId();
    const line = { _id, matchingMode: 'manual', title: 'Исходная позиция', qty: 1, unitPrice: 100 };
    const incomes = { findOne: jest.fn(async () => line), updateOne: jest.fn() };
    const model = { findOne: jest.fn(), create: jest.fn() };
    const showcase = { createRecord: jest.fn() };
    const session = { withTransaction: (work: () => unknown) => work(), endSession: jest.fn() };
    const connection = { db: { collection: () => incomes }, startSession: async () => session };
    const service = new ProductRequestsService(connection as never, model as never, showcase as never, {} as never);

    await expect(service.create({ incomeId: String(_id) })).rejects.toBeInstanceOf(ConflictException);
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.create).not.toHaveBeenCalled();
    expect(incomes.updateOne).not.toHaveBeenCalled();
    expect(showcase.createRecord).not.toHaveBeenCalled();
  });

  it('ждёт создания обеих коллекций с majority и пропускает NamespaceExists', async () => {
    const createCollection = jest.fn().mockRejectedValueOnce({ code: 48 }).mockResolvedValueOnce({});
    await prepareProductRequestCollections({ createCollection } as never, 'productrequests');
    expect(createCollection.mock.calls).toEqual([
      ['product_request_title_reservations', { writeConcern: { w: 'majority' } }],
      ['productrequests', { writeConcern: { w: 'majority' } }],
    ]);
    const forbidden = { code: 13 };
    createCollection.mockRejectedValueOnce(forbidden);
    await expect(prepareProductRequestCollections({ createCollection } as never, 'productrequests')).rejects.toBe(forbidden);
  });

  it('повторяет только гонку записи того же ключа, каждый раз вызывая новую транзакцию', async () => {
    const service = new ProductRequestsService({} as never, {} as never, {} as never, {} as never);
    const titleKey = 'заголовок';
    const duplicateReservation = { code: 11000, keyPattern: { _id: 1 }, keyValue: { _id: titleKey } };
    const updateOne = jest.fn().mockRejectedValueOnce(duplicateReservation).mockResolvedValueOnce({});
    const db = { collection: jest.fn(() => ({ updateOne })) };
    const sessions = [{} as never, {} as never, {} as never];
    let attempt = 0;
    const transaction = jest.fn(async () => reserveProductRequestKey(db as never, titleKey, sessions[attempt++]));
    await service.retryCreation(transaction);
    expect(updateOne.mock.calls).toEqual(sessions.slice(0, 2).map(session => [{ _id: titleKey }, { $inc: { revision: 1 } }, { upsert: true, session }]));

    const otherDuplicate = { code: 11000, keyPattern: { sku: 1 }, keyValue: { sku: 'duplicate' } };
    updateOne.mockRejectedValueOnce(otherDuplicate);
    await expect(service.retryCreation(transaction)).rejects.toBe(otherDuplicate);
    expect(transaction).toHaveBeenCalledTimes(3);
  });
});
