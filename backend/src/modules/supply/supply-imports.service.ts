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
import type { SupplyImportItemDto, SupplyImportQueryDto, SupplyImportRegisterDto } from './dto-supply-imports';
import { lockInvoiceIdentity } from './supply-invoice-identity';
import { SupplyInvoice } from './supply-invoice.schema';
import { SupplyRequest } from './supply-request.schema';
import { businessKey, type ImportInvoice } from './supply-imports-match';
import { allowedCompanies, readImports } from './supply-imports-read';
import { SupplyImport } from './supply-imports.schema';
import { visibleImportHistory } from './supply-imports-history';
import { importPage, type Entry } from './supply-imports-views';

const missing = () => new NotFoundException('Источник или счёт недоступен');
const changed = () => new ConflictException('Данные изменились. Обновите список и повторите сверку');

function access(user: AuthenticatedUser) {
  if (!canSeeMoney(user) || !effectiveRoles(user.role).includes('manager') || user.keyScope) {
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
    access(user);
    checkDates(query.from, query.to);
    if (query.badge) {
      if (Object.values(query).filter(v => v !== undefined).length !== 1) {
        throw new BadRequestException('Счётчик доски запрашивается отдельно от фильтров');
      }
      const zones = scope?.zones.map(z => [z.id, [...z.categoryIds], [...z.includeIds], [...z.excludeIds], z.noCategory]);
      const sections = openSectionsFor(user);
      const key = legalHash([user.id, user.role, user.organizationId, sections && [...sections], scope?.categoryIds, scope?.noCategory, zones]);
      const count = () => this.badge(user, scope);
      return this.versions ? this.versions.cached('supply.imports.badge', [
        'supplyimports', 'supplyinvoices', 'supplyrequests', 'supplyinvoicepayments', 'organizations',
        'settings', 'materials', 'photos', 'roles', 'stockzones', 'categories',
      ], key, count) : count();
    }
    const views = await readImports(this.models, user, scope);
    const page = importPage(views, query);
    if (!query.selection && page.items.length) {
      await visibleImportHistory(this.db, page.items.filter((item): item is Entry => 'history' in item), user.organizationId);
    }
    return page;
  }

  /** В памяти между порциями остаются только уникальные идентификаторы. Непривязанные источники
   * участвуют в проверке конфликтов по ключу и SHA, но не попадают в кандидаты на подсчёт. */
  private async badge(user: AuthenticatedUser, scope: StockScope | null) {
    const companies = [...(await allowedCompanies(this.db, user)).keys()];
    const ids = new Set<string>();
    const links = this.queue.find({ invoiceId: { $type: 'objectId' }, 'input.companyId': { $in: companies } })
      .select('invoiceId -_id').lean().cursor();
    for await (const link of links) ids.add(String(link.invoiceId));
    const native = this.invoices.find({ deletedAt: null, intakeUid: { $type: 'string' },
      payerCompanyId: { $in: companies.map(id => oid(id)) } }).select('_id').lean().cursor();
    for await (const invoice of native) ids.add(String(invoice._id));
    const batch: string[] = [];
    let all = 0;
    for (const id of ids) {
      batch.push(id);
      if (batch.length === 64) {
        all += (await this.forActions(batch, user, scope)).size;
        batch.length = 0;
      }
    }
    if (batch.length) all += (await this.forActions(batch, user, scope)).size;
    return { counts: { all } };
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

  async register(dto: SupplyImportRegisterDto, user: AuthenticatedUser, scope: StockScope | null) {
    access(user);
    if (user.role !== 'admin' || scope || (user.organizationId && user.organizationId !== dto.companyId)) {
      throw new ForbiddenException('Регистрация доступна администратору своей компании');
    }
    checkDates(dto.date, dto.periodFrom, dto.periodTo);
    if (dto.periodFrom && dto.periodTo && dto.periodFrom > dto.periodTo) throw new BadRequestException('Неверные границы истории');
    if (dto.companyId && !(await allowedCompanies(this.db, user)).has(dto.companyId)) throw missing();
    if (!dto.sha256 && !dto.issue) throw new BadRequestException('Укажите контрольную сумму или причину сверки');
    const { version, ...input } = dto;
    const sourceKey = legalHash([input.source, input.sourceId]);
    const digest = legalHash(input);
    return this.transaction(async session => {
      const existing = await this.queue.findOne({ sourceKey }).session(session).lean().exec();
      if (existing && user.organizationId && existing.input.companyId !== user.organizationId) throw missing();
      if (existing && legalHash(existing.input) === digest) return { id: String(existing._id), repeated: true };
      const entry = { date: new Date(), actor: user.id, digest, result: existing ? 'Уточнены реквизиты' : 'Источник зарегистрирован' };
      const key = businessKey(input);
      if (existing) {
        if (existing.invoiceId || !version || (existing.input.sha256 && existing.input.sha256 !== input.sha256)) throw changed();
        const current = await this.entry(String(existing._id), user, scope, session);
        if (current.version !== version) throw changed();
        await this.queue.updateOne({ _id: existing._id }, {
          $set: { input, ...(key ? { businessKey: key } : {}) }, ...(!key ? { $unset: { businessKey: 1 } } : {}),
          $push: { history: entry },
        }, { session }).exec();
        return { id: String(existing._id), repeated: false };
      }
      if (version) throw changed();
      const _id = new Types.ObjectId();
      await this.queue.create([{ _id, sourceKey, businessKey: key, input, history: [entry] }], { session });
      return { id: String(_id), repeated: false };
    });
  }

  private async entry(id: string, user: AuthenticatedUser, scope: StockScope | null, session: ClientSession) {
    const views = await readImports(this.models, user, scope, session, undefined, id);
    const item = views.log.find(row => row.id === id);
    if (!item) throw missing();
    return item;
  }

  async resolve(id: string, version: string, user: AuthenticatedUser, scope: StockScope | null, invoiceId?: string, historicalVat = false) {
    access(user);
    return this.transaction(async session => {
      const item = await this.entry(id, user, scope, session);
      if (item.version !== version) throw changed();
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
