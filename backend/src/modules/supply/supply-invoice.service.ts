import { createHash } from 'node:crypto';
import { assertOperational } from './supply-max-history';
import { assertOrderedTransfer, attachDraftCommand } from './basket-ordered-attach';
import { ACTIVE_BASKET_REQUEST, type BasketDocument, SupplyBasketLinksService } from './supply-basket-links.service';
import { supplyOrderedQty } from '../../common/supply-ordered-qty';
import { prepareInvoiceExtras, visibleInvoiceExtras } from './invoice-extra-fields';
import { attachmentFinancialLines, attachmentQuantities, attachmentReceipt, checkAttachment } from './invoice-attachment';
import { claimStockLinks } from '../../common/order-archive/write';
import { SupplyUndatedPaymentsService } from './supply-undated-payments.service';
import { hasUndatedPayment, undatedLocked } from './undated-payment';
import { UndatedInvoicePaymentDto, RevokeUndatedInvoicePaymentDto } from './dto-invoice';
import { invoicePaymentSummaries } from './invoice-payment-summary';
import { expenseArticleMatch } from './expense-article-filter';
import { invoiceSearch } from './invoice-search';
import { SupplyInvoicePaymentsService } from './supply-invoice-payments.service';
import { FINANCIAL_META, SOURCE_LINE_KEYS, cents, financials, visibleDelivery, factDate, legacyReconciliation, type FinancialRecord } from './invoice-financials';
import { CreateInvoicePaymentDto, ReceiveInvoiceDto, VoidInvoicePaymentDto } from './dto-invoice';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import type { StockScope } from '../../common/stock-scope';
import { canSeeMoney } from '../../common/roles-hierarchy';
import { docInScope, docScopeMatch } from '../../common/supply-scope';
import { parseSheetDate } from '../../common/date-parse';
import { escapeRe, oid } from '../../common/list-query';
import { adminOverride, assertAdminActor, isAdminActor, overrideConfirm, overrideReason, type OverridePlan, type OverrideActor } from '../../common/admin-override';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MaterialPriceService } from '../material/material-price.service';
import type { PriceSource } from '../material/material-price.schema';
import { AttachFreeInvoiceDraftDto, CorrectInvoiceSupplierDto, MergeInvoicesDto, ReturnInvoiceBasketLinesDto, PatchInvoiceDto, PatchInvoiceDraftBasketDto, PatchInvoiceDraftCompositionDto, PatchInvoiceLineDto } from './dto-invoice';
import { ISSUED_GATE, ORDERED_GATE, missing, normInvoiceNo } from './supply-invoice-rules';
import { guardLegacyInvoiceIdentity, INVOICE_IDENTITY_FIELDS, lockInvoiceIdentity } from './supply-invoice-identity';
import { SupplyInvoice, SupplyInvoiceDocument } from './supply-invoice.schema';
import { SupplyRequest, SupplyRequestDocument } from './supply-request.schema';
import { SupplyService } from './supply.service';
import { type BasketOrderPacket, basketDetachHistoryBlocker, basketDetachPreview, basketReturnBlocker, readBasketReturnFacts } from './basket-order-origin';
import type { OrderBasketDto, ReturnBasketDetachInvoiceDto } from './dto-baskets';
import { hasStoredCutting } from './template-cutting';

type Lean = Record<string, unknown>;
type DraftMergeContext = { scope: StockScope | null; organizationId?: string | null; fieldScope?: string; actorId: string; showProduct?: boolean };
type OrderedSource = { basket: BasketDocument; operationId: string; showProduct?: boolean };
export type DraftLineEdit = { version: number; scope: StockScope | null; fieldScope?: string };


/**
 * Счета поставщиков (`supplyinvoices`). Строки счёта — заявки с `invoiceId`; поля счёта в заявках
 * (invoiceNo, invoiceDate, priceHint, companyId, paid, paidAt) — копия, пишется здесь, в одной транзакции со счётом.
 * Ворота — supply-invoice-rules.ts; финансовые поля legacy PATCH /supply/requests отдельно защищены SupplyService.
 */
@Injectable()
export class SupplyInvoiceService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SupplyInvoice.name) private readonly model: Model<SupplyInvoiceDocument>,
    @InjectModel(SupplyRequest.name) private readonly requests: Model<SupplyRequestDocument>,
    private readonly supply: SupplyService,
    private readonly prices: MaterialPriceService,
    private readonly notices: NotificationsService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly ledger?: SupplyInvoicePaymentsService,
    @Optional() private readonly undated?: SupplyUndatedPaymentsService,
    @Optional() private readonly basketLinks?: SupplyBasketLinksService,
  ) {}

  private async claimRequests(filter: Record<string, unknown>, session: ClientSession) {
    const rows = await this.requests.find(filter, { salesOrderId: 1, salesOrderLineId: 1 }).setOptions({ includeSoftDeleted: true }).session(session).lean().exec();
    await claimStockLinks(this.connection.db!, session, rows);
  }

  private async tx<T>(fn: (s: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let out!: T;
      await session.withTransaction(async () => { out = await fn(session); });
      return out;
    } finally { await session.endSession(); }
  }

  private async recheckIntakeIdentity(inv: Lean, changes: Lean, reason: string | undefined, session: ClientSession) {
    if (!INVOICE_IDENTITY_FIELDS.some(field => field in changes)) return;
    await lockInvoiceIdentity(this.connection, session);
    const fresh = await this.model.findOne({ _id: inv._id, deletedAt: null }).session(session).lean().exec() as Lean | null;
    if (!fresh || fresh.version !== inv.version) throw new ConflictException('Реквизиты счёта изменились — обновите карточку');
    return guardLegacyInvoiceIdentity(this.connection, fresh, changes, reason, session);
  }

  private async orgNames(ids: unknown[], session?: ClientSession) {
    const list = ids.filter(Boolean).map((i) => new Types.ObjectId(String(i)));
    const docs = list.length ? await this.connection.db!.collection('organizations').find({ _id: { $in: list } }, { projection: { name: 1, shortName: 1 }, session }).toArray() : [];
    return new Map(docs.map((d) => [String(d._id), String(d.shortName || d.name)]));
  }

  private async load(id: string, withAttachment = false, readOnly = false): Promise<Lean> {
    const query = this.model.findOne({ _id: oid(id, 'счёта'), deletedAt: null });
    if (withAttachment) query.select('+attachmentReceipt');
    const inv = await query.lean().exec();
    if (!inv) throw new NotFoundException('Счёт не найден');
    if (!readOnly) assertOperational(inv);
    return inv as Lean;
  }

  /**
   * Финансовые правки и добавление строк разрешены до приёмки; хотя бы одна принятая строка
   * фиксирует весь счёт. Оплата сама по себе не блокирует редактирование до приёмки.
   */
  private async lockReason(inv: Lean, session?: ClientSession): Promise<string | null> {
    assertOperational(inv);
    if (hasUndatedPayment(inv)) return 'Оплата подтверждена без даты — сначала заполните дату или снимите подтверждение';
    if (inv.paymentAccountingVersion === 1 && Number(inv.paidAmount) > 0) return 'По счёту есть фактические платежи — финансовая база зафиксирована';
    if (inv.receiptBoundaryAt) return 'По счёту уже началась приёмка на склад — финансовые поля заблокированы';
    if (typeof this.requests.countDocuments === 'function') {
      const query = this.requests.countDocuments({ invoiceId: inv._id, deletedAt: null, status: 'received' });
      if (session) query.session(session);
      const received = await query.exec();
      if (Number(received) > 0) return 'По счёту уже есть приёмка на склад — финансовые поля заблокированы';
    }
    return null;
  }

  /** Пишет тот же invoice-документ в транзакции, что и первая приёмка; Mongo конфликт сериализует операции. */
  private async touchFinancialInvoice(invoiceId: unknown, session: ClientSession, expectedVersion?: unknown) {
    const result = await this.model.updateOne(
      { _id: invoiceId, deletedAt: null, maxHistory: { $ne: true }, 'undatedPaymentEvidence.state': { $ne: 'pending' }, ...(expectedVersion !== undefined ? { version: Number(expectedVersion) } : {}), $and: [{ $or: [{ receiptBoundaryAt: null }, { receiptBoundaryAt: { $exists: false } }] }, { $or: [{ paymentAccountingVersion: { $ne: 1 } }, { paidAmount: { $lte: 0 } }] }] },
      { $inc: { version: 1 } }, { session },
    ).exec();
    if (!result.matchedCount) throw new BadRequestException('По счёту уже началась приёмка — финансовые поля заблокированы');
  }

  private assertDraftVersion(inv: Lean, draft?: DraftLineEdit) {
    assertOperational(inv);
    if (!draft) return;
    if (Number(inv.version ?? 0) !== draft.version) throw new ConflictException('Счёт изменился — обновите карточку');
    if (inv.status !== 'draft') {
      throw new ConflictException('Изменение состава доступно только для черновика');
    }
  }

  private async assertLineEditAllowed(inv: Lean, session: ClientSession, draft: DraftLineEdit, added: Types.ObjectId[] = []) {
    const db = this.connection.db!;
    const invoiceId = String(inv._id);
    const lines = await this.requests.distinct('_id', { invoiceId: inv._id, deletedAt: null }).session(session).exec();
    const ids = [...lines, ...added];
    if (draft.scope) {
      const match = await docScopeMatch(this.connection, draft.scope, session);
      const visible = await this.requests.countDocuments({ _id: { $in: ids }, deletedAt: null, ...match }).session(session).exec();
      if (!lines.length || visible !== ids.length) throw new ForbiddenException('Есть позиции не из вашего склада');
    }
    const packet = { invoiceIds: [invoiceId], requestIds: ids.map(String) };
    const facts = await readBasketReturnFacts(db, [packet], session);
    const current = facts.invoices.get(invoiceId);
    if (!current || current.deletedAt) throw new ConflictException('Счёт изменился — обновите карточку');
    this.assertDraftVersion(current, draft);
    const historicalRows = [...(facts.byInvoice.get(invoiceId) ?? []), ...added.map(id => facts.requests.get(String(id)))];
    if (historicalRows.some(row => row?.status === 'received' || Number(row?.receiptOrderedQty) > 0)) {
      throw new ConflictException('По заявкам уже началась приёмка');
    }
    const blocker = basketDetachHistoryBlocker(packet, facts);
    if (blocker) throw new ConflictException(blocker);
    return current;
  }

  private async touchLineEdit(inv: Lean, session: ClientSession, draft?: DraftLineEdit, added: Types.ObjectId[] = []) {
    if (!draft) return this.touchFinancialInvoice(inv._id, session, inv.version);
    const current = await this.assertLineEditAllowed(inv, session, draft, added);
    const touched = await this.model.updateOne({
      _id: inv._id, deletedAt: null, status: 'draft', no: current.no ?? null, maxHistory: { $ne: true },
      version: current.version ?? null, receiptBoundaryAt: null,
    }, { $set: { version: draft.version + 1 } }, { session }).exec();
    if (!touched.matchedCount) throw new ConflictException('Счёт изменился — обновите карточку');
  }

  private getLineEditInvoice(id: string, draft?: DraftLineEdit) {
    return draft ? this.get(id, draft.scope, draft.fieldScope) : this.get(id);
  }

  private async paymentLines(inv: Lean, session: ClientSession) {
    const lines = await this.requests.find({ invoiceId: inv._id, deletedAt: null, status: { $ne: 'cancelled' } }).session(session).lean().exec() as Lean[];
    return lines.map((line) => ({
      requestId: line._id as Types.ObjectId, lineAmount: Number(line.priceHint) || 0, qty: Number(line.qty) || 0,
      ...(line.companyId ? { companyId: line.companyId as Types.ObjectId } : {}),
      ...(line.categoryId ? { categoryId: line.categoryId as Types.ObjectId } : {}),
      ...(line.supplierId ? { supplierId: line.supplierId as Types.ObjectId } : {}),
      ...(line.supplierName ? { supplierName: String(line.supplierName) } : {}),
      ...(line.salesOrderId ? { salesOrderId: line.salesOrderId as Types.ObjectId } : {}),
      salesOrderLineId: (line.salesOrderLineId as Types.ObjectId | undefined) ?? null,
      ...(line.costCenter ? { costCenter: String(line.costCenter) } : {}),
      ...(line.title ? { title: String(line.title) } : {}), ...(line.num !== undefined ? { num: line.num as number | string } : {}),
      ...(inv.no ? { invoiceNo: String(inv.no) } : {}),
    }));
  }

  private async recordPaymentAdjustment(inv: Lean, session: ClientSession, input: {
    reason?: string; actorId?: string; operation: 'line_edit' | 'lines_added' | 'line_removed'; beforeAmount: number; afterAmount: number; requestIds: Types.ObjectId[];
  }) {
    if (inv.status !== 'paid' && !(inv.paymentAccountingVersion === 1 && Number(inv.paidAmount) > 0)) return;
    const reason = input.reason?.trim()
      || (input.operation === 'lines_added' ? 'Добавление позиций' : '')
      || (input.operation === 'line_edit' ? 'Изменение позиции' : '');
    if (!reason) throw new BadRequestException('Для изменения оплаченного счёта укажите причину сверки/корректировки');
    const by = input.actorId && Types.ObjectId.isValid(input.actorId) ? new Types.ObjectId(input.actorId) : undefined;
    await this.model.updateOne({ _id: inv._id }, { $push: { paymentAdjustments: {
      at: new Date(), ...(by ? { by } : {}), reason, operation: input.operation,
      beforeAmount: input.beforeAmount, afterAmount: input.afterAmount,
      delta: Math.round((input.afterAmount - input.beforeAmount) * 100) / 100, requestIds: input.requestIds,
    } } }, { session }).exec();
  }

  /** Сумма строк счёта: `priceHint` — сумма строки (не цена за единицу), отменённые строки не считаем. */
  private async linesSum(inv: Lean): Promise<number> {
    const lines = this.requests.find ? await this.requests.find({ invoiceId: inv._id, deletedAt: null, status: { $ne: 'cancelled' } }).lean().exec() as Lean[] : [];
    if (inv.deliveryAmount) return financials(inv, lines).accountingAmountRub ?? 0;
    return Math.round(lines.reduce((t, l) => t + (Number(l.priceHint) || 0), 0) * 100) / 100;
  }

  private invoiceAmount(inv: Lean, lines: Lean[]): number | null {
    if (inv.deliveryAmount) return financials(inv, lines).accountingAmountRub;
    return Math.round(lines.reduce((total, line) => total + (Number(line.priceHint) || 0), 0) * 100) / 100;
  }

  /** Пересчёт выполняется в транзакции. Услуга доставки входит в итог отдельно от товаров. */
  private async recalcAmount(inv: Lean, session: ClientSession): Promise<number> {
    const lines = await this.linesOf(inv, session);
    const amount = this.invoiceAmount(inv, lines) ?? 0;
    if (Number(inv.amount ?? -1) !== amount) await this.model.updateOne({ _id: inv._id }, { $set: { amount }, $inc: { version: 1 } }, { session }).exec();
    return amount;
  }

  /** Строки счёта (для явного объединения): без удалённых и отменённых. */
  private async linesOf(inv: Lean, session?: ClientSession): Promise<Lean[]> {
    const q = this.requests.find({ invoiceId: inv._id, deletedAt: null, status: { $ne: 'cancelled' } });
    return (session ? await q.session(session).lean().exec() : await q.lean().exec()) as Lean[];
  }

  /** Договоры поставщиков по id: contractId → { no, date, status } (удалённые не показываем). */
  private async contractInfo(ids: unknown[]) {
    const list = [...new Set(ids.filter(Boolean).map(String))].map((i) => new Types.ObjectId(i));
    const docs = list.length ? await this.connection.db!.collection('suppliercontracts').find({ _id: { $in: list }, deletedAt: null }, { projection: { no: 1, date: 1 } }).toArray() : [];
    return new Map(docs.map((d) => [String(d._id), { contractNo: (d.no as string) ?? null, contractDate: (d.date as Date) ?? null }]));
  }

  /** Договор для счёта: существует, не удалён, того же поставщика; закрытый — только если уже выбран. */
  private async checkContract(contractId: string, supplierId: unknown, current: unknown): Promise<Types.ObjectId> {
    const c = await this.connection.db!.collection('suppliercontracts').findOne({ _id: oid(contractId, 'договора'), deletedAt: null });
    if (!c) throw new BadRequestException('Договор не найден');
    if (!supplierId || String(c.supplierId) !== String(supplierId)) throw new BadRequestException('Договор другого поставщика');
    if (c.status === 'closed' && String(current ?? '') !== String(c._id)) throw new BadRequestException('Договор закрыт — выберите действующий');
    return c._id;
  }

  /** Номера заказов/договоров по заявкам: salesOrderId → { orderNo, productionNo, contractNo }. */
  private async orderInfo(reqs: Lean[]) {
    const ids = [...new Set(reqs.map((r) => r.salesOrderId).filter(Boolean).map(String))].map((i) => new Types.ObjectId(i));
    const docs = ids.length ? await this.connection.db!.collection('salesorders').find({ _id: { $in: ids } }, { projection: { orderNo: 1, productionNo: 1, contractNo: 1 } }).toArray() : [];
    return new Map(docs.map((d) => [String(d._id), { orderNo: (d.orderNo as string) ?? null, productionNo: (d.productionNo as string) ?? null, contractNo: (d.contractNo as string) ?? null }]));
  }

  /** Склады (WZ): какие из заявок видны в доступе (null — все). */
  private async visibleRequests(ids: Types.ObjectId[], scope: StockScope | null): Promise<Set<string> | null> {
    if (!scope) return null;
    if (!ids.length) return new Set();
    const sc = await docScopeMatch(this.connection, scope);
    return new Set((await this.requests.distinct('_id', { _id: { $in: ids }, ...sc }).exec()).map(String));
  }

  /** Склады (WZ): менять счёт можно, только если все его заявки из своего склада, иначе 403. */
  async assertWhole(id: string, scope: StockScope | null, requireVisibleLine = false): Promise<void> {
    if (!scope) return;
    const ids = await this.requests.distinct('_id', { invoiceId: oid(id, 'счёта'), deletedAt: null }).exec() as Types.ObjectId[];
    const vis = await this.visibleRequests(ids, scope);
    if (requireVisibleLine && !vis?.size) throw new ForbiddenException('Этот счёт не из вашего склада');
    if (vis && ids.some((x) => !vis.has(String(x)))) throw new ForbiddenException('В этом счёте есть заявки не из вашего склада');
  }

  /** Склады (WZ): заявки для нового счёта — только из своего склада. */
  async assertRequests(requestIds: string[], scope: StockScope | null): Promise<void> {
    if (!scope) return;
    const ids = [...new Set(requestIds)].filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x));
    const vis = await this.visibleRequests(ids, scope);
    if (vis && ids.some((x) => !vis.has(String(x)))) throw new ForbiddenException('Среди заявок есть не из вашего склада');
  }

  /** Склады (WZ): итог по фильтру считается по видимым строкам (смешанный счёт — только своя часть), как amount в списке. */
  private async scopedSum(f: Lean, scope: StockScope): Promise<number> {
    const invs = await this.model.find(f).select('amount deliveryAmount currency financialLines exchangeRate confirmedAmountRub vatMode vatRate').lean().exec() as Lean[];
    if (!invs.length) return 0;
    const all = await this.requests.find({ invoiceId: { $in: invs.map((i) => i._id) }, deletedAt: null, status: { $ne: 'cancelled' } }).lean().exec() as Lean[];
    const vis = await this.visibleRequests(all.map((x) => x._id as Types.ObjectId), scope);
    const by = new Map<string, { rows: Lean[]; mine: number; sum: number }>();
    for (const x of all) {
      const k = String(x.invoiceId); const e = by.get(k) ?? { rows: [], mine: 0, sum: 0 };
      e.rows.push(x); if (!vis || vis.has(String(x._id))) { e.mine++; e.sum += Number(x.priceHint) || 0; }
      by.set(k, e);
    }
    return invs.reduce((total, inv) => {
      const group = by.get(String(inv._id));
      if (!group?.mine) throw new ConflictException('Состав счёта изменился. Обновите список.');
      if (!vis || group.mine === group.rows.length) return total + (Number(inv.amount) || 0);
      const service = visibleDelivery(inv, group.rows, vis);
      return total + group.sum + (service.deliveryAmountRub || 0);
    }, 0);
  }

  async list(q: Record<string, string | undefined>, scope: StockScope | null = null) {
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const f: Lean = { deletedAt: null };
    if (q.needsPaymentDate === '1') f['undatedPaymentEvidence.state'] = 'pending';
    const st = (q.status ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (st.length) f.status = { $in: st };
    // фильтр «Поставщик» на вкладке «Счета» шлёт название из справочника (аудит 2026-11-06 №13) — id тоже принимаем
    if (q.supplierId) {
      if (Types.ObjectId.isValid(q.supplierId) && /^[0-9a-f]{24}$/i.test(q.supplierId)) f.supplierId = new Types.ObjectId(q.supplierId);
      else f.supplierName = new RegExp('^' + escapeRe(q.supplierId.trim()) + '$', 'i');
    }
    if (q.contract) {
      if (!['none', 'has'].includes(q.contract)) throw new BadRequestException('Договор: none (без договора) или has (с договором)');
      f.contractId = q.contract === 'none' ? null : { $ne: null };
    }
    const search = invoiceSearch(q.q);
    const range: Lean = {};
    if (q.from) { const d = parseSheetDate(q.from); if (!d) throw new BadRequestException('Дата «с» — в формате ГГГГ-ММ-ДД'); range.$gte = d; }
    if (q.to) { const d = parseSheetDate(q.to); if (!d) throw new BadRequestException('Дата «по» — в формате ГГГГ-ММ-ДД'); range.$lt = new Date(d.getTime() + 86400000); }
    if (Object.keys(range).length) f.date = range;
    if (scope || q.articleId || search) {
      // Наличие подходящей видимой строки отбирает весь счёт; итог не режется статьёй.
      const conditions: Lean[] = [];
      if (scope) conditions.push(await docScopeMatch(this.connection, scope));
      if (q.articleId) conditions.push(await expenseArticleMatch(this.connection, q.articleId));
      const active = { invoiceId: { $ne: null }, deletedAt: null, status: { $ne: 'cancelled' }, ...(conditions.length ? { $and: conditions } : {}) };
      if (conditions.length) f._id = { $in: await this.requests.distinct('invoiceId', active).exec() };
      if (search) {
        const matches = await this.requests.aggregate<{ _id: Types.ObjectId }>([
          { $match: active },
          { $project: { invoiceId: 1, title: 1, article: 1, materialId: 1 } },
          { $lookup: { from: 'materials', localField: 'materialId', foreignField: '_id', as: 'material' } },
          { $match: search.line },
          { $group: { _id: '$invoiceId' } },
        ]).exec();
        f.$or = [...search.header, { _id: { $in: matches.map(row => row._id) } }];
      }
    }
    const [rows, total, agg] = await Promise.all([
      this.model.find(f).sort({ date: -1, createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean().exec() as Promise<Lean[]>,
      this.model.countDocuments(f).exec(),
      scope ? [] : this.model.aggregate([{ $match: f }, { $group: { _id: null, sum: { $sum: '$amount' } } }]).exec(),
    ]);
    const allReqs = rows.length ? await this.requests.find({ invoiceId: { $in: rows.map((r) => r._id) }, deletedAt: null, status: { $ne: 'cancelled' } }).lean().exec() as Lean[] : [];
    const vis = await this.visibleRequests(allReqs.map((x) => x._id as Types.ObjectId), scope);
    const reqs = vis ? allReqs.filter((x) => vis.has(String(x._id))) : allReqs; // смешанный счёт: только свои строки, сумма по ним
    const [orders, names, contracts] = await Promise.all([this.orderInfo(reqs), this.orgNames(rows.map((r) => r.payerCompanyId)), this.contractInfo(rows.map((r) => r.contractId))]);
    const summaries = this.ledger ? await invoicePaymentSummaries(this.connection, rows.map((r) => r._id), vis ? reqs.map((r) => r._id) : undefined) : new Map();
    const byInvoice = new Map<string, Lean[]>(), fullByInvoice = new Map<string, Lean[]>();
    for (const row of reqs) { const key = String(row.invoiceId); if (!byInvoice.has(key)) byInvoice.set(key, []); byInvoice.get(key)!.push(row); }
    for (const row of allReqs) { const key = String(row.invoiceId); if (!fullByInvoice.has(key)) fullByInvoice.set(key, []); fullByInvoice.get(key)!.push(row); }
    const items = rows.map((r) => {
      const mine = byInvoice.get(String(r._id)) || [];
      if (scope && !mine.length) throw new ConflictException('Состав счёта изменился. Обновите список.');
      const full = fullByInvoice.get(String(r._id)) || [];
      const partial = mine.length < full.length;
      const nos = [...new Set(mine.map((x) => orders.get(String(x.salesOrderId))).filter(Boolean).map((o) => o!.productionNo || o!.orderNo).filter(Boolean))] as string[];
      const summary = this.ledger?.summary(r, mine, summaries.get(String(r._id)), partial, false, full);
      return { ...summary, requests: undefined, id: String(r._id), maxHistory: r.maxHistory, no: r.no ?? null, date: r.date ?? null, partial, amount: partial ? (summary?.deliveryAmountRub || 0) + mine.reduce((s, x) => s + (Number(x.priceHint) || 0), 0) : r.amount ?? 0, status: r.status, paidAt: r.paidAt ?? null,
        supplierId: r.supplierId ? String(r.supplierId) : null, supplierName: r.supplierName ?? null,
        payerName: r.payerCompanyId ? names.get(String(r.payerCompanyId)) ?? null : null,
        contractId: r.contractId ? String(r.contractId) : null, contractNo: contracts.get(String(r.contractId))?.contractNo ?? null, contractDate: contracts.get(String(r.contractId))?.contractDate ?? null, requestsCount: mine.length, orders: nos };
    });
    const sum = scope ? await this.scopedSum(f, scope) : (agg[0]?.sum as number) ?? 0;
    return { items, total, page, limit, sum };
  }

  /** Счёт + его заявки (с № заказа/договора), файлы с адресами, цепочка заказы → договоры. */
  async get(id: string, scope: StockScope | null = null, fieldScope?: string, readOrigin?: { organizationId?: string | null; showProduct?: boolean }) {
    const inv = await this.load(id, false, true);
    const [all, names, contracts] = await Promise.all([this.supply.byInvoice(inv._id as Types.ObjectId), this.orgNames([inv.payerCompanyId]), this.contractInfo([inv.contractId])]);
    const vis = await this.visibleRequests((all as Lean[]).map((x) => new Types.ObjectId(String(x._id ?? x.id))), scope);
    const items = vis ? (all as Lean[]).filter((x) => vis.has(String(x._id ?? x.id))) : all;
    if (vis && !items.length) throw new ForbiddenException('Этот счёт не из вашего склада');
    const partial = items.length < all.length;
    const contract = contracts.get(String(inv.contractId));
    const orders = await this.orderInfo(items as Lean[]);
    const origins = readOrigin ? await this.basketLinks?.orderOrigins((items as Lean[]).map(row => ({ ...row, _id: row._id ?? row.id })),
      scope, readOrigin.organizationId, false, readOrigin.showProduct === true) : undefined;
    const requests = (items as Lean[]).map((r) => {
      const o = r.salesOrderId ? orders.get(String(r.salesOrderId)) : undefined;
      const planQty = supplyOrderedQty(r);
      const lineAmount = Number(r.priceHint) || 0;
      const origin = origins?.get(String(r._id ?? r.id));
      const basketOrder = origin && { id: origin.id, name: origin.name, operationId: origin.operationId,
        ...(origin.productId ? { productId: origin.productId, productName: origin.productName, productSku: origin.productSku } : {}) };
      const visible = { ...r };
      delete visible.purchaseProductId;
      delete visible.freeDraftOriginInvoiceId;
      return { ...visible, ...(basketOrder ? { basketOrder } : {}), ...(partial ? { invoiceAmount: null } : {}), orderedQty: planQty, unitPrice: planQty ? Math.round((lineAmount / planQty) * 100) / 100 : null, lineAmount,
        orderNo: o?.orderNo ?? null, productionNo: o?.productionNo ?? null, contractNo: o?.contractNo ?? null, hasOrder: Boolean(o) };
    });
    const chain = new Map<string, { productionNo: string | null; contracts: string[] }>();
    for (const r of requests) {
      if (!r.hasOrder) continue;
      const key = r.productionNo ?? '';
      const e = chain.get(key) ?? { productionNo: r.productionNo, contracts: [] };
      const c = r.contractNo ?? r.orderNo;
      if (c && !e.contracts.includes(c)) e.contracts.push(c);
      chain.set(key, e);
    }
    const fids = (inv.fileIds as Types.ObjectId[] | undefined) ?? [];
    const evidenceIds = !partial ? ((inv.undatedPaymentEvidence as { fileIds?: Types.ObjectId[] } | undefined)?.fileIds || []) : [];
    const allFileIds = [...fids, ...evidenceIds];
    const photos = allFileIds.length ? await this.connection.db!.collection('photos').find({ _id: { $in: allFileIds }, deletedAt: null }, { projection: { storageUrl: 1, originalName: 1, originalFilename: 1, mimeType: 1, name: 1 } }).toArray() : [];
    const filesFor = (ids: Types.ObjectId[]) => ids.map((f) => photos.find((p) => String(p._id) === String(f))).filter(Boolean).map((p) => ({ id: String(p!._id), url: String(p!.storageUrl), name: String(p!.originalFilename ?? p!.originalName ?? p!.name ?? 'Файл счёта'), mime: (p!.mimeType as string | undefined) ?? null }));
    const files = filesFor(fids);
    const visibleIds = vis ? requests.map((r) => oid(String((r as Lean)._id || (r as Lean).id), 'заявки')) : undefined;
    const [summaries, facts] = this.ledger ? await Promise.all([invoicePaymentSummaries(this.connection, [inv._id], visibleIds), this.ledger.facts([inv._id], 100, visibleIds)]) : [new Map(), []];
    const financial = this.ledger ? this.ledger.present(inv, requests, facts, partial, summaries.get(String(inv._id)), 100, all as Lean[]) : {};
    if (!partial && financial.undatedPaymentEvidence) financial.undatedPaymentEvidence = { ...financial.undatedPaymentEvidence, files: filesFor(evidenceIds) };
    const extras = !partial && fieldScope
      ? await visibleInvoiceExtras(this.connection, fieldScope, inv._id as Types.ObjectId, inv.status === 'draft') : {};
    const origin = readOrigin && !partial ? await this.basketLinks?.invoiceOrigin(String(inv._id),
      (all as Lean[]).filter(row => row.status !== 'cancelled').map(row => String(row._id ?? row.id)), scope, readOrigin.organizationId) : undefined;
    return { ...inv, ...financial, ...extras, ...(readOrigin ? { basketContext: origin ?? { kind: 'invoice' as const } } : {}), version: inv.version ?? 0, partial, ...(partial ? { amount: (financial.deliveryAmountRub || 0) + (items as Lean[]).reduce((s, x) => s + (Number(x.priceHint) || 0), 0) } : {}), id: String(inv._id), payerName: inv.payerCompanyId ? names.get(String(inv.payerCompanyId)) ?? null : null, contractNo: contract?.contractNo ?? null, contractDate: contract?.contractDate ?? null, requests: financial.requests ?? requests, files, orders: [...chain.values()] };
  }

  async assertDraftBasketReplayVisible(id: string, scope: StockScope | null, fieldScope: string | undefined,
    organizationId: string | null | undefined, cached: Lean): Promise<void> {
    const forbidden = () => new ForbiddenException('Сохранённый состав счёта больше недоступен');
    if (cached.id !== id.toLowerCase() || !Array.isArray(cached.requests) || !cached.requests.length) throw forbidden();
    const current = await this.get(id, scope, fieldScope, { organizationId });
    if (current.partial) throw forbidden();

    const lines = new Map((current.requests as Lean[]).map(row => [String(row.id ?? row._id), row]));
    for (const row of cached.requests as Lean[]) {
      if (!row || typeof row !== 'object') throw forbidden();
      const live = lines.get(String(row.id ?? row._id));
      const materialId = String(row.materialId ?? '');
      // Откреплённая или перепривязанная строка не подтверждает доступ к прежней позиции.
      if (!live || materialId !== String(live.materialId ?? '')
        || (!materialId && String(row.categoryId ?? '') !== String(live.categoryId ?? ''))) throw forbidden();
      const source = row.basketOrder as Lean | undefined;
      const liveSource = live.basketOrder as Lean | undefined;
      if (source && (source.id !== liveSource?.id || source.operationId !== liveSource?.operationId)) throw forbidden();
    }

    const origin = cached.basketContext as Lean | undefined;
    if (origin?.kind === 'order') {
      const currentOrigin = current.basketContext;
      if (currentOrigin?.kind !== 'order' || origin.basketId !== currentOrigin.basketId
        || origin.operationId !== currentOrigin.operationId) throw forbidden();
    }
  }

  async assertBasketDraftMergeReplayVisible(id: string, context: DraftMergeContext, cached: Lean) {
    const reply = cached.invoice as Lean | undefined;
    if (cached.targetInvoiceId !== id || !reply) throw new ForbiddenException('Сохранённый счёт больше недоступен');
    await this.assertDraftBasketReplayVisible(id, context.scope, context.fieldScope, context.organizationId, reply);
    const current = await this.get(id, context.scope, context.fieldScope,
      { organizationId: context.organizationId, showProduct: context.showProduct });
    const orders = new Map((current.requests as Lean[]).map(row => [String(row.id ?? row._id), row.basketOrder as Lean | undefined]));
    for (const previous of reply.requests as Lean[]) {
      const old = previous.basketOrder as Lean | undefined;
      if (!old) continue;
      const live = orders.get(String(previous.id ?? previous._id));
      if (old.id !== live?.id || old.operationId !== live?.operationId || (old.productId && old.productId !== live?.productId)) {
        throw new ForbiddenException('Происхождение позиций больше недоступно');
      }
    }
  }

  /** Обычный приход или прямая поставка выбранных строк с явным назначением. */
  async receive(id: string, requestIds: string[] | undefined, userId?: string, target: ReceiveInvoiceDto = {}, scope: StockScope | null = null) {
    const { directOrderId, directCostCenter, directCostObject } = target;
    if (directOrderId && directCostCenter) throw new BadRequestException("Укажите заказ или направление затрат");
    if (directCostObject != null && !directCostCenter) throw new BadRequestException("Укажите направление затрат для объекта");
    if (directOrderId || directCostCenter) {
      const destination = directOrderId ? { directOrderId } as const : { directCostCenter: directCostCenter!, directCostObject } as const;
      const receivedCount = await this.supply.receiveInvoiceDirect(id, requestIds || [], destination, userId, scope);
      return { ...(await this.get(id, scope)), receivedCount };
    }
    const inv = await this.load(id);
    if (inv.status === 'cancelled') throw new BadRequestException('Счёт отменён');
    const lines = await this.requests.find({ invoiceId: inv._id, deletedAt: null, status: { $ne: 'cancelled' } }).sort({ num: 1, _id: 1 }).lean().exec() as Lean[];
    const label = (d: Lean) => `Заявка №${d.num ?? '—'} «${d.title ?? ''}»`;
    let todo = lines.filter((d) => d.status !== 'received');
    if (requestIds?.length) {
      const want = [...new Set(requestIds)];
      for (const w of want) {
        const d = lines.find((x) => String(x._id) === w);
        if (!d) throw new BadRequestException('Заявка не входит в этот счёт');
        if (d.status === 'received') throw new ConflictException(`${label(d)} уже принята на склад`);
      }
      todo = lines.filter((d) => want.includes(String(d._id)));
    }
    if (!todo.length) throw new ConflictException('Все позиции этого счёта уже приняты на склад');
    for (const d of todo) {
      // после отмены прихода ключ меняется (число отменённых), иначе новый приём принят бы за повтор старого
      const n = await this.connection.db!.collection('stockmovements').countDocuments({ documentRef: `SupplyRequest:${String(d._id)}`, cancelledAt: { $ne: null } });
      await this.supply.receive(String(d._id), { clientUid: `inv-${id}-${String(d._id)}${n ? '-' + n : ''}` }, userId, scope);
    }
    return { ...(await this.get(id, scope)), receivedCount: todo.length };
  }

  /** Заказать группой: заявки делятся по поставщику, на каждого — черновик счёта; заявки → «заказано». */
  async create(requestIds: string[], userId?: string) {
    const ids = [...new Set(requestIds)].map((i) => oid(i, 'заявки'));
    const docs = await this.requests.find({ _id: { $in: ids }, deletedAt: null }).lean().exec() as Lean[];
    if (docs.length !== ids.length) throw new NotFoundException('Часть заявок не найдена — обновите список');
    // Потерянный ответ создания: повтор полного того же набора возвращает существующие счета.
    if (docs.length && docs.every((d) => d.invoiceId)) {
      const invoiceIds = [...new Set(docs.map((d) => String(d.invoiceId)))];
      const requested = new Set(ids.map(String));
      const linked = await this.requests.find({ invoiceId: { $in: invoiceIds.map((id) => oid(id, 'счёта')) }, deletedAt: null, status: { $ne: 'cancelled' } }).lean().exec() as Lean[];
      if (linked.length === ids.length && linked.every((d) => requested.has(String(d._id)))) return { items: await Promise.all(invoiceIds.map((id) => this.get(id))) };
    }
    const names = await this.orgNames(docs.map((d) => d.supplierId));
    this.validateDraftRequests(docs);
    const made = await this.tx(session => this.insertDrafts(docs, names, userId, session, true));
    return { items: await Promise.all(made.map((i) => this.get(i))) };
  }

  /** Для корзины: заявки уже вставлены вызывающей транзакцией. */
  async createDraftsInSession(ids: Types.ObjectId[], userId: string, session: ClientSession) {
    const docs = await this.requests.find({ _id: { $in: ids }, deletedAt: null }).session(session).lean().exec() as Lean[];
    if (docs.length !== ids.length) throw new NotFoundException('Часть заявок не найдена — обновите список');
    this.validateDraftRequests(docs);
    const names = await this.orgNames(docs.map((d) => d.supplierId), session);
    return this.insertDrafts(docs, names, userId, session);
  }

  private validateDraftRequests(docs: Lean[]) {
    for (const d of docs) {
      const label = `Заявка №${d.num ?? '—'} «${d.title ?? ''}»`;
      if (d.invoiceId) throw new BadRequestException(`${label} уже входит в счёт`);
      if (Number(d.receivedQty) > 0 || d.receivedAt != null || d.receivedTo != null || d.receiptOrderedQty != null
        || d.receiptSupplier != null || d.receiveUid != null || d.privateReceiveReplay != null) {
        throw new BadRequestException(`${label}: нельзя выставить счёт по заявке с действующей приёмкой`);
      }
      const readyWithoutInvoice = d.status === 'ordered' && !d.paid && !d.paidAt && !d.invoiceNo && !d.invoiceDate;
      if (!readyWithoutInvoice && !['requested', 'in_progress'].includes(String(d.status ?? 'requested'))) {
        throw new BadRequestException(`${label}: заказать можно только заявку «Ожидает» или «Заказать»`);
      }
      const lack = missing(ORDERED_GATE, d);
      if (lack.length) throw new BadRequestException(`${label}: не заполнено — ${lack.join(', ')}`);
    }
  }

  private async insertDrafts(docs: Lean[], names: Map<string, string>, userId: string | undefined, session: ClientSession, markFree = false) {
    const groups = new Map<string, Lean[]>();
    for (const d of docs) {
      const supplier = String(d.supplierId).toLowerCase();
      groups.set(supplier, [...(groups.get(supplier) ?? []), d]);
    }
    const createdBy = userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined;
    await this.claimRequests({ _id: { $in: docs.map(d => d._id) } }, session);
    // У исторической заявки факт прихода может сохраниться только в движении склада.
    const requestRefs = docs.map(d => `SupplyRequest:${String(d._id)}`);
    if (requestRefs.length && await this.connection.db!.collection('stockmovements').findOne({
      documentRef: { $in: requestRefs }, type: 'in', cancelledAt: null, deletedAt: null,
    }, { session, projection: { _id: 1 } })) {
      throw new BadRequestException('Нельзя выставить счёт по заявке с действующей приёмкой');
    }
    const out: string[] = [];
    for (const [sup, list] of groups) {
      const [inv] = await this.model.create([{ supplierId: new Types.ObjectId(sup), supplierName: names.get(sup), status: 'draft', fileIds: [], createdBy }], { session });
      const res = await this.requests.updateMany(
        { _id: { $in: list.map((d) => d._id) }, deletedAt: null, invoiceId: null, paid: { $ne: true },
          receivedQty: { $not: { $gt: 0 } }, receivedAt: null, receivedTo: null,
          receiptOrderedQty: null, receiptSupplier: null, receiveUid: null, privateReceiveReplay: null,
          // Старые заявки могут хранить тот же ID поставщика строкой.
          $expr: { $eq: [{ $toLower: { $convert: { input: '$supplierId', to: 'string', onError: '', onNull: '' } } }, sup] },
          $or: list.map(d => ({ _id: d._id, qty: d.qty, status: d.status ?? null,
            ...(d.status === 'ordered' ? {
              invoiceNo: d.invoiceNo ?? null, invoiceDate: d.invoiceDate ?? null, paid: d.paid ?? null, paidAt: d.paidAt ?? null,
            } : {}) })) },
        { $set: { invoiceId: inv._id, status: 'ordered', paid: false, editedInApp: true } }, { session }).exec();
      if (res.modifiedCount !== list.length) throw new BadRequestException('Пока вы выбирали, кто-то изменил эти заявки. Обновите список и выберите заново');
      if (markFree && this.basketLinks) {
        const freeIds = await this.basketLinks.freeInvoiceRequestIds(list.map(d => d._id as Types.ObjectId), session);
        if (freeIds.size) await this.requests.updateMany({ _id: { $in: [...freeIds].map(id => oid(id, 'заявки')) }, invoiceId: inv._id },
          { $set: { freeDraftOriginInvoiceId: inv._id } }, { session }).exec();
      }
      await this.recalcAmount({ _id: inv._id } as Lean, session);
      out.push(String(inv._id));
    }
    return out;
  }

  /** После приёмки выставляем документ по уже зафиксированным ценам. */
  private async issueReceived(inv: Lean, actorId?: string) {
    const id = String(inv._id);
    if (inv.status === 'issued') return this.get(id);
    if (inv.status !== 'draft' || Number(inv.paidAmount) > 0) throw new ConflictException('Проверьте статус и оплаты счёта');
    const lack = missing(ISSUED_GATE, inv);
    if (lack.length) throw new BadRequestException(`Счёт нельзя отметить выставленным — не заполнено: ${lack.join(', ')}`);
    this.validateFinancialMeta(inv);
    await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      const lines = await this.linesOf(inv, session);
      const valuation = financials(inv, lines);
      if (valuation.accountingAmountRub === null || cents(valuation.accountingAmountRub) !== cents(Number(inv.amount))
        || valuation.requests.some(row => row.accountingLineAmountRub !== (Number((row as Lean).priceHint) || 0))) {
        throw new ConflictException('Суммы принятого счёта и его строк требуют сверки');
      }
      const result = await this.model.updateOne({
        _id: inv._id, status: 'draft', deletedAt: null, version: inv.version ?? { $exists: false },
        'undatedPaymentEvidence.state': { $ne: 'pending' },
      }, { $set: { status: 'issued' }, $inc: { version: 1 } }, { session }).exec();
      if (!result.matchedCount) throw new ConflictException('Счёт изменился — обновите карточку');
      await this.recordPrices(inv, 'invoice_issued', session);
    });
    await this.notifyIssued(inv, actorId);
    return this.get(id);
  }

  private async notifyIssued(inv: Lean, actorId?: string) {
    const what = [inv.no ? `№${inv.no}` : '', inv.supplierName ? `от ${inv.supplierName}` : ''].filter(Boolean).join(' ');
    await this.notices.toRoles(['admin', 'director', 'accountant'], { type: 'invoice_awaiting_payment', text: `Счёт ${what || 'без номера'} выставлен — ждёт оплаты`, href: `#requests?tab=invoices&open=${inv._id}` }, actorId);
  }

  async correctSupplier(id: string, dto: CorrectInvoiceSupplierDto, actor: OverrideActor, scope: StockScope | null) {
    assertAdminActor(actor, 'Исправление поставщика');
    const reason = overrideConfirm({ confirm: dto.confirmed, reason: dto.reason });
    const invoiceId = oid(id, 'счёта'), supplierId = oid(dto.supplierId, 'поставщика');
    const audit = this.audit;
    if (!audit) throw new Error('Для исправления поставщика необходим журнал аудита');
    await this.tx(async (session) => {
      const inv = await this.model.findOne({ _id: invoiceId, deletedAt: null }).session(session).lean().exec() as Lean | null;
      if (!inv) throw new NotFoundException('Счёт не найден');
      assertOperational(inv);
      const filter = { invoiceId, deletedAt: null };
      const lines = await this.requests.find(filter).session(session).lean().exec() as Lean[];
      if (scope) {
        if (!lines.length) throw new ForbiddenException('Этот счёт не из вашего склада');
        for (const line of lines) if (!(await docInScope(this.connection, scope, line, session))) {
          throw new ForbiddenException('В этом счёте есть заявки не из вашего склада');
        }
      }
      const stale = () => new ConflictException({ code: 'INVOICE_VERSION_CONFLICT', message: 'Счёт изменился — обновите карточку' });
      if ((inv.version ?? 0) !== dto.version) throw stale();
      if (inv.status === 'cancelled') throw new ConflictException('Счёт отменён');
      if (hasUndatedPayment(inv)) throw undatedLocked();
      const activeLines = lines.filter((line) => line.status !== 'cancelled');
      // При частичном приходе qty — остаток; снимок поставщика пока нельзя закрепить за всей строкой.
      if (activeLines.some((line) => line.status !== 'received' && Number(line.receivedQty) > 0)) {
        throw new ConflictException({ code: 'INVOICE_SUPPLIER_CORRECTION_PARTIAL_RECEIPT', message: 'Завершите приёмку частично принятой позиции, чтобы исправить поставщика' });
      }
      if (inv.reconciliationRequired || legacyReconciliation(inv, financials(inv, activeLines))) {
        throw new ConflictException({ code: 'LEGACY_RECONCILIATION_REQUIRED', message: 'Старая оплата требует сверки первичных документов' });
      }
      const db = this.connection.db!;
      const received = !!inv.receiptBoundaryAt || activeLines.some((line) => line.status === 'received' || Number(line.receivedQty) > 0);
      const actuallyPaid = inv.paymentAccountingVersion === 1 && !!(await db.collection('supplyinvoicepayments').findOne({ invoiceId, state: 'active', deletedAt: null, amount: { $gt: 0 } }, { session, projection: { _id: 1 } }));
      if (!received && !actuallyPaid) throw new ConflictException({ code: 'INVOICE_SUPPLIER_CORRECTION_UNAVAILABLE', message: 'Исправление доступно после приёмки или фактической оплаты' });
      const org = await db.collection('organizations').findOne({ _id: supplierId, deletedAt: null, isOurCompany: { $ne: true } }, { session });
      if (!org) throw new BadRequestException('Поставщик не найден среди организаций');
      if (String(supplierId) === String(inv.supplierId ?? '')) throw new BadRequestException('Выбран текущий поставщик счёта');
      const supplierName = String(org.shortName || org.name || '');
      await lockInvoiceIdentity(this.connection, session);
      // Квитанция загрузки неизменна: проверяем и исходный ключ первички, и текущие реквизиты.
      await guardLegacyInvoiceIdentity(this.connection, inv, { supplierId, fileIds: inv.fileIds }, undefined, session);
      const key = normInvoiceNo(inv.no);
      if (key) {
        const candidates = db.collection('supplyinvoices').find({ _id: { $ne: invoiceId }, $or: [
          { supplierId: { $in: [supplierId, String(supplierId)] } }, { supplierId: null, supplierName },
        ] }, { projection: { no: 1 }, session });
        // Не выдаём реквизиты чужого счёта при складском ограничении.
        const duplicate = () => new ConflictException({ code: 'INVOICE_NUMBER_EXISTS', message: 'Счёт с таким номером у нового поставщика уже есть; сверьте первичные документы' });
        for await (const row of candidates) if (normInvoiceNo(row.no) === key) throw duplicate();
        const requests = db.collection('supplyrequests').find({ invoiceId: { $nin: [invoiceId, id] },
          supplierId: { $in: [supplierId, String(supplierId)] }, invoiceNo: { $type: 'string' },
        }, { projection: { invoiceNo: 1 }, session });
        for await (const row of requests) if (normInvoiceNo(row.invoiceNo) === key) throw duplicate();
      }
      const change = await this.model.updateOne({ _id: invoiceId, deletedAt: null, version: inv.version ?? { $exists: false } }, {
        $set: { supplierId, supplierName }, $unset: { contractId: '', duplicateOf: '', duplicateReason: '' }, $inc: { version: 1 },
      }, { session }).exec();
      if (!change.matchedCount) throw stale();
      // Старые проекции читали поставщика из заявки. Фиксируем их прежнее значение до замены.
      const snapshot = (line: Lean) => ({ supplierId: line.supplierId ?? null, supplierName: line.supplierName ?? null });
      for (const line of activeLines) {
        const history: Lean = {};
        if (!line.receiptSupplier && (line.status === 'received' || Number(line.receivedQty) > 0)) history.receiptSupplier = snapshot(line);
        if (!line.legacyPaymentSupplier && inv.paymentAccountingVersion !== 1 && line.paid && !inv.paymentSnapshot) history.legacyPaymentSupplier = snapshot(line);
        if (Object.keys(history).length) await this.requests.updateOne({ _id: line._id, ...filter }, { $set: history }, { session }).exec();
      }
      await this.requests.updateMany(filter, { $set: { supplierId, supplierName, editedInApp: true }, $unset: { supplierContactId: '' } }, { session }).exec();
      await audit.log({ action: 'supply.invoice.supplier_corrected', entityType: 'SupplyInvoice', entityId: id, userId: actor.id, userName: actor.username,
        details: { before: { supplierId: inv.supplierId ? String(inv.supplierId) : null, supplierName: inv.supplierName ?? null, contractId: inv.contractId ? String(inv.contractId) : null },
          after: { supplierId: String(supplierId), supplierName, contractId: null }, meta: { reason, version: dto.version } },
      }, session);
    });
    return this.get(id, scope);
  }

  /** Правка счёта. Финансовые поля разрешены до первой приёмки, даже после оплаты. */
  async update(id: string, dto: PatchInvoiceDto, actorId?: string, scope: StockScope | null = null, fieldScope?: string,
    organizationId?: string | null) {
    const { draftVersion, ...changes } = dto;
    const draft = draftVersion === undefined ? undefined : { version: draftVersion, scope, fieldScope };
    if (draft && (!Number.isSafeInteger(draftVersion) || draft.version >= Number.MAX_SAFE_INTEGER - 1 ||
      !changes.supplierId || Object.entries(changes).some(([key, value]) => key !== 'supplierId' && value !== undefined))) {
      throw new BadRequestException('Для смены поставщика укажите только поставщика и версию черновика');
    }
    dto = changes;
    const att = dto.attachment;
    const receipt = att ? attachmentReceipt(dto, actorId) : undefined;
    const inv = await this.load(id, !!att);
    if (draft) this.assertBasketDraftFinance(inv, draft);
    if (att && receipt) {
      if (dto.issue !== true || dto.amount !== undefined) throw new BadRequestException('Привязка оформляет счёт по суммам его строк');
      if (checkAttachment(inv, att, receipt)) return this.get(id, scope, fieldScope);
    }
    if (hasUndatedPayment(inv) && [...FINANCIAL_META, 'amount', 'payerCompanyId', 'supplierId', 'issue'].some(k => k in dto)) throw undatedLocked();
    if (inv.status === 'cancelled') throw new BadRequestException('Счёт отменён');
    if (inv.status === 'paid' && dto.issue) throw new BadRequestException('Оплаченный счёт нельзя повторно выставить');
    if (att && Number(inv.paidAmount) > 0) throw new ConflictException('По счёту уже зарегистрирована оплата');
    const newFinancial = !!att || FINANCIAL_META.some((k) => (dto as Lean)[k] !== undefined) || (!!inv.currency && dto.issue === true);
    if (inv.paymentAccountingVersion === 1 && Number(inv.paidAmount) > 0 && [...FINANCIAL_META, 'amount', 'payerCompanyId', 'supplierId'].some((k) => (dto as Lean)[k] !== undefined)) throw new ConflictException('После фактической оплаты финансовые реквизиты зафиксированы');
    const lock = await this.lockReason(inv);
    // «Нашу компанию» неоплаченного счёта можно указать и после приёмки: без неё счёт не оплатить (тупик, аудит 2026-11-06 №2)
    const meta = ['fileIds', 'contractId', 'no', 'date', 'deliveryDate', 'note', ...(inv.status !== 'paid' ? ['payerCompanyId'] : [])];
    const financial = Object.entries(dto).filter(([k, v]) => v !== undefined && !meta.includes(k));
    if (lock) {
      if (dto.issue === true && Object.entries(dto).every(([key, value]) => key === 'issue' || value === undefined)) {
        return this.issueReceived(inv, actorId);
      }
      if (financial.length) throw new BadRequestException(`${lock}. Менять можно файлы, договор, номер, дату и нашу компанию (до оплаты)`);
      return this.patchLocked(inv, dto);
    }
    const set: Lean = this.deliveryFields(dto);
    for (const key of FINANCIAL_META) if ((dto as Lean)[key] !== undefined) set[key] = (dto as Lean)[key];
    if (att?.deliveryAmount !== undefined) {
      set.deliveryAmount = att.deliveryAmount;
      if (att.deliveryAmount > 0) {
        set.paymentAccountingVersion = 1;
        set.paidAmount = 0;
        set.currency = dto.currency || inv.currency || 'RUB';
      }
    }
    const financeLines = newFinancial ? await this.linesOf(inv) : [];
    const quantities = att ? attachmentQuantities(inv, att, financeLines) : new Map<string, number>();
    let valuation: ReturnType<typeof financials> | undefined;
    if (newFinancial) {
      const changedCurrency = dto.currency !== undefined && dto.currency !== (inv.currency || 'RUB');
      if (changedCurrency && inv.deliveryAmount && att?.deliveryAmount === undefined) throw new BadRequestException('Уточните стоимость доставки в новой валюте документа');
      if (changedCurrency) {
        // Числа первички принадлежат валюте документа: старые RUB нельзя переименовать в UE/USD.
        set.financialLines = Object.fromEntries(Object.entries((inv.financialLines || {}) as FinancialRecord).map(([id, metadata]) => {
          const taxMode = { ...(metadata as FinancialRecord) };
          delete taxMode.sourceUnitPrice; delete taxMode.sourceLineAmount; delete taxMode.declaredVatAmount;
          return [id, taxMode];
        }));
        if (dto.declaredVatAmount === undefined) set.declaredVatAmount = null;
        for (const key of ['confirmedAmountRub', 'exchangeRate', 'exchangeRateDate', 'exchangeRateSource', 'conversionNote']) if ((dto as Lean)[key] === undefined) set[key] = null;
      }
      const nextFinancial: Lean = { ...inv, ...set, ...(dto.fileIds !== undefined ? { fileIds: dto.fileIds } : {}) };
      const valuedLines = quantities.size ? financeLines.map(line => {
        const qty = quantities.get(String(line._id));
        return qty === undefined ? line : { ...line, qty };
      }) : financeLines;
      if (att) nextFinancial.financialLines = attachmentFinancialLines(att, nextFinancial, valuedLines);
      this.validateFinancialMeta(nextFinancial);
      valuation = financials(nextFinancial, valuedLines);
      if (valuation.requests.some(row => {
        const qty = quantities.get(row.id);
        return qty !== undefined && (!Number.isFinite(row.sourceUnitPrice ?? 0)
          || !Number.isFinite(Math.round((row.accountingLineAmountRub ?? 0) / qty * 100)));
      })) throw new BadRequestException('Расчётная цена за единицу выходит за допустимый диапазон');
      const stored = { ...((nextFinancial.financialLines || {}) as Lean) };
      for (const row of valuation.requests) if (row.sourceLineAmount !== null) stored[row.id] = { ...(stored[row.id] || {}), sourceLineAmount: row.sourceLineAmount };
      // У обычного рублёвого счёта прежнего формата суммы по-прежнему принадлежат priceHint.
      if (!att || nextFinancial.currency || nextFinancial.vatMode || inv.financialLines) set.financialLines = stored;
      set.amount = valuation.accountingAmountRub ?? 0;
    }
    if (dto.no !== undefined) set.no = dto.no.trim() || undefined;
    if (dto.date !== undefined) {
      const d = parseSheetDate(dto.date);
      if (dto.date && !d) throw new BadRequestException('Дата счёта — в формате ДД.ММ.ГГГГ');
      set.date = d;
    }
    if (dto.fileIds !== undefined) set.fileIds = dto.fileIds.map((i) => oid(i, 'файла'));
    if (dto.payerCompanyId !== undefined) {
      if (dto.payerCompanyId) {
        const org = await this.connection.db!.collection('organizations').findOne({ _id: oid(dto.payerCompanyId, 'плательщика'), deletedAt: null,
          ...(att && String(inv.payerCompanyId ?? '') !== dto.payerCompanyId ? { isOurCompany: true } : {}) });
        if (!org) throw new BadRequestException('Наша компания не найдена среди организаций');
        set.payerCompanyId = org._id;
      } else set.payerCompanyId = undefined;
    }
    if (dto.supplierId !== undefined) {
      const org = await this.connection.db!.collection('organizations').findOne({ _id: oid(dto.supplierId, 'поставщика'), deletedAt: null, ...(draft ? { type: 'supplier' } : {}) });
      if (!org) throw new BadRequestException('Поставщик не найден среди организаций');
      if (inv.status === 'paid' && String(org._id) !== String(inv.supplierId) && (dto.reason?.trim().length ?? 0) < 3) {
        throw new BadRequestException('Укажите причину смены поставщика оплаченного счёта (не менее 3 символов)');
      }
      set.supplierId = org._id;
      set.supplierName = String(org.shortName || org.name || '');
    }
    const warnings: string[] = [];
    const supplierNow = set.supplierId ?? inv.supplierId;
    const supplierChanged = String(supplierNow || '') !== String(inv.supplierId || '');
    if (dto.contractId) set.contractId = await this.checkContract(dto.contractId, supplierNow, inv.contractId);
    else if (dto.contractId === '') set.contractId = undefined;
    else if (set.supplierId && inv.contractId && String(set.supplierId) !== String(inv.supplierId)) {
      set.contractId = undefined;
      warnings.push('Договор снят: он относится к прежнему поставщику. Выберите договор нового поставщика');
    }
    const noNow = 'no' in set ? set.no : inv.no;
    const checkNumber = async (session?: ClientSession) => {
      if (!(dto.no !== undefined || set.supplierId) || !noNow || !supplierNow) return;
      const key = normInvoiceNo(noNow);
      const query = this.model.find({ supplierId: supplierNow, deletedAt: null, status: { $ne: 'cancelled' }, _id: { $ne: inv._id } });
      const same = await (session ? query.session(session) : query).lean().exec() as Lean[];
      const dup = same.find((x) => normInvoiceNo(x.no) === key);
      if (dup) {
        // Ссылка из конфликта открывает только полностью видимый счёт.
        await this.assertWhole(String(dup._id), scope, true);
        // Автоматической склейки нет: дубль номера — конфликт, пользователь решает явно.
        if (!supplierChanged && dto.duplicateReason?.trim()) {
          // осознанно оставляем отдельный счёт с тем же номером — причина в карточке и в аудите
          set.duplicateOf = dup._id;
          set.duplicateReason = dto.duplicateReason.trim();
        } else {
          throw new ConflictException({
            message: `Счёт № ${String(dup.no)} у этого поставщика уже есть`,
            code: 'INVOICE_NUMBER_EXISTS',
            existingInvoiceId: String(dup._id),
            existingNo: dup.no ?? null,
            existingStatus: dup.status,
            hint: supplierChanged ? 'Откройте существующий счёт и сверьте первичные документы' : 'Откройте его, добавьте позиции явным объединением (POST /api/supply/invoices/<id>/merge) или сохраните с причиной (duplicateReason)',
          });
        }
      }
    };
    if (!supplierChanged) await checkNumber();
    else { set.duplicateOf = undefined; set.duplicateReason = undefined; }
    if (dto.amount !== undefined) {
      // amount — производная от строк; ввод общей суммы не «делит» цены заново (это и «слипало» строки)
      const sum = await this.linesSum(inv);
      if (Math.abs(Number(dto.amount) - sum) > 0.009) {
        throw new BadRequestException(`Сумма счёта считается по строкам (сейчас ${sum.toFixed(2)}). Измените цену позиции, а не общую сумму`);
      }
      set.amount = sum;
    }
    const next = { ...inv, ...set };
    if (dto.issue) {
      const sum = valuation ? valuation.accountingAmountRub ?? 0 : await this.linesSum(inv);
      if (!(Number(next.amount) > 0) && sum > 0) { set.amount = sum; next.amount = sum; }
      const lack = missing(ISSUED_GATE, valuation && valuation.currency !== 'RUB' && (valuation.sourceAmount || 0) > 0 ? { ...next, amount: valuation.sourceAmount } : next);
      if (lack.length) throw new BadRequestException(`Счёт нельзя отметить выставленным — не заполнено: ${lack.join(', ')}`);
      if (Math.abs((Number(next.amount) || 0) - sum) > 0.009) throw new BadRequestException('Сумма счёта не совпадает с суммой строк — исправьте цены позиций');
      set.status = 'issued';
      next.status = 'issued';
    }
    const status = (set.status ?? inv.status) as string;
    const appliedOnce = await this.tx(async (session) => {
      if (att && receipt) {
        const fresh = await this.model.findOne({ _id: inv._id, deletedAt: null }).select('+attachmentReceipt +extraFieldScope +extraFields').session(session).lean().exec();
        if (!fresh) throw new NotFoundException('Счёт не найден');
        if (checkAttachment(fresh, att, receipt)) return false;
        const current = await this.linesOf(inv, session);
        const snapshot = new Map(financeLines.map(line => [String(line._id), line]));
        if (current.length !== snapshot.size || current.some(line => {
          const previous = snapshot.get(String(line._id));
          return !previous || line.qty !== previous.qty || line.priceHint !== previous.priceHint || line.status !== previous.status;
        })) throw new ConflictException('Позиции счёта изменились — откройте счёт заново');
        if (current.some(line => line.status === 'received' || Number(line.receivedQty) > 0 || line.paid)) {
          throw new ConflictException('По позициям уже есть оплата или приёмка');
        }
        if (quantities.size) {
          attachmentQuantities(fresh, att, current);
          await this.assertLineEditAllowed(fresh, session, { version: att.version, scope });
          await this.draftCompositionSources(current, fresh, scope, organizationId, session);
        }
        if (dto.fileIds?.length) {
          const previousFiles = new Set((fresh.fileIds || []).map(String));
          const addedFiles = [...new Set(dto.fileIds.filter(fileId => !previousFiles.has(fileId)))].map(fileId => oid(fileId, 'файла'));
          if (addedFiles.length && await this.connection.db!.collection('photos').countDocuments({
            _id: { $in: addedFiles }, deletedAt: null,
          }, { session }) !== addedFiles.length) throw new BadRequestException('Файл счёта не найден — загрузите его повторно');
        }
        if (scope) {
          const criteria = await docScopeMatch(this.connection, scope);
          const hidden = await this.requests.exists({ invoiceId: inv._id, deletedAt: null, $nor: [criteria] }).session(session);
          if (hidden) throw new ForbiddenException('Часть позиций счёта находится вне вашего склада');
        }
        if (att.invoiceType !== undefined) {
          const kind = att.invoiceType.trim();
          if (!kind || !(await this.supply.invoiceTypes(session)).includes(kind)) {
            throw new BadRequestException('Выберите действующий вид счёта из справочника');
          }
          // В старых строках sheetExtra мог быть null. Остальные ключи объекта сохраняются.
          const filter = { _id: { $in: current.map(line => line._id) }, invoiceId: inv._id, deletedAt: null };
          await this.requests.updateMany({ ...filter, sheetExtra: { $type: 'null' } }, { $set: { sheetExtra: {} } }, { session }).exec();
          await this.requests.updateMany(filter, { $set: { 'sheetExtra.invoiceType': kind } }, { session }).exec();
        }
        if (att.extraFields !== undefined) {
          if (!fieldScope) throw new ForbiddenException('Для записи реквизитов нужен сотрудник');
          if (fresh.extraFieldScope && fresh.extraFieldScope !== fieldScope) throw new ForbiddenException('Реквизиты принадлежат другой организации');
          set.extraFields = prepareInvoiceExtras(att.extraFields, fresh.extraFields);
          set.extraFieldScope = fieldScope;
        }
        set.attachmentReceipt = receipt;
      }
      await this.claimRequests({ invoiceId: inv._id }, session);
      const duplicate = await this.recheckIntakeIdentity(inv, set, supplierChanged ? undefined : dto.duplicateReason, session);
      // Замок реквизитов общий с правкой номера и загрузчиком первички.
      if (supplierChanged) await checkNumber(session);
      // Дополнительные поля применяются только в успешно зафиксированной транзакции.
      const applied = { ...set, ...duplicate };
      if (financial.length) await this.touchLineEdit(inv, session, draft);
      else if (dto.payerCompanyId !== undefined) {
        const guarded = await this.model.updateOne({ _id: inv._id, version: inv.version, 'undatedPaymentEvidence.state': { $ne: 'pending' } }, { $inc: { version: 1 } }, { session }).exec();
        if (!guarded.matchedCount) throw undatedLocked();
      }
      if (valuation) for (const row of valuation.requests) {
        const qty = quantities.get(row.id);
        const saved = await this.requests.updateOne({ _id: row._id, invoiceId: inv._id },
          { $set: { priceHint: row.accountingLineAmountRub ?? 0, editedInApp: true, ...(qty === undefined ? {} : { qty }) } }, { session }).exec();
        if (qty !== undefined && saved.matchedCount !== 1) throw new ConflictException('Позиции счёта изменились — откройте счёт заново');
      }
      const $set: Lean = {}; const $unset: Lean = {};
      for (const [k, v] of Object.entries(applied)) (v === undefined ? $unset : $set)[k] = v === undefined ? '' : v;
      // Правки примечания или договора тоже могут копировать поставщика в строки. Не копируем устаревшие реквизиты.
      const guardVersion = !financial.length && dto.payerCompanyId === undefined;
      const updated = await this.model.updateOne({ _id: inv._id, ...(guardVersion ? { version: inv.version ?? { $exists: false } } : {}) }, { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}), $inc: { version: 1 } }, { session }).exec();
      if (!updated.matchedCount) throw new ConflictException('Счёт изменился — обновите карточку');
      // № / дата / плательщик — метаданные строк, и у черновика тоже: доска заявок подписывает счёт по invoiceNo заявки
      // (2026-11-09: черновик с номером показывался «Счёт без номера»); цены не перераспределяются (это и «слипало» строки)
      const metaChanged = ['no', 'date', 'payerCompanyId'].some((k) => k in set);
      if (status === 'issued' || status === 'paid' || metaChanged) await this.copyMetaToRequests({ ...next, status }, session);
      if (set.supplierId) await this.requests.updateMany({ invoiceId: inv._id, deletedAt: null }, {
        $set: { supplierId: set.supplierId, supplierName: set.supplierName, editedInApp: true },
      }, { session }).exec();
      // invoice_paid — факт первоначальной оплаты. После оплаты цены меняет только отдельная корректировка.
      if (status === 'issued') await this.recordPrices({ ...next, status }, 'invoice_issued', session);
      if (supplierChanged) await this.audit?.log({
        action: 'supply.invoice.supplier_corrected', entityType: 'SupplyInvoice', entityId: String(inv._id),
        ...(actorId ? { userId: actorId } : {}),
        details: { before: { supplierId: String(inv.supplierId || ''), supplierName: String(inv.supplierName || '') },
          after: { supplierId: String(set.supplierId), supplierName: String(set.supplierName || '') },
          meta: { reason: dto.reason?.trim() || null } },
      }, session);
      return true;
    });
    if (appliedOnce && status === 'issued' && inv.status !== 'issued') await this.notifyIssued(next, actorId);
    return warnings.length ? { ...(await this.get(id, scope, fieldScope)), warnings } : this.get(id, scope, fieldScope);
  }

  private assertBasketDraftFinance(invoice: Lean, draft: DraftLineEdit) {
    this.assertDraftVersion(invoice, draft);
    if (String(invoice.no ?? '').trim()) throw new ConflictException('Состав корзины можно менять только у счёта без номера');
    if ((invoice.currency && invoice.currency !== 'RUB') || invoice.vatMode
      || Object.keys(invoice.financialLines ?? {}).length) {
      throw new ConflictException('У счёта отдельный расчёт валюты или НДС — откройте карточку счёта');
    }
    if (!Types.ObjectId.isValid(String(invoice.supplierId))) throw new ConflictException('В счёте не указан поставщик');
  }

  private async draftCompositionSources(lines: Lean[], invoice: Lean, scope: StockScope | null,
    organizationId: string | null | undefined, session: ClientSession) {
    const links = this.basketLinks;
    if (!links) throw new ConflictException('Проверка происхождения заявок недоступна');
    const confirmedFree = await this.freeDraftLineIds(lines, invoice, session);
    const bound = lines.map(row => String(row._id)).filter(id => !confirmedFree.has(id));
    const sources = await links.invoiceDraftSources(String(invoice._id), bound, scope, organizationId, session);
    return { sources, hasFree: confirmedFree.size > 0 };
  }

  async patchDraftBasket(
    id: string, dto: PatchInvoiceDraftCompositionDto | PatchInvoiceDraftBasketDto,
    draft: DraftLineEdit, actorId: string, organizationId?: string | null,
  ) {
    const origin = 'basketId' in dto ? { basketId: dto.basketId, operationId: dto.operationId.toLowerCase() } : null;
    const edits = (dto.edits ?? []).filter(edit => edit.qty !== edit.expectedQty);
    const removeIds = (dto.removeIds ?? []).map(lineId => lineId.toLowerCase());
    const items = dto.items ?? [];
    const touchedIds = [...edits.map(edit => edit.requestId.toLowerCase()), ...removeIds];
    if (new Set(touchedIds).size !== touchedIds.length) throw new BadRequestException('Строка указана в корзине несколько раз');
    if (!touchedIds.length && !items.length) throw new BadRequestException('В корзине нет изменений');
    if (!this.basketLinks) throw new ConflictException('Доступ к исходной корзине недоступен');
    const basketLinks = this.basketLinks;
    const initial = await this.load(id);
    this.assertBasketDraftFinance(initial, draft);
    await this.supply.assertBasketReturnAllowed();
    const supplierId = String(initial.supplierId);
    const plan = items.length ? await this.supply.planBasketRequests(items.map(item => ({
      materialId: item.materialId, qty: item.qty, supplierId, note: item.notes,
    })), draft.scope, actorId) : [];
    const amountError = () => new BadRequestException('Количество слишком велико — сумма корзины выходит за допустимый диапазон');
    if (plan.some(row => !Number.isFinite(Number(row.priceHint ?? 0)))) throw amountError();

    await this.tx(async (session) => {
      const invoiceId = oid(id, 'счёта');
      const invoice = await this.model.findOne({ _id: invoiceId, deletedAt: null }).session(session).lean().exec() as Lean | null;
      if (!invoice) throw new NotFoundException('Счёт не найден');
      this.assertBasketDraftFinance(invoice, draft);
      if (String(invoice.supplierId) !== supplierId) throw new ConflictException('Поставщик изменился — обновите корзину');
      const lines = await this.linesOf(invoice, session);
      const byId = new Map(lines.map(row => [String(row._id), row]));
      if (touchedIds.some(lineId => !byId.has(lineId))) throw new ConflictException('Состав счёта изменился — обновите корзину');
      if (lines.some(row => row.status !== 'ordered' || String(row.supplierId) !== supplierId)) {
        throw new ConflictException('В счёте есть несовместимые позиции — откройте карточку счёта');
      }
      const nextCount = lines.length - removeIds.length + plan.length;
      if (!nextCount) throw new BadRequestException('Оставьте в счёте хотя бы одну заявку');
      if (plan.length && nextCount > 200) throw new BadRequestException('В корзине допускается до 200 позиций');
      const updated = new Map<string, { qty: number; priceHint?: number }>();
      for (const edit of edits) {
        const requestId = edit.requestId.toLowerCase();
        const row = byId.get(requestId)!;
        if (Number(row.qty) !== edit.expectedQty) throw new ConflictException('Количество изменилось — обновите корзину');
        if (hasStoredCutting(row.notes as string | undefined)) {
          throw new ConflictException('Количество связано с раскроем хлыстов — откройте заявку');
        }
        const amount = Math.round((Number(row.priceHint ?? 0) / edit.expectedQty) * edit.qty * 100) / 100;
        if (!Number.isFinite(amount) || !Number.isFinite(Math.round(amount / edit.qty * 100))) throw amountError();
        updated.set(requestId, { qty: edit.qty, ...(row.priceHint != null ? { priceHint: amount } : {}) });
      }
      const removed = new Set(removeIds);
      const nextLines = lines.filter(row => !removed.has(String(row._id)))
        .map(row => ({ ...row, ...updated.get(String(row._id)) }));
      const projectedLines = [...nextLines, ...plan.map(row => ({ ...row, status: 'ordered' }))];
      const finiteAmounts = projectedLines.every(row => Number.isFinite(Number(row.priceHint ?? 0)));
      const total = finiteAmounts ? this.invoiceAmount(invoice, projectedLines) : null;
      if (total === null || !Number.isFinite(total)) throw amountError();
      const ids = [...byId.keys()];
      const composition = origin ? null : await this.draftCompositionSources(lines, invoice, draft.scope, organizationId, session);
      if (composition && !composition.hasFree && composition.sources.length === 1) {
        throw new ConflictException('Откройте редактор исходной корзины с доски заново');
      }
      const sources = composition?.sources ?? [];
      const orderedBasket = origin && await basketLinks.invoiceBasketDraft(origin.basketId, origin.operationId,
        String(invoiceId), ids, draft.scope, organizationId, session);
      if (plan.length && (sources.some(source => source.basket.salesOrderLineId)
        || (orderedBasket && orderedBasket.salesOrderLineId) || lines.some(row => row.salesOrderId || row.salesOrderLineId))) {
        throw new ConflictException('Новые позиции этого счёта добавляйте из заказа — корзина связана с продажей');
      }
      await this.claimRequests({ invoiceId }, session);
      const added = await this.supply.insertBasketRequests(plan, draft.scope, session);
      this.validateDraftRequests(added.map(doc => doc.toObject() as unknown as Lean));
      await this.touchLineEdit(invoice, session, draft, added.map(row => row._id));
      const ordered = { invoiceId, status: 'ordered', deletedAt: null };
      if (edits.length) {
        const changes = edits.map(edit => {
          const requestId = edit.requestId.toLowerCase();
          const line = byId.get(requestId)!;
          return { updateOne: { filter: { ...ordered, _id: line._id as Types.ObjectId, qty: edit.expectedQty },
            update: { $set: { ...updated.get(requestId)!, editedInApp: true } } } };
        });
        const result = await this.requests.bulkWrite(changes, { session });
        if (result.matchedCount !== edits.length) throw new ConflictException('Количество изменилось — обновите корзину');
      }
      if (removeIds.length) {
        const result = await this.requests.updateMany({ ...ordered, _id: { $in: removeIds.map(lineId => byId.get(lineId)!._id) } },
          { $unset: { invoiceId: '', invoiceNo: '', invoiceDate: '', paidAt: '', ...(!origin ? { freeDraftOriginInvoiceId: '' } : {}) },
            $set: { status: 'requested', paid: false, editedInApp: true } }, { session }).exec();
        if (result.matchedCount !== removeIds.length) throw new ConflictException('Состав счёта изменился — обновите корзину');
      }
      if (added.length) {
        const result = await this.requests.updateMany({ _id: { $in: added.map(row => row._id) }, invoiceId: null, status: 'requested' },
          { $set: { invoiceId, status: 'ordered', paid: false, editedInApp: true,
            ...(!origin ? { freeDraftOriginInvoiceId: invoiceId } : {}),
            ...(invoice.date ? { invoiceDate: invoice.date } : {}), ...(invoice.payerCompanyId ? { companyId: invoice.payerCompanyId } : {}) } },
          { session }).exec();
        if (result.matchedCount !== added.length) throw new ConflictException('Не удалось добавить все позиции — обновите корзину');
      }
      if (origin && orderedBasket) {
        await basketLinks.writeInvoiceBasketDraft(orderedBasket, origin.operationId, removeIds,
          added.map(row => ({ _id: row._id, materialId: row.materialId! })), actorId, session);
      } else {
        await basketLinks.writeInvoiceDraftSources(sources, removed, [], actorId, session);
      }
      await this.recalcAmount(invoice, session);
    });
    this.supply.invalidateBasketReturn();
    return this.get(id, draft.scope, draft.fieldScope, { organizationId });
  }

  /** Добавить заявки до первой приёмки (в том числе в paid); сумма и история цен пересчитываются в транзакции. */
  async addRequests(id: string, requestIds: string[], reason?: string, actorId?: string, draft?: DraftLineEdit) {
    const inv = await this.load(id);
    this.assertDraftVersion(inv, draft);
    if (hasUndatedPayment(inv)) throw undatedLocked();
    if (inv.status === 'cancelled') throw new BadRequestException('Счёт отменён');
    if (inv.paymentAccountingVersion === 1 && Number(inv.paidAmount) > 0) throw new ConflictException('Фактические платежи зафиксировали финансовую базу: добавление строк требует сверки');
    const lock = await this.lockReason(inv);
    if (lock && draft) throw new ConflictException(lock);
    if (lock) throw new BadRequestException(`${lock}. Добавить позиции можно только до первой приёмки`);
    const ids = [...new Set(requestIds)].map((i) => oid(i, 'заявки'));
    const docs = await this.requests.find({ _id: { $in: ids }, deletedAt: null }).lean().exec() as Lean[];
    if (docs.length !== ids.length) throw new NotFoundException('Часть заявок не найдена — обновите список');
    for (const d of docs) {
      const label = `Заявка №${d.num ?? '—'} «${d.title ?? ''}»`;
      if (d.invoiceId) throw new BadRequestException(`${label} уже входит в счёт`);
      const st = String(d.status ?? 'requested');
      const canAdd = st === 'requested' || st === 'in_progress' || st === 'ordered';
      if (!canAdd) throw new BadRequestException(`${label}: добавить можно заявку «Ожидает», «Заказать» или «В работе»`);
      // своя оплата заявки + оплата счёта = двойной расход в «Деньгах»
      if (d.paid === true) throw new BadRequestException(`${label} уже оплачена отдельно — сначала снимите оплату (статус «В работе»)`);
      if (inv.supplierId && d.supplierId && String(d.supplierId) !== String(inv.supplierId)) throw new BadRequestException(`${label}: другой поставщик, чем у счёта`);
      if (st === 'requested' || st === 'in_progress') {
        const lack = missing(ORDERED_GATE, { ...d, supplierId: d.supplierId ?? inv.supplierId });
        if (lack.length) throw new BadRequestException(`${label}: не заполнено — ${lack.join(', ')}`);
      }
    }
    const addedPaidAt = inv.status === 'paid' ? (inv.paidAt as Date | undefined) ?? new Date() : undefined;
    const basketLinks = this.basketLinks;
    const trackFreeOrigin = basketLinks && inv.status === 'draft' && inv.supplierId && !inv.no && !inv.date
      && docs.every(row => row.status === 'requested' && !row.invoiceNo && !row.invoiceDate);
    const amount = await this.tx(async (session) => {
      await this.claimRequests({ $or: [{ invoiceId: inv._id }, { _id: { $in: ids } }] }, session);
      if (trackFreeOrigin) {
        await basketLinks.assertFreeInvoiceRequests(ids, session);
        if (inv.payerCompanyId && docs.some(row => row.companyId && String(row.companyId) !== String(inv.payerCompanyId))) {
          throw new ConflictException('Плательщик исходных заявок отличается от указанного в счёте');
        }
      }
      await this.touchLineEdit(inv, session, draft, ids);
      const attached = await this.requests.updateMany({ _id: { $in: ids }, deletedAt: null, invoiceId: null, paid: { $ne: true }, $or: docs.map(d => ({
        _id: d._id, qty: d.qty, status: d.status ?? null,
        ...(draft || trackFreeOrigin ? { supplierId: d.supplierId ?? null, unit: d.unit ?? null } : {}),
        ...(trackFreeOrigin ? { invoiceNo: d.invoiceNo ?? null, invoiceDate: d.invoiceDate ?? null, companyId: d.companyId ?? null } : {}),
      })) },
        { $set: { invoiceId: inv._id, status: 'ordered', editedInApp: true,
          ...(inv.supplierId ? { supplierId: inv.supplierId } : {}),
          ...(trackFreeOrigin ? { freeDraftOriginInvoiceId: inv._id,
            ...(inv.payerCompanyId ? { companyId: inv.payerCompanyId } : {}) } : {}),
          ...(inv.status === 'paid' ? { paid: true, paidAt: addedPaidAt } : {}) } }, { session }).exec();
      if (attached.matchedCount !== ids.length) throw new ConflictException(draft
        ? 'Данные заявок изменились — обновите список'
        : 'Количество, статус или привязка заявок изменились — обновите список');
      const fresh = { ...inv } as Lean;
      const sum = await this.recalcAmount(fresh, session);
      await this.copyMetaToRequests({ ...inv, amount: sum }, session); // № и дата счёта — в новые строки и у черновика
      if (inv.status === 'issued' || inv.status === 'paid') {
        await this.recordPrices({ ...inv, amount: sum, ...(inv.status === 'paid' ? { date: new Date() } : {}) }, inv.status === 'paid' ? 'invoice_adjustment' : 'invoice_issued', session, ids);
      }
      if (inv.status === 'paid') await this.recordPaymentAdjustment(inv, session, { reason, actorId, operation: 'lines_added', beforeAmount: Number(inv.amount) || 0, afterAmount: sum, requestIds: docs.map((d) => d._id as Types.ObjectId) });
      return sum;
    });
    const invoice = await this.getLineEditInvoice(id, draft);
    return draft ? invoice : { ...invoice, amount };
  }

  private async draftMergePlan(
    id: string, dto: Pick<MergeInvoicesDto, 'targetId' | 'sourceBasketId' | 'sourceOperationId' | 'moveRequestIds'>,
    context: DraftMergeContext, session?: ClientSession,
  ) {
    const basketLinks = this.basketLinks;
    if (!basketLinks) throw new ConflictException('Доступ к исходной корзине недоступен');
    const aId = oid(id, 'счёта'), bId = oid(dto.targetId, 'счёта');
    if (aId.equals(bId)) throw new BadRequestException('Нельзя объединить счёт с самим собой');
    if (Boolean(dto.sourceBasketId) !== Boolean(dto.sourceOperationId)) {
      throw new BadRequestException('Укажите исходную корзину вместе с её операцией');
    }
    const read = async (invoiceId: Types.ObjectId) => {
      const invoice = await this.model.findOne({ _id: invoiceId, deletedAt: null }).select('+attachmentReceipt +intakeUid +extraFields')
        .session(session ?? null).lean().exec() as Lean | null;
      if (!invoice) throw new NotFoundException('Счёт не найден');
      const version = Number(invoice.version ?? 0);
      this.assertBasketDraftFinance(invoice, { version, scope: context.scope });
      if (invoice.date || (invoice.fileIds as unknown[] | undefined)?.length || invoice.intakeUid || invoice.attachmentReceipt
        || (invoice.extraFields as unknown[] | undefined)?.length || invoice.deliveryAmount || invoice.deliveryDate) {
        throw new ConflictException('Реквизиты или документы счёта требуют отдельного объединения');
      }
      const lines = await this.requests.find({ invoiceId, deletedAt: null }).session(session ?? null).lean().exec() as Lean[];
      const requestIds = lines.map(row => String(row._id));
      if (!lines.length || lines.some(row => row.status !== 'ordered' || String(row.supplierId) !== String(invoice.supplierId)
        || row.invoiceNo || row.invoiceDate || !Number.isFinite(Number(row.priceHint ?? 0)))) {
        throw new ConflictException('В счёте есть несовместимые позиции');
      }
      if (context.scope) {
        const match = await docScopeMatch(this.connection, context.scope, session);
        const count = await this.requests.countDocuments({ $and: [{ _id: { $in: lines.map(row => row._id) }, deletedAt: null }, match] })
          .session(session ?? null).exec();
        if (count !== lines.length) throw new ForbiddenException('Часть позиций счёта недоступна');
      }
      const freeIds = await this.freeDraftLineIds(lines, invoice, session);
      const origins = await basketLinks.basketMergeOrigins(String(invoiceId), requestIds.filter(id => !freeIds.has(id)),
        context.scope, context.organizationId, session);
      const amount = this.invoiceAmount(invoice, lines)!;
      if (!Number.isFinite(amount)) throw new ConflictException('Сумма счёта выходит за допустимый диапазон');
      return { invoice, lines, origins, freeIds, summary: { id: String(invoiceId), version, requestIds, lines: lines.length, amount } };
    };
    const source = await read(aId), target = await read(bId);
    if (String(source.invoice.supplierId) !== String(target.invoice.supplierId)) throw new ConflictException('Счета разных поставщиков не объединяются');
    if (!(await this.connection.db!.collection('organizations').findOne({ _id: oid(String(source.invoice.supplierId), 'поставщика'), deletedAt: null }, { session, projection: { _id: 1 } }))) {
      throw new ConflictException('Поставщик больше недоступен');
    }
    const chosen = dto.moveRequestIds?.map(value => value.toLowerCase()) ?? source.summary.requestIds;
    const moveIds = new Set(chosen);
    const moving = source.lines.filter(row => moveIds.has(String(row._id)));
    if (!moving.length || moveIds.size !== chosen.length || moving.length !== chosen.length) {
      throw new ConflictException('Исходные позиции изменились — обновите доску');
    }
    const free = chosen.every(requestId => source.freeIds.has(requestId));
    if (free ? Boolean(dto.sourceBasketId) : !dto.sourceBasketId || chosen.some(requestId => source.freeIds.has(requestId))) {
      throw new ConflictException('Переносите свободные позиции отдельно от строк корзины');
    }
    const movedOrigins = free ? [] : dto.moveRequestIds ? await basketLinks.basketMergeOrigins(String(aId), chosen, context.scope,
      context.organizationId, session, false) : source.origins;
    const [origin] = movedOrigins;
    if (!free && (movedOrigins.length !== 1 || String(origin.basket._id) !== dto.sourceBasketId?.toLowerCase()
      || origin.operationId !== dto.sourceOperationId?.toLowerCase())) throw new ConflictException('Исходная группа изменилась — обновите доску');
    if (moving.length + target.lines.length > 200) throw new ConflictException('В счёте допускается до 200 позиций');
    if (source.invoice.note || ['payerCompanyId', 'contractId'].some(key =>
      source.invoice[key] && String(source.invoice[key]) !== String(target.invoice[key])) ||
      (target.invoice.payerCompanyId && moving.some(row => row.companyId &&
        String(row.companyId) !== String(target.invoice.payerCompanyId)))) {
      throw new ConflictException('Примечание или реквизиты исходного счёта требуют отдельного объединения');
    }
    const packet = { invoiceIds: [String(aId), String(bId)], requestIds: [...source.summary.requestIds, ...target.summary.requestIds] };
    const facts = await readBasketReturnFacts(this.connection.db!, [packet], session);
    const blocker = basketDetachHistoryBlocker(packet, facts);
    if (blocker) throw new ConflictException(blocker);
    const amount = this.invoiceAmount(target.invoice, [...target.lines, ...moving]);
    if (amount === null || !Number.isFinite(amount)) throw new ConflictException('Сумма счёта выходит за допустимый диапазон');
    return { source, target, amount, origin, moving, free };
  }

  async attachFormationRequests(
    dto: Pick<OrderBasketDto, 'targetInvoiceId' | 'targetVersion' | 'targetRequestIds' | 'supplierId'>,
    requestIds: Types.ObjectId[], actor: string, scope: StockScope | null,
    organizationId: string | null | undefined, sourceBasketId: string | undefined, session: ClientSession, ordered?: OrderedSource,
  ) {
    const basketLinks = this.basketLinks;
    if (!basketLinks || !dto.targetInvoiceId || dto.targetVersion === undefined || !dto.targetRequestIds?.length) {
      throw new BadRequestException('Укажите черновик, его версию и состав');
    }
    const invoiceId = oid(dto.targetInvoiceId, 'счёта');
    const invoice = await this.model.findOne({ _id: invoiceId, deletedAt: null }).select('+attachmentReceipt +intakeUid +extraFields')
      .session(session).lean().exec() as Lean | null;
    if (!invoice) throw new NotFoundException('Счёт не найден');
    const draft = { version: dto.targetVersion, scope };
    this.assertBasketDraftFinance(invoice, draft);
    if (invoice.date || (invoice.fileIds as unknown[] | undefined)?.length || invoice.intakeUid || invoice.attachmentReceipt
      || (invoice.extraFields as unknown[] | undefined)?.length) throw new ConflictException('В счёте уже есть оформленный документ');
    const supplier = dto.supplierId?.toLowerCase();
    if (!supplier || String(invoice.supplierId) !== supplier) throw new ConflictException('Поставщик выбранной группы и счёта различается');
    if (!(await this.connection.db!.collection('organizations').findOne({ _id: oid(supplier, 'поставщика'), deletedAt: null }, { session, projection: { _id: 1 } }))) {
      throw new ConflictException('Поставщик больше недоступен');
    }
    const current = await this.requests.find({ invoiceId, deletedAt: null }).session(session).lean().exec() as Lean[];
    const expected = new Set(dto.targetRequestIds.map(id => id.toLowerCase()));
    if (!current.length || expected.size !== dto.targetRequestIds.length || current.length !== expected.size
      || current.some(row => !expected.has(String(row._id)) || row.status !== 'ordered' || String(row.supplierId) !== supplier
        || row.invoiceNo || row.invoiceDate)) {
      throw new ConflictException('Состав черновика изменился — обновите карточку');
    }
    const filter = { _id: { $in: requestIds }, ...ACTIVE_BASKET_REQUEST, ...(ordered ? {
      status: 'ordered', orderInWork: { $ne: true }, maxHistory: { $ne: true }, freeDraftOriginInvoiceId: null,
      receiptOrderedQty: null, receiptSupplier: null, receiveUid: null, privateReceiveReplay: null,
    } : {}) };
    const incoming = await this.requests.find(filter).session(session).lean().exec() as Lean[];
    if (!requestIds.length || incoming.length !== requestIds.length || incoming.some(row => String(row.supplierId).toLowerCase() !== supplier)) {
      throw new ConflictException('Состав группы или поставщик изменился — обновите доску');
    }
    this.validateDraftRequests(incoming);
    const payer = invoice.payerCompanyId;
    if (payer && incoming.some(row => row.companyId && String(row.companyId) !== String(payer))) {
      throw new ConflictException('Плательщик исходных заявок отличается от указанного в счёте');
    }
    if (current.length + incoming.length > 200 || [...current, ...incoming].some(row => !Number.isFinite(Number(row.priceHint ?? 0)))) {
      throw new ConflictException('Количество позиций или сумма счёта выходит за допустимый диапазон');
    }
    const freeIds = await this.freeDraftLineIds(current, invoice, session);
    const fromBasket = current.map(row => String(row._id)).filter(id => !freeIds.has(id));
    const origins = await basketLinks.basketMergeOrigins(String(invoiceId), fromBasket, scope, organizationId, session);
    if (ordered) await this.assertOrderedAccess(invoice, [...current, ...incoming], ordered, origins, organizationId, session);
    await this.claimRequests({ $or: [{ invoiceId }, { _id: { $in: requestIds } }] }, session);
    await this.touchLineEdit(invoice, session, draft, requestIds);
    const result = await this.requests.updateMany(filter,
      { $set: { status: 'ordered', invoiceId, editedInApp: true, ...(payer ? { companyId: payer } : {}),
        ...(!sourceBasketId ? { freeDraftOriginInvoiceId: invoiceId } : {}) },
        ...(sourceBasketId ? { $unset: { freeDraftOriginInvoiceId: '' } } : {}) }, { session }).exec();
    if (result.matchedCount !== requestIds.length) throw new ConflictException('Состав группы изменился — обновите доску');
    if (ordered) await basketLinks.markBasketInvoiceMerge(ordered, origins, String(invoiceId), actor, session);
    else await basketLinks.markTargetBasketInvoiceMerge(origins, actor, session, sourceBasketId);
    await this.recalcAmount(invoice, session);
    return String(invoiceId);
  }

  /** Перенос между заказанными группами не создаёт строк и не меняет назначение изделий. */
  private async assertOrderedAccess(invoice: Lean, rows: Lean[], source: OrderedSource, targets: OrderedSource[],
    organizationId: string | null | undefined, session: ClientSession) {
    assertOrderedTransfer(invoice, rows, organizationId);
    const materialIds = [...new Set(rows.flatMap(row => row.materialId ? [String(row.materialId)] : []))];
    if (materialIds.length && await this.connection.db!.collection('materials').countDocuments({
      _id: { $in: materialIds.map(id => oid(id, 'номенклатуры')) }, deletedAt: null,
    }, { session }) !== materialIds.length) throw new ForbiddenException('Часть номенклатуры недоступна');
    const productIds = new Set([...rows.map(row => row.purchaseProductId),
      ...[source, ...targets].map(origin => origin.basket.productId)].filter(Boolean).map(String));
    if (productIds.size) {
      if (!source.showProduct || !this.basketLinks) throw new ForbiddenException('Нет доступа к изделиям корзины');
      const products = await this.basketLinks.productSummaries([...productIds].map(id => ({ productId: oid(id, 'изделия') })), organizationId);
      if (products.size !== productIds.size) throw new ForbiddenException('Часть изделий недоступна');
    }
    const refs = rows.map(row => 'SupplyRequest:' + row._id);
    const movement = await this.connection.db!.collection('stockmovements').findOne({ type: 'in', documentRef: { $in: refs } },
      { session, collation: { locale: 'en', strength: 2 }, projection: { _id: 1 } });
    if (movement) throw new ConflictException('По заявкам уже началась приёмка');
  }

  private async freeDraftLineIds(lines: Lean[], invoice: Lean, session?: ClientSession) {
    const links = this.basketLinks;
    if (!links) throw new ConflictException('Проверка происхождения заявок недоступна');
    const invoiceId = String(invoice._id);
    const declared = lines.filter(row => String(row.freeDraftOriginInvoiceId) === invoiceId).map(row => row._id as Types.ObjectId);
    const free = await links.freeInvoiceRequestIds(declared, session);
    // У старого черновика отсутствие квитанции корзины само по себе ничего не
    // говорит о происхождении. Нужны следы создания свободной заявки и обычного счёта.
    const legacy = lines.filter(row => row.freeDraftOriginInvoiceId == null && !row.basketPlacementVersion
      && row.purchaseProductId === undefined).map(row => row._id as Types.ObjectId);
    const createdAt = invoice.createdAt;
    if (!legacy.length || !(createdAt instanceof Date)) return free;
    const journal = this.connection.db!.collection('auditlogs');
    const requestedIds = legacy.map(String);
    const requestFacts = await journal.aggregate<{ requestId: string }>([
      { $match: { action: 'supply.request.created', entityType: 'SupplyRequest', createdAt: { $lte: createdAt },
        $or: [{ entityId: { $in: requestedIds.map(id => oid(id, 'заявки')) } }, { 'details.after.items.id': { $in: requestedIds } }] } },
      { $project: { _id: 0, ids: { $concatArrays: [[{ $toString: '$entityId' }], { $ifNull: ['$details.after.items.id', []] }] } } },
      { $unwind: '$ids' },
      { $match: { ids: { $in: requestedIds } } },
      { $group: { _id: '$ids' } },
      { $project: { _id: 0, requestId: '$_id' } },
    ], { session }).toArray();
    if (!requestFacts.length) return free;
    // Обычное создание записывает первое значение суммы и повышает версию 0 → 1.
    const verified = await journal.aggregate<{ requestId: string }>([
      { $match: { action: 'supply.invoice.created', entityType: 'SupplyInvoice',
        createdAt: { $gte: createdAt },
        'details.after.items.id': invoiceId } },
      { $unwind: '$details.after.items' },
      { $match: { 'details.after.items.id': invoiceId, 'details.after.items.version': 1 } },
      { $sort: { createdAt: 1, _id: 1 } },
      { $limit: 1 },
      { $unwind: '$details.after.items.requests' },
      { $project: { _id: 0, requestId: { $toString: { $ifNull: ['$details.after.items.requests.id', '$details.after.items.requests._id'] } } } },
      { $match: { requestId: { $in: requestFacts.map(row => row.requestId) } } },
    ], { session }).toArray();
    const matched = [...new Set(verified.map(row => row.requestId))].map(id => oid(id, 'заявки'));
    for (const id of await links.freeInvoiceRequestIds(matched, session)) free.add(id);
    return free;
  }

  async attachFreeInvoiceDraft(id: string, dto: AttachFreeInvoiceDraftDto, context: DraftMergeContext) {
    await this.supply.assertBasketReturnAllowed();
    const basketLinks = this.basketLinks;
    if (!basketLinks) throw new ConflictException('Проверка происхождения заявок недоступна');
    const invoiceId = oid(id, 'счёта');
    const { operationId, requestIds, targetIds, source, hash } = attachDraftCommand(String(invoiceId), dto, context.actorId);
    const ids = requestIds.map(value => oid(value, 'заявки'));
    const version = await this.tx(async (session) => {
      const invoice = await this.model.findOne({ _id: invoiceId, deletedAt: null }).select('+basketDraftTransfers').session(session).lean().exec();
      if (!invoice) throw new NotFoundException('Счёт не найден');
      const replay = invoice.basketDraftTransfers?.find(row => row.operationId === operationId);
      if (replay && (replay.hash !== hash || replay.resultVersion === undefined)) throw new ConflictException('Команда уже применена к другому составу');
      const ordered = source ? { ...await basketLinks.orderedInvoiceSource(source.basketId, source.operationId,
        requestIds, context.scope, context.organizationId, session, replay ? String(invoiceId) : undefined), showProduct: context.showProduct } : undefined;
      if (replay) {
        await this.assertFormationReplay(id, context.scope, session);
        await basketLinks.assertScope(ids, context.scope, session);
        if (ordered) {
          const current = await this.requests.find({ invoiceId, deletedAt: null }).session(session).lean().exec() as Lean[];
          const free = await this.freeDraftLineIds(current, invoice, session);
          const origins = await basketLinks.basketMergeOrigins(String(invoiceId), current.map(row => String(row._id)).filter(key => !free.has(key)),
            context.scope, context.organizationId, session);
          await this.assertOrderedAccess(invoice, current, ordered, origins, context.organizationId, session);
        }
        return replay.resultVersion;
      }
      if (!ordered) await basketLinks.assertFreeInvoiceRequests(ids, session);
      await this.attachFormationRequests({ targetInvoiceId: id, targetVersion: dto.version, targetRequestIds: targetIds,
        supplierId: String(invoice.supplierId ?? '') }, ids, context.actorId, context.scope, context.organizationId, source?.basketId, session, ordered);
      const current = await this.model.findOne({ _id: invoiceId }, { version: 1 }).session(session).lean().exec();
      if (!current) throw new ConflictException('Счёт изменился — обновите карточку');
      await this.model.updateOne({ _id: invoiceId }, {
        $push: { basketDraftTransfers: { operationId, hash, moved: requestIds.length, amount: 0, requestIds, resultVersion: current.version } },
      }, { session }).exec();
      return current.version;
    });
    this.supply.invalidateBasketReturn();
    return { targetInvoiceId: String(invoiceId), requestIds, version };
  }

  async assertFormationReplay(invoiceId: string, scope: StockScope | null, session?: ClientSession) {
    const invoice = await this.model.findOne({ _id: oid(invoiceId, 'счёта'), deletedAt: null }).session(session ?? null).lean().exec();
    if (!invoice) throw new NotFoundException('Счёт не найден');
    if (!scope) return;
    const filter = { invoiceId: invoice._id, deletedAt: null };
    const count = await this.requests.countDocuments(filter).session(session ?? null).exec();
    const match = await docScopeMatch(this.connection, scope, session);
    const visible = await this.requests.countDocuments({ $and: [filter, match] }).session(session ?? null).exec();
    if (!count || count !== visible) throw new ForbiddenException('Часть позиций счёта недоступна');
  }

  async basketDraftMergePreview(id: string, dto: Pick<MergeInvoicesDto, 'targetId' | 'sourceBasketId' | 'sourceOperationId' | 'moveRequestIds'>,
    context: DraftMergeContext) {
    await this.supply.assertBasketReturnAllowed();
    const { source, target, amount } = await this.draftMergePlan(id, dto, context);
    return { source: source.summary, target: target.summary, resultAmount: { append: amount } };
  }

  async mergeBasketDrafts(id: string, dto: MergeInvoicesDto, context: DraftMergeContext) {
    await this.supply.assertBasketReturnAllowed();
    const aId = oid(id, 'счёта'), bId = oid(dto.targetId, 'счёта');
    const sourceIds = dto.sourceRequestIds?.map(row => row.toLowerCase()).sort();
    const targetIds = dto.targetRequestIds?.map(row => row.toLowerCase()).sort();
    if (aId.equals(bId) || !dto.operationId || !sourceIds?.length || !targetIds?.length
      || !Number.isSafeInteger(dto.sourceVersion) || !Number.isSafeInteger(dto.targetVersion) || dto.strategy) {
      throw new BadRequestException('Укажите разные счета, их версии, состав и операцию переноса');
    }
    const same = (ids: string[], current: string[]) => ids.length === current.length
      && [...current].sort().every((id, i) => ids[i] === id);
    const operationId = dto.operationId.toLowerCase();
    const hash = createHash('sha256').update(JSON.stringify([String(aId), String(bId), context.actorId,
      operationId, dto.sourceVersion, dto.targetVersion, sourceIds, targetIds, dto.moveRequestIds?.map(id => id.toLowerCase()).sort(),
      dto.sourceBasketId?.toLowerCase(),
      dto.sourceOperationId?.toLowerCase()])).digest('hex');
    const basketLinks = this.basketLinks;
    if (!basketLinks) throw new ConflictException('Доступ к исходной корзине недоступен');
    const result = await this.tx(async (session) => {
      const saved = await this.model.findOne({ _id: aId }, { deletedAt: 1, mergedInto: 1 })
        .select('+basketDraftTransfers +basketMergeReceipt').setOptions({ includeSoftDeleted: true }).session(session).lean().exec();
      const receipt = saved?.basketDraftTransfers?.find(row => row.operationId === operationId);
      if (receipt && receipt.hash !== hash) throw new ConflictException('Команда уже применена к другому составу');
      const legacyReceipt = saved?.deletedAt && String(saved.mergedInto) === String(bId) ? saved.basketMergeReceipt : undefined;
      const original = receipt ?? (legacyReceipt?.hash === hash ? legacyReceipt : undefined);
      if (original) {
        const originalIds = [...new Set([...sourceIds, ...targetIds])].map(id => oid(id, 'заявки'));
        await basketLinks.assertScope(originalIds, context.scope, session);
        return { moved: original.moved, amount: original.amount };
      }
      if (saved?.deletedAt) {
        throw new ConflictException('Исходный счёт уже изменился — обновите доску');
      }
      const { source, target, amount, origin, moving, free } = await this.draftMergePlan(id, dto, context, session);
      if (source.summary.version !== dto.sourceVersion || target.summary.version !== dto.targetVersion
        || !same(sourceIds, source.summary.requestIds) || !same(targetIds, target.summary.requestIds)) {
        throw new ConflictException('Состав или версии счетов изменились — обновите доску');
      }
      await this.claimRequests({ invoiceId: { $in: [aId, bId] } }, session);
      await this.touchLineEdit(source.invoice, session, { version: source.summary.version, scope: context.scope });
      await this.touchLineEdit(target.invoice, session, { version: target.summary.version, scope: context.scope });
      const payer = target.invoice.payerCompanyId;
      const moved = moving.length;
      const changed = await this.requests.updateMany({ _id: { $in: moving.map(row => row._id) },
        invoiceId: aId, status: 'ordered', deletedAt: null }, { $set: { invoiceId: bId,
          ...(free ? { freeDraftOriginInvoiceId: bId } : {}), ...(payer ? { companyId: payer } : {}) } }, { session }).exec();
      if (changed.matchedCount !== moved) throw new ConflictException('Исходный состав изменился — обновите доску');
      // Закрепляем подтверждение происхождения и у оставшихся старых строк:
      // дальнейший выборочный возврат не зависит от наличия старой записи аудита.
      for (const [invoiceId, freeIds] of [[aId, source.freeIds], [bId, target.freeIds]] as const) {
        if (freeIds.size) await this.requests.updateMany({ invoiceId, deletedAt: null, status: 'ordered',
          _id: { $in: [...freeIds].map(value => oid(value, 'заявки')) }, freeDraftOriginInvoiceId: { $ne: invoiceId } },
        { $set: { freeDraftOriginInvoiceId: invoiceId } }, { session }).exec();
      }
      if (origin) await basketLinks.markBasketInvoiceMerge(origin, target.origins, String(bId), context.actorId, session);
      else await basketLinks.markTargetBasketInvoiceMerge(target.origins, context.actorId, session);
      const at = new Date(), by = oid(context.actorId, 'сотрудника');
      await this.model.updateOne({ _id: bId }, { $set: { amount },
        $push: { mergeLog: { at, by, fromId: aId, strategy: 'basketDraft', moved, skipped: 0 } } }, { session }).exec();
      const full = moved === source.lines.length;
      const still = new Set(moving.map(row => String(row._id)));
      const amountLeft = this.invoiceAmount(source.invoice, source.lines.filter(row => !still.has(String(row._id))));
      await this.model.updateOne({ _id: aId }, {
        $set: full ? { deletedAt: at, mergedInto: bId, status: 'cancelled' } : { amount: amountLeft },
        $push: { basketDraftTransfers: { operationId, hash, moved, amount } },
      }, { session }).exec();
      return { moved, amount };
    });
    this.supply.invalidateBasketReturn();
    await this.assertWhole(String(bId), context.scope, true);
    const invoice = await this.get(String(bId), context.scope, context.fieldScope, { organizationId: context.organizationId, showProduct: context.showProduct });
    if (invoice.partial) throw new ForbiddenException('Часть позиций счёта недоступна');
    return { targetInvoiceId: String(bId), ...result, invoice };
  }

  async returnBasketLines(id: string, dto: ReturnInvoiceBasketLinesDto, context: DraftMergeContext) {
    await this.supply.assertBasketReturnAllowed();
    const basketLinks = this.basketLinks;
    if (!basketLinks) throw new ConflictException('Доступ к исходной корзине недоступен');
    if (Boolean(dto.targetBasketId) !== (dto.targetRevision !== undefined) || Boolean(dto.sourceBasketId) !== Boolean(dto.sourceOperationId)
      || !Number.isSafeInteger(dto.sourceVersion)
      || (dto.targetRevision !== undefined && !Number.isSafeInteger(dto.targetRevision))) {
      throw new BadRequestException('Укажите ревизию выбранной корзины назначения');
    }
    const invoiceId = oid(id, 'счёта'), operationId = dto.operationId.toLowerCase();
    const fullIds = dto.sourceRequestIds.map(id => id.toLowerCase()).sort(), requestIds = dto.moveRequestIds.map(id => id.toLowerCase()).sort();
    if (new Set(requestIds).size !== requestIds.length) throw new BadRequestException('Позиция указана несколько раз');
    const hash = createHash('sha256').update(JSON.stringify(['return', context.actorId, operationId, String(invoiceId), dto.sourceVersion, fullIds, requestIds,
      dto.sourceBasketId?.toLowerCase(), dto.sourceOperationId?.toLowerCase(), dto.targetBasketId?.toLowerCase(), dto.targetRevision])).digest('hex');
    const result = await this.tx(async (session) => {
      const invoice = await this.model.findOne({ _id: invoiceId }).select('+basketDraftTransfers +attachmentReceipt +intakeUid +extraFields')
        .setOptions({ includeSoftDeleted: true }).session(session).lean().exec();
      if (!invoice) throw new NotFoundException('Счёт не найден');
      const receipt = invoice.basketDraftTransfers?.find(row => row.operationId === operationId);
      if (receipt) {
        if (receipt.hash !== hash || receipt.basketId === undefined || receipt.revision === undefined || receipt.remaining === undefined) {
          throw new ConflictException('Команда уже применена к другому составу');
        }
        if (receipt.basketId) await basketLinks.assertReturnedLinesVisible(receipt.basketId, requestIds, context.scope, context.organizationId, session);
        else await basketLinks.assertScope(requestIds.map(value => oid(value, 'заявки')), context.scope, session);
        return { basketId: receipt.basketId, revision: receipt.revision, remaining: receipt.remaining };
      }
      if (invoice.deletedAt) throw new ConflictException('Счёт уже удалён — обновите доску');
      this.assertBasketDraftFinance(invoice as unknown as Lean, { version: dto.sourceVersion, scope: context.scope });
      if (invoice.date || invoice.fileIds?.length || invoice.intakeUid || invoice.attachmentReceipt || invoice.extraFields?.length
        || invoice.deliveryAmount || invoice.deliveryDate) throw new ConflictException('Счёт уже имеет реквизиты или оформленный документ');
      const supplier = String(invoice.supplierId);
      if (!(await this.connection.db!.collection('organizations').findOne({ _id: oid(supplier, 'поставщика'), deletedAt: null },
        { session, projection: { _id: 1 } }))) throw new ConflictException('Поставщик больше недоступен');
      const lines = await this.requests.find({ invoiceId, deletedAt: null }).session(session).lean().exec() as Lean[];
      const actual = lines.map(row => String(row._id)).sort(), chosen = new Set(requestIds);
      const selected = lines.filter(row => chosen.has(String(row._id)));
      if (!selected.length || selected.length !== requestIds.length || fullIds.length !== actual.length ||
        actual.some((value, i) => value !== fullIds[i]) || lines.some(row => row.status !== 'ordered' ||
          String(row.supplierId) !== supplier || row.invoiceNo || row.invoiceDate)) {
        throw new ConflictException('Состав черновика изменился — обновите доску');
      }
      if (invoice.payerCompanyId && selected.some(row => row.companyId && String(row.companyId) !== String(invoice.payerCompanyId))) {
        throw new ConflictException('Плательщик заявок отличается от указанного в счёте');
      }
      const freeIds = await this.freeDraftLineIds(lines, invoice as unknown as Lean, session);
      const returningFree = requestIds.every(id => freeIds.has(id));
      if (returningFree ? Boolean(dto.sourceBasketId || dto.targetBasketId) : requestIds.some(id => freeIds.has(id))) {
        throw new ConflictException('Переносите свободные позиции отдельно от строк корзины');
      }
      const fromBasket = actual.filter(id => !freeIds.has(id));
      await basketLinks.basketMergeOrigins(String(invoiceId), fromBasket, context.scope, context.organizationId, session);
      const origins = returningFree ? [] : await basketLinks.basketMergeOrigins(String(invoiceId), requestIds, context.scope,
        context.organizationId, session, false);
      const [source] = origins;
      if (!returningFree && (origins.length !== 1 || (dto.sourceBasketId && (String(source.basket._id) !== dto.sourceBasketId.toLowerCase()
        || source.operationId !== dto.sourceOperationId?.toLowerCase())))) throw new ConflictException('Исходная группа изменилась');
      if (returningFree) await basketLinks.assertFreeInvoiceRequests(selected.map(row => row._id as Types.ObjectId), session);
      await this.claimRequests({ invoiceId }, session);
      await this.touchLineEdit(invoice as unknown as Lean, session, { version: dto.sourceVersion, scope: context.scope });
      const placed = returningFree ? { basketId: null, revision: null } : await basketLinks.placeReturnedInvoiceLines(source,
        requestIds, context.actorId, context.scope, context.organizationId, session, dto.targetBasketId, dto.targetRevision);
      const affected = await this.requests.updateMany({ _id: { $in: selected.map(row => row._id) }, invoiceId,
        status: 'ordered', deletedAt: null }, { $set: { status: 'requested', editedInApp: true }, $unset: { invoiceId: '', freeDraftOriginInvoiceId: '' } }, { session }).exec();
      if (affected.matchedCount !== selected.length) throw new ConflictException('Исходный состав изменился');
      const leftover = lines.filter(row => !chosen.has(String(row._id)));
      const amount = this.invoiceAmount(invoice as unknown as Lean, leftover);
      if (amount === null || !Number.isFinite(amount)) throw new ConflictException('Сумма счёта выходит за допустимый диапазон');
      await this.model.updateOne({ _id: invoiceId }, {
        $set: leftover.length ? { amount } : { status: 'cancelled', deletedAt: new Date() },
        $push: { basketDraftTransfers: { operationId, hash, moved: requestIds.length, amount, ...placed,
          requestIds, remaining: leftover.length } },
      }, { session }).exec();
      await this.audit?.log({ action: 'supply.invoice.lines_returned', entityType: 'SupplyInvoice', entityId: String(invoiceId),
        userId: context.actorId, details: { meta: { operationId, basketId: placed.basketId, requestIds } } }, session);
      return { ...placed, remaining: leftover.length };
    });
    this.supply.invalidateBasketReturn();
    return { sourceInvoiceId: String(invoiceId), operationId, ...result, requestIds };
  }

  /** Предпросмотр явного объединения: ничего не меняет, показывает строки, дубли и итоговые суммы. */
  async mergePreview(id: string, targetId: string, actor?: OverrideActor) {
    const [src, dst] = await Promise.all([this.load(id), this.load(targetId)]);
    await this.assertMergeable(src, dst, actor);
    const [a, b] = await Promise.all([this.linesOf(src), this.linesOf(dst)]);
    const sum = (ls: Lean[]) => Math.round(ls.reduce((t, l) => t + (Number(l.priceHint) || 0), 0) * 100) / 100;
    const dup = a.filter((l) => b.some((d) => this.sameLine(d, l)));
    const sourceAmount = sum(a) + Number(src.deliveryAmount || 0), targetAmount = sum(b) + Number(dst.deliveryAmount || 0);
    const dupSum = Math.round(dup.reduce((t, l) => t + (Number(l.priceHint) || 0), 0) * 100) / 100;
    return {
      source: { id: String(src._id), no: src.no ?? null, date: src.date ?? null, status: src.status, lines: a.length, amount: sourceAmount },
      target: { id: String(dst._id), no: dst.no ?? null, date: dst.date ?? null, status: dst.status, lines: b.length, amount: targetAmount },
      duplicates: dup.length,
      strategies: dup.length && !isAdminActor(actor) ? ['append', 'replaceLines'] : ['append', 'mergeSameRequest', 'replaceLines'],
      resultAmount: {
        append: Math.round((sourceAmount + targetAmount) * 100) / 100,
        mergeSameRequest: Math.round((sourceAmount - dupSum + targetAmount) * 100) / 100,
        replaceLines: sourceAmount,
      },
    };
  }

  /** Явное объединение двух счетов. Стратегия выбирается пользователем; пишется в журнал счёта и в аудит. */
  async merge(id: string, targetId: string, strategy: 'append' | 'mergeSameRequest' | 'replaceLines', actor?: OverrideActor) {
    if (!['append', 'mergeSameRequest', 'replaceLines'].includes(strategy)) throw new BadRequestException('Стратегия объединения: append, mergeSameRequest или replaceLines');
    const [src, dst] = await Promise.all([this.load(id), this.load(targetId)]);
    await this.assertMergeable(src, dst, actor);
    const by = actor?.id && Types.ObjectId.isValid(actor.id) ? new Types.ObjectId(actor.id) : undefined;
    const out = await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: { $in: [src._id, dst._id] } }, session);
      await this.touchFinancialInvoice(src._id, session, src.version);
      await this.touchFinancialInvoice(dst._id, session, dst.version);
      const a = await this.linesOf(src, session);
      const b = strategy === 'mergeSameRequest' || strategy === 'replaceLines' ? await this.linesOf(dst, session) : [];
      const duplicates = new Set(strategy === 'mergeSameRequest' ? a.filter((line) => b.some((other) => this.sameLine(other, line))) : []);
      if (duplicates.size) assertAdminActor(actor, 'Удаление дублей заявок');
      let moved = 0, skipped = 0, replaced = 0;
      const files = new Map<string, Types.ObjectId>();
      for (const f of [...((dst.fileIds as Types.ObjectId[]) ?? []), ...((src.fileIds as Types.ObjectId[]) ?? [])]) files.set(String(f), f);
      const patch: Lean = { fileIds: [...files.values()] };
      for (const k of ['contractId', 'payerCompanyId', 'date', 'no']) if (!dst[k] && src[k]) patch[k] = src[k];
      if (src.deliveryAmount || dst.deliveryAmount) {
        const keepTarget = strategy !== 'replaceLines';
        patch.deliveryAmount = Math.round((Number(src.deliveryAmount || 0) + (keepTarget ? Number(dst.deliveryAmount || 0) : 0)) * 100) / 100;
        patch.financialLines = { ...(keepTarget ? dst.financialLines as Lean : {}), ...src.financialLines as Lean };
        for (const duplicate of duplicates) delete (patch.financialLines as Lean)[String(duplicate._id)];
        patch.paymentAccountingVersion = 1;
        patch.paidAmount = 0;
        patch.currency = 'RUB';
      }
      const target = { ...dst, ...patch };
      if (strategy === 'replaceLines') {
        for (const d of b) {
          await this.requests.updateOne({ _id: d._id },
            { $unset: { invoiceId: '', invoiceNo: '', invoiceDate: '' }, $set: { ...(d.status === 'ordered' && d.paid !== true ? { status: 'requested' } : {}), editedInApp: true } }, { session }).exec();
          replaced++;
        }
      }
      for (const l of a) {
        if (duplicates.has(l)) {
          await this.requests.updateOne({ _id: l._id }, { $set: { deletedAt: new Date(), status: 'cancelled', editedInApp: true } }, { session }).exec();
          skipped++;
          continue;
        }
        await this.requests.updateOne({ _id: l._id }, { $set: { invoiceId: dst._id,
          invoiceNo: target.no ?? null, invoiceDate: target.date ?? null, companyId: target.payerCompanyId ?? null,
          ...(dst.supplierId ? { supplierId: dst.supplierId } : {}), editedInApp: true } }, { session }).exec();
        moved++;
      }
      await this.model.updateOne({ _id: dst._id },
        { $set: patch, $push: { mergeLog: { at: new Date(), ...(by ? { by } : {}), fromId: src._id, strategy, moved, skipped, replaced } } }, { session }).exec();
      const amount = await this.recalcAmount({ ...dst, ...patch }, session);
      await this.model.updateOne({ _id: src._id }, { $set: { deletedAt: new Date(), mergedInto: dst._id, status: 'cancelled' } }, { session }).exec();
      return { moved, skipped, replaced, amount };
    });
    return { targetInvoiceId: String(dst._id), ...out, invoice: await this.get(String(dst._id)) };
  }

  private async assertMergeable(src: Lean, dst: Lean, actor?: OverrideActor) {
    const showMoney = canSeeMoney(actor);
    const unavailable = 'Эти счета нельзя объединить. Откройте существующий счёт или обратитесь к администратору.';
    if (hasUndatedPayment(src) || hasUndatedPayment(dst)) throw showMoney ? undatedLocked() : new ConflictException(unavailable);
    if ((src.deliveryAmount || dst.deliveryAmount) && (src.vatMode !== dst.vatMode || src.vatRate !== dst.vatRate)) {
      throw new ConflictException(showMoney ? 'Перед объединением сверьте разные условия НДС документов с доставкой' : unavailable);
    }
    if ([src, dst].some((i) => i.paymentAccountingVersion === 1 && Number(i.paidAmount) > 0)) throw new ConflictException(showMoney ? 'Нельзя объединить счёт с фактическими платежами' : unavailable);
    if ([src, dst].some((i) => i.currency && i.currency !== 'RUB')) throw new ConflictException(showMoney ? 'Валютные счета объединяются только после отдельной сверки' : unavailable);
    if (String(src._id) === String(dst._id)) throw new BadRequestException('Нельзя объединить счёт с самим собой');
    if (src.status === 'cancelled' || dst.status === 'cancelled') throw new BadRequestException('Отменённый счёт не объединяется');
    if (src.supplierId && dst.supplierId && String(src.supplierId) !== String(dst.supplierId)) throw new BadRequestException('Счета разных поставщиков не объединяются');
    const lockSrc = await this.lockReason(src);
    if (lockSrc) throw new BadRequestException(`${lockSrc} — этот счёт нельзя объединить`);
    const lockDst = await this.lockReason(dst);
    if (lockDst) throw new BadRequestException(`${lockDst} — в этот счёт нельзя объединить`);
    if (src.status === 'paid' || dst.status === 'paid') throw new BadRequestException(showMoney ? 'Оплаченные счета нельзя объединять — до приёмки можно отдельно добавить или исправить позиции' : unavailable);
  }

  /** Одна и та же позиция: материал (или наименование) + количество + сумма строки. */
  private sameLine(a: Lean, b: Lean): boolean {
    const t = (x: Lean) => String(x.title ?? x.materialName ?? '');
    if (a.materialId && b.materialId) return String(a.materialId) === String(b.materialId) && Number(a.qty) === Number(b.qty) && Number(a.priceHint) === Number(b.priceHint);
    return t(a) === t(b) && Number(a.qty) === Number(b.qty) && Number(a.priceHint) === Number(b.priceHint);
  }

  /** После приёмки счёта можно менять только метаданные (файлы, договор, №, дата). */
  private deliveryFields(dto: PatchInvoiceDto): Lean {
    const fields: Lean = {};
    if (typeof dto.note === 'string') fields.note = dto.note.trim() || undefined;
    if (typeof dto.deliveryDate === 'string') {
      const d = parseSheetDate(dto.deliveryDate);
      if (dto.deliveryDate && !d) throw new BadRequestException('Укажите дату доставки');
      fields.deliveryDate = d ?? undefined;
    }
    return fields;
  }

  private async patchLocked(inv: Lean, dto: PatchInvoiceDto) {
    const $set: Lean = {}; const $unset: Lean = {};
    for (const [k, v] of Object.entries(this.deliveryFields(dto))) {
      if (v === undefined) $unset[k] = '';
      else $set[k] = v;
    }
    if (dto.fileIds !== undefined) $set.fileIds = dto.fileIds.map((i) => oid(i, 'файла'));
    if (dto.contractId) $set.contractId = await this.checkContract(dto.contractId, inv.supplierId, inv.contractId);
    else if (dto.contractId === '') $unset.contractId = '';
    if (dto.no !== undefined) { if (dto.no.trim()) $set.no = dto.no.trim(); else $unset.no = ''; }
    if (dto.date) {
      const d = parseSheetDate(dto.date);
      if (!d) throw new BadRequestException('Дата счёта — в формате ДД.ММ.ГГГГ');
      $set.date = d;
    }
    if (dto.payerCompanyId && inv.status !== 'paid') {
      const org = await this.connection.db!.collection('organizations').findOne({ _id: oid(dto.payerCompanyId, 'компании'), deletedAt: null });
      if (!org) throw new BadRequestException('Наша компания не найдена среди организаций');
      $set.payerCompanyId = org._id;
    }
    if (Object.keys($set).length || Object.keys($unset).length) {
      await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
        const changes = { ...$set, ...Object.fromEntries(Object.keys($unset).map(key => [key, undefined])) };
        const duplicate = await this.recheckIntakeIdentity(inv, changes, dto.duplicateReason, session);
        const applied = { ...$set, ...duplicate };
        const guarded = await this.model.updateOne({ _id: inv._id, ...(dto.payerCompanyId !== undefined ? { 'undatedPaymentEvidence.state': { $ne: 'pending' } } : {}), ...((dto.payerCompanyId !== undefined || dto.contractId || ['no', 'date'].some(key => key in $set || key in $unset)) ? { version: inv.version ?? { $exists: false } } : {}) }, { ...(Object.keys(applied).length ? { $set: applied } : {}), ...(Object.keys($unset).length ? { $unset } : {}), $inc: { version: 1 } }, { session }).exec();
        if (!guarded.matchedCount) throw new ConflictException('Счёт изменился — обновите карточку');
        // № / дата / плательщик — метаданные строк, цены и количество не трогаем
        if (['no', 'date', 'payerCompanyId'].some((k) => k in $set || k in $unset)) await this.copyMetaToRequests({ ...inv, ...$set }, session);
      });
    }
    return this.get(String(inv._id));
  }

  /** Копия только метаданных счёта (№, дата, плательщик, поставщик) в заявки — без пересчёта суммы по строкам. */
  private async copyMetaToRequests(inv: Lean, session: ClientSession) {
    const lines = await this.requests.find({ invoiceId: inv._id, deletedAt: null }).sort({ num: 1, _id: 1 }).session(session).lean().exec() as Lean[];
    const common = { invoiceNo: inv.no, invoiceDate: inv.date, editedInApp: true, ...(inv.supplierId ? { supplierId: inv.supplierId } : {}), ...(inv.payerCompanyId ? { companyId: inv.payerCompanyId } : {}) };
    for (const l of lines) {
      // цены строк — собственность строки: здесь не пишем priceHint
      await this.requests.updateOne({ _id: l._id }, { $set: { ...common } }, { session }).exec();
    }
  }

  /** Строка истории цен на каждую заявку счёта с materialId: сумма строки (после деления) / количество. */
  private async recordPrices(inv: Lean, source: PriceSource, session: ClientSession, only?: Types.ObjectId[]) {
    if (inv.currency && inv.currency !== 'RUB' && inv.confirmedAmountRub == null && !(Number(inv.exchangeRate) > 0)) return; // неизвестный пересчёт не записывается как рублёвая цена0
    const lines = await this.requests.find({ invoiceId: inv._id, deletedAt: null, status: { $ne: 'cancelled' }, materialId: { $exists: true, $ne: null }, ...(only ? { _id: { $in: only } } : {}) }).session(session).lean().exec() as Lean[];
    for (const l of lines) {
      await this.prices.record({
        materialId: l.materialId as Types.ObjectId, supplierId: inv.supplierId as Types.ObjectId | undefined, supplierName: inv.supplierName as string | undefined,
        lineTotalWithVat: Number(l.priceHint) || 0, qty: Number(l.qty) || 0, unit: l.unit as string | undefined, vatRate: inv.vatRate as number | undefined,
        date: (inv.date as Date | undefined) ?? new Date(), source, invoiceId: inv._id as Types.ObjectId, requestId: l._id as Types.ObjectId,
        salesOrderId: l.salesOrderId as Types.ObjectId | undefined, createdBy: inv.createdBy as Types.ObjectId | undefined,
      }, session);
    }
  }

  /**
   * Правка цены/количества одной строки; amount и цена материала пересчитываются в транзакции.
   * До приёмки — менеджер и админ. После приёмки (решение пользователя 2026-11-06) — только администратор:
   * цену и сумму можно на любой стадии; количество принятой строки — нет (оно уже на складе, меняется отменой приёмки).
   * `auditFromRequest` включает запись обхода при правке через карточку заявки до приёмки.
   */
  async updateLine(invoiceId: string, lineId: string, dto: PatchInvoiceLineDto, actorId?: string, actor?: OverrideActor, auditFromRequest = false, draft?: DraftLineEdit) {
    const document = await this.load(invoiceId);
    this.assertDraftVersion(document, draft);
    if (hasUndatedPayment(document)) throw undatedLocked();
    if (document.paymentAccountingVersion === 1 && Number(document.paidAmount) > 0) {
      if (!draft && isAdminActor(actor) && dto.reason?.trim()) return this.updatePaidRubLine(document, lineId, dto, actorId, actor);
      throw new ConflictException('Фактические платежи зафиксировали финансовую базу: требуется отдельная сверка корректировки');
    }
    if (document.currency || document.vatMode || SOURCE_LINE_KEYS.some((k) => (dto as Lean)[k] !== undefined)) return this.updateFinancialLine(document, lineId, dto, auditFromRequest ? actor : undefined, draft);
    const inv = draft ? document : await this.load(invoiceId);
    if (inv.status === 'cancelled') throw new BadRequestException('Счёт отменён');
    const lock = await this.lockReason(inv);
    const adminAfterReceipt = !!lock && isAdminActor(actor);
    if (lock && draft) throw new ConflictException(lock);
    if (lock && !adminAfterReceipt) throw new BadRequestException(`${lock}. Цену после приёмки исправляет администратор`);
    const line = await this.requests.findOne({ _id: oid(lineId, 'заявки'), invoiceId: inv._id, deletedAt: null }).exec() as Lean | null;
    if (!line) throw new NotFoundException('Строка не найдена в счёте');
    if (line.status === 'cancelled') throw new BadRequestException('Строка отменена — её цену не правят');
    const oldQty = Number(line.qty) || 0;
    const qty = dto.qty !== undefined ? Number(dto.qty) : oldQty;
    if (!Number.isFinite(qty) || !(qty > 0)) throw new BadRequestException('Количество строки должно быть больше нуля');
    if (line.status === 'received' && qty !== oldQty) throw new BadRequestException('Позиция уже принята на склад — количество меняется только отменой приёмки. Цену и сумму исправить можно');
    let priceHint: number;
    if (dto.lineAmount !== undefined) {
      if (!(Number(dto.lineAmount) >= 0)) throw new BadRequestException('Сумма строки не может быть отрицательной');
      priceHint = Math.round(Number(dto.lineAmount) * 100) / 100;
    } else if (dto.unitPrice !== undefined) {
      if (!(Number(dto.unitPrice) >= 0)) throw new BadRequestException('Цена за единицу не может быть отрицательной');
      priceHint = Math.round(Number(dto.unitPrice) * qty * 100) / 100;
    } else if (dto.qty !== undefined) {
      if (!(oldQty > 0)) throw new BadRequestException('Укажите цену за единицу (unitPrice) или сумму строки (lineAmount) вместе с количеством');
      priceHint = Math.round(((Number(line.priceHint) || 0) / oldQty) * qty * 100) / 100;
    } else throw new BadRequestException('Укажите цену за единицу (unitPrice) или сумму строки (lineAmount)');
    const auditReason = adminAfterReceipt || auditFromRequest
      ? overrideReason(dto.reason?.trim() || 'Исправление цены администратором после приёмки')
      : null;
    const before = { priceHint: line.priceHint ?? null, qty: oldQty, invoiceAmount: inv.amount ?? null };
    const amount = await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      if (dto.version !== undefined) {
        const fresh = await this.model.findOne({ _id: inv._id }, { version: 1 }).session(session).lean().exec() as Lean | null;
        if (Number(fresh?.version ?? 0) !== Number(dto.version)) throw new ConflictException('Счёт изменился, пока вы правили цену — обновите и повторите');
      }
      // после приёмки граница уже стоит: версию поднимаем без условия «приёмки нет»
      if (adminAfterReceipt) {
        const guarded = await this.model.updateOne({ _id: inv._id, version: inv.version, 'undatedPaymentEvidence.state': { $ne: 'pending' } }, { $inc: { version: 1 } }, { session }).exec();
        if (!guarded.matchedCount) throw undatedLocked();
      }
      else await this.touchLineEdit(inv, session, draft);
      await this.requests.updateOne({ _id: line._id }, { $set: { priceHint, ...(dto.qty !== undefined ? { qty } : {}), editedInApp: true } }, { session }).exec();
      // Снимок invoice_paid не перезаписываем: исправление — отдельная строка истории цены.
      const source: PriceSource = inv.status === 'draft' ? 'manual' : inv.status === 'paid' ? 'invoice_adjustment' : 'invoice_issued';
      await this.recordPrices({ ...inv, amount: priceHint, ...(inv.status === 'paid' ? { date: new Date() } : {}) }, source, session, [line._id as Types.ObjectId]);
      const amount = await this.recalcAmount(inv, session);
      if (inv.status === 'paid') await this.recordPaymentAdjustment(inv, session, { reason: dto.reason, actorId, operation: 'line_edit', beforeAmount: Number(inv.amount) || 0, afterAmount: amount, requestIds: [line._id as Types.ObjectId] });
      return amount;
    });
    if (auditReason) {
      await adminOverride(this.audit, {
        rule: auditFromRequest ? 'supply.invoiced_line' : 'supply.price_after_receipt', entityType: 'SupplyRequest', entityId: line._id,
        before, after: { priceHint, qty, invoiceAmount: amount }, reason: auditReason, actor,
      });
    }
    const invoice = await this.getLineEditInvoice(invoiceId, draft);
    if (draft) {
      const line = (invoice.requests as Lean[]).find(row => String(row.id ?? row._id) === lineId);
      return { invoice, line, amount: invoice.amount };
    }
    return { invoice, line: { id: String(lineId), qty, unitPrice: Math.round((priceHint / qty) * 100) / 100, lineAmount: priceHint }, amount };
  }

  /**
   * ЗЯ-1 п.3: администратор меняет сумму/количество строки через PATCH заявки — уходит в правку строки счёта
   * (пересчёт amount, история цены; у оплаченного — запись в paymentAdjustments) с причиной и записью в журнал.
   * Заявка без счёта → false (правка идёт обычным путём).
   * Менеджер (решение Б, 2026-11-06): та же правка строки до приёмки, без причины и журнала обхода — как в самом счёте.
   */
  async adminEditLine(requestId: string, dto: { priceHint?: number | null; qty?: number; reason?: string }, actor: OverrideActor): Promise<boolean> {
    const line = await this.requests.findOne({ _id: oid(requestId, 'заявки'), deletedAt: null }).lean().exec() as Lean | null;
    if (!line?.invoiceId) return false;
    if (dto.priceHint === null) throw new BadRequestException('Сумму позиции счёта нельзя стереть — впишите сумму');
    if (!isAdminActor(actor)) {
      await this.updateLine(String(line.invoiceId), requestId, {
        ...(dto.priceHint !== undefined ? { lineAmount: dto.priceHint } : {}), ...(dto.qty !== undefined ? { qty: dto.qty } : {}),
      }, actor.id, actor);
      return true;
    }
    const reason = overrideReason(dto.reason);
    await this.updateLine(String(line.invoiceId), requestId, {
      ...(dto.priceHint !== undefined && dto.priceHint !== null ? { lineAmount: dto.priceHint } : {}), ...(dto.qty !== undefined ? { qty: dto.qty } : {}), reason,
    }, actor.id, actor, true);
    return true;
  }

  /** Убрать строку из счёта, не удаляя заявку: до первой приёмки (в т. ч. оплаченный); вернуть в «Заказать», пересчитать сумму. */
  async removeLine(invoiceId: string, lineId: string, actorId?: string, actor?: OverrideActor, draft?: DraftLineEdit) {
    const inv = await this.load(invoiceId);
    this.assertDraftVersion(inv, draft);
    if (hasUndatedPayment(inv)) throw undatedLocked();
    if (inv.status === 'cancelled') throw new BadRequestException('Счёт отменён');
    // менеджер убирает позицию из неоплаченного счёта (иначе не отменить заявку); оплаченный — только администратор
    if (actor && !isAdminActor(actor) && inv.status === 'paid') throw new ForbiddenException('Счёт оплачен — убрать позицию может только администратор');
    const lock = await this.lockReason(inv);
    if (lock && draft) throw new ConflictException(lock);
    if (lock) throw new BadRequestException(`${lock}. Убрать строку можно только до первой приёмки`);
    const line = await this.requests.findOne({ _id: oid(lineId, 'заявки'), invoiceId: inv._id, deletedAt: null }).exec() as Lean | null;
    if (!line) throw new NotFoundException('Строка не найдена в счёте');
    if (line.status === 'received') throw new BadRequestException('Строка уже принята на склад');
    const beforeAmount = Number(inv.amount) || 0;
    const amount = await this.tx(async (session) => {
      await this.claimRequests(draft ? { invoiceId: inv._id } : { _id: line._id }, session);
      await this.touchLineEdit(inv, session, draft);
      if (inv.deliveryAmount && !(await this.requests.exists({ _id: { $ne: line._id }, invoiceId: inv._id, deletedAt: null, status: { $ne: 'cancelled' } }).session(session))) {
        throw new ConflictException('В счёте останется только доставка. Для возврата всех товаров отмените неоплаченный счёт целиком');
      }
      await this.requests.updateOne({ _id: line._id },
        // оплата строки — это оплата счёта: вне счёта строка не оплачена (иначе двойной расход в «Деньгах»)
        { $unset: { invoiceId: '', invoiceNo: '', invoiceDate: '', paidAt: '' }, $set: { ...(line.status === 'ordered' ? { status: 'requested' } : {}), paid: false, editedInApp: true } }, { session }).exec();
      const afterAmount = await this.recalcAmount(inv, session);
      if (inv.status === 'paid') {
        await this.recordPaymentAdjustment(inv, session, {
          reason: 'Позиция убрана из счёта до приёмки',
          actorId, operation: 'line_removed', beforeAmount, afterAmount, requestIds: [line._id as Types.ObjectId],
        });
      }
      return afterAmount;
    });
    const invoice = await this.getLineEditInvoice(invoiceId, draft);
    return { invoice, removed: String(line._id), amount: draft ? invoice.amount : amount };
  }

  /** Явный админский обход RUB: факты и allocations неизменны, обязательство и история пересчитываются. */
  private async updatePaidRubLine(inv: Lean, lineId: string, dto: PatchInvoiceLineDto, actorId?: string, actor?: OverrideActor) {
    const reason = overrideReason(dto.reason);
    if (dto.version !== undefined && Number(inv.version ?? 0) !== dto.version) throw new ConflictException('Счёт изменился — обновите карточку');
    if ((inv.currency || 'RUB') !== 'RUB') throw new ConflictException('Валютная корректировка оплаченного счёта требует отдельной сверки');
    if (SOURCE_LINE_KEYS.some((key) => (dto as Lean)[key] !== undefined)) throw new ConflictException('В этом обходе изменяется только рублёвая цена или количество');
    const lines = await this.linesOf(inv), line = lines.find((x) => String(x._id) === lineId);
    if (!line) throw new NotFoundException('Строка не найдена');
    const qty = dto.qty ?? Number(line.qty), oldQty = Number(line.qty);
    if (!(qty > 0) || !Number.isFinite(qty)) throw new BadRequestException('Количество должно быть больше нуля');
    if (line.status === 'received' && qty !== oldQty) throw new ConflictException('Количество принятой позиции меняется отменой приёмки');
    const gross = dto.lineAmount ?? Math.round((dto.unitPrice ?? Number(line.priceHint) / oldQty) * qty * 100) / 100;
    if (!(gross >= 0) || !Number.isFinite(gross)) throw new BadRequestException('Сумма строки не может быть отрицательной');
    const stored = { ...((inv.financialLines || {}) as FinancialRecord) }, meta = { ...(stored[lineId] || {}) };
    const mode = meta.vatMode ?? inv.vatMode, rate = Number(meta.vatRate ?? inv.vatRate);
    meta.sourceLineAmount = mode === 'excluded' ? Math.round(gross / (1 + rate / 100) * 100) / 100 : gross;
    delete meta.sourceUnitPrice;
    stored[lineId] = meta;
    const valuation = financials({ ...inv, financialLines: stored }, lines.map((x) => x === line ? { ...x, qty } : x));
    const adjusted = valuation.requests.find((x) => x.id === lineId)!;
    if (adjusted.accountingLineAmountRub !== gross) throw new ConflictException('Рублёвая сумма не согласуется с НДС строки; требуется отдельная сверка');
    const before = { priceHint: line.priceHint ?? null, qty: oldQty, invoiceAmount: inv.amount };
    await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      const touched = await this.model.updateOne({ _id: inv._id, version: inv.version, deletedAt: null, 'undatedPaymentEvidence.state': { $ne: 'pending' } }, { $inc: { version: 1 }, $set: { amount: valuation.accountingAmountRub, financialLines: stored } }, { session }).exec();
      if (!touched.matchedCount) throw new ConflictException('Счёт изменился — обновите карточку');
      await this.requests.updateOne({ _id: line._id, invoiceId: inv._id }, { $set: { qty, priceHint: gross, editedInApp: true } }, { session }).exec();
      await this.recordPrices(inv, 'invoice_adjustment', session, [line._id as Types.ObjectId]);
      await this.recordPaymentAdjustment(inv, session, { operation: 'line_edit', reason, actorId, beforeAmount: Number(inv.amount), afterAmount: valuation.accountingAmountRub!, requestIds: [line._id as Types.ObjectId] });
      await this.ledger!.refreshAfterAdjustment(String(inv._id), session);
    });
    await adminOverride(this.audit, { rule: 'supply.invoiced_line', entityType: 'SupplyRequest', entityId: lineId, before, after: { priceHint: gross, qty, invoiceAmount: valuation.accountingAmountRub }, reason, actor: actor || { id: actorId } });
    return { invoice: await this.get(String(inv._id)), line: { id: lineId, qty, lineAmount: gross, unitPrice: Math.round(gross / qty * 100) / 100 }, amount: valuation.accountingAmountRub! };
  }

  private validateFinancialMeta(inv: Lean) {
    if (inv.currency === 'UE' && !String(inv.currencyName || '').trim()) throw new BadRequestException('Укажите наименование условной единицы из договора');
    if (inv.exchangeRate != null) {
      if (!(Number(inv.exchangeRate) > 0) || !inv.exchangeRateDate || !String(inv.exchangeRateSource || '').trim()) throw new BadRequestException('Для курса укажите дату и основание');
      factDate(String(inv.exchangeRateDate));
    }
    if (inv.confirmedAmountRub != null && !String(inv.conversionNote || '').trim() && !(inv.fileIds as unknown[] | undefined)?.length) throw new BadRequestException('Подтверждённой рублёвой сумме нужно основание: примечание или файл');
  }

  private async updateFinancialLine(inv: Lean, lineId: string, dto: PatchInvoiceLineDto, auditActor?: OverrideActor, draft?: DraftLineEdit) {
    const lock = await this.lockReason(inv);
    if (lock) throw new ConflictException(lock);
    const lines = await this.linesOf(inv), line = lines.find((x) => String(x._id) === lineId);
    if (!line) throw new NotFoundException('Строка не найдена в счёте');
    const qty = dto.qty ?? Number(line.qty);
    const stored = { ...((inv.financialLines || {}) as FinancialRecord) }, meta = { ...(stored[lineId] || {}) };
    for (const key of SOURCE_LINE_KEYS) if ((dto as Lean)[key] !== undefined) meta[key] = (dto as Lean)[key];
    if ((inv.currency || 'RUB') === 'RUB' && dto.lineAmount !== undefined) meta.sourceLineAmount = dto.lineAmount;
    else if ((inv.currency || 'RUB') === 'RUB' && dto.unitPrice !== undefined) meta.sourceLineAmount = Math.round(dto.unitPrice * qty * 100) / 100;
    if (dto.sourceLineAmount === undefined && dto.sourceUnitPrice !== undefined) meta.sourceLineAmount = Math.round(dto.sourceUnitPrice * qty * 100) / 100;
    stored[lineId] = meta;
    const nextLines = lines.map((x) => x === line ? { ...x, qty } : x), valuation = financials({ ...inv, financialLines: stored }, nextLines);
    const auditReason = auditActor ? overrideReason(dto.reason) : null;
    const before = { priceHint: line.priceHint ?? null, qty: line.qty ?? null, invoiceAmount: inv.amount ?? null };
    await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      const fresh = await this.load(String(inv._id));
      if (Number(fresh.version || 0) !== Number(dto.version ?? inv.version ?? 0)) throw new ConflictException('Счёт изменился — обновите карточку');
      await this.touchLineEdit(inv, session, draft);
      for (const row of valuation.requests) await this.requests.updateOne({ _id: row._id, invoiceId: inv._id }, { $set: { priceHint: row.accountingLineAmountRub ?? 0, ...(row.id === lineId ? { qty } : {}), editedInApp: true } }, { session }).exec();
      await this.model.updateOne({ _id: inv._id }, { $set: { financialLines: stored, amount: valuation.accountingAmountRub ?? 0 }, $inc: { version: 1 } }, { session }).exec();
    });
    if (auditReason) {
      const persisted = valuation.requests.find(row => row.id === lineId)!;
      await adminOverride(this.audit, {
        rule: 'supply.invoiced_line', entityType: 'SupplyRequest', entityId: lineId, before,
        after: { priceHint: persisted.accountingLineAmountRub ?? 0, qty, invoiceAmount: valuation.accountingAmountRub ?? 0 },
        reason: auditReason, actor: auditActor,
      });
    }
    const invoice = await this.getLineEditInvoice(String(inv._id), draft);
    const output = (invoice.requests as Lean[]).find((x) => String(x.id || x._id) === lineId);
    return { invoice, line: output, amount: invoice.amount };
  }
  async confirmUndatedPayment(id: string, dto: UndatedInvoicePaymentDto, actorId?: string) { await this.undated!.confirm(id, dto, actorId); return this.get(id); }
  async revokeUndatedPayment(id: string, dto: RevokeUndatedInvoicePaymentDto, actorId?: string) { await this.undated!.revoke(id, dto, actorId); return this.get(id); }

  async addPayment(id: string, dto: CreateInvoicePaymentDto, actorId?: string) {
    if (!this.ledger) throw new BadRequestException('Учёт платежей не подключён');
    await this.ledger.add(id, dto, actorId, (invoice, session) => this.recordPrices(invoice, 'invoice_paid', session));
    return this.get(id);
  }

  /** Для групповой операции нужна квитанция в транзакции. Разрешение старой оплаты без даты — только из карточки. */
  async addImportPayment(id: string, dto: CreateInvoicePaymentDto, actorId: string, beforeWrite: (session: ClientSession) => Promise<void>) {
    if (!this.ledger) throw new BadRequestException('Учёт платежей не подключён');
    await this.ledger.add(id, dto, actorId, (invoice, session) => this.recordPrices(invoice, 'invoice_paid', session), false, beforeWrite);
  }
  async listPayments(id: string, q: Record<string, string | undefined>, scope: StockScope | null = null) {
    if (!this.ledger) throw new BadRequestException('Учёт платежей не подключён');
    const inv = await this.load(id, false, true), lines = await this.linesOf(inv);
    const visible = await this.visibleRequests(lines.map((x) => x._id as Types.ObjectId), scope);
    if (visible && !visible.size) throw new ForbiddenException('Этот счёт не из вашего склада');
    return this.ledger.list(id, q, visible || undefined);
  }
  async voidPayment(id: string, paymentId: string, dto: VoidInvoicePaymentDto, actor: OverrideActor, dryRun: boolean) {
    if (!this.ledger) throw new BadRequestException('Учёт платежей не подключён');
    const result = await this.ledger.void(id, paymentId, dto, actor, dryRun);
    return dryRun ? result : this.get(id);
  }

  /** Оплата всего счёта: нужен «выставлен», плательщик и amount = сумма строк. */
  async pay(id: string, actorId?: string) {
    if (this.ledger) { await this.ledger.payRemaining(id, actorId, (invoice, session) => this.recordPrices(invoice, 'invoice_paid', session)); return this.get(id); }
    const inv = await this.load(id);
    if (inv.status === 'paid') return this.get(id);
    if (inv.status !== 'issued') throw new BadRequestException('Сначала отметьте счёт выставленным: нужны №, дата, сумма и наша компания');
    if (!inv.payerCompanyId) throw new BadRequestException('Укажите «Нашу компанию» — кто платит по счёту (иначе расход не попадёт в «Деньги»; кнопка «Изменить» в счёте)');
    const sum = await this.linesSum(inv);
    if (Math.abs((Number(inv.amount) || 0) - sum) > 0.009) throw new BadRequestException('Сумма счёта не совпадает с суммой строк — исправьте цены позиций');
    const now = new Date();
    const by = actorId && Types.ObjectId.isValid(actorId) ? new Types.ObjectId(actorId) : undefined;
    await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      const lines = await this.paymentLines(inv, session);
      const paymentSnapshot = { amount: sum, paidAt: now, ...(by ? { paidBy: by } : {}), lines };
      const saved = await this.model.updateOne({ _id: inv._id, status: 'issued', maxHistory: { $ne: true } }, { $set: { status: 'paid', paidAt: now, paymentSnapshot }, $inc: { version: 1 } }, { session }).exec();
      if (!saved.matchedCount) throw new ConflictException('Счёт уже изменился — повторите сверку');
      // «Получено» оплата не откатывает в «Заказано» — только отметка оплаты (HARDEN-1 п.3)
      await this.requests.updateMany({ invoiceId: inv._id, deletedAt: null, status: { $nin: ['cancelled', 'received'] } },
        { $set: { paid: true, paidAt: now, status: 'ordered', editedInApp: true } }, { session }).exec();
      await this.requests.updateMany({ invoiceId: inv._id, deletedAt: null, status: 'received' },
        { $set: { paid: true, paidAt: now, editedInApp: true } }, { session }).exec();
      await this.recordPrices(inv, 'invoice_paid', session);
    });
    return this.get(id);
  }

  /**
   * ЗЯ-1 п.9: «Снять оплату» (только администратор). dryRun — план; confirm + причина — сторно: счёт снова «выставлен»,
   * строки без отметки оплаты, расход уходит из календаря. Запись о платеже не стирается: сумма, дата и причина —
   * в paymentAdjustments (operation payment_reversed) и в журнале. Есть приёмка — блок: сначала откатите приёмку.
   */
  async unpay(id: string, dto: { confirm?: boolean; reason?: string }, actor: OverrideActor, dryRun = false) {
    assertAdminActor(actor, 'Снятие оплаты');
    const inv = await this.load(id);
    if (this.ledger) {
      const result = await this.ledger.void(id, null, dto, actor, dryRun);
      return dryRun ? result : this.get(id);
    }
    if (inv.status !== 'paid') throw new BadRequestException('Счёт не оплачен — снимать нечего');
    const snap = inv.paymentSnapshot as { amount?: number; paidAt?: Date } | undefined;
    const amount = Number(snap?.amount ?? inv.amount) || 0;
    const when = snap?.paidAt ?? inv.paidAt;
    const blockers: string[] = [];
    const lock = await this.lockReason(inv);
    if (lock) blockers.push('По счёту есть приёмка на склад. Сначала откатите приёмку строк, потом снимайте оплату');
    const warnings = [
      `Оплата ${amount} ₽${when ? ` от ${new Date(when as Date).toLocaleDateString('ru-RU')}` : ''} будет снята: расход пропадёт из календаря и финансов`,
      'Счёт вернётся в «Выставлен», строки — в «В работе» без отметки об оплате; запись о платеже сохранится в истории счёта',
    ];
    if (dryRun) return { dryRun: true, canProceed: !blockers.length, warnings, blockers, relatedAction: 'Сторно оплаты и возврат строк в «В работе»' } satisfies OverridePlan;
    const reason = overrideConfirm(dto);
    if (blockers.length) throw new ConflictException(blockers[0]);
    const by = actor.id && Types.ObjectId.isValid(actor.id) ? new Types.ObjectId(actor.id) : undefined;
    await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      const res = await this.model.updateOne({ _id: inv._id, status: 'paid', $or: [{ receiptBoundaryAt: null }, { receiptBoundaryAt: { $exists: false } }] },
        { $set: { status: 'issued' }, $unset: { paidAt: '', paymentSnapshot: '' }, $inc: { version: 1 },
          $push: { paymentAdjustments: { at: new Date(), ...(by ? { by } : {}), reason, operation: 'payment_reversed', beforeAmount: amount, afterAmount: 0, delta: -amount, requestIds: [] } } }, { session }).exec();
      if (!res.matchedCount) throw new ConflictException('Счёт изменился (оплата уже снята или началась приёмка) — обновите карточку');
      await this.requests.updateMany({ invoiceId: inv._id, deletedAt: null, status: { $nin: ['cancelled', 'received'] } }, { $set: { paid: false, status: 'ordered', editedInApp: true }, $unset: { paidAt: '' } }, { session }).exec();
    });
    await adminOverride(this.audit, {
      rule: 'supply.invoice_unpay', entityType: 'SupplyInvoice', entityId: id,
      before: { status: 'paid', amount, paidAt: when ?? null }, after: { status: 'issued', amount: 0 }, reason, actor,
    });
    return this.get(id);
  }

  /** Удалить счёт (мягко): оплаченный/принятый нельзя; заявки отвязываются и возвращаются в «Заказать». */
  async remove(id: string) {
    const inv = await this.load(id);
    if (inv.status === 'cancelled') throw new BadRequestException('Счёт отменён');
    if (inv.status === 'paid' || (inv.paymentAccountingVersion === 1 && Number(inv.paidAmount) > 0)) throw new BadRequestException('Оплаченный счёт или счёт с авансом нельзя удалить');
    const lock = await this.lockReason(inv);
    if (lock) throw new BadRequestException(`${lock} — удалить нельзя`);
    await this.tx(async (session) => {
      await this.claimRequests({ invoiceId: inv._id }, session);
      await this.touchFinancialInvoice(inv._id, session, inv.version);
      await this.requests.updateMany({ invoiceId: inv._id, deletedAt: null, status: 'ordered', paid: { $ne: true } }, { $set: { status: 'requested' } }, { session }).exec();
      await this.requests.updateMany({ invoiceId: inv._id }, { $unset: { invoiceId: '', invoiceNo: '', invoiceDate: '' }, $set: { editedInApp: true } }, { session }).setOptions({ includeSoftDeleted: true }).exec();
      await this.model.updateOne({ _id: inv._id }, { $set: { deletedAt: new Date() } }, { session }).exec();
    });
    return { id, deleted: true };
  }

  /** Только проверенная закупочная партия, в транзакции возврата корзины. */
  async returnBasketDrafts(packet: BasketOrderPacket, requestIds: Types.ObjectId[], session: ClientSession, detachInvoice?: ReturnBasketDetachInvoiceDto) {
    const facts = await readBasketReturnFacts(this.connection.db!, [packet], session);
    if (detachInvoice) {
      const preview = basketDetachPreview(packet, facts);
      if (!preview || preview.invoiceId !== detachInvoice.id || preview.version !== detachInvoice.version) {
        throw new ConflictException('Счёт или состав корзины изменился — обновите доску перед отвязкой');
      }
    } else {
      const blocker = basketReturnBlocker(packet, facts);
      if (blocker) throw new ConflictException(blocker);
    }
    await this.claimRequests({ _id: { $in: requestIds } }, session);
    for (const id of [...packet.invoiceIds].sort()) {
      const invoice = facts.invoices.get(id)!;
      const lock = await this.lockReason(invoice, session);
      if (lock) throw new ConflictException(lock);
      await this.touchFinancialInvoice(invoice._id, session, invoice.version);
    }

    const filter = { _id: { $in: requestIds }, deletedAt: null, status: 'ordered', paid: { $ne: true }, paidAt: null,
      ...(detachInvoice ? {} : { invoiceNo: { $in: [null, ''] }, invoiceDate: null }),
      receivedQty: { $not: { $gt: 0 } }, receivedAt: null, receivedTo: null,
      $or: requestIds.map(_id => ({ _id, invoiceId: facts.requests.get(String(_id))?.invoiceId ?? null })) };
    const restored = await this.requests.updateMany(filter,
      { $set: { status: 'requested', editedInApp: true }, $unset: { invoiceId: '', ...(detachInvoice ? { invoiceNo: '', invoiceDate: '' } : {}) } },
      { session }).exec();
    if (restored.modifiedCount !== requestIds.length) throw new ConflictException('Состав операции изменился — возврат невозможен');
    if (packet.invoiceIds.length) {
      const removed = await this.model.updateMany({ _id: { $in: packet.invoiceIds.map(id => oid(id, 'счёта')) },
        status: detachInvoice ? { $in: ['draft', 'issued'] } : 'draft',
        deletedAt: null, version: detachInvoice ? detachInvoice.version + 1 : 2 }, { $set: { deletedAt: new Date() } }, { session }).exec();
      if (removed.modifiedCount !== packet.invoiceIds.length) throw new ConflictException('Счёт изменился — возврат невозможен');
    }
  }
}
