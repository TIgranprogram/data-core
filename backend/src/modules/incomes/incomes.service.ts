import { archiveOrderConflict, claimWritableOrders, withLineWrite } from '../../common/order-archive/write';
import { epochOf, epochFilter } from '../../common/passport/line-source';
import { assertIntakeIndexes, intakeContentHash, legalHash } from '../../common/legal/legal-utils';
import { createHash } from 'crypto';
import { ExpenseArticlesService } from '../expense-articles/expense-articles.service';
import { protectIncomePaymentWrites } from './income-payment-identities';
import { hasClassificationHistory } from '../../common/financial-classification';
import { photoToFront } from '../../common/photo-main';
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { customerNames } from '../partners/customer-names';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import { INCOME_NO_CONTRACT_DEDUPE_DAYS, incomeNoContractText, noContract } from '../zones/zone-events';
import { ProductRequestsService } from '../product-requests/product-requests.service';
import { ZonesService } from '../zones/zones.service';
import { DesignService } from '../design/design.service';
import { ourCompanies } from '../../common/our-companies';
import { parseSheetDate } from '../../common/date-parse';
import { dateRange, oid, oids, parseList } from '../../common/list-query';
import { tokensFilter } from '../../common/text/search-norm';
import { normText } from '../../common/text/norm-text';
import { sameKey } from '../../common/text/same-text';
import { ourProductLabel, productShortName, type Named } from '../../common/catalog/names';
import { STAGE_LABELS, type OrderStage } from '../../common/text/order-key';
import { isStale, staleError, versionFilter } from '../../common/versioned';
import { productNameKey, shortProductName } from '../showcase/order-product-name';
import type { IncomeDto } from './dto';
import { LINE_CHECK_FIELDS, checkLine, type LineType } from '../../common/line-type';
import { applyIncomeClassification, attachIncomeNewProductRequest, bindDraftProduct, bumpIncomePassportEpoch, confirmOrderLineProduct, confirmRequestLines, markIncomeCancelled, matchIncomeLine, moveIncomeToOrder, renameCustomerLines, renameIncomeText, restoreCancelledIncome, restoreLinesDeletedWithOrder, setIncomePassportSelection, softDeleteLinesWithOrder, syncOrderHeaderCache } from './income-writes';
import { Income, IncomeDocument, IncomePayment, incomeDerived, incomePayments } from './income.schema';

/** Способы оплаты (подсказка формы платежа; в базе — свободный текст до 50 знаков). */
export const PAYMENT_METHODS = ['нал', 'безнал', 'карта'];
const r2 = (n: number) => Math.round(n * 100) / 100;

const INCOME_SORT = ['lineNo', 'orderNo', 'customer', 'title', 'qty', 'unitPrice', 'amount', 'shipDate', 'paidDate', 'reportDate', 'createdAt', 'updatedAt', 'deletedAt'];
const TEXT = ['orderNo', 'customer', 'paymentForm', 'title', 'unit', 'kind', 'color', 'size', 'notes'] as const;
const NUM = ['qty', 'unitPrice', 'amountManual'] as const;
/** Поля, которые после формирования заказа меняет только admin (productId, фото, color, notes — свободны). */
const LOCKED_FIELDS = ['title', 'qty', 'unit', 'unitPrice', 'amountManual'];
/** Поля шапки заказа, продублированные в позиции (кэш; истина — salesorders). */
const HEADER_CACHE = ['orderNo', 'customer', 'companyId', 'paymentForm', 'shipDate'] as const;

/** Реэкспорт для модуля доходов. Внешние модули берут список из common/our-companies. */
export { ourCompanies };

/**
 * Доходы (строки заказов). Список с суммой и счётчиками «ждут оплаты / оплачено»; amount и reportDate
 * пересчитываются при каждой записи (income.schema `incomeDerived`).
 */
/** Опечатка в годе (2205, 1925) не проходит: даты денег — с 2015 по «сегодня + 2 года» (аудит целостности 2026-10-29). */
function inRange(d: Date, what: string) {
  const max = new Date(); max.setFullYear(max.getFullYear() + 2);
  if (d.getFullYear() < 2015 || d > max) throw new BadRequestException(`${what}: проверьте год — ${d.toLocaleDateString('ru-RU')}`);
}

type OfferConversion = { photo?: { id: Types.ObjectId; companyId: string } };

@Injectable()
export class IncomesService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Income.name) private readonly model: Model<IncomeDocument>,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly zones?: ZonesService,
    @Optional() private readonly articles?: ExpenseArticlesService,
  ) {}

  private async withArticleReferences<T>(fields: Record<string, unknown>, current: Record<string, unknown>, write: (session?: ClientSession) => Promise<T>, forceTransaction = false, distribute = false): Promise<T> {
    const oldIds = new Set(((current.payments || []) as IncomePayment[]).map(p => p.paymentId));
    const newPayments = ((fields.payments || []) as IncomePayment[]).filter(p => !oldIds.has(p.paymentId));
    const synthetic = !current.legacyPaymentMetadata && fields.legacyPaymentMetadata ? fields.legacyPaymentMetadata as Record<string, unknown> : null;
    const syntheticOriginal = synthetic?.classificationOriginal as { articleId?: string | null } | undefined;
    if (!forceTransaction && !fields.orderId && !current.orderId && !fields.articleId && !newPayments.some(p => p.articleId) && !syntheticOriginal?.articleId) return write();
    const session = await this.connection.startSession(); let result!: T;
    try { await session.withTransaction(async () => {
      await claimWritableOrders(this.connection.db!, session, [current.orderId, fields.orderId], distribute);
      if (fields.articleId) await this.articles!.assertSelectable(String(fields.articleId), 'income', { session });
      for (const payment of newPayments) if (payment.articleId) {
        try { await this.articles!.assertSelectable(String(payment.articleId), 'income', { session }); }
        catch (error) { if (!(error instanceof BadRequestException) || !payment.articleDefaulted) throw error;
          payment.articleId = null;
          payment.classificationOriginal = { ...payment.classificationOriginal, articleId: null };
          payment.warnings = ['Статья источника недоступна для новой оплаты — уточните статью'];
        }
      }
      if (syntheticOriginal?.articleId) {
        try { await this.articles!.assertSelectable(syntheticOriginal.articleId, 'income', { session }); }
        catch (error) { if (!(error instanceof BadRequestException)) throw error; syntheticOriginal.articleId = null; synthetic!.warnings = ['Статья источника недоступна для новой оплаты — уточните статью']; }
      }
      result = await write(session);
    }); } finally { await session.endSession(); }
    return result;
  }

  /** ProductRequests через ModuleRef — иначе цикл Incomes ↔ ProductRequests глушит DI (@Optional = undefined). */
  private productRequests(): ProductRequestsService | undefined {
    try { return this.moduleRef.get(ProductRequestsService, { strict: false }); } catch { return undefined; }
  }

  /** Полное распределение заказа → задачи проектирования (ModuleRef — без цикла Nest-модулей). */
  private async maybeAutoDesign(orderId: unknown, userId?: string) {
    if (!orderId) return;
    try {
      if (await this.model.exists({ orderId, matchingMode: 'manual', deletedAt: null, cancelledAt: null })) return;
      const design = this.moduleRef.get(DesignService, { strict: false });
      await design.autoFromOrderIfReady(orderId as string | Types.ObjectId, userId);
    } catch { /* DesignModule ещё не готов */ }
  }

  private async present(docs: Array<Record<string, unknown>>) {
    const companies = await ourCompanies(this.connection);
    const name = new Map(companies.map((c) => [String(c.id), c.name]));
    // Фото позиции (из Excel «Вид»): { url, thumb } — галерея в карточке позиции
    const ids = docs.flatMap((d) => (d.photoIds as Types.ObjectId[] | undefined) ?? []);
    const coll = this.connection.db!.collection('photos');
    const [orig, th] = ids.length ? await Promise.all([
      coll.find({ _id: { $in: ids } }, { projection: { storageUrl: 1 } }).toArray(),
      coll.find({ parentPhotoId: { $in: ids }, variant: 'thumb' }, { projection: { storageUrl: 1, parentPhotoId: 1 } }).toArray(),
    ]) : [[], []];
    const url = new Map(orig.map((p) => [String(p._id), String(p.storageUrl)]));
    const thumb = new Map(th.map((p) => [String(p.parentPhotoId), String(p.storageUrl)]));
    // название изделия из «Продукции» — для ссылки в карточке позиции (БЗ-5)
    const pids = [...new Set(docs.map((d) => d.productId).filter(Boolean).map(String))].map((x) => new Types.ObjectId(x));
    const prods = pids.length ? await this.connection.db!.collection('products').find({ _id: { $in: pids } }, { projection: { name: 1, sku: 1, fullName: 1, orderName: 1 } }).toArray() : [];
    // ТИ-8: name — короткое по цепочке Н-2; ourName — «sku · name» для строки «Наше: …»
    const prod = new Map(prods.map((p) => [String(p._id), { id: String(p._id), name: productShortName(p as Named), sku: (p.sku as string) ?? null, ourName: ourProductLabel(p as Named), fullName: (p.fullName as string) ?? null }]));
    return docs.map((d) => {
      const pays = incomePayments(d as { amount?: number; paidDate?: Date; payments?: IncomePayment[] });
      const paidAmount = r2(pays.reduce((s, p) => s + p.amount, 0));
      return {
      ...d,
      version: Number(d.version ?? 0), // C049-1: клиенту есть что прислать и у старых записей без поля
      payments: pays, paidAmount, debt: Math.max(0, r2((Number(d.amount) || 0) - paidAmount)),
      photos: ((d.photoIds as Types.ObjectId[] | undefined) ?? []).filter((p) => url.has(String(p))).map((p) => ({ id: String(p), url: url.get(String(p)), thumb: thumb.get(String(p)) ?? url.get(String(p)) })),
      id: String(d._id), _id: String(d._id),
      companyName: d.companyId ? name.get(String(d.companyId)) ?? null : null,
      product: d.productId ? prod.get(String(d.productId)) ?? null : null,
      /** paid — оплачено; partial — оплачено частично; awaiting — отгружено, ждём оплату; noamount — отгружено без суммы; draft — ещё не отгружено. */
      status: d.paidDate ? 'paid' : paidAmount > 0 ? 'partial' : d.shipDate ? (Number(d.amount) > 0 ? 'awaiting' : 'noamount') : 'draft',
      };
    });
  }

  /** money=false (роль без прав на деньги): период и порядок по умолчанию — по дате отгрузки, не по «дате в отчёт» (= дате оплаты). */
  async list(q: Record<string, unknown> = {}, money = true) {
    const p = parseList(q, { sortable: INCOME_SORT, defaultSort: money ? '-reportDate' : '-shipDate', defaultLimit: 25 });
    const filter: Record<string, unknown> = { deletedAt: p.deleted ? { $ne: null } : null };
    if (q.companyId) filter.companyId = { $in: oids(q.companyId) };
    if (q.orderNo) filter.orderNo = String(q.orderNo);
    if (q.orderId) filter.orderId = { $in: oids(q.orderId) };
    // отменённые позиции видны только в карточке заказа (orderId) или по запросу cancelled=1; в суммы и счётчики не входят никогда
    if (!q.orderId && String(q.cancelled) !== '1') filter.cancelledAt = null;
    const live = { cancelledAt: null };
    const range = dateRange(q.from, q.to);
    if (range) filter[money ? 'reportDate' : 'shipDate'] = range;
    // поиск «как на складе»; в $and — чтобы статус «Без суммы» (свой $or) не затирал поиск
    const sf = tokensFilter(q.search, ['orderNo', 'customer', 'title', 'notes', 'kind', 'color']);
    if (sf) filter.$and = sf.$and;
    const statusCond: Record<string, Record<string, unknown>> = {
      paid: { paidDate: { $ne: null } },
      // «Ждём оплату» — только с суммой; отгружено без суммы (позиции из Excel без цен) — «Без суммы», в оплату не просится
      // «Частично» — есть платежи, но Σ меньше суммы (paidDate при этом пуст)
      partial: { paidDate: null, paidAmount: { $gt: 0 } },
      awaiting: { paidDate: null, paidAmount: { $not: { $gt: 0 } }, shipDate: { $ne: null }, amount: { $gt: 0 } },
      noamount: { paidDate: null, paidAmount: { $not: { $gt: 0 } }, shipDate: { $ne: null }, $or: [{ amount: null }, { amount: { $lte: 0 } }] },
      draft: { paidDate: null, paidAmount: { $not: { $gt: 0 } }, shipDate: null },
    };
    // «отгружено» без деталей оплаты — для ролей без денег (MoneyMask заменяет paid/awaiting/noamount); в счётчики не входит
    const shippedCond = { shipDate: { $ne: null } };
    const full = { ...filter, ...(q.status === 'shipped' ? shippedCond : q.status && statusCond[String(q.status)] ? statusCond[String(q.status)] : {}) };
    const [docs, total, agg, counts] = await Promise.all([
      this.model.find(full).setOptions({ includeSoftDeleted: true }).sort({ ...p.sort, orderNo: -1, _id: -1 }).skip(p.skip).limit(p.limit).lean().exec(),
      this.model.countDocuments(full).setOptions({ includeSoftDeleted: true }).exec(),
      this.model.aggregate([{ $match: { ...full, ...live } }, { $group: { _id: null, sum: { $sum: '$amount' }, paid: { $sum: '$paidAmount' } } }]).exec(),
      Promise.all(Object.entries(statusCond).map(async ([k, c]) => [k, await this.model.countDocuments({ ...filter, ...live, ...c }).setOptions({ includeSoftDeleted: true }).exec()] as const)),
    ]);
    const byStatus = Object.fromEntries(counts) as Record<string, number>;
    return {
      items: await this.present(docs as Array<Record<string, unknown>>), total, page: p.page, limit: p.limit,
      sum: agg[0]?.sum ?? 0, counts: { all: byStatus.paid + byStatus.partial + byStatus.awaiting + byStatus.noamount + byStatus.draft, ...byStatus },
      // деньги по текущему фильтру (строка итогов над списком): сумма, оплачено, долг
      money: { sum: agg[0]?.sum ?? 0, paid: r2(agg[0]?.paid ?? 0), debt: r2(Math.max(0, (agg[0]?.sum ?? 0) - (agg[0]?.paid ?? 0))) },
    };
  }

  async get(id: string) {
    const doc = await this.model.findOne({ _id: oid(id, 'дохода'), deletedAt: null }).lean().exec();
    if (!doc) throw new NotFoundException('Запись дохода не найдена');
    return (await this.present([doc as Record<string, unknown>]))[0];
  }

  /** Поля формы → поля схемы; undefined в результате = очистить поле. */
  private async toFields(dto: IncomeDto): Promise<Record<string, unknown>> {
    const f: Record<string, unknown> = {};
    for (const k of TEXT) if (dto[k] !== undefined) f[k] = String(dto[k] ?? '').trim() || undefined;
    for (const k of NUM) if (dto[k] !== undefined) f[k] = dto[k] === null ? undefined : Number(dto[k]);
    if (dto.articleId !== undefined) {
      if (dto.articleId) { await this.articles!.assertSelectable(dto.articleId, 'income'); f.articleId = oid(dto.articleId, 'доходной статьи'); } else f.articleId = null;
    }
    if (dto.payments !== undefined) f.payments = (dto.payments ?? []).map((p) => {
      const date = parseSheetDate(p.date);
      if (!date) throw new BadRequestException('Дата платежа — в формате ДД.ММ.ГГГГ');
      inRange(date, 'Дата платежа');
      const amount = r2(Number(p.amount));
      if (!(amount > 0)) throw new BadRequestException('Сумма платежа должна быть больше нуля');
      return { paymentId: p.paymentId || new Types.ObjectId().toHexString(), date, amount, ...(String(p.method ?? '').trim() ? { method: String(p.method).trim() } : {}), ...(String(p.note ?? '').trim() ? { note: String(p.note).trim() } : {}) };
    });
    for (const k of ['shipDate', 'paidDate'] as const) {
      if (dto[k] === undefined) continue;
      const d = parseSheetDate(dto[k]);
      if (dto[k] && !d) throw new BadRequestException(`${k === 'shipDate' ? 'Дата отгрузки' : 'Дата оплаты'} — в формате ДД.ММ.ГГГГ`);
      if (d) inRange(d, k === 'shipDate' ? 'Дата отгрузки' : 'Дата оплаты');
      f[k] = d;
    }
    if (dto.lineNo !== undefined) f.lineNo = dto.lineNo === null ? undefined : Number(dto.lineNo);
    if (dto.orderId !== undefined) f.orderId = dto.orderId ? oid(dto.orderId, 'заказа') : undefined;
    if (dto.productId !== undefined) f.productId = dto.productId ? oid(dto.productId, 'изделия') : undefined;
    if (dto.lineType !== undefined) f.lineType = dto.lineType || undefined;
    if (dto.serviceId !== undefined) f.serviceId = dto.serviceId ? oid(dto.serviceId, 'услуги') : undefined;
    if (dto.productRequestId !== undefined) f.productRequestId = dto.productRequestId ? oid(dto.productRequestId, 'заявки') : undefined;
    if (dto.companyId) f.companyId = new Types.ObjectId(dto.companyId);
    else if (dto.companyName !== undefined) {
      const name = normText(dto.companyName);
      if (!name) f.companyId = undefined;
      else {
        const hit = (await ourCompanies(this.connection)).find((c) => normText(c.name) === name || normText(c.full) === name);
        if (!hit) throw new BadRequestException(`Наша компания «${dto.companyName}» не найдена — выберите из списка`);
        f.companyId = hit.id;
      }
    }
    return f;
  }

  /**
   * Позиция заказа: поля шапки (№, заказчик, компания, форма оплаты, отгрузка) — из salesorders, а не из формы.
   * Применяется, когда позицию привязывают к заказу или правят её поля шапки.
   */
  private async applyHeader(f: Record<string, unknown>, orderId: unknown) {
    if (!orderId) return;
    const h = await this.connection.db!.collection('salesorders').findOne({ _id: orderId as Types.ObjectId, deletedAt: null });
    if (!h) throw new BadRequestException('Заказ не найден — выберите из списка');
    for (const k of HEADER_CACHE) f[k] = h[k] ?? undefined;
  }

  /**
   * ORDER-LINES: обязательные поля по типу позиции (изделие / новое изделие / услуга). Только если тип задан и менялось
   * что-то из его полей — старые позиции без lineType и платежи не затрагиваются.
   */
  private async checkType(f: Record<string, unknown>, cur?: Record<string, unknown>) {
    if (!LINE_CHECK_FIELDS.some((k) => k in f)) return;
    const val = (k: string) => (k in f ? f[k] : cur?.[k]);
    const type = val('lineType') as LineType | undefined;
    if (!type) return;
    const svcOk = type === 'service' && val('serviceId')
      ? !!(await this.connection.db!.collection('dict_values').findOne({ _id: val('serviceId') as Types.ObjectId, dict: 'services', deletedAt: null }, { projection: { _id: 1 } }))
      : false;
    checkLine(type, val, svcOk);
  }

  /** Услуга — не изделие: сопоставление «не изделие», чтобы очереди склада, паспортов и «В работе» её пропускали. */
  private markService(f: Record<string, unknown>, cur?: Record<string, unknown>) {
    if (f.lineType === 'service') { f.matchStatus = 'none'; f.matchedAt = new Date(); }
    else if ('lineType' in f && cur?.lineType === 'service') f.matchStatus = undefined;
  }

  /** Изделие «Продукции» с тем же коротким названием (как «Из заказов») — привязать новую позицию сразу. */
  private async productByTitle(title: string): Promise<Types.ObjectId | undefined> {
    const key = productNameKey(shortProductName(title));
    if (!key) return undefined;
    const prods = await this.connection.db!.collection('products').find({ deletedAt: null }, { projection: { name: 1 } }).toArray();
    return prods.find((p) => productNameKey(String(p.name ?? '')) === key)?._id as Types.ObjectId | undefined;
  }

  /**
   * Пересчитать amount / оплату / reportDate по итоговому состоянию записи и записать оплату в f (payments, paidAmount, paidDate).
   * Старый вход: paidDate без payments = оплачено целиком (платежей нет, сумма следует за ценой); paidDate '' = снять оплату.
   */
  private derive(cur: Record<string, unknown>, f: Record<string, unknown>) {
    const pick = <T>(k: string) => (k in f ? f[k] : cur[k]) as T;
    const base = { qty: pick<number>('qty'), unitPrice: pick<number>('unitPrice'), amountManual: pick<number>('amountManual'), shipDate: pick<Date>('shipDate') };
    let payments = (cur.payments as IncomePayment[] | undefined) ?? [];
    if ('payments' in f) payments = (f.payments as IncomePayment[]) ?? [];
    else if ('paidDate' in f && payments.length) {
      // форма позиции шлёт paidDate всегда: неизменённая дата при наличии платежей не трогает платежи (HARDEN-1 п.1)
      const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : '');
      if (day(f.paidDate) !== day(cur.paidDate)) throw new BadRequestException('Дату оплаты меняйте в платеже, а не в позиции');
      delete f.paidDate;
    } else if ('paidDate' in f) payments = []; // старый вход: paidDate — оплачено целиком, следует за суммой (платежи сбрасываются)
    const legacy = !payments.length && !('payments' in f) ? pick<Date>('paidDate') : undefined;
    const d = incomeDerived({ ...base, payments, paidDate: legacy });
    if ((payments.length || legacy) && !(d.amount > 0)) throw new BadRequestException('Сначала впишите сумму (цену за единицу или сумму строки), потом отмечайте оплату');
    if (payments.length && d.paidAmount > d.amount + 0.005) throw new BadRequestException(`Платежи (${d.paidAmount} ₽) больше суммы позиции (${d.amount} ₽)`);
    if (payments.length || 'payments' in f || 'paidDate' in f) f.payments = payments.length ? payments : undefined;
    f.paidAmount = d.paidAmount; f.paidDate = d.paidDate;
    return d;
  }

  private paymentsView(cur: unknown) {
    return incomePayments(cur as { amount?: number; paidDate?: Date; payments?: IncomePayment[] })
      .map((x) => ({ paymentId: x.paymentId, articleId: x.articleId ? String(x.articleId) : null, date: x.date.toISOString().slice(0, 10), amount: x.amount, method: x.method, note: x.note }));
  }

  /** Добавить платёж к позиции (кнопка «Принять оплату»: дата, сумма, способ). */
  async addPayment(id: string, p: { date: string; amount: number; method?: string; note?: string; clientUid?: string; paymentId?: string; articleId?: string | null; version?: number }, actor?: AuthenticatedUser) {
    const cur = await this.model.findOne({ _id: oid(id, 'дохода'), deletedAt: null }).lean().exec();
    if (!cur) throw new NotFoundException('Запись дохода не найдена');
    if (p.paymentId) throw new BadRequestException('ID нового платежа выдаёт сервер');
    const { clientUid, version, ...pay } = p;
    const requestHash = createHash('sha256').update(JSON.stringify({ date: p.date, amount: p.amount, method: p.method || '', note: p.note || '', articleId: p.articleId ?? null })).digest('hex');
    const prior = cur.paymentReceipts?.find((r) => r.clientUid === clientUid);
    if (prior) { if (prior.requestHash !== requestHash) throw new ConflictException('Ключ оплаты уже использован с другими данными'); return this.get(id); }
    // повтор с тем же ключом (двойной тап, сеть) — без второго платежа
    if (clientUid && ((cur as { paymentUids?: string[] }).paymentUids ?? []).includes(clientUid)) return this.get(id);
    if (cur.cancelledAt) throw new ConflictException('Позиция отменена — новую оплату принять нельзя');
    return this.update(id, { version: version ?? Number(cur.version || 0), payments: [...this.paymentsView(cur), pay] } as IncomeDto, actor, { ...this.paymentsGuard(cur), ...(clientUid ? { push: { paymentUids: clientUid, paymentReceipts: { clientUid, requestHash } } } : {}) });
  }

  /** Условие записи платежей: прежняя сумма оплат и число платежей (иначе кто-то успел изменить — 409). */
  private paymentsGuard(cur: Record<string, unknown>) {
    const n = ((cur.payments as unknown[] | undefined) ?? []).length;
    return { guard: { paidAmount: (cur.paidAmount as number | undefined) ?? null, ...(n ? { payments: { $size: n } } : { $or: [{ payments: { $exists: false } }, { payments: { $size: 0 } }] }) } as Record<string, unknown> };
  }

  /** Убрать платёж по номеру в списке (0 — первый). */
  async removePayment(id: string, index: number, actor?: AuthenticatedUser, amount?: number, expectedPaymentId?: string, expectedVersion?: number) {
    const cur = await this.model.findOne({ _id: oid(id, 'дохода'), deletedAt: null }).lean().exec();
    if (!cur) throw new NotFoundException('Запись дохода не найдена');
    const have = this.paymentsView(cur);
    if (!Number.isInteger(index) || index < 0 || index >= have.length) throw new NotFoundException('Платежа с таким номером нет');
    const selected = incomePayments(cur)[index];
    if (selected.paymentId && (!expectedPaymentId || expectedVersion === undefined || expectedPaymentId !== selected.paymentId || expectedVersion !== Number(cur.version || 0))) throw new ConflictException('Оплату уже изменили: перечитайте ID и версию');
    if (hasClassificationHistory(selected)) throw new ConflictException('Классифицированную оплату нельзя удалить обычным действием');
    // номер в списке мог сдвинуться: сумма в запросе должна совпасть с платежом по этому номеру
    if (amount !== undefined && Math.abs(have[index].amount - amount) > 0.005) throw new ConflictException('Оплату уже изменили, обновите карточку');
    return this.update(id, { version: expectedVersion ?? Number(cur.version || 0), payments: have.filter((_, i) => i !== index) } as IncomeDto, actor, { ...this.paymentsGuard(cur), allowRemovedPaymentId: selected.paymentId });
  }

  /**
   * Состав договора после «Новый». Админ — всегда. Менеджер — пока заказ «Новый» или «В производстве» (этап 3, решение 2026-10-31);
   * с «Готов к отгрузке» — только админ (409 с причиной). Машинный ключ kppd_ (keyScope) не блокируем.
   * Без actor (вызов из кода) защита не применяется.
   */
  async assertCanChange(orderId: unknown, actor: AuthenticatedUser | undefined) {
    if (!orderId) return;
    const o = await this.connection.db!.collection('salesorders').findOne({ _id: orderId as Types.ObjectId }, { projection: { stage: 1, activeArchiveVersion: 1 } });
    if (o?.activeArchiveVersion != null) throw archiveOrderConflict();
    if (!actor || actor.role === 'admin' || actor.keyScope) return;
    const stage = String(o?.stage || 'new');
    if (o && !['new', 'production'].includes(stage)) {
      throw new ConflictException(`Заказ уже на этапе «${STAGE_LABELS[stage as OrderStage] ?? stage}» — позиции меняет только администратор`);
    }
  }
  private assertOrderOpen(orderId: unknown, actor: AuthenticatedUser | undefined) { return this.assertCanChange(orderId, actor); }

  private async assertAccountingCurrency(orderId:unknown){
    if(!orderId)return;
    const parent=await this.connection.db!.collection('salesorders').findOne({_id:typeof orderId==='string'?oid(orderId,'договора'):orderId,deletedAt:null},{projection:{'legal.currency':1}});
    if(parent?.legal?.currency&&parent.legal.currency!=='RUB')throw new BadRequestException('Для валютного договора сначала требуется подтверждённая рублёвая учётная сумма');
  }

  create(dto: IncomeDto, userId: string | undefined, actor: AuthenticatedUser, conversion: OfferConversion): Promise<void>;
  create(dto: IncomeDto, userId?: string, actor?: AuthenticatedUser): ReturnType<IncomesService['get']>;
  async create(dto: IncomeDto, userId?: string, actor?: AuthenticatedUser, conversion?: OfferConversion): Promise<Awaited<ReturnType<IncomesService['get']>> | void> {
    // Конверсия КП не использует карточку строки. Не загружаем галерею после каждой вставки и повтора.
    const created = (id: unknown) => conversion ? undefined : this.get(String(id));
    const offerPhoto = conversion?.photo;
    await this.assertAccountingCurrency(dto.orderId);
    if (dto.matchingMode === 'manual' && (dto.lineType === 'new_product' || dto.productRequestId)) {
      throw new BadRequestException('Исходная строка не создаёт новое изделие');
    }
    let source:Record<string,unknown>={};
    if(dto.sourceLine){
      if(dto.matchingMode!=='manual'||!dto.orderId||!dto.clientUid)throw new BadRequestException('Строке источника нужны договор и ручное сопоставление');
      await assertIntakeIndexes(this.model,['c164_income_source_row','c164_income_source_uid']);
      const sourceIntakeHash=intakeContentHash(dto);
      const filter={orderId:oid(dto.orderId,'договора'),'sourceLine.documentUid':dto.sourceLine.documentUid,'sourceLine.rowKey':dto.sourceLine.rowKey};
      const duplicate=await this.model.findOne({$or:[filter,{sourceUid:dto.clientUid}]}).setOptions({includeSoftDeleted:true}).lean().exec();
      if(duplicate){if(duplicate.deletedAt||duplicate.sourceIntakeHash!==sourceIntakeHash)throw new ConflictException('Строка источника уже существует с другими данными');return created(duplicate._id);}
      if(dto.title!==dto.sourceLine.title||Number(dto.qty)!==dto.sourceLine.qty)throw new BadRequestException('Название и количество должны совпадать с исходной строкой');
      const entered=dto.amountManual??(Number(dto.qty)*Number(dto.unitPrice));
      if(dto.sourceLine.lineAmount!==undefined&&(!Number.isFinite(entered)||Math.abs(Math.round(entered*100)-Math.round(dto.sourceLine.lineAmount*100))>1))throw new BadRequestException('Сумма строки отличается от источника');
      const parent=await this.connection.db!.collection('salesorders').findOne({_id:filter.orderId,deletedAt:null},{projection:{'legal.documents':1,'legal.currency':1}});
      if(parent?.legal?.currency&&parent.legal.currency!=='RUB')throw new BadRequestException('Для валютной строки сначала требуется подтверждённая рублёвая учётная сумма');
      if(!parent||!parent.legal?.documents?.some((d:any)=>d.uid===dto.sourceLine!.documentUid))throw new BadRequestException('Исходный документ не привязан к договору');
      source={matchingMode:'manual',sourceLine:dto.sourceLine,sourceIntakeHash,sourceUid:dto.clientUid};
    }
    if (dto.clientUid&&!dto.sourceLine) {
      const dup = await this.model.findOne({ clientUid: dto.clientUid }).lean().exec();
      if (dup) return created(dup._id);
    }
    const f = {...await this.toFields(dto),...source};
    if(dto.matchingMode)f.matchingMode=dto.matchingMode;
    await this.assertOrderOpen(f.orderId, actor);
    if (!f.title) throw new BadRequestException('Укажите наименование');
    await this.checkType(f);
    // новое изделие и услугу по названию к изделию не привязываем
    if (dto.matchingMode!=='manual'&&dto.productId === undefined && !f.lineType) f.productId = await this.productByTitle(String(f.title));
    if (f.orderId) {
      await this.applyHeader(f, f.orderId);
      // КМ6: позиция добавлена в договор, уже вошедший в заказ производства, — «не сопоставлена» до подтверждения
      const head = await this.connection.db!.collection("salesorders").findOne({ _id: f.orderId as Types.ObjectId }, { projection: { productionNo: 1 } });
      if (String(head?.productionNo ?? "").trim()) f.matchStatus = "auto";
    }
    this.markService(f);
    protectIncomePaymentWrites({}, f, dto);
    const { amount, reportDate } = this.derive({}, f);
    const document = {
      ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)),
      amount, reportDate, clientUid: dto.clientUid,
      // Только первая вставка из КП. Повтор и ручное редактирование не возвращают удалённое фото.
      ...(offerPhoto && f.orderId && String(f.companyId) === offerPhoto.companyId ? { photoIds: [offerPhoto.id] } : {}),
      createdBy: userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined,
    };
    const requests = f.lineType === 'new_product' ? this.productRequests() : undefined;
    if (f.lineType === 'new_product' && !requests) throw new BadRequestException('Сервис заявок на изделие не доступен');
    const write = () => this.withArticleReferences(f, {}, async (session) => {
      // При повторе транзакции номер и результат одновременного добавления читаем заново.
      const insert: Record<string, unknown> = { ...document };
      if (session && f.orderId) {
        if (dto.clientUid && !dto.sourceLine) {
          const prior = await this.model.findOne({ orderId: f.orderId, clientUid: dto.clientUid }).session(session).lean().exec();
          if (prior) return { doc: prior, duplicate: true, attached: undefined };
        }
        if (f.lineNo === undefined) {
          const last = await this.model.findOne({ orderId: f.orderId, deletedAt: null }).sort({ lineNo: -1 }).session(session).lean().exec();
          insert.lineNo = (last?.lineNo ?? 0) + 1;
        }
      }
      const doc = session ? (await this.model.create([insert], { session }))[0] : await this.model.create(insert);
      const attached = requests && session ? await requests.attachIncomeInSession(doc._id, session, userId, false) : undefined;
      return { doc, attached };
    }, !!requests);
    let result;
    try { result = await (requests ? requests.retryCreation(write) : write()); }
    catch (e) {
      if ((e as { code?: number }).code !== 11000 || !dto.sourceLine) throw e;
      const duplicate = await this.model.findOne({ $or: [
        { orderId: f.orderId, 'sourceLine.documentUid': dto.sourceLine.documentUid, 'sourceLine.rowKey': dto.sourceLine.rowKey },
        { sourceUid: dto.clientUid },
      ] }).setOptions({ includeSoftDeleted: true }).lean().exec();
      if (!duplicate || duplicate.deletedAt || duplicate.sourceIntakeHash !== source.sourceIntakeHash) throw new ConflictException('Строка источника уже существует с другими данными');
      return created(duplicate._id);
    }
    const { doc, attached } = result;
    if ('duplicate' in result && result.duplicate) return created(doc._id);
    if (attached) await requests!.notifyCreated(attached, userId);
    if(dto.matchingMode!=='manual')await this.maybeAutoDesign((doc as { orderId?: unknown }).orderId ?? f.orderId, userId);
    return created(doc._id);
  }

  async update(id: string, dto: IncomeDto, actor?: AuthenticatedUser, opts: { guard?: Record<string, unknown>; push?: Record<string, unknown>; allowRemovedPaymentId?: string } = {}) {
    const cur = await this.model.findOne({ _id: oid(id, 'дохода'), deletedAt: null }).lean().exec();
    if (!cur) throw new NotFoundException('Запись дохода не найдена');
    await this.assertCanChange(cur.orderId, undefined);
    if(dto.sourceLine&&legalHash(dto.sourceLine)!==legalHash(cur.sourceLine))throw new ConflictException('Исходная строка неизменяема');
    if(dto.matchingMode&&dto.matchingMode!==cur.matchingMode)throw new ConflictException('Режим источника фиксируется при создании');
    if(cur.matchingMode==='manual'&&(dto.lineType==='new_product'||dto.productRequestId||dto.orderId!==undefined&&String(dto.orderId||'')!==String(cur.orderId||'')))throw new ConflictException('Исходная строка остаётся в своём договоре без автоматического создания изделия');
    if(dto.orderId!==undefined&&String(dto.orderId||'')!==String(cur.orderId||''))await this.assertAccountingCurrency(dto.orderId);
    // C049-1: устаревшая правка — до любых проверок и побочных записей
    if (isStale(cur as { version?: unknown }, dto.version)) throw staleError('Позицию');
    const f = await this.toFields({ ...dto, ...(dto.articleId !== undefined && String(dto.articleId || '') === String(cur.articleId || '') ? { articleId: undefined } : {}) });
    if (cur.cancelledAt && (dto.payments !== undefined || !!dto.paidDate)) throw new ConflictException('Позиция отменена — новая оплата недоступна');
    // защищённые поля — только если значение реально меняется (форма шлёт и неизменённые)
    const same = (k: string) => String(f[k] ?? '') === String((cur as Record<string, unknown>)[k] ?? '');
    if (LOCKED_FIELDS.some((k) => k in f && !same(k))) await this.assertOrderOpen(cur.orderId, actor);
    if ('orderId' in f && !same('orderId')) { await this.assertOrderOpen(cur.orderId, actor); await this.assertOrderOpen(f.orderId, actor); }
    if ('title' in f && !f.title) throw new BadRequestException('Наименование не может быть пустым');
    const orderId = 'orderId' in f ? f.orderId : cur.orderId;
    if (orderId && ('orderId' in f || HEADER_CACHE.some((k) => k in f) || dto.companyName !== undefined)) await this.applyHeader(f, orderId);
    if (incomePayments(cur).length && 'companyId' in f && String(f.companyId || '') !== String(cur.companyId || '')) throw new ConflictException('Компания уже принятых оплат зафиксирована: изменение требует отдельной сверки');
    protectIncomePaymentWrites(cur as unknown as Record<string, unknown>, f, dto, opts);
    // КМ6: название изменили — прежнее сопоставление недействительно, нужно подтвердить заново (пока явно не задано изделие)
    if ("title" in f && !same("title") && dto.productId === undefined && (cur.matchStatus || cur.productId)) f.matchStatus = "auto";
    // выбрали существующее изделие у «нового» — позиция становится обычной
    if (dto.productId && dto.lineType === undefined && cur.lineType === 'new_product') f.lineType = 'product';
    await this.checkType(f, cur as Record<string, unknown>);
    this.markService(f, cur as Record<string, unknown>);
    const { amount, reportDate } = this.derive(cur as Record<string, unknown>, f);
    const set: Record<string, unknown> = { amount, editedInApp: true }, unset: Record<string, ''> = {};
    for (const [k, v] of Object.entries(f)) (v === undefined ? (unset[k] = '') : (set[k] = v));
    if (reportDate) set.reportDate = reportDate; else unset.reportDate = '';
    // version — в том же фильтре (атомарно с записью); у guard платежей и версии может быть свой $or — тогда через $and
    const g = opts.guard ?? {}, vf = versionFilter(dto.version ?? Number(cur.version || 0));
    let filter: Record<string, unknown> = '$or' in g && '$or' in vf ? { _id: cur._id, $and: [g, vf] } : { _id: cur._id, ...g, ...vf };
    const contextChanged = ['productId', 'orderId', 'lineType'].some(k => k in f && !same(k));
    if (contextChanged) {
      filter = { $and: [filter, epochFilter(epochOf(cur))] };
      if ('productId' in f && !same('productId') && cur.passportSelection?.mode === 'attachment') set.passportSelection = { ...cur.passportSelection, revision: Number(cur.passportSelection.revision ?? 0) + 1, invalidatedAt: new Date(), invalidReason: 'PRODUCT_CHANGED' };
    }
    const type = 'lineType' in f ? f.lineType : cur.lineType;
    const attachRequest = cur.matchingMode !== 'manual' && !cur.cancelledAt && type === 'new_product'
      && (!cur.productRequestId || cur.lineType !== 'new_product' || ('title' in f && !same('title')));
    const requestAffected = cur.productRequestId && ['qty', 'lineType', 'productId', 'serviceId', 'productRequestId', 'matchStatus'].some(k => k in f);
    const requests = attachRequest || requestAffected ? this.productRequests() : undefined;
    const value = (key: string) => key in f ? f[key] : (cur as Record<string, unknown>)[key];
    const stillPending = type === 'new_product' && !value('productId') && !value('serviceId') && !['none', 'confirmed'].includes(String(value('matchStatus')));
    const write = () => this.withArticleReferences(f, cur as Record<string, unknown>, async (session) => {
      const detach = requests && session && requestAffected && !attachRequest && !stillPending
        && await requests.isOpen(cur.productRequestId!, session);
      const updates = detach ? { ...set } : set;
      const removals = detach ? { ...unset, productRequestId: '' } : unset;
      if (detach) delete updates.productRequestId;
      const res = await this.model.updateOne(filter, {
        $set: updates, $inc: { version: 1, ...(contextChanged ? { passportEpoch: 1 } : {}) },
        ...(Object.keys(removals).length ? { $unset: removals } : {}), ...(opts.push ? { $push: opts.push } : {}),
      }, session ? { session } : {}).exec();
      if (!res.matchedCount) throw staleError('Позицию');
      if (!requests || !session) return;
      if (attachRequest) return requests.attachIncomeInSession(cur._id, session, actor?.id, false);
      if (requestAffected) await requests.recalc(cur.productRequestId, session);
    }, !!requests, dto.version !== undefined && f.lineType === 'service' && cur.lineType !== 'service' && !cur.productId);
    const attached = await (attachRequest && requests ? requests.retryCreation(write) : write());
    if (attached) await requests!.notifyCreated(attached, actor?.id);
    await this.notifyNoContract(cur as Record<string, unknown>, f, actor).catch(() => undefined);
    if (cur.matchingMode!=='manual'&&('productId' in f || 'lineType' in f || 'matchStatus' in f)) {
      await this.maybeAutoDesign(orderId, actor?.id);
    }
    return this.get(id);
  }

  /** СВ-11 (3): появился новый платёж у позиции без договора — сообщить Бухгалтерии (один раз на позицию). */
  async notifyNoContract(cur: Record<string, unknown>, f: Record<string, unknown>, actor?: AuthenticatedUser) {
    if (!this.zones || !Array.isArray(f.payments)) return;
    const before = ((cur.payments as unknown[] | undefined) ?? []).length;
    if ((f.payments as IncomePayment[]).length <= before) return;
    const orderId = ('orderId' in f ? f.orderId : cur.orderId) as Types.ObjectId | undefined;
    const order = orderId ? await this.connection.db!.collection('salesorders').findOne({ _id: orderId, deletedAt: null }) : null;
    if (!noContract(order)) return;
    const last = (f.payments as IncomePayment[])[(f.payments as IncomePayment[]).length - 1];
    const customer = (('customer' in f ? f.customer : cur.customer) as string | undefined) ?? undefined;
    await this.zones.notifyZone('accounting', {
      type: 'income_no_contract', text: incomeNoContractText(Number(last?.amount) || 0, customer),
      href: orderId ? `#salesorders?open=${String(orderId)}&item=${String(cur._id)}` : `#money?open=${String(cur._id)}`,
    }, { actorId: actor?.id, dedupeDays: INCOME_NO_CONTRACT_DEDUPE_DAYS });
  }

  async addPhoto(id: string, photoId: string) {
    const _id = oid(id, 'позиции'); const pid = oid(photoId, 'фото');
    if (!(await this.connection.db!.collection('photos').findOne({ _id: pid }))) throw new NotFoundException('Фото не найдено — загрузите ещё раз');
    const res = await withLineWrite(this.connection, _id, session => this.model.updateOne({ _id, deletedAt: null }, { $addToSet: { photoIds: pid }, $set: { editedInApp: true } }, { session }).exec());
    if (!res.matchedCount) throw new NotFoundException('Позиция не найдена');
    return this.get(id);
  }

  /** Сделать фото главным (первым). */
  async mainPhoto(id: string, photoId: string) {
    const _id = oid(id, 'позиции');
    await withLineWrite(this.connection, _id, session => photoToFront((f, u) => this.model.updateOne(f, u, { session }).exec(), { _id, deletedAt: null }, oid(photoId, 'фото')));
    return this.get(id);
  }

  async removePhoto(id: string, photoId: string) {
    const _id = oid(id, 'позиции'); const pid = oid(photoId, 'фото');
    const res = await withLineWrite(this.connection, _id, session => this.model.updateOne({ _id, deletedAt: null }, { $pull: { photoIds: pid }, $set: { editedInApp: true } }, { session }).exec());
    if (!res.matchedCount) throw new NotFoundException('Позиция не найдена');
    return this.get(id);
  }

  async remove(id: string, actor?: AuthenticatedUser) {
    const first = await this.model.findOne({ _id: oid(id, 'дохода'), deletedAt: null }).lean().exec();
    if (!first) throw new NotFoundException('Запись дохода не найдена');
    await this.assertOrderOpen(first.orderId, actor);
    if (incomePayments(first).length || Number(first.paidAmount) > 0) throw new ConflictException('У позиции есть оплата — сначала уберите платежи');
    const expectedVersion = Number(first.version || 0), session = await this.connection.startSession();
    try { await session.withTransaction(async () => {
      await claimWritableOrders(this.connection.db!, session, [first.orderId]);
      const cur = await this.model.findOne({ _id: first._id, deletedAt: null }).session(session).lean().exec();
      if (!cur || Number(cur.version || 0) !== expectedVersion) throw staleError('Позицию');
      if (incomePayments(cur).length || Number(cur.paidAmount) > 0) throw new ConflictException('У позиции есть оплата — сначала уберите платежи');
      if (await this.connection.db!.collection('shipments').countDocuments({ deletedAt: null, 'lines.incomeId': cur._id }, { session })) throw new ConflictException('Позиция отгружена — сначала отмените отгрузку');
      const changed = await this.model.updateOne({ _id: cur._id, deletedAt: null, ...versionFilter(expectedVersion) }, { $set: { deletedAt: new Date(), editedInApp: true }, $inc: { version: 1, passportEpoch: 1 } }, { session }).exec();
      if (!changed.matchedCount) throw staleError('Позицию');
    }); } finally { await session.endSession(); }
    if (first.productRequestId) await this.productRequests()?.recalc(first.productRequestId);
    return { id, deleted: true };
  }

  async restore(id: string, actor?: AuthenticatedUser) {
    const first = await this.model.findOne({ _id: oid(id, 'дохода'), deletedAt: { $ne: null } }).setOptions({ includeSoftDeleted: true }).lean().exec();
    if (!first) throw new NotFoundException('Записи нет в корзине');
    await this.assertOrderOpen(first.orderId, actor);
    const expectedVersion = Number(first.version || 0), session = await this.connection.startSession();
    try { await session.withTransaction(async () => {
      await claimWritableOrders(this.connection.db!, session, [first.orderId]);
      const fresh = await this.model.findOne({ _id: first._id, deletedAt: { $ne: null } }).setOptions({ includeSoftDeleted: true }).session(session).lean().exec();
      if (!fresh || Number(fresh.version || 0) !== expectedVersion) throw staleError('Позицию');
      const changed = await this.model.updateOne({ _id: fresh._id, deletedAt: { $ne: null }, ...versionFilter(expectedVersion) }, { $set: { deletedAt: null, editedInApp: true }, $inc: { version: 1, passportEpoch: 1 } }, { session }).setOptions({ includeSoftDeleted: true }).exec();
      if (!changed.matchedCount) throw staleError('Позицию');
    }); } finally { await session.endSession(); }
    return this.get(id);
  }

  /** Подсказки формы: наши компании, заказчики и формы оплаты, которые уже встречались. */
  async lookups() {
    const [companies, customers, forms, dict] = await Promise.all([
      ourCompanies(this.connection),
      customerNames(this.connection.db!), // ЗЧ.1: один источник «Заказчики»
      this.model.distinct('paymentForm', { deletedAt: null }).exec(),
      this.connection.db!.collection('dict_values').find({ dict: 'paymentForms', deletedAt: null }, { projection: { name: 1 } }).toArray(), // SPR-2: справочник «Формы оплаты»
    ]);
    // справочник первым (его написание главнее), затем встреченные в данных; «б/р», «нал» — пока справочник пуст; дубли разного написания схлопываются
    const seen = new Set<string>();
    const paymentForms = [...dict.map((d) => d.name), ...(dict.length ? [] : ['б/р', 'б/р 30%', 'б/р 50%', 'нал']), ...forms]
      .map((v) => String(v ?? '').replace(/\s+/g, ' ').trim()).filter((v) => v && !seen.has(sameKey(v)) && seen.add(sameKey(v)))
      .sort((x, y) => x.localeCompare(y, 'ru'));
    return { companies: companies.map((c) => ({ id: String(c.id), name: c.name })), customers, paymentForms, paymentMethods: PAYMENT_METHODS };
  }

  /** Операции чужих модулей. Сессия уже открыта у вызывающего: вторую транзакцию не начинаем. */
  syncOrderHeader(orderId: Types.ObjectId, fields: Record<string, unknown>, session: ClientSession): Promise<void> { return syncOrderHeaderCache(this.connection.db!, orderId, fields, session); }
  async softDeleteWithOrder(orderId: Types.ObjectId, now: Date, session: ClientSession): Promise<void> { await softDeleteLinesWithOrder(this.connection.db!, orderId, now, session); }
  async restoreWithOrder(orderId: Types.ObjectId, session: ClientSession): Promise<void> { await restoreLinesDeletedWithOrder(this.connection.db!, orderId, session); }
  confirmLineProduct(lineId: Types.ObjectId, orderId: Types.ObjectId, productId: Types.ObjectId, session: ClientSession): Promise<void> { return confirmOrderLineProduct(this.connection.db!, lineId, orderId, productId, session); }
  matchLine(lineId: Types.ObjectId, productId: Types.ObjectId | null, by: Types.ObjectId | undefined, now: Date, session: ClientSession): Promise<void> { return matchIncomeLine(this.connection.db!, lineId, productId, by, now, session); }
  async renameCustomer(ids: readonly unknown[], customer: string, session: ClientSession): Promise<void> { await renameCustomerLines(this.connection.db!, ids, customer, session); }
  async bindDraft(ids: readonly unknown[], productId: unknown, session: ClientSession): Promise<void> { await bindDraftProduct(this.connection.db!, ids, productId, session); }
  async attachNewProduct(incomeId: Types.ObjectId, requestId: Types.ObjectId, session: ClientSession): Promise<void> { await attachIncomeNewProductRequest(this.connection.db!, incomeId, requestId, session); }
  async confirmRequest(requestId: Types.ObjectId, ids: Types.ObjectId[], productId: Types.ObjectId, by: Types.ObjectId | undefined, now: Date, session: ClientSession): Promise<void> { await confirmRequestLines(this.connection.db!, requestId, ids, productId, by, now, session); }
  async renameDictionaryText(field: 'paymentForm' | 'color', fromName: string, toName: string): Promise<void> { await renameIncomeText(this.connection.db!, field, fromName, toName); }
  async bumpPassportEpoch(filter: Record<string, unknown>, session: ClientSession): Promise<void> { await bumpIncomePassportEpoch(this.connection.db!, filter, session); }
  setPassportSelection(id: Types.ObjectId, selection: { mode?: string; revision?: number }, session: ClientSession): Promise<void> { return setIncomePassportSelection(this.connection.db!, id, selection, session); }
  classifyPayment(id: unknown, documentVersion: number, set: Record<string, unknown>, session: ClientSession): Promise<void> { return applyIncomeClassification(this.connection.db!, id, documentVersion, set, session); }
  markCancelled(id: unknown, expectedVersion: number, reason: string, actorId: string | undefined, session: ClientSession): Promise<void> { return markIncomeCancelled(this.connection.db!, id, expectedVersion, reason, actorId, session); }
  restoreCancelledLine(id: unknown, expectedVersion: number, session: ClientSession): Promise<void> { return restoreCancelledIncome(this.connection.db!, id, expectedVersion, session); }
  moveLineToOrder(id: unknown, expectedVersion: number, set: Record<string, unknown>, unset: Record<string, ''>, session: ClientSession): Promise<void> { return moveIncomeToOrder(this.connection.db!, id, expectedVersion, set, unset, session); }

  /**
   * Зафиксировать идентификаторы оплат. Повтор того же clientUid проверяется до вызова.
   * Несовпавшая версия не пишет журнал. Обрыв журнала откатывает правку вместе с сессией.
   */
  async commitPaymentIdentities(cur: { _id: Types.ObjectId }, version: number, set: Record<string, unknown>, receipt: { clientUid: string; planHash: string; identityMapping: Record<string, string> }, actor: AuthenticatedUser | undefined, mapping: Record<string, string>, totals: unknown, session: ClientSession) {
    const changed = await this.model.updateOne({ _id: cur._id, ...versionFilter(version) }, { $set: set, $inc: { version: 1 }, $push: { paymentIdentityReceipts: receipt } }, { session }).exec();
    if (!changed.matchedCount) throw new ConflictException('Источник изменился: перечитайте план');
    await this.connection.db!.collection('auditlogs').insertOne({ action: 'income.payment-identities.materialized', entityType: 'Income', entityId: cur._id, userId: actor?.id ? oid(actor.id, 'автора') : undefined, userName: actor?.username, createdAt: new Date(), details: { before: { version, planHash: receipt.planHash }, after: { version: version + 1, identityMapping: mapping }, meta: { metadataOnly: true, totals } } }, { session });
  }
}
