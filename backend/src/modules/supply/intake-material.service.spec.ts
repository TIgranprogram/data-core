import { Types, type ClientSession } from 'mongoose';
import { IntakeMaterialService } from './intake-material.service';
import type { PreparedInvoiceIntake } from './supply-invoice-intake-values';

const user = { id: String(new Types.ObjectId()), username: 'test', role: 'manager' };
const categoryId = String(new Types.ObjectId());
const plan = { rowKey: 'row', verified: true, article: 'A-7', categoryId, materialKind: 'raw', createIfMissing: true,
  materialGrade: 'АД31', dimensions: [{ type: 'thickness', value: 3 }] } as const;
const lines = [{ rowKey: 'row', title: 'Профиль АД31', unit: 'м' }];
const payload = { lines, materialPlan: [plan] } as unknown as PreparedInvoiceIntake['payload'];
const card = { _id: new Types.ObjectId(), name: lines[0].title, unit: 'м', categoryId, article: plan.article,
  materialKind: 'raw', materialGrade: plan.materialGrade, dimensions: plan.dimensions };
const session = { inTransaction: () => true } as ClientSession;

function fixture(cards: object[]) {
  const query = { find: jest.fn().mockReturnThis(), select: jest.fn().mockReturnThis(), setOptions: jest.fn().mockReturnThis(),
    session: jest.fn().mockReturnThis(), lean: jest.fn().mockReturnThis(), cursor: jest.fn(() => cards) };
  const catalog = { lockForIntake: jest.fn(), create: jest.fn(), assertNewInScope: jest.fn(), assertCanCreateInCategory: jest.fn() };
  const stock = { acquireCatalogNames: jest.fn() };
  const service = new IntakeMaterialService(query as never, catalog as never, stock as never);
  return { service, query, catalog, stock };
}

describe('C284 — номенклатура подтверждённого счёта', () => {
  it('проверяет категорию без записи и блокировок до отправки', async () => {
    const { service, catalog, stock } = fixture([]);
    await service.resolve(payload, user, null, session, false);
    expect(catalog.assertCanCreateInCategory).toHaveBeenCalledWith(categoryId, undefined, session);
    expect(catalog.create).not.toHaveBeenCalled();
    expect(stock.acquireCatalogNames).not.toHaveBeenCalled();
  });

  it('один запрос к карточкам, складская блокировка и одна транзакция на несколько строк', async () => {
    const { service, catalog, query, stock } = fixture([]);
    catalog.create.mockResolvedValue({ _id: card._id });
    const data = { ...payload, lines: [...payload.lines, { ...payload.lines[0], rowKey: 'row2' }],
      materialPlan: [...payload.materialPlan!, { ...payload.materialPlan![0], rowKey: 'row2' }] };
    const selected = await service.resolve(data, user, null, session, true);
    expect(selected.map(row => String(row.materialId))).toEqual([String(card._id), String(card._id)]);
    expect(query.find).toHaveBeenCalledTimes(1);
    expect(query.session).toHaveBeenCalledWith(session);
    expect(query.setOptions).toHaveBeenCalledWith({ includeSoftDeleted: true });
    expect(stock.acquireCatalogNames).toHaveBeenCalledWith(data.lines.map(line => line.title), session);
    expect(catalog.create).toHaveBeenCalledTimes(1);
    expect(catalog.lockForIntake).not.toHaveBeenCalled();
    expect(catalog.create).toHaveBeenCalledWith(expect.objectContaining({ article: 'A-7', categoryId }), undefined, session);
  });

  it.each([{ materialGrade: 'АД31Т' }, { dimensions: [{ type: 'thickness', value: 4 }] }, { dimensions: [] },
    { standardRef: 'ГОСТ' }, { deletedAt: new Date() }, { materialKind: 'part' }, { categoryId: new Types.ObjectId() }])(
    'отправляет несовпадение на сверку %#', async patch => {
      const { service, catalog } = fixture([{ ...card, ...patch }]);
      await expect(service.resolve(payload, user, null, session, true)).rejects.toMatchObject({ status: 409 });
      expect(catalog.create).not.toHaveBeenCalled();
    },
  );

  it('сохраняет разные цвета двумя строками, другой артикул требует сверки', async () => {
    const { service, catalog } = fixture([{ ...card, colors: ['Синий', 'Красный'] }]);
    const data = { ...payload, lines: [...payload.lines, { ...payload.lines[0], rowKey: 'row2' }],
      materialPlan: [{ ...payload.materialPlan![0], color: 'Синий' }, { ...payload.materialPlan![0], color: 'Красный', rowKey: 'row2' }] };
    const selected = await service.resolve(data, user, null, session, true);
    expect(selected.map(row => [String(row.materialId), row.color])).toEqual([[String(card._id), 'Синий'], [String(card._id), 'Красный']]);
    expect(catalog.lockForIntake).toHaveBeenCalledTimes(1);
    expect(catalog.lockForIntake).toHaveBeenCalledWith([card._id], session);
    data.materialPlan[1].article = 'A-8';
    await expect(service.resolve(data, user, null, session, true)).rejects.toMatchObject({ status: 409 });
    expect(catalog.create).not.toHaveBeenCalled();
  });

  it('блокирует чужую карточку и вызов вне транзакции', async () => {
    const { service, catalog } = fixture([{ ...card, organizationId: new Types.ObjectId() }]);
    await expect(service.resolve(payload, { ...user, organizationId: String(new Types.ObjectId()) }, null, session, true))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.resolve(payload, user, null, { inTransaction: () => false } as ClientSession, true))
      .rejects.toMatchObject({ status: 409 });
    expect(catalog.create).not.toHaveBeenCalled();
  });
});
