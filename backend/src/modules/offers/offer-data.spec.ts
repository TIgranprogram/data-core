import { Types } from 'mongoose';
import { projectFileBatch, readProjectFiles } from './project-files';
import { calculateLines } from './project-export-data';
import { issuedLine } from './project-issue';
import type { SavedLine } from './project-match';
import { OffersService } from './offers.service';

describe('C361 · общие данные КП', () => {
  it('две строки с одинаковым фото сохраняют одну копию только внутри загрузки', async () => {
    const data = Buffer.from('фото');
    const batch = projectFileBatch();
    const first = batch.add(data), second = batch.add(Buffer.from(data));
    expect(first).toEqual(second);
    const blanks = projectFileBatch();
    const firmA = blanks.add(data, 'A');
    expect(blanks.add(data, 'A').id).toBe(firmA.id);
    expect(blanks.add(data, 'B').id).not.toBe(firmA.id);
    expect(projectFileBatch().add(data).id).not.toBe(first.id);
    const insertMany = jest.fn(), find = jest.fn(() => ({ toArray: () => insertMany.mock.calls[0][0] }));
    const db = { collection: () => ({ insertMany, find }) } as never;
    await batch.write(db, {} as never);
    expect(insertMany.mock.calls[0][0]).toHaveLength(1);
    expect((await readProjectFiles(db, [first, second])).get(second.id)).toEqual(data);
    expect(find).toHaveBeenCalledWith({ _id: { $in: [first.id + '-0'] } }, expect.anything());
    await expect(readProjectFiles(db, [first, { ...second, sha: 'другой' }])).rejects.toThrow('расходятся');
  });

  it('наценки строки и фирмы, дробное количество, отсутствие цены и закрытые поля', () => {
    const line = { name: 'Стол', productId: '1', confirmedSku: 'внутренний', internalDraftSku: true,
      basePrice: 100.05, markupPct: 10, quantity: 1.5, review: 'только внутри', sourceNo: '9' } as SavedLine;
    const c = calculateLines([line, { ...line, basePrice: null }], 0.3);
    const item = issuedLine(line, 0.3);
    expect(item.unitPrice).toBe(110.39);
    expect(c.rows[0].price).toBe(item.unitPrice);
    expect(c.total).toBe(165.59);
    expect(c.priced).toBe(1);
    expect(c.rows[1].amount).toBeNull();
    expect(item.productSku).toBeUndefined();
    expect(item).not.toHaveProperty('review');
    expect(item).not.toHaveProperty('basePrice');
  });

  it.each(['offerProjectId', 'sourceOfferProjectId'])('заказ из %s читает проверенное КП один раз', async link => {
    const row = { _id: new Types.ObjectId(), [link]: new Types.ObjectId(), status: 'accepted', number: 'КП-1',
      companyId: new Types.ObjectId(), customer: 'Заказчик', items: [
        { productName: 'Стол', quantity: 2, unitPrice: 110.39 },
        { productName: 'Стул', quantity: 1, unitPrice: 5, scopeState: 'excluded' },
      ] };
    const findOne = jest.fn(() => ({ lean: () => ({ exec: async () => row }) }));
    const model = { findOne, updateOne: () => ({ exec: async () => ({}) }) };
    const db = { collection: () => ({ countDocuments: async (q: { scope: string }) => Number(q.scope === 'А'),
      findOne: async () => ({ name: 'Фирма' }) }) };
    const orders = { create: jest.fn().mockResolvedValue({ id: String(new Types.ObjectId()) }),
      nextProductionNo: async () => ({ value: '01' }) };
    const lines = { create: jest.fn() };
    const service = new OffersService({ db } as never, model as never, {} as never, {} as never, orders as never, lines as never);
    const actor = { id: '1', username: 'm', role: 'manager', organizationId: 'А' };
    const create = (user = actor) => service.createOrder(String(row._id), {} as never, user);
    await expect(create({ ...actor, organizationId: 'Б' })).rejects.toThrow('КП не найдено');
    expect(orders.create).not.toHaveBeenCalled();
    findOne.mockClear();
    await create();
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(orders.create).toHaveBeenCalledTimes(1);
    expect(lines.create).toHaveBeenCalledTimes(1);
    expect(lines.create.mock.calls[0][0]).toMatchObject({ title: 'Стол', qty: 2, unitPrice: 110.39 });
  });

  it('прямая правка через API не меняет согласованный выпуск', async () => {
    const row = { offerProjectId: new Types.ObjectId(), status: 'draft' };
    const model = { findOne: () => ({ lean: () => ({ exec: async () => row }) }), updateOne: jest.fn() };
    const db = { collection: () => ({ countDocuments: async () => 1, findOne: async () => ({ issueSnapshots: [{}] }) }) };
    const service = new OffersService({ db } as never, model as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.update(String(new Types.ObjectId()), { title: 'Подмена' },
      { id: '1', username: 'm', role: 'manager' })).rejects.toThrow('уже согласовано');
    expect(model.updateOne).not.toHaveBeenCalled();
  });
});
