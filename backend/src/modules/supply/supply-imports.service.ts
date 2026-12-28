import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types, type ClientSession, type Connection, type Model } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { openSectionsFor } from '../../common/app-sections';
import { DataVersionService } from '../../common/data-version/data-version.service';
import { legalHash } from '../../common/legal/legal-utils';
import { oid } from '../../common/list-query';
import { canSeeMoney, effectiveRoles } from '../../common/roles-hierarchy';
import type { StockScope } from '../../common/stock-scope';
import type {
  SupplyImportArchiveDto, SupplyImportClassifyDto, SupplyImportItemDto, SupplyImportQueryDto, SupplyImportRegisterDto, SupplyMaxHistoryDto,
} from './dto-supply-imports';
import { lockInvoiceIdentity } from './supply-invoice-identity';
import { SupplyInvoice } from './supply-invoice.schema';
import { SupplyRequest } from './supply-request.schema';
import { businessKey, type ImportInvoice } from './supply-imports-match';
import { completeKinds } from './supply-imports-original';
import { resolveImportSupplier } from './supply-import-supplier';
import { MAX_HISTORY_LOCK } from './supply-max-history';
import { allowedCompanies, pendingMaxOrders, readImports } from './supply-imports-read';
import { SupplyImport } from './supply-imports.schema';
import { visibleImportHistory } from './supply-imports-history';
import { importPage, type Entry } from './supply-imports-views';

const missing = () => new NotFoundException('Источник или счёт недоступен');
const changed = () => new ConflictException('Данные изменились. Обновите список и повторите сверку');
const kindNames: Record<string, string> = {
  goods: 'товар', service: 'услуга', advance: 'аванс', rent: 'аренда', delivery: 'доставка',
};

function canReadRegistry(user: AuthenticatedUser) {
  return canSeeMoney(user) && effectiveRoles(user.role).includes('manager') && !user.keyScope;
}

function maxCollector(user: AuthenticatedUser, scope: StockScope | null) {
  return user.keyScope?.access === 'max-invoices' && !user.keyScope.apps
    && user.role === 'admin' && !user.organizationId && !scope && canSeeMoney(user);
}

function access(user: AuthenticatedUser) {
  if (!canReadRegistry(user)) {
    throw new ForbiddenException('Для реестра требуется вход сотрудника с доступом к суммам счетов');
  }
}

function checkDates(...dates: (string | undefined)[]) {
  for (const date of dates) {
    if (!date) continue;
    const value = new Date(date);
    if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== date) {
      throw new BadRequestException('Укажите существующую дату');
    }
  }
}

@Injectable()
export class SupplyImportsService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly db: Connection,
    @InjectModel(SupplyImport.name) private readonly queue: Model<SupplyImport>,
    @InjectModel(SupplyInvoice.name) private readonly invoices: Model<SupplyInvoice>,
    @InjectModel(SupplyRequest.name) private readonly requests: Model<SupplyRequest>,
    @Optional() private readonly versions?: DataVersionService,
  ) {}

  async onModuleInit() {
    // В рабочем режиме autoIndex выключен. Уникальность источника нужна до первой записи.
    await this.queue.createIndexes();
  }

  private get models() {
    return { db: this.db, queue: this.queue, invoices: this.invoices, requests: this.requests };
  }

  async list(query: SupplyImportQueryDto, user: AuthenticatedUser, scope: StockScope | null) {
    const collector = maxCollector(user, scope);
    if (!collector) access(user);
    if (collector && (query.badge || query.selection || (query.view && query.view !== 'log')
      || (query.source && query.source !== 'MAX' && query.source !== 'MAX_WEB'))) throw new ForbiddenException('Доступен только журнал MAX');
    checkDates(query.from, query.to);
    if (query.badge) {
      if (Object.values(query).filter(v => v !== undefined).length !== 1) {
        throw new BadRequestException('Счётчик доски запрашивается отдельно от фильтров');
      }
      const { counts } = await this.board(user, scope);
      return { counts };
    }
    const views = await readImports(this.models, user, scope);
    if (collector) {
      // Ограничиваем и сводки, и справочники фильтров до формирования ответа.
      const log = views.log.filter(row => row.source === 'MAX' || row.source === 'MAX_WEB').map(row => ({
        id: row.id, version: row.version, source: row.source, sourceId: row.sourceId, sha256: row.sha256,
        group: row.group, importedAt: row.importedAt, periodFrom: row.periodFrom, periodTo: row.periodTo,
        supplierId: row.supplierId, supplierName: row.supplierName, companyId: row.companyId,
        number: row.number, date: row.date, amount: row.amount, currency: row.currency,
        result: row.result, history: [],
      }));
      return importPage({ all: [], review: [], duplicates: [], log, maxSources: new Map() },
        { ...query, view: 'log', source: 'MAX' });
    }
    const page = importPage(views, query);
    if (!query.selection && page.items.length) {
      await visibleImportHistory(this.db, page.items.filter((item): item is Entry => 'history' in item), user.organizationId);
    }
    return page;
  }

  // Доска и счётчик разделяют одну проверку доступа и сверку источников.
  private board(user: AuthenticatedUser, scope: StockScope | null) {
    const zones = scope?.zones.map(z => [z.id, [...z.categoryIds], [...z.includeIds], [...z.excludeIds], z.noCategory]);
    const sections = openSectionsFor(user);
    const key = legalHash([user.id, user.role, user.organizationId, sections && [...sections], scope?.categoryIds, scope?.noCategory, zones]);
    const count = () => this.boardSummary(user, scope);
    return this.versions ? this.versions.cached('supply.imports.badge', [
      'supplyimports', 'supplyinvoices', 'supplyrequests', 'supplyinvoicepayments', 'organizations',
      'settings', 'materials', 'photos', 'roles', 'stockzones', 'categories',
    ], key, count) : count();
  }

  async boardExclusions(user: AuthenticatedUser, scope: StockScope | null) {
    const [existing, pending] = await Promise.all([
      this.orderedExclusions(user, scope), pendingMaxOrders(this.models),
    ]);
    return [...existing, ...pending];
  }

  async orderedExclusions(user: AuthenticatedUser, scope: StockScope | null) {
    if (!canReadRegistry(user)) return [];
    const { maxIds } = await this.board(user, scope);
    if (!maxIds.length) return [];
    // Состояние «В работе» берём с актуальной шапки, даже при повторном чтении сводки.
    const hidden = await this.invoices.find({
      _id: { $in: maxIds }, deletedAt: null, maxOrderConfirmedAt: null, orderInWork: { $ne: true }, no: /\S/,
    }).select('_id').lean().exec();
    return hidden.map(row => oid(String(row._id)));
  }

  /** В памяти между порциями остаются только уникальные идентификаторы. Непривязанные источники
   * участвуют в проверке конфликтов по ключу и SHA, но не попадают в кандидаты на подсчёт. */
  private async boardSummary(user: AuthenticatedUser, scope: StockScope | null) {
    const companies = [...(await allowedCompanies(this.db, user)).keys()];
    const ids = new Set<string>();
    const links = this.queue.find({ invoiceId: { $type: 'objectId' }, 'input.companyId': { $in: companies } })
      .select('invoiceId -_id').lean().cursor();
    for await (const link of links) ids.add(String(link.invoiceId));
    const native = this.invoices.find({ deletedAt: null, intakeUid: { $type: 'string' },
      payerCompanyId: { $in: companies.map(id => oid(id)) } }).select('_id').lean().cursor();
    for await (const invoice of native) ids.add(String(invoice._id));
    const ordered = [...ids];
    const maxIds: Types.ObjectId[] = [];
    let all = 0;
    for (let i = 0; i < ordered.length; i += 64) {
      const batch = ordered.slice(i, i + 64);
      const views = await readImports(this.models, user, scope, undefined, batch, undefined, true);
      const seen = new Set<string>(), max = new Set<string>();
      for (const row of views.all) {
        if (!batch.includes(row.id)) continue;
        seen.add(row.id);
        if (row.source === 'MAX' && row.number.trim()) max.add(row.id);
      }
      all += seen.size;
      for (const id of max) maxIds.push(oid(id));
    }
    return { counts: { all }, maxIds };
  }

  async forActions(ids: string[], user: AuthenticatedUser, scope: StockScope | null, session?: ClientSession) {
    access(user);
    const requested = new Set(ids);
    const views = await readImports(this.models, user, scope, session, ids);
    const result = new Map<string, ImportInvoice>();
    // Сырые идентификаторы авторов нужны только для формирования видимой истории страницы.
    for (const row of views.all) {
      if (!requested.has(row.id)) continue;
      const item: ImportInvoice & { history?: unknown } = { ...row };
      // Связь с первичкой не снимает ограничений учёта и групповых действий.
      if (row.originalVat && row.onlyMissingVat) item.reason = row.result;
      if (row.maxHistory) item.reason = MAX_HISTORY_LOCK;
      delete item.history;
      result.set(row.id, item);
    }
    return result;
  }

  async forAction(id: string, user: AuthenticatedUser, scope: StockScope | null, session?: ClientSession) {
    const current = (await this.forActions([id], user, scope, session)).get(id);
    if (!current) throw missing();
    return current;
  }

  async selection(items: SupplyImportItemDto[], user: AuthenticatedUser, scope: StockScope | null) {
    const ids = items.map(i => i.id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('В выборе повторяется один и тот же счёт');
    const current = await this.forActions(ids, user, scope);
    return { items: items.map(({ id, version }) => {
      const row = current.get(id);
      if (!row) return { id, version, reason: 'Счёт больше недоступен или требует сверки' };
      if (row.maxHistory) return { id, version, reason: MAX_HISTORY_LOCK };
      if (row.version !== version) return { id, version, reason: 'Счёт изменился после выбора' };
      return row;
    }) };
  }

  private async transaction<T>(work: (session: ClientSession) => Promise<T>) {
    const session = await this.db.startSession();
    try {
      const result = await session.withTransaction(async () => {
        await lockInvoiceIdentity(this.db, session);
        return work(session);
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', j: true } });
      this.versions?.invalidate(['supplyimports']);
      return result;
    } finally {
      await session.endSession();
    }
  }

  async confirmOrder(id: string, version: string, user: AuthenticatedUser, scope: StockScope | null) {
    access(user);
    const invoiceId = oid(id, 'счёта');
    const result = await this.transaction(async session => {
      // Не теряем непривязанные записи MAX_WEB при проверке квитанций C169.
      const views = await readImports(this.models, user, scope, session);
      const current = [...views.all, ...views.review].find(x => x.id === id && x.pendingMaxOrder);
      if (!current || current.version !== version) throw changed();
      const saved = await this.invoices.updateOne({ _id: invoiceId, deletedAt: null, maxOrderConfirmedAt: null,
        status: { $in: ['draft', 'issued'] }, maxHistory: { $ne: true } },
        { $set: { maxOrderConfirmedAt: new Date(), maxOrderConfirmedBy: oid(user.id, 'автора') } }, { session }).exec();
      if (!saved.modifiedCount) throw changed();
      return { invoiceId: id, confirmed: true };
    });
    this.versions?.invalidate(['supplyinvoices', 'supplyrequests']);
    return result;
  }

  async confirmHistory(id: string, dto: SupplyMaxHistoryDto, user: AuthenticatedUser, scope: StockScope | null) {
    access(user);
    if (user.role !== 'admin' || scope) throw new ForbiddenException('Для сверки MAX нужен администратор без ограничений склада');
    const basis = dto.basis?.trim();
    if (dto.confirmHistory !== true || !basis) throw new BadRequestException('Укажите основание и подтвердите оплату и приёмку в прошлом');
    const invoiceId = oid(id, 'счёта');
    const digest = legalHash([id, user.id, dto.version, basis]);
    const result = await this.transaction(async session => {
      const views = await readImports(this.models, user, scope, session, [id]);
      const invoice = views.all.find(row => row.id === id && row.source === 'MAX');
      if (!invoice || (user.organizationId && user.organizationId !== invoice.companyId)) throw missing();
      if (invoice.maxHistory) {
        const replay = await this.invoices.exists({ _id: invoiceId, maxHistory: true, maxHistoryDigest: digest }).session(session);
        if (!replay) throw new ConflictException(MAX_HISTORY_LOCK);
        return { id, repeated: true, maxHistory: true };
      }
      const source = views.maxSources.get(id)?.[0];
      if (!invoice.canConfirmHistory || !source || invoice.version !== dto.version) throw changed();
      const date = new Date();
      const mark = { maxHistory: true, maxHistoryAt: date, maxHistoryBy: oid(user.id, 'автора'), maxHistoryBasis: basis };
      const header = await this.invoices.updateOne({
        _id: invoiceId, deletedAt: null, maxHistory: { $ne: true }, orderInWork: { $ne: true },
        status: invoice.status, payerCompanyId: oid(invoice.companyId),
        $or: [{ version: invoice.invoiceVersion }, ...(invoice.invoiceVersion ? [] : [{ version: { $exists: false } }])],
      }, { $set: { ...mark, maxHistoryDigest: digest }, $inc: { version: 1 } }, { session }).exec();
      if (header.matchedCount !== 1) throw changed();
      const ids = invoice.lines.map(line => oid(line.id, 'строки'));
      const rows = await this.requests.updateMany({ _id: { $in: ids }, invoiceId, deletedAt: null, status: 'ordered',
        paid: { $ne: true }, maxHistory: { $ne: true }, orderInWork: { $ne: true },
      }, { $set: { ...mark, editedInApp: true } }, { session }).exec();
      if (rows.matchedCount !== ids.length) throw changed();
      const history = { date, actor: user.id, operation: 'confirm-history', digest, basis, result: 'По MAX подтверждено, что счёт оплачен и принят ранее' };
      const saved = await this.queue.updateOne({ _id: oid(source.id), invoiceId, 'input.source': 'MAX' }, { $push: { history } }, { session }).exec();
      if (saved.matchedCount !== 1) throw changed();
      return { id, repeated: false, maxHistory: true };
    });
    this.versions?.invalidate(['supplyinvoices', 'supplyrequests']);
    return result;
  }

  async register(dto: SupplyImportRegisterDto, user: AuthenticatedUser, scope: StockScope | null) {
    const collector = maxCollector(user, scope);
    if (!collector) access(user);
    else if ((dto.source !== 'MAX' && dto.source !== 'MAX_WEB') || !dto.sha256 || dto.version !== undefined) {
      throw new ForbiddenException('Разрешена только первичная регистрация MAX с SHA-256');
    }
    if (user.role !== 'admin' || scope || (user.organizationId && user.organizationId !== dto.companyId)) {
      throw new ForbiddenException('Регистрация доступна администратору своей компании');
    }
    if (dto.source === 'MAX_WEB' && (!dto.sha256
      || dto.sourceId !== createHash('sha256').update(JSON.stringify(['MAX_WEB', dto.group, dto.sha256])).digest('hex'))) {
      throw new BadRequestException('Не совпадает идентификатор оригинала MAX WEB');
    }
    checkDates(dto.date, dto.periodFrom, dto.periodTo);
    if (dto.periodFrom && dto.periodTo && dto.periodFrom > dto.periodTo) throw new BadRequestException('Неверные границы истории');
    if (dto.companyId && !(await allowedCompanies(this.db, user)).has(dto.companyId)) throw missing();
    if (!dto.sha256 && !dto.issue) throw new BadRequestException('Укажите контрольную сумму или причину сверки');
    const { version, ...request } = dto;
    const sourceKey = legalHash([request.source, request.sourceId]);
    const digest = legalHash(request);
    // Загрузчику важно решение именно этой регистрации, даже если справочник пополнился позже.
    const receipt = (id: Types.ObjectId, repeated: boolean, saved: SupplyImportRegisterDto) => ({
      id: String(id), repeated, ...(request.supplierInn !== undefined && !saved.supplierId && { supplierPending: true }),
    });
    const registered = await this.transaction(async session => {
      const existing = await this.queue.findOne({ sourceKey }).session(session).lean().exec();
      if (existing && user.organizationId && existing.input.companyId !== user.organizationId) throw missing();
      // Тот же запрос после потери ответа. Для уточнения сверяем и исходную версию.
      const correction = version ? legalHash([version, digest]) : undefined;
      if (existing && (correction ? existing.correctionDigest === correction
        : legalHash(existing.input) === digest || existing.registrationDigest === digest)) {
        return receipt(existing._id, true, existing.input);
      }
      // Старый загрузчик передавал только ID. Добавленные реквизиты должны указывать на ту же карточку.
      if (existing && !version && request.supplierId && request.supplierInn && !existing.input.supplierInn) {
        const { supplierInn, supplierName, ...legacy } = request;
        if (legalHash(existing.input) === legalHash(legacy)
          && (await resolveImportSupplier(this.db, session, { ...legacy, supplierInn, supplierName }, 'match')).supplierId) {
          return receipt(existing._id, true, existing.input);
        }
      }
      if (existing) {
        if (existing.invoiceId || existing.archivedOriginal || !version || (existing.input.sha256 && existing.input.sha256 !== request.sha256)) throw changed();
        const current = await this.entry(String(existing._id), user, scope, session);
        if (current.version !== version || current.archivedOriginal) throw changed();
      } else if (version) throw changed();
      const policy = collector ? 'max' : !user.keyScope && !user.organizationId ? 'admin' : 'match';
      const input = user.organizationId && !request.supplierId ? request
        : await resolveImportSupplier(this.db, session, request, policy);
      const entry = { date: new Date(), actor: user.id, digest, result: existing ? 'Уточнены реквизиты' : 'Источник зарегистрирован' };
      const key = businessKey(input);
      if (existing) {
        await this.queue.updateOne({ _id: existing._id }, {
          $set: { input, correctionDigest: correction, registrationDigest: digest, ...(key ? { businessKey: key } : {}) }, $unset: { kinds: 1, ...(!key ? { businessKey: 1 } : {}) },
          $push: { history: entry },
        }, { session }).exec();
        return receipt(existing._id, false, input);
      }
      const _id = new Types.ObjectId();
      await this.queue.create([{ _id, sourceKey, registrationDigest: digest, businessKey: key, input, history: [entry] }], { session });
      return receipt(_id, false, input);
    });
    if (!registered.repeated && request.supplierInn) this.versions?.invalidate(['organizations']);
    return registered;
  }

  private async entry(id: string, user: AuthenticatedUser, scope: StockScope | null, session: ClientSession) {
    const views = await readImports(this.models, user, scope, session, undefined, id);
    const item = views.log.find(row => row.id === id);
    if (!item) throw missing();
    return item;
  }

  async confirmSource(id: string, dto: SupplyImportClassifyDto | SupplyImportArchiveDto, user: AuthenticatedUser, scope: StockScope | null) {
    access(user);
    if (user.role !== 'admin' || scope) throw new ForbiddenException('Подтверждать оригиналы может администратор без складских ограничений');
    const kinds = 'kinds' in dto ? dto.kinds : undefined;
    const operation = kinds ? 'classify' : 'archive-original';
    if (!kinds && (!('confirmOriginal' in dto) || dto.confirmOriginal !== true)) {
      throw new BadRequestException('Подтвердите исторический оригинал');
    }
    return this.transaction(async session => {
      const item = await this.entry(id, user, scope, session);
      if (!item.companyId || (user.organizationId && item.companyId !== user.organizationId)) throw missing();
      const previous = await this.queue.findOne({ _id: oid(id), 'input.companyId': item.companyId, invoiceId: null })
        .select('kinds archivedOriginal historicalReceived').slice('history', -1).session(session).lean().exec();
      if (!previous) throw changed();
      const last = previous.history[0];
      const repeated = kinds ? item.canClassify && legalHash(previous.kinds || []) === legalHash(kinds)
        : previous.archivedOriginal && !item.reason;
      if (repeated && last?.operation === operation && (item.version === dto.version || last.digest === dto.version)) {
        return { id, result: last.result, repeated: true, archivedOriginal: !!previous.archivedOriginal,
          historicalReceived: previous.historicalReceived };
      }
      if (item.version !== dto.version) throw changed();
      if (kinds && !completeKinds(kinds, item.lines?.length || 0)) throw new BadRequestException('Укажите вид каждой строки оригинала');
      if (kinds ? !item.canClassify : !item.canArchiveOriginal) {
        throw new ConflictException('Проверьте вид строк, реквизиты, НДС и возможные дубли оригинала');
      }
      const historicalReceived = !kinds && !!item.date && item.date <= '2026-11-15';
      const fields = kinds ? { kinds } : { archivedOriginal: true, historicalReceived };
      const result = kinds ? 'Подтверждены виды строк: ' + kinds.map(k => kindNames[k]).join(', ')
        : 'Исторический оригинал' + (historicalReceived ? '. Получено' : '');
      const history = { date: new Date(), actor: user.id, digest: dto.version, operation, result, ...(kinds ? { kinds } : {}) };
      const saved = await this.queue.updateOne({ _id: oid(id), invoiceId: null, archivedOriginal: { $ne: true } },
        { $set: fields, $push: { history } }, { session }).exec();
      if (!saved.matchedCount) throw changed();
      return { id, result, repeated: false, ...fields };
    });
  }

  async resolve(id: string, version: string, user: AuthenticatedUser, scope: StockScope | null, invoiceId?: string, historicalVat = false) {
    access(user);
    return this.transaction(async session => {
      const item = await this.entry(id, user, scope, session);
      if (item.version !== version || item.archivedOriginal) throw changed();
      if (invoiceId && (!(historicalVat ? item.historicalLinkable : item.linkable) || item.existingInvoiceId !== invoiceId)) {
        throw new ConflictException('Сначала сверьте реквизиты, позиции и НДС');
      }
      if (!invoiceId && !item.retryable) throw new ConflictException('Нет неуспешной операции для повтора');
      const result = invoiceId ? (historicalVat ? 'Привязан оригинал. НДС только в источнике' : 'Привязка подтверждена')
        : 'Повторный поиск не нашёл счёт';
      const history = { date: new Date(), actor: user.id, digest: version, result };
      const saved = await this.queue.updateOne({ _id: oid(id), invoiceId: null }, {
        ...(invoiceId ? { $set: { invoiceId: oid(invoiceId), ...(historicalVat ? { historicalVat: true } : {}) } } : {}),
        $push: { history },
      }, { session }).exec();
      if (!saved.matchedCount) throw changed();
      return { id, result, ...(invoiceId ? { invoiceId } : { reason: item.reason }) };
    });
  }
}
