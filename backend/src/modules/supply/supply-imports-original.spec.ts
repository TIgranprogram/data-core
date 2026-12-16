import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { validateSync } from 'class-validator';
import { Types } from 'mongoose';
import { legalHash } from '../../common/legal/legal-utils';
import { SupplyImportArchiveDto, SupplyImportClassifyDto, type SupplyImportRegisterDto } from './dto-supply-imports';
import { businessKey } from './supply-imports-match';
import { readImports } from './supply-imports-read';
import { addQueue, importPage, newImportViews } from './supply-imports-views';
import type { SupplyImport } from './supply-imports.schema';
import { SupplyImportsService } from './supply-imports.service';

const companyId = String(new Types.ObjectId()), supplierId = String(new Types.ObjectId());
const companies = new Map([[companyId, 'А']]), suppliers = new Map([[supplierId, 'Б']]);
const source: SupplyImportRegisterDto = {
  kind: 'incoming-invoice', source: 'MAX', group: 'Группа', sourceId: 'a'.repeat(64), sha256: 'b'.repeat(64),
  companyId, supplierId, date: '2026-11-15', number: '1', currency: 'RUB', amount: 122,
  vatMode: 'included', vatRate: 22, vatAmount: 22, lines: [
    { title: 'Аренда', quantity: 1, unit: 'мес', price: 100, amount: 100 },
    { title: 'Доставка', quantity: 2, unit: 'рейс', price: 11, amount: 22 },
  ],
};

function row(patch: Partial<SupplyImportRegisterDto> = {}): SupplyImport {
  const input = { ...source, ...patch };
  return { _id: new Types.ObjectId(), createdAt: new Date(), input, sourceKey: legalHash([input.source, input.sourceId]),
    businessKey: businessKey(input), kinds: ['rent', 'delivery'], history: [] };
}

function views(queue: SupplyImport[], admin = true, hidden = new Set<string>(), invoices: object[] = []) {
  const result = newImportViews();
  addQueue(result, queue, invoices, new Map(), companies, suppliers, true, new Map(), admin, hidden);
  return result;
}

describe('C284 — подтверждение исторического оригинала', () => {
  it('требует буквального подтверждения и проверяет допустимые виды строк', () => {
    const version = 'a'.repeat(64);
    for (const confirmOriginal of [false, 'true', undefined]) {
      expect(validateSync(Object.assign(new SupplyImportArchiveDto(), { version, confirmOriginal }))).not.toHaveLength(0);
    }
    for (const kinds of [[], ['service', 'payment'], ['delivery', null], 'service']) {
      expect(validateSync(Object.assign(new SupplyImportClassifyDto(), { version, kinds }))).not.toHaveLength(0);
    }
    expect(validateSync(Object.assign(new SupplyImportClassifyDto(), {
      version, kinds: ['service', 'rent', 'delivery', 'goods', 'advance'],
    }))).toHaveLength(0);
  });

  it('отказывает до чтения БД при ограниченном доступе и без явного подтверждения', async () => {
    const service = new SupplyImportsService(null!, null!, null!, null!);
    const admin = { id: 'a', username: 'admin', role: 'admin' };
    const dto = { version: 'a'.repeat(64), confirmOriginal: true };
    await expect(service.confirmSource('a', dto, { ...admin, role: 'manager' }, null)).rejects.toThrow(ForbiddenException);
    await expect(service.confirmSource('a', dto, admin, {} as never)).rejects.toThrow(ForbiddenException);
    await expect(service.confirmSource('a', { ...dto, confirmOriginal: false }, admin, null)).rejects.toThrow(BadRequestException);
    expect(views([row()], false).log[0]).toMatchObject({ canClassify: false, canArchiveOriginal: false });
  });

  it('не подтверждает спорный источник, отсутствующую сторону и неполную классификацию', () => {
    const q = row();
    expect(views([q]).log[0]).toMatchObject({ canClassify: true, canArchiveOriginal: true });
    for (const bad of [row({ supplierId: companyId }), row({ supplierId: String(new Types.ObjectId()) }),
      row({ date: '2026-02-29' }), row({ issue: 'material' }), row({ amount: 123 }), row({ vatAmount: 21 }),
      row({ lines: source.lines!.map(l => ({ ...l, unit: ' ' })) }), row({ sha256: undefined }),
      { ...q, kinds: undefined }, { ...q, kinds: ['rent'] }, { ...q, kinds: ['rent', 'other'] },
      { ...q, sourceKey: 'c'.repeat(64) }, { ...q, businessKey: 'd'.repeat(64) }]) {
      expect(views([bad]).log[0].canArchiveOriginal).toBe(false);
    }
    const hidden = views([q], true, new Set([source.sha256!]));
    expect(hidden.review[0]).toMatchObject({ canArchiveOriginal: false, linkable: false });
  });

  it('после смены плательщика узнаёт другой скан по исходному ключу C169 без реквизитов чужой компании', async () => {
    const first = row(), neighbor = row({ number: '2', sourceId: 'd'.repeat(64), sha256: 'e'.repeat(64) });
    const moved = { intakeBusinessKey: first.businessKey, intakeSourceSha256: 'f'.repeat(64), payerCompanyId: String(new Types.ObjectId()) };
    const cursor = (items: object[]) => ({
      session() { return this; }, lean() { return this; }, setOptions() { return this; },
      select: jest.fn().mockReturnThis(), exec: async () => items,
    });
    const outside = cursor([moved]);
    const invoices = { find: jest.fn().mockReturnValueOnce(cursor([])).mockReturnValueOnce(outside) };
    const queue = { find: jest.fn().mockReturnValueOnce(cursor([first, neighbor])).mockReturnValueOnce(cursor([])) };
    const db = { db: { collection: (name: string) => ({
      findOne: async () => null,
      find: (filter: { isOurCompany?: unknown }) => ({
        toArray: async () => name !== 'organizations' ? [] : filter.isOurCompany === true
          ? [{ _id: companyId, name: 'А' }] : [{ _id: supplierId, name: 'Завод' }],
      }),
    }) } };
    const result = await readImports({ db, queue, invoices } as never,
      { id: 'a', username: 'admin', role: 'admin', organizationId: companyId }, null);
    expect(invoices.find.mock.calls[1][0].$or).toContainEqual({ intakeBusinessKey: { $in: [first.businessKey, neighbor.businessKey] } });
    expect(outside.select).toHaveBeenCalledWith(expect.stringContaining('+intakeBusinessKey'));
    expect(result.review[0]).toMatchObject({ canArchiveOriginal: false, linkable: false, retryable: false, existing: undefined });
    expect(result.review[1].canArchiveOriginal).toBe(true);
    expect(JSON.stringify(result)).not.toContain(moved.payerCompanyId);
    expect(JSON.stringify(result)).not.toContain(moved.intakeSourceSha256);
  });

  it('сверяет категории с содержимым, сохраняя кратность и порядок строк первички', () => {
    const first = row();
    const next = row({ sourceId: 'f'.repeat(64), lines: [...source.lines!].reverse() });
    const third = { ...row({ sourceId: 'e'.repeat(64) }), kinds: undefined };
    const conflict = views([first, next, third]);
    expect(conflict.review).toHaveLength(3);
    expect(conflict.review.every(r => !r.canArchiveOriginal && !r.linkable && r.reason?.includes('Противоречивые'))).toBe(true);
    next.kinds = ['delivery', 'rent'];
    const ok = views([first, next, third]);
    expect(ok.review[0].canArchiveOriginal).toBe(true);
    expect(ok.review[0].version).not.toBe(conflict.review[0].version);
    expect(ok.log[1].lines?.[0]).toMatchObject({ title: 'Доставка', kind: 'delivery' });
    expect(next.input.lines?.[0]).not.toHaveProperty('kind');
  });

  it('оставляет все появления в журнале без рабочих итогов и действий, показывает поздний конфликт по SHA', () => {
    const first = { ...row(), archivedOriginal: true, historicalReceived: true };
    const next = { ...row({ sourceId: 'f'.repeat(64) }), kinds: undefined };
    const result = views([first, next]);
    expect(importPage(result, {}).counts).toEqual({ all: 0, review: 0, duplicates: 0, log: 2 });
    for (const entry of result.log) {
      expect(entry).toMatchObject({ archivedOriginal: true, archivedOriginalId: String(first._id), historicalReceived: true,
        canClassify: false, canArchiveOriginal: false, retryable: false, linkable: false, historicalLinkable: false });
      expect(entry.receipt).toBeUndefined();
      expect(entry.payment).toBeUndefined();
    }
    const removed = { _id: new Types.ObjectId(), intakeSourceSha256: source.sha256, deletedAt: new Date() };
    const conflict = views([first], true, new Set(), [removed]);
    expect(conflict.review[0]).toMatchObject({ archivedOriginal: true, linkable: false, reason: expect.stringMatching(/появился счёт/) });
    expect(views([row()], true, new Set(), [removed]).log[0].canArchiveOriginal).toBe(false);
    const empty = { _id: new Types.ObjectId(), intakeBusinessKey: first.businessKey };
    expect(views([first], true, new Set(), [empty]).review[0]).toMatchObject({
      reason: expect.stringMatching(/появился счёт/), existingInvoiceId: undefined, existing: undefined,
    });
  });
});
