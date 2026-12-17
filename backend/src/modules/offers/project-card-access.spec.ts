import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { checkCopyCompany, checkOfferAccess, visibleOffers } from './project-card-access';

describe('C339 · доступ к карточкам и копиям проекта КП', () => {
  const firm = { id: '1', username: 'manager', role: 'manager', organizationId: 'А' };
  const id = new Types.ObjectId();
  const issued = { offerProjectId: id };
  const copy = { sourceOfferProjectId: id };

  it('проверяет пакет и копии одним запросом в текущей транзакции', async () => {
    const countDocuments = jest.fn().mockResolvedValue(1);
    const db = { collection: () => ({ countDocuments }) } as never;
    const session = {} as never;
    await checkOfferAccess(db, firm, [issued, copy, {}], session);
    expect(countDocuments).toHaveBeenCalledTimes(1);
    expect(countDocuments).toHaveBeenCalledWith(
      { _id: { $in: [id] }, scope: 'А', issued: { $exists: true } }, { session });
    await expect(checkOfferAccess(db, firm, [copy, { offerProjectId: new Types.ObjectId() }]))
      .rejects.toThrow(NotFoundException);
  });

  it('обычные КП остаются видимы без доступа к проектам, неоднозначное происхождение закрыто', async () => {
    const db = {} as never;
    const actor = { ...firm, role: 'user' };
    await checkOfferAccess(db, actor, [{ items: [{}] }]);
    expect(await visibleOffers(db, actor)).toMatchObject({ offerProjectId: null, sourceOfferProjectId: null });
    await expect(checkOfferAccess(db, actor, [issued])).rejects.toThrow(NotFoundException);
    await expect(checkOfferAccess(db, firm, [{ items: [{ projectPhoto: {} }] }])).rejects.toThrow(NotFoundException);
    await expect(checkOfferAccess(db, firm, [{ ...issued, ...copy }])).rejects.toThrow(NotFoundException);
  });

  it('сохраняет область фирмы для всех последующих копий', () => {
    expect(() => checkCopyCompany(firm, {}, 'Б')).not.toThrow();
    expect(() => checkCopyCompany(firm, copy, 'А')).not.toThrow();
    expect(() => checkCopyCompany(firm, issued, 'Б')).toThrow(NotFoundException);
    expect(() => checkCopyCompany(firm, copy, 'Б')).toThrow(NotFoundException);
  });
});
