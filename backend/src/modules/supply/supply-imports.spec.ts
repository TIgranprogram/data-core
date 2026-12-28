import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { StockScope } from '../../common/stock-scope';
import type { SupplyImportRegisterDto } from './dto-supply-imports';
import { businessKey, classifiedInvoice, compareImport, historicalVatCheck, inputIssue, invoiceSnapshot,
  sourceFacts, wholeInvoice } from './supply-imports-match';
import { addQueue, importPage, nativeImport, newImportViews } from './supply-imports-views';
import { visibleImportHistory } from './supply-imports-history';
import { readImports, verifiedReceipt } from './supply-imports-read';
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
  it('readImports раскрывает поля сверки MAX только администратору без ограничений и ключа', async () => {
    const admin = { id: 'a', username: 'admin', role: 'admin' };
    const entry = record();
    function query(values: unknown[]) {
      return {
        session() { return this; }, lean() { return this; }, select() { return this; },
        setOptions() { return this; }, exec: async () => values,
      };
    }
    const models = {
      db: { db: { collection: (name: string) => ({
        findOne: async () => null,
        find: (filter: { isOurCompany?: boolean }) => ({
          toArray: async () => name !== 'organizations' ? [] : filter.isOurCompany === true
            ? [{ _id: companyId, name: 'А' }] : [{ _id: supplierId, name: 'Завод' }],
        }),
      }) } },
      invoices: { find: () => query([]) },
      queue: { find: (filter: object) => query('input.sha256' in filter ? [] : [entry]) },
    } as unknown as Parameters<typeof readImports>[0];
    const log = async (user: Parameters<typeof readImports>[1]) =>
      importPage(await readImports(models, user, null), { view: 'log' }).items;
    expect(await log(admin)).toMatchObject([{ sha256: source.sha256, sourceId: source.sourceId, supplierId }]);
    for (const items of [await log({ ...admin, keyScope: { access: 'full' } }),
      await log({ ...admin, role: 'manager' }), await log({ ...admin, organizationId: companyId })]) {
      expect(items).toHaveLength(1);
      for (const field of ['sha256', 'sourceId', 'supplierId']) expect(items[0]).not.toHaveProperty(field);
    }
    expect((await readImports(models, admin, scope)).log).toHaveLength(0);
  });

  it('C371 · одноимённые поставщики разделены до счётчиков, пагинации и выбора всех строк', () => {
    const views = newImportViews();
    const other = String(new Types.ObjectId());
    for (const owner of [other, supplierId]) {
      const invoice = { ...full, _id: new Types.ObjectId(), supplierId: owner, createdAt: now };
      nativeImport(views, invoice, invoiceSnapshot(invoice, linkedRows, cards, [], 'А', 'ООО «СТИЛМАН»'));
    }
    const names = new Map([[supplierId, 'ООО «СТИЛМАН»']]);
    addQueue(views, [record()], [], new Map(), companies, names, true, new Map());
    const page = importPage(views, { supplierId, view: 'log', limit: '1' });
    expect(page.counts).toMatchObject({ log: 2, review: 1, all: 1 });
    expect(page.items).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain(supplierId);
    expect(importPage(views, { supplierId: other, view: 'review' }).total).toBe(0);
    expect(importPage(views, { supplierId, selection: '1' }).items).toEqual([
      { id: views.all[1].id, version: views.all[1].version },
    ]);
    expect(importPage(views, { supplier: ' ооо  "стилман" ' }).total).toBe(2);
    expect(importPage(views, { supplierId, supplier: 'Русхимсеть' }).total).toBe(0);
    expect(importPage(views, {}).total).toBe(2);
  });

  function historical(input = source, fields: Record<string, unknown> = {}, positions = linkedRows, linked = false) {
    const invoice = { ...header, ...fields };
    const current = invoiceSnapshot(invoice, positions, cards, [], 'А', 'Завод');
    const views = newImportViews();
    addQueue(views, [{ ...record(input, linked), historicalVat: linked }], [invoice],
      new Map([[id, current]]), companies, suppliers, true, new Map());
    return views;
  }

  it('отдаёт идентификаторы MAX только в журнале сверки, не в выборе и не в других списках', () => {
    const views = newImportViews();
    addQueue(views, [record(source, false)], [], new Map(), companies, suppliers, true, new Map(),
      false, new Set(), new Set(), true);
    expect(importPage(views, { view: 'log' }).items[0]).toMatchObject({
      sha256: source.sha256, sourceId: source.sourceId, supplierId,
    });
    expect(views.review).toHaveLength(1);
    for (const row of [views.review[0], importPage(views, { view: 'log', selection: '1' }).items[0],
      historical().log[0]]) {
      expect(row).not.toHaveProperty('sha256');
      expect(row).not.toHaveProperty('sourceId');
      expect(row).not.toHaveProperty('supplierId');
    }
  });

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

  it('сохраняет явный режим без НДС только при пустых налоговых полях и полной оплате и приёмке', () => {
    const input = { ...source, vatMode: 'none' as const, vatRate: 0, vatAmount: 0 };
    expect(historical(input).review[0]).toMatchObject({ historicalLinkable: true, linkable: false });
    expect(historical(input, {}, linkedRows, true).all[0]).toMatchObject({
      originalVat: { mode: 'none', rate: 0, amount: 0 }, vatAmount: null, calculatedVatAmount: null,
    });
    for (const fields of [{ status: 'draft' }, { status: 'issued' }, { vatMode: 'included' }, { vatRate: 0 },
      { declaredVatAmount: 0 }, { financialLines: { [String(rows[0]._id)]: { declaredVatAmount: 0 } } }]) {
      expect(historical(input, fields).review[0].historicalLinkable).toBe(false);
    }
    for (const fields of [{ vatMode: undefined }, { vatRate: 22 }, { vatAmount: 1 }]) {
      expect(historical({ ...input, ...fields }).review[0].historicalLinkable).toBe(false);
    }
  });

  it('не заменяет записанный налог, неопределённую оплату, незавершённую приёмку и несовпадающие позиции', () => {
    for (const fields of [{ vatMode: 'none' }, { vatRate: 0 }, { declaredVatAmount: 0 },
      { declaredVatAmount: 30475.40 }, { financialLines: { [String(rows[0]._id)]: { declaredVatAmount: 10 } } },
      { status: 'cancelled' }, { status: 'draft', no: '' }, { deletedAt: now }, { paymentSnapshot: { amount: 1, lines: [] } }]) {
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

  it('разрешает отдельный исторический НДС у полученного черновика с номером, без изменения оплаты', () => {
    const draft = { ...header, status: 'draft' };
    const views = historical(source, draft);
    expect(views.review[0]).toMatchObject({ historicalLinkable: true, linkable: false, payment: 'unpaid',
      existing: { status: 'draft', vatAmount: null, paidAmount: 0, receivedQty: 260 } });
    const confirmed = historical(source, draft, linkedRows, true);
    expect(confirmed.all[0]).toMatchObject({ status: 'draft', originalVat: { amount: 30475.41 },
      vatAmount: null, calculatedVatAmount: null, payment: 'unpaid', balance: 169000 });
    for (const fields of [{ no: '№' }, { intakeUid: 'c169' }, { vatMode: 'none' }, { declaredVatAmount: 0 }]) {
      expect(historical(source, { ...draft, ...fields }).review[0].historicalLinkable).toBe(false);
    }
    const partial = linkedRows.map((r, i) => i ? r : { ...r, receivedQty: r.qty - 1 });
    expect(historical(source, draft, partial).review[0].historicalLinkable).toBe(false);
  });

  it('принимает только точный внутренний СКЛ без артикула поставщика в смешанном счёте', () => {
    const kinds = ['goods', 'service', 'goods'];
    const check = (material = {}, request = {}, article?: string) => {
      const current = invoiceSnapshot(full, [linkedRows[0], rows[1], { ...linkedRows[2], materialId: 'B', ...request }],
        new Map<string, Record<string, unknown>>([['A', cards.get('A')!], ['B', { ...cards.get('B')!, name: 'Позиция 2', article: 'СКЛ-2026-123', unit: 'шт', ...material }]]),
        [], 'А', 'Завод');
      const input = { ...source, lines: source.lines!.map((l, i) => i === 2 ? { ...l, article } : l) };
      return compareImport(input, classifiedInvoice(input, current, kinds));
    };
    expect(check()).toBeUndefined();
    for (const card of [{ article: 'X-123' }, { name: 'Позиция 3' }, { name: 'Иное', invoiceName: 21 },
      { unit: 'компл' }, { unit: 5 }, { deletedAt: now }, { colors: ['Красный'] }]) expect(check(card)).toBeTruthy();
    expect(check({}, { color: 'Синий' })).toBeTruthy();
    expect(check({}, { article: 'Внешний' })).toBeTruthy();
    expect(check({}, {}, 'Внешний')).toBeTruthy();
  });

  it.each(['service', 'advance', 'rent', 'delivery'])('сверяет %s без карточки рядом с товаром, не меняет снимок', kind => {
    const positions = [linkedRows[2], rows[1], linkedRows[0]];
    const kinds = ['goods', kind, 'goods'];
    const current = invoiceSnapshot(full, positions, cards, [], 'А', 'Завод');
    const before = JSON.stringify(current);
    const classified = classifiedInvoice(source, current, kinds);
    expect(compareImport(source, classified)).toBeUndefined();
    expect(classified.lines[1]).toMatchObject({ kind, sourceLine: 2, materialId: undefined });
    expect(classified.lines[0]).toMatchObject({ kind: 'goods', sourceLine: 3, materialId: 'A' });
    expect(JSON.stringify(current)).toBe(before);
    for (const invalid of [undefined, [], ['goods', kind], ['goods', 'goods', 'goods'],
      ['goods', 'unknown', 'goods'], ['goods', 'goods', kind]]) {
      expect(compareImport(source, classifiedInvoice(source, current, invalid))).toMatch(/номенклатуры/);
    }
  });

  it('сохраняет строгую сверку сторон, реквизитов и карточек, включая ранее удалённую и C169', () => {
    const positions = [rows[0], ...linkedRows.slice(1)];
    const kinds = ['service', 'goods', 'goods'];
    const current = invoiceSnapshot(full, positions, cards, [], 'А', 'Завод');
    for (const change of [{ companyId: 'другая' }, { supplierId: 'другой' }, { date: '2026-10-10' },
      { number: '1' }, { vatAmount: 0 }, { currency: 'EUR' }, { amount: 1 }]) {
      const input = { ...source, ...change };
      expect(compareImport(input, classifiedInvoice(input, current, kinds))).toBeTruthy();
    }
    for (const change of [{ article: 'А-2' }, { unit: 'кг' }, { title: 'товар' }, { qty: 1 },
      { priceHint: 1 }, { materialId: 'другая' }, { supplierId: 'нет' }]) {
      const inv = invoiceSnapshot(full, [{ ...positions[0], ...change }, ...positions.slice(1)], cards, [], 'А', 'Завод');
      expect(compareImport(source, classifiedInvoice(source, inv, kinds))).toBeTruthy();
    }
    const removed = new Map([['A', { name: 'Позиция', deletedAt: now }]]);
    for (const inv of [invoiceSnapshot(full, positions, removed, [], 'А', 'Завод'),
      invoiceSnapshot({ ...full, intakeUid: 'c169' }, positions, cards, [], 'А', 'Завод'),
      invoiceSnapshot({ ...full, paymentSnapshot: { amount: 10, lines: [] } }, positions, cards, [], 'А', 'Завод')]) {
      expect(compareImport(source, classifiedInvoice(source, inv, kinds))).toBeTruthy();
    }
  });

  it('не игнорирует несовместимый вид строки в C169 и при отдельной доставке', () => {
    const kinds = ['service', 'goods', 'goods'];
    const native = invoiceSnapshot({ ...full, intakeUid: 'c169' }, linkedRows, cards, [], 'А', 'Завод');
    expect(compareImport(source, classifiedInvoice(source, native))).toBeUndefined();
    expect(compareImport(source, classifiedInvoice(source, native, ['goods', 'goods', 'goods']))).toBeUndefined();
    expect(compareImport(source, classifiedInvoice(source, native, kinds))).toMatch(/вид строки/);
    const delivery = invoiceSnapshot({ ...full, deliveryAmount: 100 }, linkedRows, cards, [], 'А', 'Завод');
    expect(classifiedInvoice(source, delivery, kinds).reason).toMatch(/отдельную доставку/);
    const changed = snapshot();
    changed.reason = 'Не прошла сверка квитанции';
    expect(classifiedInvoice(source, changed, kinds).reason).toMatch(/квитанции.*вид строки/);
  });

  it('сверяет повторы взаимно однозначно и привязывает вид к позиции, независимо от порядка', () => {
    const twins = { ...source, lines: [source.lines![0], source.lines![1], source.lines![1]] };
    const kinds = ['goods', 'service', 'goods'];
    const positions = [linkedRows[0], { ...linkedRows[2], title: rows[1].title }, rows[1]];
    const current = invoiceSnapshot(full, positions, cards, [], 'А', 'Завод');
    const classified = classifiedInvoice(twins, current, kinds);
    expect(compareImport(twins, classified)).toBeUndefined();
    expect(classified.lines.map(l => l.sourceLine)).toEqual([1, 3, 2]);
    expect(compareImport(twins, classifiedInvoice(twins, current, ['goods', 'service', 'service']))).toBeTruthy();
    const reversed = { ...twins, lines: [...twins.lines].reverse() };
    expect(sourceFacts(twins, kinds)).toBe(sourceFacts(reversed, [...kinds].reverse()));
    expect(sourceFacts(twins, kinds)).not.toBe(sourceFacts(twins, ['service', 'goods', 'goods']));
  });

  it('для услуги в полученном черновике допускает только пропуск налога, без переноса по строкам', () => {
    const draft = { ...header, status: 'draft' };
    const kinds = ['goods', 'service', 'goods'];
    const positions = [rows[1], linkedRows[2], linkedRows[0]];
    const check = (fields: object = {}, changes: object = {}) => {
      const invoice = { ...draft, ...fields };
      const updated = [{ ...positions[0], ...changes }, ...positions.slice(1)];
      const current = invoiceSnapshot(invoice, updated, cards, [], 'А', 'Завод');
      return historicalVatCheck(source, classifiedInvoice(source, current, kinds), invoice);
    };
    expect(check()).toEqual({ fits: true });
    for (const fields of [{ vatMode: 'none' }, { vatRate: 0 }, { declaredVatAmount: 0 },
      { financialLines: { [String(rows[1]._id)]: { declaredVatAmount: 0 } } }, { intakeUid: 'c169' }]) {
      expect(check(fields)?.fits).toBeFalsy();
    }
    for (const changes of [{ receivedQty: 1 }, { status: 'ordered' }, { article: 'А' }, { title: 'иной' }]) {
      expect(check({}, changes)?.fits).toBeFalsy();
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

  it('C369 связывает оригинал с квитанцией по файлу и счёту, очищает историю, не склеивает одноимённые счета', async () => {
    const current = invoiceSnapshot(header, rows, cards, [], 'А', 'Завод');
    const inv = { ...header, createdAt: now, intakeSourceSha256: source.sha256 };
    const build = (sha = source.sha256, ambiguous = false) => {
      const views = newImportViews();
      nativeImport(views, inv, current);
      const originals = [record({ ...source, sha256: sha })];
      const other = { ...inv, _id: new Types.ObjectId() };
      const available = new Map([[id, current], [String(other._id), { ...current, id: String(other._id) }]]);
      addQueue(views, originals, ambiguous ? [inv, other] : [inv], available, companies, suppliers, true, new Map());
      return views;
    };
    const views = build();
    expect(importPage(views, { view: 'review', group: source.group }).items).toMatchObject([
      { id, reviewSources: [{ existingInvoiceId: id, group: source.group }] },
    ]);
    expect(views.log).toHaveLength(2);
    expect(views.log[0]).not.toHaveProperty('reviewSources');
    const connection = { db: { collection: () => ({ find: () => ({ toArray: async () => [] }) }) } };
    await visibleImportHistory(connection as unknown as Parameters<typeof visibleImportHistory>[0], views.review);
    expect(views.review[0].reviewSources![0].history[0]).toMatchObject({ actorName: 'Сотрудник' });
    expect(views.review[0].reviewSources![0].history[0]).not.toHaveProperty('actor');
    expect(build('c'.repeat(64)).review).toHaveLength(2);
    expect(build(source.sha256, true).review.every(r => !r.reviewSources)).toBe(true);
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
    await expect(service.orderedExclusions({ ...admin, role: 'user' }, null)).resolves.toEqual([]);
    await expect(service.orderedExclusions({ ...admin, keyScope: {} as never }, null)).resolves.toEqual([]);
    await expect(service.list({}, { ...admin, role: 'user' }, null)).rejects.toThrow(ForbiddenException);
    await expect(service.list({}, { ...admin, keyScope: {} as never }, null)).rejects.toThrow(ForbiddenException);
  });

  it('C372 · проверяет роль, область ключа и первичную регистрацию MAX до обращения к базе', async () => {
    const service = new SupplyImportsService(null!, null!, null!, null!);
    const collector = { id: 'a', username: 'ERP', role: 'admin', keyScope: { access: 'max-invoices' as const } };
    const request = { ...source, supplierId: undefined, supplierInn: '7703991164', supplierName: 'ООО Сталь' };
    for (const user of [
      { ...collector, role: 'manager' }, { ...collector, organizationId: companyId },
      { ...collector, keyScope: { ...collector.keyScope, apps: ['erp'] } },
      { ...collector, keyScope: { access: 'full' as const } },
      { ...collector, keyScope: { access: 'write' as const } },
    ]) await expect(service.register(request, user, null)).rejects.toThrow(ForbiddenException);
    await expect(service.register(request, collector, scope)).rejects.toThrow(ForbiddenException);
    for (const fields of [{ version: 'a'.repeat(64) }, { sha256: undefined }, { source: 'MAIL' }]) {
      await expect(service.register({ ...request, ...fields }, collector, null)).rejects.toThrow(ForbiddenException);
    }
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
