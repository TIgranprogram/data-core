import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { StockScope } from '../../common/stock-scope';
import type { SupplyImportRegisterDto } from './dto-supply-imports';
import { businessKey, compareImport, inputIssue, invoiceSnapshot, wholeInvoice } from './supply-imports-match';
import { addQueue, importPage, newImportViews } from './supply-imports-views';
import { verifiedReceipt } from './supply-imports-read';
import { intakeLineUid, prepareInvoiceIntake } from './supply-invoice-intake-values';
import { SupplyImportSchema } from './supply-imports.schema';
import { SupplyImportsService } from './supply-imports.service';

const now = new Date('2026-11-30T12:00:00Z');
const companyId = String(new Types.ObjectId()), supplierId = String(new Types.ObjectId());
const source: SupplyImportRegisterDto = {
  source: 'MAX', group: 'Группа 1', kind: 'incoming-invoice', sourceId: 'a'.repeat(64), sha256: 'b'.repeat(64),
  companyId, supplierId, number: '30/11-02', date: '2026-11-30', amount: 169000, currency: 'RUB',
  vatMode: 'included', vatRate: 22, vatAmount: 30475.41,
  lines: [92, 84, 84].map((quantity, i) => ({ title: 'Позиция ' + i, quantity, unit: 'шт', price: 650, amount: 650 * quantity })),
};
const header = {
  _id: new Types.ObjectId(), payerCompanyId: companyId, supplierId, date: now, no: source.number,
  amount: source.amount, currency: 'RUB', status: 'paid', version: 1,
};
const id = String(header._id);
const rows = source.lines!.map(l => ({ _id: new Types.ObjectId(), companyId, title: l.title, unit: l.unit,
  qty: l.quantity, status: 'received', receivedQty: l.quantity, priceHint: l.amount }));
const cards = new Map([['A', { _id: 'A', name: 'Позиция', categoryId: 'one' }], ['B', { _id: 'B', name: 'Другая', categoryId: 'two' }]]);
const scope: StockScope = { categoryIds: ['one'], noCategory: false, zones: [{ id: 'W', categoryIds: new Set(['one']),
  includeIds: new Set(), excludeIds: new Set(), noCategory: false }] };
const full = { ...header, vatMode: 'included', vatRate: 22, declaredVatAmount: 30475.41 };
const linkedRows = rows.map(r => ({ ...r, materialId: 'A' }));
const snapshot = () => invoiceSnapshot(full, linkedRows, cards, [], 'А', 'Завод');
const record = (input = source, linked = false) => ({
  _id: new Types.ObjectId(), createdAt: now, sourceKey: input.sourceId, input, businessKey: businessKey(input),
  invoiceId: linked ? header._id : undefined, history: [{ date: now, actor: 'admin', result: 'Проверен', digest: 'c'.repeat(64) }],
});
const companies = new Map([[companyId, 'А']]), suppliers = new Map([[supplierId, 'Завод']]);

describe('C284 — отдельный реестр источников', () => {
  function historical(input = source, fields: Record<string, unknown> = {}, positions = linkedRows, linked = false) {
    const invoice = { ...header, ...fields };
    const current = invoiceSnapshot(invoice, positions, cards, [], 'А', 'Завод');
    const views = newImportViews();
    addQueue(views, [{ ...record(input, linked), historicalVat: linked }], [invoice],
      new Map([[id, current]]), companies, suppliers, true, new Map());
    return views;
  }

  it('показывает НДС первички отдельно только после явного подтверждения, без распределения', () => {
    const input = { ...source, lines: [...source.lines!].reverse() };
    const { review, all, duplicates } = historical(input);
    expect(review[0]).toMatchObject({ historicalLinkable: true, linkable: false, existingInvoiceId: id });
    expect([...all, ...duplicates]).toHaveLength(0);
    const linked = historical(input, {}, linkedRows, true);
    expect(linked.all[0]).toMatchObject({ originalVat: { mode: 'included', rate: 22, amount: 30475.41 },
      vatAmount: null, calculatedVatAmount: null, reason: undefined });
    expect(linked.review).toHaveLength(0);
    expect(linked.log[0].originalVat).toEqual(linked.all[0].originalVat);
    expect(linked.all[0].lines.every(l => l.vat === null)).toBe(true);
    expect(input.lines.some(l => l.vat !== undefined)).toBe(false);
    expect(historical(input, { declaredVatAmount: 0 }, linkedRows, true).all).toHaveLength(0);
  });

  it('не заменяет записанный налог, неопределённую оплату, незавершённую приёмку и несовпадающие позиции', () => {
    for (const fields of [{ vatMode: 'none' }, { vatRate: 0 }, { declaredVatAmount: 0 },
      { declaredVatAmount: 30475.40 }, { financialLines: { [String(rows[0]._id)]: { declaredVatAmount: 10 } } },
      { status: 'cancelled' }, { status: 'draft' }, { deletedAt: now }, { paymentSnapshot: { amount: 1, lines: [] } }]) {
      expect(historical(source, fields).review[0]).toMatchObject({ historicalLinkable: false, linkable: false });
    }
    expect(historical(source, { vatRate: 20 }).review[0].reason).toContain('расходятся с оригиналом');
    for (const change of [{ status: 'ordered' }, { receivedQty: 91 }, { receivedQty: 93 }, { materialId: 'нет' },
      { title: 'другое' }, { unit: 'кг' }, { priceHint: 1 }]) {
      const positions = linkedRows.map((r, i) => i ? r : { ...r, ...change });
      expect(historical(source, {}, positions).review[0].historicalLinkable).toBe(false);
    }
    for (const input of [{ ...source, amount: 1 }, { ...source, vatAmount: 30475.42 },
      { ...source, lines: [source.lines![0], source.lines![1], source.lines![1]] },
      { ...source, lines: source.lines!.map(l => ({ ...l, article: 'чужой' })) },
      { ...source, issue: 'material' as const }]) {
      expect(historical(input).review[0].historicalLinkable).toBe(false);
    }
  });

  it('сверяет налог по итогу, когда НДС в документе не расписан по строкам', () => {
    const lines = [1, 2].map(n => ({ title: 'А' + n, amount: 1, quantity: 1, price: 1, unit: 'шт' }));
    const input = { ...source, lines, amount: 2, vatRate: 20, vatAmount: 0.33 };
    expect(inputIssue(input)).toBeUndefined();
    expect(inputIssue({ ...input, lines: lines.map(l => ({ ...l, vat: 0.17 })) })).toMatch(/НДС/);
  });

  it('два прочтения одного SHA с разными налогами, валютами или составом остаются на сверке', () => {
    const current = invoiceSnapshot(header, linkedRows, cards, [], 'А', 'Завод');
    const duplicates = (patch: Partial<SupplyImportRegisterDto>, linked = true) => {
      const inputs = [source, { ...source, sourceId: 'c'.repeat(64), group: 'Повтор', ...patch }];
      const views = newImportViews();
      addQueue(views, inputs.map(d => ({ ...record(d, linked), historicalVat: linked })),
        [header], new Map([[id, current]]), companies, suppliers, true, new Map());
      return views;
    };
    for (const patch of [{ vatRate: 20, vatAmount: 28166.67 }, { currency: 'EUR' }, { amount: 169001 },
      { lines: [source.lines![0], source.lines![1], source.lines![1]] }]) {
      for (const linked of [true, false]) {
        const views = duplicates(patch, linked);
        expect(views.all).toHaveLength(0);
        expect(views.review).toHaveLength(2);
        expect(views.review.every(r => !r.linkable && !r.historicalLinkable)).toBe(true);
      }
    }
    const same = duplicates({ lines: [...source.lines!].reverse() });
    expect(importPage(same, {}).counts).toEqual({ all: 1, review: 0, duplicates: 0, log: 2 });
  });

  it('пилот 30/11-02 оплачен и принят, но без НДС и трёх materialId остаётся на сверке', () => {
    const before = JSON.stringify([header, rows]);
    expect(inputIssue(source)).toBeUndefined();
    const current = invoiceSnapshot(header, rows, cards, [], 'А', 'Завод');
    const views = newImportViews();
    addQueue(views, [record()], [header], new Map([[id, current]]), companies, suppliers, true, new Map());
    expect(importPage(views, {}).counts).toEqual({ all: 0, review: 1, duplicates: 0, log: 1 });
    expect(views.review[0]).toMatchObject({ existingInvoiceId: id, linkable: false, retryable: false,
      vatAmount: 30475.41, existing: { amount: 169000, paidAmount: 169000, receivedQty: 260, remainingQty: 0,
        vatAmount: null, calculatedVatAmount: null } });
    expect(views.review[0].reason).toMatch(/номенклатуры у позиций счёта: 1, 2, 3.*НДС.*строкам оригинала: 1, 2, 3/);
    expect(views.review[0].reason).not.toContain('Позиции не совпадают');
    expect(JSON.stringify([header, rows])).toBe(before);
  });

  it('отделяет НДС одной строки от состава и не снимает блокировку при одинаковых позициях', () => {
    const current = snapshot();
    current.lines[1].vatRate = 10;
    const reason = compareImport(source, current);
    expect(reason).toBe('Расходится НДС по строкам оригинала: 2');
    current.lines[1].title = current.lines[2].title;
    const twins = { ...source, lines: [source.lines![0], source.lines![2], source.lines![2]] };
    expect(compareImport(twins, current)).toBe('Расходится НДС по строкам оригинала: 3');
    current.lines[0].quantity++;
    expect(compareImport(twins, current)).toMatch(/Позиции.*НДС/);
  });

  it('конфликт снимка старой оплаты оставляет только сверку и журнал, приход недоступен', () => {
    const current = invoiceSnapshot({ ...full, paymentSnapshot: { amount: 169000, lines: [] } }, linkedRows, cards, [], 'А', 'Завод');
    const views = newImportViews();
    addQueue(views, [record(source, true)], [full], new Map([[id, current]]), companies, suppliers, true, new Map());
    expect(importPage(views, {}).counts).toEqual({ all: 0, review: 1, duplicates: 0, log: 1 });
    expect(views.review[0]).toMatchObject({ linkable: false, reason: expect.stringMatching(/Старая оплата/) });
  });

  it('C169 восстанавливает количество до приёмки и отклоняет подмену реквизитов и фактической суммы', () => {
    const uid = 'c284-verified';
    const file = String(new Types.ObjectId());
    const data = prepareInvoiceIntake({
      uid, fileId: file, sourceSha256: source.sha256!, supplierId, payerCompanyId: companyId, no: source.number!,
      date: source.date!, currency: 'RUB', gross: 169000, vatMode: 'included', vatRate: 22, vatAmount: 30475.41,
      lines: source.lines!.map((l, i) => ({ rowKey: String(i), title: l.title, unit: l.unit, qty: l.quantity, unitPrice: l.price, amount: l.amount })),
    });
    const inv = { ...full, intakeUid: uid, intakePayloadHash: data.payloadHash, intakeBusinessKey: data.businessKey,
      fileIds: [file], intakeSourceSha256: source.sha256,
      intakeLines: linkedRows.map((r, i) => ({ requestId: r._id, rowKey: String(i) })),
      financialLines: Object.fromEntries(linkedRows.map(r => [String(r._id), { sourceUnitPrice: 650, sourceLineAmount: r.priceHint }])),
    };
    const original = linkedRows.map((r, i) => ({ ...r, supplierId, invoiceNo: inv.no, invoiceDate: inv.date,
      qty: r.qty - 10, receiptOrderedQty: r.qty, receivedQty: 10, status: 'ordered', clientUid: intakeLineUid(uid, String(i)) }));
    const verify = (changes: object) => {
      const current = original.map((r, i) => i ? r : { ...r, ...changes });
      const snap = invoiceSnapshot(inv, current, cards, [], 'А', 'Завод');
      return verifiedReceipt(inv, current, snap, new Map([[file, source.sha256!]]));
    };
    expect(verify({})).toBe(true);
    for (const change of [{ invoiceNo: 'Другой' }, { invoiceDate: new Date(0) }, { priceHint: 1 }, { priceHint: undefined },
      { supplierId: 'other' }, { companyId: 'other' }, { status: 'cancelled' }, { receiptOrderedQty: 91 }]) {
      expect(verify(change)).toBe(false);
    }
  });

  it('количество до частичной приёмки, частичная оплата и отдельные остатки', () => {
    const lines = linkedRows.map(r => ({ ...r, qty: r.qty - 1, receivedQty: 1, receiptOrderedQty: r.qty, status: 'ordered' }));
    const current = invoiceSnapshot({ ...full, paymentAccountingVersion: 1, status: 'issued' }, lines, cards,
      [{ state: 'active', amount: 10000, sourceAmount: 10000 }, { state: 'voided', amount: 50, sourceAmount: 50 }], 'А', 'Завод');
    expect(current).toMatchObject({ receivedQty: 3, remainingQty: 257, amount: 169000, paidAmount: 10000, balance: 159000 });
    expect(compareImport(source, current)).toBeUndefined();
    expect(compareImport({ ...source, vatAmount: 30475.40 }, current)).toMatch(/НДС/);
    expect(compareImport({ ...source, lines: source.lines!.map(l => ({ ...l, article: 'Другой' })) }, current)).toMatch(/Позиции/);
    expect(compareImport({ ...source, lines: [source.lines![0], source.lines![1], source.lines![1]] }, current)).toMatch(/Позиции/);
    expect(compareImport({ ...source, lines: [...source.lines!].reverse() }, current)).toBeUndefined();
  });

  it('не показывает даже счётчик или строки чужих складов и проверяет каждую компанию', () => {
    expect(wholeInvoice(header, linkedRows, cards, scope)).toBe(true);
    expect(wholeInvoice(header, [...linkedRows, { materialId: 'B' }], cards, scope)).toBe(false);
    expect(wholeInvoice(header, [...linkedRows, { companyId: 'other' }], cards, null)).toBe(false);
    expect(wholeInvoice(header, [], cards, scope)).toBe(false);
    const views = newImportViews();
    addQueue(views, [record()], [header], new Map(), companies, suppliers, false, new Map());
    expect(importPage(views, {}).counts).toEqual({ all: 0, review: 0, duplicates: 0, log: 0 });
  });

  it('отказывает до чтения БД при ограниченном складе, чужой компании, машинном ключе и отсутствии денег', async () => {
    const service = new SupplyImportsService(null!, null!, null!, null!);
    const admin = { id: 'a', username: 'admin', role: 'admin' };
    await expect(service.register(source, admin, scope)).rejects.toThrow(ForbiddenException);
    await expect(service.register(source, { ...admin, organizationId: 'other' }, null)).rejects.toThrow(ForbiddenException);
    await expect(service.list({}, { ...admin, role: 'user' }, null)).rejects.toThrow(ForbiddenException);
    await expect(service.list({}, { ...admin, keyScope: {} as never }, null)).rejects.toThrow(ForbiddenException);
  });

  it('ключ включает плательщика, конкурирующий файл и архив исключают привязку', () => {
    expect(businessKey(source)).not.toBe(businessKey({ ...source, companyId: 'other' }));
    const views = newImportViews();
    addQueue(views, [record(), record({ ...source, sha256: 'd'.repeat(64) })], [header], new Map([[id, snapshot()]]),
      companies, suppliers, true, new Map());
    expect(views.review).toHaveLength(2);
    expect(views.duplicates).toHaveLength(0);
    const archive = newImportViews();
    addQueue(archive, [record()], [{ ...header, deletedAt: now }], new Map(), companies, suppliers, true, new Map());
    expect(archive.review[0]).toMatchObject({ retryable: false, reason: expect.stringMatching(/архиве/) });
  });

  it('одно подтверждение на счёт, все появления в журнале, фильтры и выбор через страницы', () => {
    const views = newImportViews();
    const repeated = { ...source, sourceId: 'e'.repeat(64), group: 'Группа 2' };
    addQueue(views, [record(source, true), record(repeated, true)], [header], new Map([[id, snapshot()]]),
      companies, suppliers, true, new Map());
    expect(importPage(views, {}).counts).toEqual({ all: 1, review: 0, duplicates: 0, log: 2 });
    expect(importPage(views, { group: repeated.group, number: '30/', companyId, supplier: 'ЗАВ', source: 'MAX',
      from: source.date, to: source.date, receipt: 'received', payment: 'paid' }).total).toBe(1);
    expect(importPage(views, { receipt: 'pending' }).total).toBe(0);
    views.all.push({ ...views.all[0], id: 'other' });
    expect(importPage(views, { limit: '1' }).items).toHaveLength(1);
    expect(importPage(views, { limit: '1', selection: '1' }).items).toEqual([
      { id, version: snapshot().version }, { id: 'other', version: snapshot().version },
    ]);
  });
});

it('C284 · без autoIndex требует уникальный индекс источника до старта и не скрывает ошибку создания', async () => {
  const createIndexes = jest.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Индекс недоступен'));
  const service = new SupplyImportsService(null!, { createIndexes } as never, null!, null!);
  expect(SupplyImportSchema.indexes()).toContainEqual([{ sourceKey: 1 }, expect.objectContaining({ unique: true })]);
  await service.onModuleInit();
  expect(createIndexes).toHaveBeenCalledTimes(1);
  await expect(service.onModuleInit()).rejects.toThrow('Индекс недоступен');
});
