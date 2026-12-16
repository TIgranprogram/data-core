import { SupplyImportsService } from './supply-imports.service';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';
import { ConfirmTokenGuard } from '../../common/guards/confirm-token.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SupplyController } from './supply.controller';
import { SupplyService } from './supply.service';
import { SupplierExcelService } from './supplier-excel.service';
import { SupplierCatalogService } from './supplier-catalog.service';
import { SupplyInvoiceService } from './supply-invoice.service';

/** HTTP-контракт контроллера и реальный get() счёта на моделях в памяти. */
describe('Снабжение: HTTP-контракт без Mongo', () => {
  let app: INestApplication;
  let invoices: SupplyInvoiceService;
  let lines: Array<Record<string, unknown>>;
  const invId = new Types.ObjectId();
  const lineId = new Types.ObjectId();
  const chain = (value: unknown) => ({ lean: () => ({ exec: async () => value }) });
  const visibleRequest = {
    id: String(lineId), title: 'Труба', qty: 3,
    invoiceId: String(invId), invoiceNo: 'С-14', invoiceDeliveryDate: '2026-11-30T00:00:00.000Z',
  };
  const fullRequest = { ...visibleRequest, invoiceAmount: 75, invoiceNote: 'Примечание к счёту' };
  const invoice = { _id: invId, status: 'issued', amount: 75, note: 'Доставка через проходную', fileIds: [] };
  const supply = {
    list: () => ({ items: [fullRequest], total: 1, page: 1, limit: 20 }),
    assertRequest: async () => undefined,
    dropUnchanged: async (_id: string, body: object) => body,
    update: jest.fn(async (_id: string, body: object) => body),
    restoreText: jest.fn(async (_id: string, field: string, body: { value: string | null }) => ({ [field]: body.value })),
    remove: jest.fn(async (id: string) => ({ id, deleted: true })),
  };

  beforeAll(async () => {
    invoices = new SupplyInvoiceService(
      { db: { collection: () => ({ findOne: async () => null, find: () => ({ toArray: async () => [] }) }) } } as never,
      { findOne: () => chain(invoice) } as never,
      {} as never,
      { byInvoice: async () => lines } as never,
      {} as never, {} as never,
    );
    const module = await Test.createTestingModule({
      controllers: [SupplyController],
      providers: [
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: SupplyService, useValue: supply },
        { provide: SupplyImportsService, useValue: {} },
        { provide: SupplierExcelService, useValue: {} },
        { provide: SupplierCatalogService, useValue: {} },
        { provide: SupplyInvoiceService, useValue: invoices },
      ],
    }).overrideGuard(ConfirmTokenGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication();
    app.use((req: { headers: { 'x-test-role'?: string }; user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { id: String(new Types.ObjectId()), role: req.headers['x-test-role'] ?? 'admin' };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  });

  it('correct-supplier requires admin and strict explicit confirmation', async () => {
    const path = `/supply/invoices/${invId}/correct-supplier`;
    const body = { supplierId: String(new Types.ObjectId()), version: 0, reason: 'Ошибка реквизитов', confirmed: true };
    for (const role of ['manager', 'accountant', 'director', 'user']) {
      await request(app.getHttpServer()).post(path).set('x-test-role', role).send(body).expect(403);
    }
    for (const patch of [{ confirmed: false }, { confirmed: 'true' }, { confirmed: undefined }, { version: undefined },
      { version: '0' }, { reason: '   ' }, { supplierId: 'bad' }, { duplicateReason: 'Дубль' }]) {
      await request(app.getHttpServer()).post(path).send({ ...body, ...patch }).expect(400);
    }
  });

  beforeEach(() => {
    lines = [{ _id: lineId, invoiceId: invId, qty: 3, priceHint: 75, status: 'ordered' }];
    supply.update.mockClear();
    supply.restoreText.mockClear();
    supply.remove.mockClear();
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await app?.close(); });

  it.each([['user', false], ['manager', true], ['accountant', true], ['director', true], ['admin', true]] as const)(
    'GET /supply/requests сохраняет пагинацию и применяет денежные права роли %s',
    async (role, canSeeMoney) => {
      const { body } = await request(app.getHttpServer()).get('/supply/requests').set('x-test-role', role).expect(200);
      expect(body).toEqual({ items: [canSeeMoney ? fullRequest : visibleRequest], total: 1, page: 1, limit: 20 });
    },
  );

  it.each(['2026-11-27', null])('PATCH заявки принимает плановую дату %s от менеджера', async neededBy => {
    await request(app.getHttpServer()).patch(`/supply/requests/${lineId}`).set('x-test-role', 'manager')
      .send({ neededBy }).expect(200);
    expect(supply.update).toHaveBeenCalledWith(String(lineId), { neededBy }, expect.objectContaining({ role: 'manager', id: expect.any(String) }));
  });

  it('PATCH заявки отклоняет несуществующую дату', async () => {
    await request(app.getHttpServer()).patch(`/supply/requests/${lineId}`).set('x-test-role', 'manager')
      .send({ neededBy: '2026-02-30' }).expect(400);
    expect(supply.update).not.toHaveBeenCalled();
  });

  it.each([['restore-note', 'notes'], ['restore-delivery-note', 'deliveryNote']])('PATCH %s доступен менеджеру с явным null и закрыт наблюдателю', async (route, field) => {
    const path = `/supply/requests/${lineId}/${route}`;
    const change = { expected: 'Текущее', value: null };
    await request(app.getHttpServer()).patch(path).set('x-test-role', 'user').send(change).expect(403);
    await request(app.getHttpServer()).patch(path).set('x-test-role', 'manager').send(change).expect(200);
    expect(supply.restoreText).toHaveBeenCalledTimes(1);
    expect(supply.restoreText).toHaveBeenCalledWith(String(lineId), field, change, null, expect.objectContaining({ userId: expect.any(String) }));
  });

  it.each([{ value: null }, { expected: null }, { expected: null, value: null, qty: 7 }])(
    'возврат примечания требует оба поля и отклоняет другие поля: %j', async change => {
      await request(app.getHttpServer()).patch(`/supply/requests/${lineId}/restore-note`).set('x-test-role', 'manager')
        .send(change).expect(400);
      expect(supply.restoreText).not.toHaveBeenCalled();
    },
  );

  it.each([{ value: null }, { expected: null, value: 'x'.repeat(301) }, { expected: null, value: null, field: 'qty' }])(
    'возврат поля «Доставка» валидирует значение и отклоняет другие поля: %j', async change => {
      await request(app.getHttpServer()).patch(`/supply/requests/${lineId}/restore-delivery-note`).set('x-test-role', 'manager')
        .send(change).expect(400);
      expect(supply.restoreText).not.toHaveBeenCalled();
    },
  );

  it('удаление заявки доступно администратору, даже подтверждённый менеджер не может удалить', async () => {
    const path = `/supply/requests/${lineId}`;
    for (const role of ['manager', 'user', 'director', 'accountant']) {
      await request(app.getHttpServer()).delete(path).set('x-test-role', role).set('X-Confirm-Token', 'confirmed').expect(403);
    }
    await request(app.getHttpServer()).delete(path).set('x-test-role', 'admin').expect(200);
    expect(supply.remove).toHaveBeenCalledTimes(1);
  });

  it('GET /supply/invoices/:id возвращает unitPrice и lineAmount: unitPrice × qty = lineAmount', async () => {
    const { body } = await request(app.getHttpServer()).get(`/supply/invoices/${invId}`).expect(200);
    expect(body.requests[0]).toMatchObject({ qty: 3, priceHint: 75, unitPrice: 25, lineAmount: 75 });
    expect(body.requests[0].unitPrice * body.requests[0].qty).toBe(body.requests[0].lineAmount);
    expect(lines[0]).not.toHaveProperty('unitPrice');
  });

  it('GET /supply/invoices/:id скрывает сумму строки и сохраняет метаданные счёта для наблюдателя', async () => {
    const { body } = await request(app.getHttpServer()).get(`/supply/invoices/${invId}`).set('x-test-role', 'user').expect(200);
    expect(body).toMatchObject({ id: String(invId), note: invoice.note, requests: [{ qty: 3 }] });
    expect(body).not.toHaveProperty('amount');
    for (const key of ['lineAmount', 'unitPrice', 'priceHint']) expect(body.requests[0]).not.toHaveProperty(key);
  });

  it('GET округляет unitPrice до копеек, но не меняет сумму строки', async () => {
    lines[0].priceHint = 100;
    const { body } = await request(app.getHttpServer()).get(`/supply/invoices/${invId}`).expect(200);
    expect(body.requests[0]).toMatchObject({ qty: 3, unitPrice: 33.33, lineAmount: 100 });
  });

  it.each([0, -1])('GET при qty=%s не делит на ноль/отрицательное количество', async (qty) => {
    lines[0].qty = qty;
    const { body } = await request(app.getHttpServer()).get(`/supply/invoices/${invId}`).expect(200);
    expect(body.requests[0]).toMatchObject({ unitPrice: null, lineAmount: 75 });
  });

  it('PATCH строки принимает необязательный дробный qty с whitelist', async () => {
    jest.spyOn(invoices, 'assertWhole').mockResolvedValue();
    const update = jest.spyOn(invoices, 'updateLine').mockResolvedValue({ amount: 25 } as never);
    await request(app.getHttpServer()).patch(`/supply/invoices/${invId}/lines/${lineId}`)
      .send({ qty: 2.5, unitPrice: 10 }).expect(200);
    expect(update).toHaveBeenCalledWith(String(invId), String(lineId), { qty: 2.5, unitPrice: 10 },
      expect.any(String), expect.objectContaining({ role: 'admin' }), false, undefined);
  });

  it('PATCH включает режим черновика через query, сохраняя whitelist тела', async () => {
    jest.spyOn(invoices, 'assertWhole').mockResolvedValue();
    const update = jest.spyOn(invoices, 'updateLine').mockResolvedValue({ amount: 25 } as never);
    const path = `/supply/invoices/${invId}/lines/${lineId}`;
    const body = { qty: 2.5, unitPrice: 10 };
    await request(app.getHttpServer()).patch(path).query({ draftVersion: '7' }).send(body).expect(200);
    expect(update).toHaveBeenCalledWith(String(invId), String(lineId), body,
      expect.any(String), expect.objectContaining({ role: 'admin' }), false,
      { version: 7, scope: null, fieldScope: expect.stringMatching(/^user:/) });

    await request(app.getHttpServer()).patch(path).query({ draftVersion: '-1' }).send(body).expect(400);
    await request(app.getHttpServer()).patch(path).send({ ...body, draftVersion: 7 }).expect(400);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, '2'])('PATCH строки отклоняет qty=%s на уровне DTO', async (qty) => {
    const update = jest.spyOn(invoices, 'updateLine');
    await request(app.getHttpServer()).patch(`/supply/invoices/${invId}/lines/${lineId}`)
      .send({ qty, unitPrice: 10 }).expect(400);
    expect(update).not.toHaveBeenCalled();
  });
});
