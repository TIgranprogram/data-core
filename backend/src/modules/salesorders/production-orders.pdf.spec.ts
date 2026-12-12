import { Types } from 'mongoose';
import { ProductionOrdersService } from './production-orders.service';
import { renderOrderPdf } from './order-pdf';

jest.mock('./order-pdf', () => ({
  ...jest.requireActual('./order-pdf'),
  renderOrderPdf: jest.fn(async () => Buffer.from('%PDF-пример')),
}));

describe('Печать договора и производственного заказа через прежний маршрут', () => {
  beforeEach(() => jest.clearAllMocks());

  const fixture = (productionNo?: string, multiple = false, design: Array<Record<string, unknown>> = []) => {
    const contract = (orderNo: string) => ({
      id: String(new Types.ObjectId()), orderNo, stage: 'new',
      lines: [{ id: String(new Types.ObjectId()), title: 'Скамья', qty: 2, unit: 'шт' }],
    });
    const card = { productionNo, orders: [contract('18/11/45'), ...(multiple ? [contract('18/11/46')] : [])] };
    const connection = { db: { collection: jest.fn((name: string) => ({ find: () => ({ toArray: async () => name === 'designtasks' ? design : [] }) })) } };
    const service = new ProductionOrdersService(connection as never, {} as never, {} as never, {} as never, {} as never);
    jest.spyOn(service, 'get').mockResolvedValue(card as never);
    return { service, card };
  };

  it.each([undefined, '', '   '])('договор без productionNo=%p использует номер договора и имя «Договор»', async productionNo => {
    const { service, card } = fixture(productionNo);
    const original = JSON.stringify(card);
    const result = await service.pdf(card.orders[0].id);
    expect(result.filename).toBe('Договор_18_11_45.pdf');
    expect(renderOrderPdf).toHaveBeenCalledWith(expect.objectContaining({
      documentKind: 'contract', number: '18/11/45',
      contracts: [expect.objectContaining({ orderNo: '18/11/45', lines: [expect.objectContaining({ title: 'Скамья', qty: 2 })] })],
    }));
    expect(JSON.stringify(card)).toBe(original);
  });

  it('заказ с несколькими договорами печатает productionNo, сохраняя номера договоров', async () => {
    const { service, card } = fixture('51-26', true);
    const original = JSON.stringify(card);
    const result = await service.pdf('51-26');
    expect(result.filename).toBe('Заказ_51-26.pdf');
    expect(renderOrderPdf).toHaveBeenCalledWith(expect.objectContaining({
      documentKind: 'order', number: '51-26',
      contracts: [expect.objectContaining({ orderNo: '18/11/45' }), expect.objectContaining({ orderNo: '18/11/46' })],
    }));
    expect(JSON.stringify(card)).toBe(original);
  });

  it('скрывает юридические примечания от роли без денег, сохраняя обычные примечания и позиции', async () => {
    const { service, card } = fixture('51-26', true);
    const plain = { ...card.orders[0], notes: 'Обычное примечание договора' };
    const legal = { ...card.orders[1], legalSummary: {}, notes: 'Юридическое примечание договора' };
    const line = plain.lines[0];
    const lines = [
      { ...line, notes: 'Обычное примечание позиции' },
      { ...line, id: String(new Types.ObjectId()), sourceRowKey: 'import', notes: 'Юридическое примечание позиции' },
    ];
    plain.lines = lines;
    card.orders = [plain, legal];
    const original = JSON.stringify(card);

    await service.pdf('51-26', false);
    await service.pdf('51-26', true);
    const [restricted, full] = jest.mocked(renderOrderPdf).mock.calls.map(([input]) => input);
    expect(restricted.notes).toBe('Обычное примечание договора');
    expect(full.notes).toBe('Обычное примечание договора · Юридическое примечание договора');
    expect(restricted.contracts[0].lines.map(item => [item.title, item.note])).toEqual([
      ['Скамья', 'Примечание: Обычное примечание позиции'], ['Скамья', undefined],
    ]);
    expect(full.contracts[0].lines[1].note).toBe('Примечание: Юридическое примечание позиции');
    expect(JSON.stringify(card)).toBe(original);
  });

  it('C310: услуга остаётся в листе, статус и счётчик включают только действующее проектирование', async () => {
    const tasks: Array<Record<string, unknown>> = [];
    const { service, card } = fixture('51-26', false, tasks);
    const contract = card.orders[0];
    const serviceLine = { ...contract.lines[0], title: 'Пуск', lineType: 'service', serviceId: new Types.ObjectId() };
    const assignedService = { ...serviceLine, id: String(new Types.ObjectId()), title: 'Монтаж' };
    const physical = { ...contract.lines[0], id: String(new Types.ObjectId()), title: 'Монтажная рама' };
    contract.lines = [serviceLine, assignedService, physical];
    tasks.push(
      { orderId: contract.id, incomeId: serviceLine.id, status: 'queue' },
      { orderId: contract.id, incomeId: assignedService.id, status: 'queue', assigneeId: new Types.ObjectId() },
      { orderId: contract.id, incomeId: physical.id, status: 'work' },
    );
    await service.pdf('51-26');
    const pdf = jest.mocked(renderOrderPdf).mock.calls[0][0];
    expect(pdf.summary).toContain('в проектировании 2');
    expect(pdf.contracts[0].lines.map(line => [line.title, line.designText])).toEqual([
      ['Пуск', undefined], ['Монтаж', 'Проектирование: в очереди · '], ['Монтажная рама', 'Проектирование: в работе'],
    ]);
  });

  it.each([false, true])('C310: печать B выбирает только свои задачи после переноса позиции (новая D в B: %s)', async hasOwnTask => {
    const tasks: Array<Record<string, unknown>> = [];
    const { service, card } = fixture('51-26', false, tasks);
    const contract = card.orders[0];
    const formerOrderId = new Types.ObjectId();
    const physical = contract.lines[0];
    const serviceLine = { ...physical, id: String(new Types.ObjectId()), title: 'Пуск', lineType: 'service' };
    contract.lines.push(serviceLine);
    if (hasOwnTask) tasks.push({ orderId: new Types.ObjectId(contract.id), incomeId: new Types.ObjectId(physical.id), status: 'queue' });
    tasks.push(
      { orderId: formerOrderId, incomeId: new Types.ObjectId(physical.id), status: 'work' },
      { orderId: formerOrderId, incomeId: new Types.ObjectId(serviceLine.id), status: 'queue' },
    );

    await service.pdf('51-26');
    const pdf = jest.mocked(renderOrderPdf).mock.calls[0][0];
    expect(pdf.summary).toContain(`в проектировании ${hasOwnTask ? 1 : 0}`);
    expect(pdf.contracts[0].lines.map(line => [line.title, line.designText])).toEqual([
      ['Скамья', hasOwnTask ? 'Проектирование: в очереди' : undefined], ['Пуск', undefined],
    ]);
  });

  it('C310: старая задача без orderId печатается только по единственной связи с датами без признака переноса', async () => {
    const tasks: Array<Record<string, unknown>> = [];
    const { service, card } = fixture('51-26', false, tasks);
    const contract = card.orders[0];
    const older = new Date('2026-04-01T10:00:00Z');
    const createdAt = new Date('2026-04-02T10:00:00Z');
    const newer = new Date('2026-04-03T10:00:00Z');
    const line = (title: string, updatedAt: Date, lineType = 'product') => ({
      ...contract.lines[0], id: String(new Types.ObjectId()), title, updatedAt, lineType,
    });
    const known = line('Скамья', older);
    const changed = line('Урна', newer);
    const ambiguous = line('Качели', older);
    const serviceLine = line('Пуск', older, 'service');
    contract.lines = [known, changed, ambiguous, serviceLine];
    tasks.push(...contract.lines.map(({ id }) => ({ incomeId: id, createdAt, status: 'queue' })));
    tasks.push({ orderId: new Types.ObjectId(), incomeId: ambiguous.id, status: 'cancelled' });

    await service.pdf('51-26');
    const pdf = jest.mocked(renderOrderPdf).mock.calls[0][0];
    expect(pdf.summary).toContain('в проектировании 1');
    expect(pdf.contracts[0].lines.map(line => [line.title, line.designText])).toEqual([
      ['Скамья', 'Проектирование: в очереди'], ['Урна', undefined], ['Качели', undefined], ['Пуск', undefined],
    ]);
  });
});

describe('C310: вкладка новых производственных заказов', () => {
  it('учитывает назначенную услугу, настоящее изделие и самостоятельную задачу', async () => {
    const orders = ['Услуга', 'Услуга с исполнителем', 'Изделие', 'Самостоятельная задача'].map(orderNo => ({
      _id: new Types.ObjectId(), orderNo, stage: 'new', createdAt: new Date(),
    }));
    const lines = orders.slice(0, 3).map((order, index) => ({
      _id: new Types.ObjectId(), orderId: order._id, lineType: index < 2 ? 'service' : 'product',
    }));
    const design = orders.map((order, index) => ({
      orderId: order._id, incomeId: lines[index]?._id, status: 'queue', assigneeId: index === 1 ? new Types.ObjectId() : undefined,
    }));
    const connection = { db: { collection: (name: string) => ({
      distinct: async () => name === 'designtasks' ? orders.map(order => order._id) : [], findOne: async () => null,
      find: () => ({ toArray: async () => name === 'designtasks' ? design : name === 'incomes' ? lines : [] }),
      aggregate: () => ({ toArray: async () => [] }),
    }) } };
    const model = { find: () => ({ lean: () => ({ exec: async () => orders }) }) };
    const orderService = { filters: () => ({ filter: {} }), byProduct: async () => undefined };
    const service = new ProductionOrdersService(connection as never, model as never, orderService as never, {} as never, {} as never);

    const result = await service.list({ filter: 'new' });
    expect(result.counts.fresh).toBe(1);
    expect(result.items.map(item => item.orderNos)).toEqual([['Услуга']]);
  });
});
