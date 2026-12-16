import { allowsMaterialAppearance, currentBasketName, materialPhotoIds, type BasketLineDetails } from '../../common/catalog/purchase-line-details';
import { assertOperational } from './supply-max-history';
import { loadLivePhotos, photoObjectIds } from '../../common/product-photos';
import { productUrl } from './product-url';
import { prepareDocumentLine, storeDocumentLine } from './supply-document-line';
import type { OrderInWorkDto } from './order-in-work.dto';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import type { CreateSupplyRequestDto } from './dto';
import { claimStockLinks, withOrderWrite } from '../../common/order-archive/write';
import type { DirectReceiptTarget } from './cost-center';
import { invoicePaymentSummaries as loadInvoicePaymentSummaries } from './invoice-payment-summary';
import { hasUndatedPayment, undatedLocked } from './undated-payment';
import { normText } from '../../common/text/norm-text';
import { ExpenseArticlesService } from '../expense-articles/expense-articles.service';
import { expenseArticleMatch } from './expense-article-filter';
import { photoToFront } from '../../common/photo-main';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, InternalServerErrorException, NotFoundException, Optional } from '@nestjs/common';
import { CounterService } from '../counter/counter.service';
import { AuditService, type LogEntry } from '../audit/audit.service';
import { adminOverride, assertAdminActor, isAdminActor, overrideConfirm, type OverridePlan, type OverrideActor } from '../../common/admin-override';
import { DataVersionService } from '../../common/data-version/data-version.service';
import { staleError } from '../../common/versioned';
import { customerNames } from '../partners/customer-names';
import { DICT, type Doc } from '../dicts/dicts.defs';
import { searchTokens, tokenRegex } from '../../common/text/search-norm';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { Types } from 'mongoose';
import { parseSheetDate } from '../../common/date-parse';
import { dateRange, oid, oids, parseList } from '../../common/list-query';
import { inScope, type StockScope } from '../../common/stock-scope';
import { assertDocInScope, assertNewDocInScope, docScopeMatch } from '../../common/supply-scope';
import { createHash } from 'crypto';
import { CategoryResolver } from '../../common/catalog/category-resolver';
import { materialRequestTitle } from '../../common/catalog/names';
import { NotificationsService } from '../notifications/notifications.service';
import { ProductionOrdersService } from '../salesorders';
import { StockService } from '../stock/stock.service';
import { ZonesService } from '../zones/zones.service';
import { personLabel } from '../zones/zone-routing';
import { requestReturn, requestReturnText } from './supply-notices';
import { OrgResolver } from './org-resolver';
import { topSupplier } from '../stock/purchase-history';
import { SupplierAliases } from './supplier-aliases';
import { labelFromPriority, labelFromStatus, priorityFromLabel, statusFromLabel } from './supply-labels';
import { SupplyRequest, SupplyRequestDocument } from './supply-request.schema';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { SUPPLY_RECEIVE_API_FLAG, SUPPLY_RECEIVE_API_OFF } from './supply-receive-flag';
import { SUPPLY_REQUEST_API_FLAG } from './supply-request-flag';
import { missing, ORDERED_LINE_FIELDS } from './supply-invoice-rules';
import { ACTIVE_BASKET_REQUEST, type LinkedRequest, SupplyBasketLinksService } from './supply-basket-links.service';
import type { BasketLinkedEditDto } from './dto-baskets';
import { hasStoredCutting } from './template-cutting';
import { assertReceiptReplay, receiptEvidence, type SupplyReceiveActor, type SupplyReceiveInput } from './supply-receive-replay';

/** Заявки пачкой: тело `POST /supply/requests/bulk`. */
export interface SupplyBulkInput {
  clientUid: string;
  items: Array<{ materialId: string; qty: number; supplierId?: string; note?: string }>;
}

type RequestQuantityGuard = { expectedQty: number | null; scope: StockScope | null };

function unchangedRequestStatus(label: string, current: { status?: unknown; paid?: unknown }): boolean {
  const next = statusFromLabel(label);
  return !next || (next.status === current.status && (['received', 'cancelled'].includes(next.status) || !!next.paid === !!current.paid));
}

export interface SupplyInput {
  title?: string;
  qty?: number;
  unit?: string;
  num?: number;
  requestDate?: string;
  neededBy?: string | null;
  categoryId?: string;
  categoryName?: string;
  /** Статья расхода (id подстатьи); null или '' — снять. */
  articleId?: string | null;
  materialId?: string;
  supplierName?: string;
  /** Поставщик по id (заявки пачкой): организация должна существовать; в публичный DTO не входит. */
  supplierId?: string;
  companyName?: string;
  orderLabel?: string;
  salesOrderId?: string;
  salesOrderLineId?: string;
  costCenter?: string;
  costObject?: string;
  requestedBy?: string;
  responsibleId?: string;
  article?: string;
  color?: string;
  productUrl?: string;
  priceHint?: number;
  invoiceNo?: string;
  /** Дата счёта: ГГГГ-ММ-ДД / дд.мм.гггг; '' — очистить. */
  invoiceDate?: string;
  /** Тип счёта (поля в схеме CRM нет — лежит в sheetExtra.invoiceType, как из таблицы). */
  invoiceType?: string;
  deliveryNote?: string;
  notes?: string;
  /** Русская подпись статуса («✅ Заказать», «💰 Оплачено»…) — переводится в status + paid. */
  statusLabel?: string;
  /** Срочно / Обычный / Низко. */
  priorityLabel?: string;
  /** Фото заявки — весь список (заменяет прежний). */
  photoIds?: string[];
  clientUid?: string;
  /** Причина обхода блока администратором (ЗЯ-1) — в заявку не пишется, уходит в журнал. */
  reason?: string;
}

const uniq = (a: unknown[]) => [...new Map(a.filter(Boolean).map((v) => [String(v).trim().toLowerCase().replace(/\s+/g, ' '), String(v).trim()])).values()].sort((x, y) => x.localeCompare(y, 'ru'));

function isDuplicateRequestId(error: unknown, id: Types.ObjectId) {
  const duplicate = error as { code?: number; keyPattern?: Record<string, number>; keyValue?: Record<string, unknown> };
  return duplicate?.code === 11000 && (duplicate.keyPattern?._id === 1 || String(duplicate.keyValue?._id ?? '') === String(id));
}

/** Сегодня, 00:00 UTC — как даты из таблицы и из формы (иначе сортировка «по дате» путает заявки одного дня). */
const todayUtc = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); };

/** Поля, по которым можно сортировать список заявок. */
const SUPPLY_SORT = ['num', 'requestDate', 'invoiceDate', 'invoiceNo', 'title', 'qty', 'priceHint', 'status', 'requestedBy', 'createdAt', 'updatedAt', 'deletedAt'];

/**
 * Заявки снабжения на ОБЩЕЙ коллекции CRM `supplyrequests`. Поставщик и «наша компания» —
 * организации (находятся по названию или создаются). Оприходование — как receive() в kppdf:
 * приход на склад + статус «received».
 */
@Injectable()
export class SupplyService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SupplyRequest.name) private readonly model: Model<SupplyRequestDocument>,
    private readonly stock: StockService,
    private readonly notices: NotificationsService,
    private readonly orders: ProductionOrdersService,
    private readonly counters: CounterService,
    @Optional() private readonly versions?: DataVersionService,
    @Optional() private readonly zones?: ZonesService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly financialArticles?: ExpenseArticlesService,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional() private readonly basketLinks?: SupplyBasketLinksService,
  ) {}

  /** C262: выкл — CRM снова может писать Mongo. Маршрут при этом остаётся и отвечает 409. Приход и откат флаг не смотрит. */
  private async assertRequestApi() {
    const on = this.flags ? await this.flags.isEnabled(SUPPLY_REQUEST_API_FLAG) : false;
    if (!on) {
      throw new ConflictException('Флаг c262.supply.requests.api выключен: заявку снова пишет CRM в Mongo. Маршруты API не сняты.');
    }
  }

  assertBasketReturnAllowed() { return this.assertRequestApi(); }

  invalidateBasketReturn() {
    this.versions?.invalidate(['supplyrequests', 'supplyinvoices', 'supplybaskets', 'supplybasketlinks']);
  }

  /** C265: выкл — CRM снова проводит приход. Карточка заявки и голое движение свои флаги не трогают. */
  async assertReceiveApi() {
    const on = this.flags ? await this.flags.isEnabled(SUPPLY_RECEIVE_API_FLAG) : false;
    if (!on) throw new ConflictException(SUPPLY_RECEIVE_API_OFF);
  }

  /** Итоги оплат счетов для календаря: сумма и число платежей, без истории. */
  invoicePaymentSummaries(ids: unknown[], visibleRequestIds?: unknown[]) {
    return loadInvoicePaymentSummaries(this.connection, ids, visibleRequestIds);
  }

  private async withArticleReference<T>(id: unknown, write: (session?: ClientSession) => Promise<T>, forceSession = false): Promise<T> {
    if (!id && !forceSession) return write();
    const session = await this.connection.startSession(); let result!: T;
    try { await session.withTransaction(async () => { if (id) await this.financialArticles!.assertSelectable(String(id), 'expense', { session }); result = await write(session); }); } finally { await session.endSession(); }
    return result;
  }

  private async claimRequest(id: unknown, session: ClientSession, next: { salesOrderId?: unknown; salesOrderLineId?: unknown } = {}) {
    const row = await this.model.findOne({ _id: id }, { salesOrderId: 1, salesOrderLineId: 1, maxHistory: 1 })
      .setOptions({ includeSoftDeleted: true }).session(session).lean().exec();
    assertOperational(row);
    await claimStockLinks(this.connection.db!, session, row ? [row, next] : [next]);
  }

  private async writeRequest<T>(id: Types.ObjectId | string, run: (session: ClientSession) => Promise<T>) {
    return withOrderWrite(this.connection, [], async session => {
      await this.claimRequest(id, session);
      return run(session);
    });
  }

  /** Та же блокировка заказа и заявки, что при правке карточки. Только живые строки в «Формировать». */
  async editBasketRequest(row: LinkedRequest, edit: BasketLinkedEditDto, session: ClientSession) {
    const set: Record<string, unknown> = {};
    const unset: Record<string, ''> = {};
    if (edit.qty != null && edit.qty !== row.qty) {
      if (hasStoredCutting(row.notes)) throw new ConflictException('Количество связано с раскроем хлыстов — откройте заявку');
      set.qty = edit.qty;
    }
    if (edit.supplierId !== undefined) {
      if (edit.supplierId) {
        const id = oid(edit.supplierId, 'поставщика');
        const supplier = await this.connection.db!.collection('organizations').findOne({ _id: id, deletedAt: null },
          { session, projection: { _id: 1 } });
        if (!supplier) throw new BadRequestException('Поставщик не найден');
        set.supplierId = id;
      } else unset.supplierId = '';
      unset.supplierName = '';
    }
    if (!Object.keys(set).length && !Object.keys(unset).length) return;
    await this.claimRequest(row._id, session);
    const result = await this.model.updateOne({ _id: row._id, ...ACTIVE_BASKET_REQUEST },
      { $set: { ...set, editedInApp: true }, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { session }).exec();
    if (!result.matchedCount) throw new ConflictException('Заявка изменилась — обновите корзину');
  }

  private async markInvoiceReceiptBoundary(invoiceId: unknown, session: ClientSession) {
    const invoices = this.connection.db!.collection('supplyinvoices');
    const id = typeof invoiceId === 'string' ? oid(invoiceId, 'счёта') : invoiceId as Types.ObjectId;
    const result = await invoices.updateOne(
      { _id: id, deletedAt: null, maxHistory: { $ne: true }, $or: [{ receiptBoundaryAt: null }, { receiptBoundaryAt: { $exists: false } }] },
      { $set: { receiptBoundaryAt: new Date() }, $inc: { version: 1 } }, { session },
    );
    if (result.matchedCount) return;
    const existing = await invoices.findOne({ _id: id, deletedAt: null }, { projection: { receiptBoundaryAt: 1, maxHistory: 1 }, session });
    assertOperational(existing);
    if (!existing) throw new BadRequestException('Связанный счёт не найден — приёмка отменена');
    if (!existing.receiptBoundaryAt) throw new ConflictException('Счёт изменился во время приёмки — обновите карточку и повторите');
    await invoices.updateOne({ _id: id, deletedAt: null, maxHistory: { $ne: true } }, { $inc: { version: 1 } }, { session });
  }

  private async names(coll: string, ids: unknown[]) {
    const oids = [...new Set(ids.filter(Boolean).map(String))].filter((i) => Types.ObjectId.isValid(i)).map((i) => new Types.ObjectId(i));
    if (!oids.length) return new Map<string, string>();
    const docs = await this.connection.db!.collection(coll).find({ _id: { $in: oids } }, { projection: { name: 1, shortName: 1 } }).toArray();
    return new Map(docs.map((d) => [String(d._id), String(d.shortName || d.name)]));
  }

  /** Реквизиты счёта для доски — одна выборка по всем счетам страницы. */
  private async invoiceInfo(ids: unknown[]) {
    type Header = { orderInWork?: boolean; amount?: number; note?: string; deliveryDate?: Date; status?: string; receiptBoundaryAt?: Date; paidAmount?: number; undatedPaymentEvidence?: { state?: string } };
    const oids = [...new Set(ids.filter(Boolean).map(String))].filter((i) => Types.ObjectId.isValid(i)).map((i) => new Types.ObjectId(i));
    if (!oids.length) return new Map<string, Header>();
    const docs = await this.connection.db!.collection<Header>('supplyinvoices').find({ _id: { $in: oids }, deletedAt: null },
      { projection: { orderInWork: 1, amount: 1, note: 1, deliveryDate: 1, status: 1, receiptBoundaryAt: 1, paidAmount: 1, 'undatedPaymentEvidence.state': 1 } }).toArray();
    return new Map(docs.map((d) => [String(d._id), d]));
  }

  private async scopedOutInvoices(ids: unknown[], scopeCriteria?: Record<string, unknown> | null) {
    if (!scopeCriteria) return new Set<string>();
    const oids = [...new Set(ids.filter(Boolean).map(String))].filter(id => Types.ObjectId.isValid(id)).map(id => new Types.ObjectId(id));
    if (!oids.length) return new Set<string>();
    const hidden = await this.model.distinct('invoiceId', { invoiceId: { $in: oids }, deletedAt: null, $nor: [scopeCriteria] }).exec();
    return new Set(hidden.map(String));
  }

  /** Позиции склада одним запросом: materialId → название и главное фото { url, thumb }. */
  private async materialInfo(ids: unknown[]) {
    const names = new Map<string, string>();
    const oidsList = [...new Set(ids.filter(Boolean).map(String))].filter((i) => Types.ObjectId.isValid(i)).map((i) => new Types.ObjectId(i));
    const photos = new Map<string, { article?: string; image: { url: string; thumb: string } }>();
    const catalog = new Map<string, Pick<BasketLineDetails, 'catalogName' | 'catalogUnit' | 'article' | 'color'>>();
    if (!oidsList.length) return { names, photos, catalog };
    const mats = await this.connection.db!.collection<{ _id: Types.ObjectId; name?: string; shortName?: string; article?: string; unit?: string; colors?: string[]; metal?: string; mainPhotoId?: unknown; photoIds?: unknown; deletedAt?: Date | null }>('materials').find({ _id: { $in: oidsList } },
      { projection: { name: 1, shortName: 1, article: 1, unit: 1, colors: 1, metal: 1, mainPhotoId: 1, photoIds: 1, deletedAt: 1 } }).toArray();
    for (const m of mats) names.set(String(m._id), String(m.shortName || m.name));
    const liveMaterials = mats.filter(material => material.deletedAt == null);
    const loaded = await loadLivePhotos(this.connection.db!, liveMaterials.flatMap(materialPhotoIds));
    for (const material of liveMaterials) {
      if (material.metal !== 'pipe') catalog.set(String(material._id), { catalogName: material.name, catalogUnit: material.unit,
        article: material.article, color: material.colors?.length === 1 ? material.colors[0] : undefined });
      const first = materialPhotoIds(material).map(id => loaded.get(String(id))).find(Boolean);
      if (first) photos.set(String(material._id), { article: material.article, image: { url: first.url, thumb: first.thumb } });
    }
    return { names, photos, catalog };
  }

  /** Вид для клиента: ObjectId → названия, статус и приоритет — подписями. */
  private async present(docs: Array<Record<string, unknown>>, boardReceipt?: { allowAttach: boolean }, scopeCriteria?: Record<string, unknown> | null) {
    // Свои фото заявки (загружены в приложении или из «Справочника») — photoIds, вне схемы CRM
    const ownIds = (d: Record<string, unknown>) => photoObjectIds(d.photoIds);
    // позиции склада читаются один раз (названия + главное фото); все чтения независимы — разом
    const [sup, cat, art, { names: mat, photos: photo, catalog }, inv, own, hiddenInvoices] = await Promise.all([
      this.names('organizations', docs.flatMap((d) => [d.supplierId, d.companyId])),
      this.names('categories', docs.map((d) => d.categoryId)),
      this.names('expensearticles', docs.map((d) => d.articleId)),
      this.materialInfo(docs.map((d) => d.materialId)),
      this.invoiceInfo(docs.map((d) => d.invoiceId)),
      loadLivePhotos(this.connection.db!, docs.flatMap(ownIds)),
      this.scopedOutInvoices(docs.map((d) => d.invoiceId), scopeCriteria),
    ]);
    const drafts = new Set(boardReceipt?.allowAttach ? [...inv].filter(([id, header]) =>
      header.status === 'draft' && !hiddenInvoices.has(id) && !header.receiptBoundaryAt && !Number(header.paidAmount)
      && header.undatedPaymentEvidence?.state !== 'pending').map(([id]) => id) : []);
    if (drafts.size) {
      // Старые строки могли получить оплату/приёмку без отметки на самом счёте.
      const blocked = await this.model.distinct('invoiceId', { invoiceId: { $in: [...drafts].map(id => new Types.ObjectId(id)) },
        deletedAt: null, status: { $ne: 'cancelled' }, $or: [{ paid: true }, { status: 'received' }, { receivedQty: { $gt: 0 } }] }).exec();
      for (const id of blocked) drafts.delete(String(id));
    }
    const materialPhoto = (d: Record<string, unknown>) => {
      const match = d.materialId ? photo.get(String(d.materialId)) : undefined;
      return match && allowsMaterialAppearance(d.article, match.article) ? match.image : null;
    };
    const mainPhoto = (d: Record<string, unknown>) => {
      const first = own.get(String(ownIds(d).find(id => own.has(String(id)))));
      return first ? { url: first.url, thumb: first.thumb } : materialPhoto(d);
    };
    return docs.map((doc) => {
      const d = { ...doc };
      delete d.receiveUid;
      delete d.privateReceiveReplay;
      delete d.basketPlacementVersion;
      delete d.purchaseProductId;
      const freeDraftOrigin = Boolean(d.invoiceId && String(d.invoiceId) === String(d.freeDraftOriginInvoiceId));
      delete d.freeDraftOriginInvoiceId;
      return {
        ...d, ...(freeDraftOrigin ? { freeDraftOrigin: true } : {}),
        id: String(d._id), _id: String(d._id),
        supplierName: d.supplierId ? sup.get(String(d.supplierId)) ?? null : null,
        companyName: d.companyId ? sup.get(String(d.companyId)) ?? null : null,
        categoryName: d.categoryId ? cat.get(String(d.categoryId)) ?? null : null,
        articleId: d.articleId ? String(d.articleId) : null,
        articleName: d.articleId ? art.get(String(d.articleId)) ?? null : null,
        ...(boardReceipt && d.status === 'ordered' && !d.paid ? currentBasketName(d, catalog.get(String(d.materialId))) : {}),
        materialName: d.materialId ? mat.get(String(d.materialId)) ?? null : null,
        statusLabel: labelFromStatus(d.status as string, d.paid as boolean),
        priorityLabel: labelFromPriority(d.priority as string),
        invoiceAmount: hiddenInvoices.has(String(d.invoiceId)) ? null : inv.get(String(d.invoiceId))?.amount ?? null,
        invoiceRequiresPaymentDate: inv.get(String(d.invoiceId))?.undatedPaymentEvidence?.state === 'pending',
        invoicePaymentState: d.maxHistory ? 'historical' : inv.get(String(d.invoiceId))?.undatedPaymentEvidence?.state === 'pending' ? 'date_required'
          : inv.get(String(d.invoiceId))?.status === 'issued' && Number(inv.get(String(d.invoiceId))?.paidAmount) > 0 ? 'partial' : undefined,
        invoiceStatus: inv.get(String(d.invoiceId))?.status,
        orderInWork: d.deletedAt == null && d.status === 'ordered' && !d.paid &&
          (d.invoiceId ? !hiddenInvoices.has(String(d.invoiceId)) && inv.get(String(d.invoiceId))?.orderInWork === true : d.orderInWork === true),
        invoiceNote: inv.get(String(d.invoiceId))?.note ?? null,
        invoiceDeliveryDate: inv.get(String(d.invoiceId))?.deliveryDate ?? null,
        ...(boardReceipt && d.invoiceId ? { ...(hiddenInvoices.has(String(d.invoiceId)) ? { invoicePartial: true } : {}),
          invoiceCanAttach: !d.maxHistory && d.deletedAt == null && d.status === 'ordered' && drafts.has(String(d.invoiceId)),
          invoiceCanReceive: !d.maxHistory && d.deletedAt == null && d.status === 'ordered'
          && !hiddenInvoices.has(String(d.invoiceId)) && ['issued', 'paid'].includes(inv.get(String(d.invoiceId))?.status ?? '') } : {}),
        invoiceType: (d.sheetExtra as { invoiceType?: string } | undefined)?.invoiceType ?? null,
        /** Свои фото заявки: [{ id, url, thumb }] — их можно добавлять и убирать. */
        photos: ownIds(d).flatMap((p) => {
          const image = own.get(String(p));
          return image ? [{ id: image.id, url: image.url, thumb: image.thumb }] : [];
        }),
        /** Главное фото для списка: первое своё, иначе главное фото позиции склада. */
        photo: mainPhoto(d),
        /** Фото позиции склада (если заявка к ней привязана) — показывается, когда своих нет. */
        materialPhoto: materialPhoto(d),
      };
    });
  }

  /** Проверить, что фото загружены, и вернуть их ObjectId (без дублей, по порядку). */
  private async photoOids(ids: string[]) {
    const list = [...new Set(ids.map(String))].map((i) => oid(i, 'фото'));
    if (!list.length) return list;
    const found = await this.connection.db!.collection('photos').find({ _id: { $in: list } }, { projection: { mimeType: 1 } }).toArray();
    if (found.length !== list.length) throw new NotFoundException('Фото не найдено — загрузите ещё раз');
    if (found.some((p) => p.mimeType === 'application/pdf')) throw new BadRequestException('Нужна картинка');
    return list;
  }

  /** photoIds — поле вне схемы CRM: пишется с strict:false (иначе Mongoose его отбросит), схему не меняем. */
  private async writePhotos(_id: Types.ObjectId, update: { $set?: { photoIds: Types.ObjectId[] }; $addToSet?: { photoIds: Types.ObjectId }; $pull?: { photoIds: Types.ObjectId } }) {
    const res = await this.writeRequest(_id, session => this.model.updateOne({ _id, deletedAt: null }, { ...update, $set: { ...update.$set, editedInApp: true } }, { strict: false, session }).exec());
    if (!res.matchedCount) throw new NotFoundException('Заявка не найдена');
  }

  async addPhoto(id: string, photoId: string) {
    const _id = oid(id, 'заявки');
    const [pid] = await this.photoOids([photoId]);
    await this.writePhotos(_id, { $addToSet: { photoIds: pid } });
    return this.get(id);
  }

  async mainPhoto(id: string, photoId: string) {
    const _id = oid(id, 'заявки');
    await this.writeRequest(_id, session => photoToFront((f, u) => this.model.updateOne(f, u, { session }).exec(), { _id, deletedAt: null }, oid(photoId, 'фото')));
    return this.get(id);
  }

  async removePhoto(id: string, photoId: string) {
    const _id = oid(id, 'заявки');
    await this.writePhotos(_id, { $pull: { photoIds: oid(photoId, 'фото') } });
    return this.get(id);
  }

  /**
   * Список (CANON §4): страницы, поиск, сортировка, фильтры; `sum` — сумма «Цены с НДС» по всему фильтру.
   * status — через запятую; `paid` — подпись «Оплачено» (status=ordered + paid). deleted=1 — корзина.
   */
  async list(q: Record<string, unknown> = {}, scope: StockScope | null = null, organizationId?: string | null, allowBasketReturn = false, allowAttach = false, showBasketProduct = false, excludedInvoices: Types.ObjectId[] = []) {
    const p = parseList(q, { sortable: SUPPLY_SORT, defaultSort: '-requestDate', defaultLimit: 1000 });
    const filter: Record<string, unknown> = { deletedAt: p.deleted ? { $ne: null } : null };
    const excludeBaskets = !p.deleted && q.excludeBaskets === '1' && q.status === 'requested';
    // Исключаем только неоплаченный этап до подсчётов, пагинации и группировки доски.
    const orderedBoard = !p.deleted && q.orderedBoard === '1' && q.status === 'ordered';
    if (q.needsFill || String(q.status || '').split(',').some(s => s.trim() === 'ordered')) filter.maxHistory = { $ne: true };
    if (orderedBoard && excludedInvoices.length) {
      filter.$nor = [{ status: 'ordered', paid: { $ne: true }, invoiceId: { $in: excludedInvoices } }];
    }
    if (excludeBaskets && this.basketLinks) {
      const { baskets, byBasket } = await this.basketLinks.visible(scope, organizationId);
      const ids = baskets.flatMap(basket => (byBasket.get(String(basket._id)) ?? []).map(row => row._id));
      if (ids.length) filter._id = { $nin: ids };
    }
    const and: Record<string, unknown>[] = [];
    let statusCond: Record<string, unknown> | undefined;
    if (q.status) {
      const or = String(q.status).split(',').map((s) => s.trim()).filter(Boolean).map((s) =>
        s === 'paid' ? { status: 'ordered', paid: true } : s === 'ordered' ? { status: 'ordered', paid: { $ne: true } } : { status: s });
      if (or.length) { statusCond = { $or: or }; and.push(statusCond); }
    }
    if (q.supplierId) filter.supplierId = { $in: oids(q.supplierId) };
    // needsFill=1 — «не попадают в выплаты» (те же условия, что «Деньги → Требуют заполнения»): нет суммы при дате счёта,
    // нет даты счёта при сумме, или нет нашей компании; отменённые не считаются
    if (q.needsFill) {
      const ours = (await this.connection.db!.collection('organizations').find({ isOurCompany: true, deletedAt: null }, { projection: { _id: 1 } }).toArray()).map((o) => o._id);
      and.push({ status: { $ne: 'cancelled' } });
      and.push({ $or: [
        { invoiceDate: { $ne: null }, $or: [{ priceHint: null }, { priceHint: { $exists: false } }, { priceHint: { $lte: 0 } }] },
        { priceHint: { $gt: 0 }, $or: [{ invoiceDate: null }, { invoiceDate: { $exists: false } }] }, { paid: true, $or: [{ priceHint: null }, { priceHint: { $exists: false } }, { priceHint: { $lte: 0 } }] }, // оплачено без суммы — в календарь не попало
        { invoiceDate: { $ne: null }, priceHint: { $gt: 0 }, $or: [{ companyId: null }, { companyId: { $exists: false } }, { companyId: { $nin: ours } }] },
      ] });
    }
    if (q.articleId) and.push(await expenseArticleMatch(this.connection, String(q.articleId)));
    if (q.categoryId) filter.categoryId = { $in: oids(q.categoryId) };
    if (q.materialId) filter.materialId = { $in: oids(q.materialId) };
    if (q.salesOrderId) filter.salesOrderId = { $in: oids(q.salesOrderId) };
    if (q.requestedBy) filter.requestedBy = String(q.requestedBy);
    if (q.priority) filter.priority = String(q.priority);
    const range = dateRange(q.from, q.to);
    if (range) filter.requestDate = range;
    // Поиск «как на складе» (2026-10-20): каждое слово отдельно (И), м10 = M10, по наименованию, №, поставщику, артикулу, счёту, заказчику, примечанию
    if (q.search && String(q.search).trim()) {
      const tokens = searchTokens(q.search);
      const fields = ['title', 'article', 'orderLabel', 'notes', 'requestedBy', 'invoiceNo', 'color'];
      const orgs = await this.connection.db!.collection('organizations').find({}, { projection: { name: 1, shortName: 1 } }).toArray();
      for (const tk of tokens) {
        const re = tokenRegex(tk);
        const or: Record<string, unknown>[] = fields.map((fl) => ({ [fl]: re }));
        const sup = orgs.filter((o) => re.test(String(o.name ?? '')) || re.test(String(o.shortName ?? ''))).map((o) => o._id);
        if (sup.length) or.push({ supplierId: { $in: sup } });
        const n = Number(tk.replace(/^№/, ''));
        if (Number.isInteger(n) && n > 0) or.push({ num: n });
        and.push({ $or: or });
      }
    }
    // склады (WZ): заявки только доступных позиций / категорий
    const sc = await docScopeMatch(this.connection, scope);
    if (scope) and.push(sc);
    // Счётчики по статусам (для чипов) — по всем фильтрам, кроме самого статуса
    const noStatus: Record<string, unknown> = { ...filter };
    const restAnd = and.filter((c) => c !== statusCond);
    if (restAnd.length) noStatus.$and = restAnd;
    if (and.length) filter.$and = and;
    // Дополнительный порядок для равных значений — не перебивая выбранное поле
    const sort: Record<string, 1 | -1> = { ...p.sort };
    if (!('num' in sort)) sort.num = -1;
    sort._id = -1;
    // сумма и счётчики не зависят от страницы и сортировки — кэш по версии данных и фильтру (без page/limit/sort)
    const totals = async () => Promise.all([
      // «Итого» без отменённых, если их не выбрали явно (как в подсказке: отменённые в расчёты не идут)
      this.model.aggregate([{ $match: statusCond ? filter : { $and: [filter, { status: { $ne: 'cancelled' } }] } }, { $group: { _id: null, sum: { $sum: { $ifNull: ['$priceHint', 0] } } } }]).exec(),
      this.model.aggregate([{ $match: noStatus }, { $group: { _id: { s: '$status', p: { $eq: ['$paid', true] } }, n: { $sum: 1 } } }]).exec(),
    ]);
    const pure = { ...Object.fromEntries(Object.entries(q).filter(([k]) => !['page', 'limit', 'sort', 'facets'].includes(k))), ...(scope ? { _scope: createHash('sha1').update(JSON.stringify(sc)).digest('hex') } : {}) };
    const [docs, total, [agg, byStatus]] = await Promise.all([
      this.model.find(filter).setOptions({ includeSoftDeleted: true }).sort(sort).allowDiskUse(true).skip(p.skip).limit(p.limit).lean().exec(), // без индекса под сортировку Mongo 4.4 упирается в 32 МБ памяти («Sort operation used more than…») — разрешаем диск
      this.model.countDocuments(filter).setOptions({ includeSoftDeleted: true }).exec(),
      this.versions && !excludeBaskets && !orderedBoard ? this.versions.cached('supply.totals', ['supplyrequests', 'organizations'], JSON.stringify(pure), totals) : totals(),
    ]);
    const counts: Record<string, number> = { all: 0 };
    for (const g of byStatus as Array<{ _id: { s: string; p: boolean }; n: number }>) {
      const k = g._id.s === 'ordered' && g._id.p ? 'paid' : g._id.s || 'requested';
      counts[k] = (counts[k] ?? 0) + g.n;
      counts.all += g.n;
    }
    const withOrigins = !p.deleted && q.basketOrigins === '1' && String(q.status || '').split(',').some(status => ['ordered', 'paid'].includes(status.trim()));
    const [items, origins] = await Promise.all([
      this.present(docs as Array<Record<string, unknown>>, withOrigins ? { allowAttach } : undefined, scope ? sc : null),
      withOrigins ? this.basketLinks?.orderOrigins(docs, scope, organizationId,
        allowBasketReturn && await this.flags?.isEnabled(SUPPLY_REQUEST_API_FLAG), showBasketProduct) : undefined,
    ]);
    const out = { items: origins?.size ? items.map(item => {
      const basketOrder = origins.get(item.id);
      return basketOrder ? { ...item, basketOrder } : item;
    }) : items, total, page: p.page, limit: p.limit, sum: agg[0]?.sum ?? 0, counts };
    if (q.facets !== '1' && q.facets !== 1) return out;
    // Б4 (воронка): поставщик / категория / кто подал — с числом заявок при остальных выбранных фильтрах; поле дополнительное
    const tally = async (field: string) => {
      const m: Record<string, unknown> = { ...filter }; delete m[field];
      const rows = await this.model.aggregate([{ $match: { ...m, [field]: { $nin: [null, ''] } } }, { $group: { _id: '$' + field, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 200 }]).exec() as Array<{ _id: unknown; n: number }>;
      return rows;
    };
    const [sup, cat, who] = await Promise.all([tally('supplierId'), tally('categoryId'), tally('requestedBy')]);
    const [supN, catN] = await Promise.all([this.names('organizations', sup.map((r) => r._id)), this.names('categories', cat.map((r) => r._id))]);
    return { ...out, facets: {
      supplierId: sup.map((r) => ({ value: String(r._id), label: supN.get(String(r._id)) ?? '—', n: r.n })),
      categoryId: cat.map((r) => ({ value: String(r._id), label: catN.get(String(r._id)) ?? '—', n: r.n })),
      requestedBy: who.map((r) => ({ value: String(r._id), n: r.n })),
    } };
  }

  /** Строки счёта — заявки с invoiceId, в виде для клиента. */
  async byInvoice(invoiceId: Types.ObjectId) {
    const docs = await this.model.find({ invoiceId, deletedAt: null }).sort({ num: 1, _id: 1 }).lean().exec();
    const rows = await this.present(docs as Array<Record<string, unknown>>);
    return rows.map((row, i) => ({ ...row, purchaseProductId: docs[i].purchaseProductId }));
  }

  async setOrderInWork(dto: OrderInWorkDto, scope: StockScope | null, actor?: AuthenticatedUser) {
    const { invoiceId, requestIds, orderInWork } = dto;
    if ((invoiceId === undefined) === (requestIds === undefined)) {
      throw new BadRequestException('Укажите либо счёт, либо список заявок');
    }
    const ids = requestIds?.map(value => oid(value, 'заявки')) ?? [];
    if (new Set(ids.map(String)).size !== ids.length) {
      throw new BadRequestException('В списке есть повторяющиеся заявки');
    }
    await this.assertRequestApi();
    const invoice = invoiceId === undefined ? null : oid(invoiceId, 'счёта');
    const invoices = this.connection.db!.collection('supplyinvoices');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const criteria = invoice ? { invoiceId: invoice } : { _id: { $in: ids } };
        const active = { ...criteria, deletedAt: null };
        const rows = await this.model.find(active, { status: 1, paid: 1, invoiceId: 1, orderInWork: 1, maxHistory: 1 }).session(session).lean().exec();
        if (!rows.length || (!invoice && rows.length !== ids.length)) {
          throw new NotFoundException('Заявки для отметки не найдены');
        }
        const scoped = scope ? await docScopeMatch(this.connection, scope, session) : null;
        if (scoped) {
          if (await this.model.exists({ ...active, $nor: [scoped] }).session(session)) {
            throw new ForbiddenException('Нет доступа ко всем заявкам карточки');
          }
        }
        rows.forEach(assertOperational);
        const eligible = rows.filter(row => row.status === 'ordered' && !row.paid);
        if (invoice ? !eligible.length : eligible.length !== rows.length || rows.some(row => row.invoiceId != null)) {
          throw new ConflictException('Карточка изменилась или вышла из колонки «Заказать»');
        }

        let headerStatus: string | undefined;
        let changed = rows.filter(row => (row.orderInWork === true) !== orderInWork).map(row => row._id);
        if (invoice) {
          const header = await invoices.findOne({ _id: invoice, deletedAt: null }, { projection: { status: 1, orderInWork: 1, maxHistory: 1 }, session });
          assertOperational(header);
          if (!header) throw new NotFoundException('Счёт для отметки не найден');
          if (!['draft', 'issued'].includes(header.status)) {
            throw new ConflictException('Счёт вышел из колонки «Заказать»');
          }
          headerStatus = header.status;
          changed = (header.orderInWork === true) === orderInWork ? [] : [invoice];
        }
        if (!changed.length) return;

        if (invoice) {
          // Штатные пути смены состава, этапа и области строки также пишут шапку.
          const written = await invoices.updateOne({ _id: invoice, deletedAt: null, status: headerStatus, maxHistory: { $ne: true } },
            { $set: { orderInWork } }, { session });
          if (!written.matchedCount) throw new ConflictException('Счёт изменился — обновите список заявок');
        } else {
          // Техническая отметка не меняет updatedAt, по которому соседние операции отслеживают правку заявки.
          const written = await this.connection.db!.collection('supplyrequests').updateMany({
            _id: { $in: ids }, deletedAt: null, invoiceId: null, status: 'ordered', paid: { $ne: true },
            ...(scoped ? { $and: [scoped] } : {}),
          }, { $set: { orderInWork } }, { session });
          if (written.matchedCount !== ids.length) {
            throw new ConflictException('Карточка изменилась — обновите список заявок');
          }
        }
        await this.connection.db!.collection('auditlogs').insertMany(changed.map(entityId => ({
          action: 'supply.order-in-work.updated', entityType: invoice ? 'SupplyInvoice' : 'SupplyRequest',
          entityId, createdAt: new Date(), userId: actor?.id && Types.ObjectId.isValid(actor.id) ? new Types.ObjectId(actor.id) : undefined,
          userName: actor?.username, details: { partial: true, before: { orderInWork: !orderInWork }, after: { orderInWork } },
        })), { session });
      });
    } finally {
      await session.endSession();
    }
    return { orderInWork };
  }

  /** Склады (WZ): заявка должна быть доступной позиции / категории, иначе 403 (запись и чтение по id). Корзина тоже. */
  async assertRequest(id: string, scope: StockScope | null): Promise<void> {
    if (!scope) return;
    const doc = await this.model.findOne({ _id: oid(id, 'заявки') }, { materialId: 1, categoryId: 1 }).setOptions({ includeSoftDeleted: true }).lean().exec();
    if (doc) await assertDocInScope(this.connection, scope, doc);
  }

  /** Склады (WZ): новая заявка или смена позиции / категории — только своего склада. */
  assertNew(dto: SupplyInput, scope: StockScope | null) {
    return assertNewDocInScope(this.connection, scope, dto.materialId || dto.categoryId || dto.categoryName ? dto : {});
  }

  async get(id: string, scope?: StockScope | null, allowAttach = false) {
    const doc = await this.model.findOne({ _id: oid(id, 'заявки'), deletedAt: null }).lean().exec();
    if (!doc) throw new NotFoundException('Заявка не найдена');
    await assertDocInScope(this.connection, scope, doc);
    const documentActions = allowAttach && doc.invoiceId ? { allowAttach } : undefined;
    const criteria = scope && doc.invoiceId ? await docScopeMatch(this.connection, scope) : null;
    const presented = (await this.present([doc as Record<string, unknown>], documentActions, criteria))[0] as Record<string, unknown>;
    // СКЕ-4/5: текущая цена и история цен из каталога (supplieritems по supplierId+article+color)
    if (doc.supplierId && doc.article) {
      const item = await this.connection.db!.collection('supplieritems').findOne(
        { supplierId: doc.supplierId, article: (doc.article as string).trim(), color: ((doc.color as string) || '').trim(), deletedAt: null },
        { projection: { priceHint: 1, priceHistory: 1 } },
      );
      if (item?.priceHint != null) presented.catalogCurrentPrice = item.priceHint as number;
      if (Array.isArray(item?.priceHistory) && (item.priceHistory as unknown[]).length) {
        presented.catalogPriceHistory = (item.priceHistory as Array<{ price: number; date: Date; source: string }>)
          .slice().sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      }
    }
    return presented;
  }

  async restoreText(id: string, field: 'notes' | 'deliveryNote', dto: { expected: string | null; value: string | null }, scope: StockScope | null,
    actor: Pick<LogEntry, 'userId' | 'userName' | 'ipAddress'>) {
    await this.assertRequestApi();
    const _id = oid(id, 'заявки');
    const expected = dto.expected ?? '';
    const value = dto.value?.trim() ?? '';
    const changedMessage = field === 'notes' ? 'Примечание изменилось. Откройте заявку заново' : 'Текст доставки изменился. Откройте заявку заново';
    await this.writeRequest(_id, async session => {
      const row = await this.model.findOne({ _id, deletedAt: null }, { [field]: 1, materialId: 1, categoryId: 1, title: 1, num: 1 }).session(session).lean().exec();
      if (!row) throw new NotFoundException('Заявка не найдена');
      await assertDocInScope(this.connection, scope, row);
      if ((row[field] ?? '') !== expected) throw new ConflictException(changedMessage);
      if (value === expected) throw new ConflictException(field === 'notes' ? 'Примечание уже имеет это значение' : 'Поле «Доставка» уже имеет это значение');
      const res = await this.model.updateOne(
        { _id, deletedAt: null, $expr: { $eq: [{ $ifNull: [`$${field}`, ''] }, { $literal: expected }] } },
        value ? { $set: { [field]: value, editedInApp: true } } : { $set: { editedInApp: true }, $unset: { [field]: '' } },
        { session },
      ).exec();
      if (!res.matchedCount) throw new ConflictException(changedMessage);
      const label = { title: row.title, num: row.num };
      await this.connection.db!.collection('auditlogs').insertOne({
        action: 'supply.request.updated', entityType: 'SupplyRequest', entityId: _id, createdAt: new Date(),
        userId: actor.userId ? new Types.ObjectId(actor.userId) : undefined, userName: actor.userName, ipAddress: actor.ipAddress,
        details: {
          partial: true, before: { ...label, [field]: expected || null }, after: { ...label, [field]: value || null },
          meta: { via: 'supply.request.restore-text' },
        },
      }, { session });
    });
    return this.get(id, scope);
  }

  /** В корзину (мягко). Приход на склад по заявке, если был, остаётся — его отменяют на складе. */
  async remove(id: string) {
    await this.assertRequestApi();
    // строка счёта: удаление сломало бы сумму счёта и оплату — сначала убрать из счёта (пересчёт и журнал там)
    const cur = await this.model.findOne({ _id: oid(id, 'заявки'), deletedAt: null }, { invoiceId: 1, paid: 1 }).lean().exec() as { invoiceId?: unknown; paid?: boolean } | null;
    if (!cur) throw new NotFoundException('Заявка не найдена');
    if (cur?.invoiceId) throw new BadRequestException('Заявка входит в счёт — сначала уберите её из счёта (кнопка «Убрать» в счёте)');
    if (cur?.paid) throw new BadRequestException('Заявка оплачена — сначала снимите оплату (статус «В работе»), потом удаляйте');
    const res = await this.writeRequest(id, session => this.model.updateOne({ _id: oid(id, 'заявки'), deletedAt: null, invoiceId: null, paid: { $ne: true } }, { $set: { deletedAt: new Date(), editedInApp: true } }, { session }).exec());
    if (!res.matchedCount) throw new ConflictException('Заявка изменилась — обновите список перед удалением');
    return { id, deleted: true };
  }

  async restore(id: string) {
    const res = await this.writeRequest(id, session => this.model.updateOne({ _id: oid(id, 'заявки'), deletedAt: { $ne: null } }, { $set: { deletedAt: null, editedInApp: true } }, { session })
      .setOptions({ includeSoftDeleted: true }).exec());
    if (!res.matchedCount) throw new NotFoundException('Заявки нет в корзине');
    return this.get(id);
  }

  /** Поля формы → поля схемы CRM (общая часть create/update). */
  private async toFields(dto: SupplyInput, session?: ClientSession): Promise<Record<string, unknown>> {
    const f: Record<string, unknown> = {};
    const options = session ? { session } : {};
    const str = (k: keyof SupplyInput, to: string = k) => { if (dto[k] !== undefined) f[to] = String(dto[k] ?? '').trim() || undefined; };
    str('title'); str('unit'); str('orderLabel'); str('requestedBy'); str('article'); str('color'); str('invoiceNo'); str('deliveryNote'); str('notes');
    if (dto.productUrl !== undefined) f.productUrl = productUrl(dto.productUrl);
    // Привязка к заказу заказчика: id проверяется; подпись заказа пишется в orderLabel — её видит и CRM
    if (dto.salesOrderId !== undefined) {
      if (dto.salesOrderId && Types.ObjectId.isValid(dto.salesOrderId)) {
        const so = await this.connection.db!.collection('salesorders').findOne({ _id: new Types.ObjectId(dto.salesOrderId), deletedAt: null }, options);
        if (!so) throw new BadRequestException('Заказ не найден');
        f.salesOrderId = so._id;
        if (dto.orderLabel === undefined) f.orderLabel = `Заказ № ${so.orderNo}${so.customer ? ' · ' + so.customer : ''}`;
      } else { f.salesOrderId = undefined; f.salesOrderLineId = undefined; }
    }
    if (dto.salesOrderLineId !== undefined) f.salesOrderLineId = dto.salesOrderLineId && Types.ObjectId.isValid(dto.salesOrderLineId) ? new Types.ObjectId(dto.salesOrderLineId) : undefined;
    if (dto.costCenter !== undefined) f.costCenter = dto.costCenter || undefined;
    if (dto.costObject !== undefined) f.costObject = String(dto.costObject ?? '').trim() || undefined;
    if (dto.responsibleId !== undefined) {
      if (!dto.responsibleId) f.responsibleId = undefined;
      else {
        if (!Types.ObjectId.isValid(dto.responsibleId)) throw new BadRequestException('Ответственный — выберите сотрудника из списка');
        const p = await this.connection.db!.collection('persons').findOne({ _id: new Types.ObjectId(dto.responsibleId), deletedAt: null }, { ...options, projection: { lastName: 1, firstName: 1, patronymic: 1 } });
        if (!p) throw new BadRequestException('Сотрудник не найден — выберите из списка');
        f.responsibleId = p._id;
        f.responsible = personLabel(p); // текст — для CRM, она читает его
      }
    }
    if (dto.qty !== undefined) f.qty = Number(dto.qty);
    if (dto.priceHint !== undefined) f.priceHint = dto.priceHint === null ? null : Number(dto.priceHint); // null — сумму стёрли (В.7)
    if (dto.num !== undefined) f.num = Number(dto.num);
    if (dto.requestDate) f.requestDate = new Date(dto.requestDate);
    if (dto.neededBy !== undefined) {
      const date = parseSheetDate(dto.neededBy);
      if (dto.neededBy !== null && !date) throw new BadRequestException('Укажите плановую дату поставки');
      f.neededBy = date;
    }
    if (dto.invoiceDate !== undefined) {
      const d = parseSheetDate(dto.invoiceDate);
      if (dto.invoiceDate && !d) throw new BadRequestException('Дата счёта — в формате ДД.ММ.ГГГГ');
      f.invoiceDate = d; // undefined → поле очищается
    }
    if (dto.categoryId && Types.ObjectId.isValid(dto.categoryId)) f.categoryId = new Types.ObjectId(dto.categoryId);
    else if (dto.categoryName !== undefined) f.categoryId = await new CategoryResolver(this.connection, session).resolve(dto.categoryName);
    if (dto.articleId !== undefined) {
      if (!dto.articleId) f.articleId = undefined;
      else {
        const a = await this.financialArticles!.assertSelectable(dto.articleId, 'expense', session ? { session } : undefined);
        f.articleId = a._id;
      }
    }
    if (dto.materialId && Types.ObjectId.isValid(dto.materialId)) f.materialId = new Types.ObjectId(dto.materialId);
    const orgs = new OrgResolver(this.connection, session);
    if (dto.supplierId) f.supplierId = new Types.ObjectId(dto.supplierId);
    else if (dto.supplierName !== undefined) f.supplierId = await orgs.resolve(dto.supplierName, 'supplier');
    if (dto.companyName !== undefined) f.companyId = await orgs.resolve(dto.companyName, 'own');
    if (dto.statusLabel !== undefined) {
      const s = statusFromLabel(dto.statusLabel);
      if (s) { f.status = s.status; f.paid = !!s.paid; if (s.paid) f.paidAt = new Date(); }
    }
    if (dto.priorityLabel !== undefined) f.priority = priorityFromLabel(dto.priorityLabel) ?? 'normal';
    if (dto.invoiceType !== undefined) f['sheetExtra.invoiceType'] = String(dto.invoiceType ?? '').trim() || undefined;
    return f;
  }

  /** Ссылки строк заявок на точную позицию, в том числе старые строковые связи. */
  async listProductLinks(id: string, q: Record<string, unknown>, scope: StockScope | null) {
    const materialId = oid(id, 'позиции');
    const material = await this.connection.db!.collection('materials')
      .findOne({ _id: materialId, deletedAt: null }, { projection: { categoryId: 1 } });
    if (!material) throw new NotFoundException('Позиция склада не найдена');
    // Тот же доступ к связанному материалу, что у docScopeMatch, без загрузки всей зоны.
    if (!inScope(scope, material)) throw new ForbiddenException('Эта позиция не из вашего склада');
    const pageNumber = Number(q.page);
    const { page, limit, skip } = parseList({ page: Number.isSafeInteger(pageNumber) && pageNumber <= Math.floor(Number.MAX_SAFE_INTEGER / 100) ? pageNumber : undefined, limit: q.limit }, { sortable: ['_id'], defaultSort: '-_id', defaultLimit: 20, maxLimit: 100 });
    const filter = {
      materialId: { $in: [materialId, String(materialId), String(materialId).toUpperCase(), id] },
      deletedAt: null, productUrl: { $ne: '' }, $expr: { $eq: [{ $type: '$productUrl' }, 'string'] },
    };
    const requests = this.connection.db!.collection('supplyrequests');
    const [docs, total] = await Promise.all([
      requests.find(filter, { projection: { num: 1, productUrl: 1, supplierId: 1, supplierName: 1 } })
        .sort({ _id: -1 }).skip(skip).limit(limit).toArray(),
      requests.countDocuments(filter),
    ]);
    const items = docs.map((doc) => ({
      requestId: String(doc._id), num: doc.num ?? null, productUrl: doc.productUrl,
      supplierId: doc.supplierId ? String(doc.supplierId) : null, supplierName: typeof doc.supplierName === 'string' ? doc.supplierName : '',
    }));
    return { items, total, page, limit };
  }

  /** Ожидания склада: читаем только поля подстроки рабочего экрана. */
  async listStockRequests(id: string, { page, limit }: { page: number; limit: number }, scope: StockScope | null) {
    const materialId = oid(id, 'позиции');
    await this.stock.activeItem(id, scope);
    const filter = { materialId, deletedAt: null, maxHistory: { $ne: true }, status: { $in: ['requested', 'in_progress', 'ordered'] } };
    const projection = { num: 1, qty: 1, unit: 1, status: 1, paid: 1, supplierId: 1, invoiceId: 1, invoiceNo: 1 };
    const [docs, total] = await Promise.all([
      this.model.find(filter, projection).sort({ requestDate: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean().exec(),
      this.model.countDocuments(filter).exec(),
    ]);
    const db = this.connection.db!;
    const suppliers = oids([...new Set(docs.map(doc => doc.supplierId && String(doc.supplierId)))].join(','));
    const invoices = oids([...new Set(docs.map(doc => doc.invoiceId && String(doc.invoiceId)))].join(','));
    const [supplierDocs, invoiceDocs] = await Promise.all([
      suppliers.length ? db.collection<{ name?: string; shortName?: string }>('organizations')
        .find({ _id: { $in: suppliers }, deletedAt: null }, { projection: { name: 1, shortName: 1 } }).toArray() : [],
      invoices.length ? db.collection<{ deliveryDate?: Date }>('supplyinvoices')
        .find({ _id: { $in: invoices }, deletedAt: null }, { projection: { deliveryDate: 1 } }).toArray() : [],
    ]);
    const names = new Map(supplierDocs.map(doc => [String(doc._id), doc.shortName || doc.name]));
    const dates = new Map(invoiceDocs.map(doc => [String(doc._id), doc.deliveryDate]));
    const items = docs.map(doc => ({
      id: String(doc._id), num: doc.num ?? null, materialId: String(materialId), qty: doc.qty, unit: doc.unit ?? '',
      status: doc.status === 'ordered' && doc.paid === true ? 'paid' : doc.status,
      statusLabel: labelFromStatus(doc.status, doc.paid === true),
      supplierName: names.get(String(doc.supplierId)) ?? null,
      invoiceId: doc.invoiceId ? String(doc.invoiceId) : null, invoiceNo: doc.invoiceNo || null,
      invoiceDeliveryDate: dates.get(String(doc.invoiceId)) ?? null,
    }));
    return { items, total, page, limit };
  }

  /** C271: ключ намерения не зависит от изменяемого остатка уже созданной заявки. */
  async createStockRequest(id: string, dto: { qty: number; clientUid: string }, userId: string | undefined, scope: StockScope | null,
    auditActor: Pick<LogEntry, 'userName' | 'ipAddress'> = {}) {
    const materialId = String(oid(id, 'позиции'));
    const actorId = String(oid(userId ?? '', 'автора'));
    const material = await this.stock.activeItem(id, scope);
    await this.assertRequestApi();
    if (typeof dto.qty !== 'number' || !Number.isFinite(dto.qty) || dto.qty <= 0) throw new BadRequestException('Укажите положительное количество');
    const unit = String(material.unit ?? '').trim();
    if (!unit) throw new BadRequestException('У позиции не указана единица измерения — заполните её в каталоге');
    const uuid = dto.clientUid.toLowerCase();
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const _id = new Types.ObjectId(hash(`C271:${actorId}:${uuid}`).slice(0, 24));
    const fingerprint = `c271:${hash(JSON.stringify({ actorId, uuid, materialId, qty: dto.qty, unit }))}`;
    const present = (doc: Record<string, unknown>) => {
      if (doc.clientUid !== fingerprint || String(doc.materialId) !== materialId) {
        throw new ConflictException('Этот ключ отправки уже использован для другой заявки');
      }
      return { id: String(doc._id ?? doc.id), num: doc.num, materialId: String(doc.materialId), qty: doc.qty, unit: doc.unit, status: doc.status };
    };
    const previous = () => this.model.findOne({ _id }).setOptions({ includeSoftDeleted: true }).lean().exec();
    const existing = await previous();
    if (existing) return present(existing as unknown as Record<string, unknown>);
    const input = { materialId: id, title: material.name, unit, qty: dto.qty, clientUid: fingerprint, requestedBy: actorId };
    await this.assertNew(input, scope);
    try {
      return present(await this.create(input, actorId, scope, { id: _id, auditActor }));
    } catch (error) {
      if (!isDuplicateRequestId(error, _id)) throw error;
      const winner = await previous();
      if (!winner) throw error;
      return present(winner as unknown as Record<string, unknown>);
    }
  }

  private async nextRequestNumber() {
    const last = await this.model.findOne({ num: { $ne: null } }).sort({ num: -1 }).lean().exec();
    await this.counters.setSeqAtLeast('SupplyRequest', 'N', Number(last?.num) || 0);
    return this.counters.nextSeq('SupplyRequest', 'N');
  }

  async createDocumentLine(dto: CreateSupplyRequestDto, actorId: string | undefined, scope: StockScope | null) {
    await this.assertRequestApi();
    const line = prepareDocumentLine(dto);
    await this.assertNew({}, scope);
    const result = await storeDocumentLine(this.connection, this.model, line, actorId, () => this.nextRequestNumber());
    return this.get(String(result), scope);
  }

  async create(dto: SupplyInput, userId?: string, scope?: StockScope | null,
    reserved?: { id: Types.ObjectId; auditActor?: Pick<LogEntry, 'userName' | 'ipAddress'> }, allowCatalogPhotos = false) {
    await this.assertRequestApi();
    if (dto.clientUid && !reserved) {
      const dup = await this.model.findOne({ clientUid: dto.clientUid }).lean().exec();
      if (dup) return this.get(String(dup._id), scope);
    }
    const fields = await this.toFields(dto);
    if (fields.status === 'received') throw new BadRequestException('«Получено» ставится только кнопкой «Принять» — так товар приходует на склад и ничего не теряется (создайте заявку, затем нажмите «Принять» в её карточке)');
    if (!fields.title && !fields.materialId) throw new BadRequestException('Укажите наименование');
    // ТИ-8 Н-1: выбрана позиция склада, названия нет — «в счёте», если заполнено, иначе короткое
    if (!fields.title && fields.materialId) {
      const m = await this.connection.db!.collection('materials').findOne({ _id: fields.materialId as Types.ObjectId }, { projection: { name: 1, invoiceName: 1 } });
      if (m) fields.title = materialRequestTitle(m as { name?: string; invoiceName?: string });
    }
    const photoIds = dto.photoIds ? await this.photoOids(dto.photoIds) : [];
    const originals = allowCatalogPhotos && !fields.materialId && photoIds.length
      ? await loadLivePhotos(this.connection.db!, photoIds) : undefined;
    if (fields.num === undefined) {
      // номер из счётчика, засеянного текущим максимумом: два одновременных создателя не получат одно число (HARDEN-1 п.11)
      fields.num = await this.nextRequestNumber();
    }
    const document = {
      ...(reserved ? { _id: reserved.id } : {}),
      status: 'requested', priority: 'normal', qty: 1, paid: false, requestDate: todayUtc(),
      ...Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== undefined && k !== 'sheetExtra.invoiceType')),
      ...(fields['sheetExtra.invoiceType'] ? { sheetExtra: { invoiceType: fields['sheetExtra.invoiceType'] } } : {}),
      clientUid: dto.clientUid,
      createdBy: userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined,
    };
    const persist = async (session?: ClientSession, materialId?: Types.ObjectId) => {
      const request = materialId ? { ...document, materialId } : document;
      if (!session) return this.model.create(request);
      await claimStockLinks(this.connection.db!, session, [fields]);
      const [created] = await this.model.create([request], { session });
      if (photoIds.length) await this.model.updateOne({ _id: created._id }, { $set: { photoIds } }, { session, strict: false }).exec();
      return created;
    };
    const doc = fields.materialId
      ? await this.withArticleReference(fields.articleId, persist, !!(fields.salesOrderId || fields.salesOrderLineId || photoIds.length))
      : await this.stock.withRequestMaterial({
        photoIds: originals && photoIds.filter(id => originals.has(String(id))),
        name: String(fields.title),
        unit: fields.unit as string | undefined,
        categoryId: fields.categoryId as Types.ObjectId | undefined,
      }, scope, async (materialId, session) => {
        if (dto.clientUid) {
          const previous = await this.model.findOne({ clientUid: dto.clientUid }).session(session).exec();
          if (previous) return previous;
        }
        if (fields.articleId) await this.financialArticles!.assertSelectable(String(fields.articleId), 'expense', { session });
        return persist(session, materialId);
      });
    if (reserved?.auditActor) {
      await this.audit?.log({
        ...reserved.auditActor, userId, action: 'supply.request.created', entityType: 'SupplyRequest', entityId: doc._id,
        details: { after: { id: String(doc._id), num: doc.num, materialId: String(doc.materialId), qty: doc.qty, unit: doc.unit, status: doc.status } },
      });
    }
    await this.adoptArticle(doc as unknown as Record<string, unknown>);
    await this.afterCreate(doc as unknown as Record<string, unknown>, userId);
    return this.get(String(doc._id), scope);
  }

  /**
   * Заявки пачкой (C036 Ш3): по строке на позицию. Поставщик — из прошлых закупок (чаще, затем свежее), цена — последняя у него
   * за единицу × количество, иначе из прайса (`supplieritems`). Всё проверяется до записи; повтор с тем же `clientUid` отдаёт те же заявки.
   * Флаг C262 не отдельный: каждая строка идёт через `create()`.
   */
  async createBulk(dto: SupplyBulkInput, scope: StockScope | null, userId?: string) {
    await this.assertRequestApi();
    const planned = await this.prepareBulk(dto.items, scope, true);
    const createdBy = userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : null;
    const items: unknown[] = [];
    for (const line of planned) {
      const materialId = line.materialId.toLowerCase();
      const clientUid = `${dto.clientUid}:${line.materialId}`;
      // Уникальный _id, как в C271. Ранее созданные заявки продолжаем находить по прежнему clientUid.
      const key = createHash('sha256').update(JSON.stringify(['C303:direct-bulk', createdBy, dto.clientUid, materialId])).digest('hex');
      const id = new Types.ObjectId(key.slice(0, 24));
      const previous = () => this.model.findOne({ createdBy, $or: [{ _id: id }, { clientUid }] })
        .setOptions({ includeSoftDeleted: true }).lean().exec();
      let existing = await previous();
      if (!existing) {
        try {
          items.push(await this.create({ ...line, clientUid }, userId, scope, { id }));
          continue;
        } catch (error) {
          if (!isDuplicateRequestId(error, id)) throw error;
          existing = await previous();
          if (!existing) throw error;
        }
      }
      const foundUid = existing.clientUid ?? '';
      if (foundUid.slice(0, -24) !== dto.clientUid + ':' || foundUid.slice(-24).toLowerCase() !== materialId) {
        throw new ConflictException('Этот ключ отправки уже использован для другой заявки');
      }
      items.push(await this.get(String(existing._id), scope));
    }
    return { items, total: items.length };
  }

  private async prepareBulk(lines: SupplyBulkInput['items'], scope: StockScope | null, inferSupplier: boolean, splitSuppliers = false) {
    const db = this.connection.db!;
    const ids = lines.map((i) => oid(i.materialId, 'позиции'));
    const uniqueIds = [...new Set(ids.map(String))];
    if (!splitSuppliers && uniqueIds.length !== ids.length) throw new BadRequestException('Одна позиция указана дважды — объедините количество в одну строку');
    const found = await db.collection('materials').find({ _id: { $in: ids }, deletedAt: null }, { projection: { _id: 1, unit: 1 } }).toArray();
    if (found.length !== uniqueIds.length) throw new BadRequestException('Некоторых позиций нет в каталоге — обновите список и повторите');
    const units = new Map(found.map((m) => [String(m._id), String(m.unit ?? '').trim()]));
    for (const i of lines) await this.assertNew({ materialId: i.materialId }, scope);
    const given = [...new Set(lines.map((i) => i.supplierId).filter(Boolean) as string[])].map((s) => oid(s, 'поставщика'));
    if (given.length && (await db.collection('organizations').countDocuments({ _id: { $in: given }, deletedAt: null })) !== given.length) throw new BadRequestException('Поставщик не найден — выберите из списка');
    const history = await this.stock.purchaseSuppliers(ids);
    const prices = await db.collection('supplieritems').find({ materialId: { $in: ids }, deletedAt: null, priceHint: { $gt: 0 } }, { projection: { materialId: 1, supplierId: 1, priceHint: 1 } }).toArray();
    return lines.map((line, n) => {
      const past = history.get(String(ids[n])) ?? [];
      const suggested = inferSupplier ? topSupplier(past)?.supplierId : undefined;
      const supplierId = line.supplierId ?? (suggested ? String(suggested) : undefined);
      const unit = supplierId
        ? past.find((s) => String(s.supplierId) === supplierId)?.lastPrice
          ?? prices.find((p) => String(p.materialId) === String(ids[n]) && String(p.supplierId) === supplierId)?.priceHint
        : undefined;
      return {
        materialId: line.materialId, qty: line.qty, ...(supplierId ? { supplierId } : {}),
        ...(line.note?.trim() ? { notes: line.note.trim() } : {}),
        unit: units.get(String(ids[n])) || undefined,
        ...(Number(unit) > 0 ? { priceHint: Math.round(Number(unit) * line.qty * 100) / 100 } : {}), // в заявке — сумма, не цена за единицу
      };
    });
  }

  /** C301: резервируем номера до транзакции. При откате номера могут пропускаться, но не повторяются. */
  async planBasketRequests(lines: SupplyBulkInput['items'], scope: StockScope | null, actor: string, splitSuppliers = false) {
    await this.assertRequestApi();
    if (!lines.length) return [];
    const items = await this.prepareBulk(lines, scope, false, splitSuppliers);
    const createdBy = oid(actor, 'сотрудника');
    const records = [];
    for (const item of items) {
      records.push({
        num: await this.nextRequestNumber(), materialId: oid(item.materialId, 'позиции'), qty: item.qty,
        ...(item.supplierId ? { supplierId: oid(item.supplierId, 'поставщика') } : {}),
        priceHint: item.priceHint, notes: item.notes, createdBy,
      });
    }
    return records;
  }

  async insertBasketRequests(records: Awaited<ReturnType<SupplyService['planBasketRequests']>>, scope: StockScope | null, session: ClientSession,
    options: { orderWithoutSupplier?: boolean; salesContext?: { salesOrderId: Types.ObjectId; salesOrderLineId: Types.ObjectId } } = {}) {
    await this.assertRequestApi();
    if (!records.length) return [];
    const db = this.connection.db!;
    const materials = await db.collection<{ _id: Types.ObjectId; name?: string; invoiceName?: string; unit?: string; categoryId?: unknown; deletedAt?: Date | null }>('materials')
      .find({ _id: { $in: records.map(item => item.materialId) }, deletedAt: null },
        { session, projection: { name: 1, invoiceName: 1, unit: 1, categoryId: 1 } }).toArray();
    if (materials.length !== new Set(records.map(item => String(item.materialId))).size) throw new ConflictException('Каталог изменился — обновите корзину');
    const byId = new Map(materials.map(material => [String(material._id), material]));
    const suppliers = oids([...new Set(records.map(item => String(item.supplierId ?? '')))].join(','));
    if (suppliers.length && await db.collection('organizations').countDocuments({ _id: { $in: suppliers }, deletedAt: null }, { session }) !== suppliers.length) {
      throw new ConflictException('Поставщик изменился — обновите корзину');
    }
    const docs: SupplyRequestDocument[] = [];
    for (const item of records) {
      const material = byId.get(String(item.materialId))!;
      if (!inScope(scope, material)) throw new ConflictException('Складская область позиции изменилась — обновите корзину');
      const title = materialRequestTitle(material);
      const unit = String(material.unit ?? '').trim() || undefined;
      const ordered = options.orderWithoutSupplier && !item.supplierId;
      if (ordered) {
        const lack = missing(ORDERED_LINE_FIELDS, { qty: item.qty, unit });
        if (lack.length) throw new BadRequestException(`«${title}»: не заполнено — ${lack.join(', ')}`);
      }
      const [doc] = await this.model.create([{
        ...item, ...options.salesContext, title, unit, status: ordered ? 'ordered' : 'requested', priority: 'normal', paid: false, requestDate: todayUtc(),
      }], { session });
      docs.push(doc);
    }
    return docs;
  }

  async notifyBasketRequests(docs: SupplyRequestDocument[], actor: string) {
    for (const doc of docs) {
      await this.afterCreate(doc as unknown as Record<string, unknown>, actor);
    }
  }

  async orderLinkedRequestsWithoutSupplier(rows: LinkedRequest[], session: ClientSession) {
    if (!rows.length) return;
    await this.assertRequestApi();
    for (const row of rows) {
      const lack = missing(ORDERED_LINE_FIELDS, { qty: row.qty, unit: row.unit });
      if (lack.length) throw new BadRequestException(`Заявка №${row.num ?? '—'}: не заполнено — ${lack.join(', ')}`);
    }
    const changed = await this.model.updateMany({ ...ACTIVE_BASKET_REQUEST, supplierId: null,
      $or: rows.map(row => ({ _id: row._id, qty: row.qty, unit: row.unit })) },
    { $set: { status: 'ordered', editedInApp: true } }, { session }).exec();
    if (changed.modifiedCount !== rows.length) throw new ConflictException('Состав заявок изменился — обновите корзину');
  }

  /** ЗО-3/5: новая заявка — личному ответственному, иначе людям зоны «Снабжение», иначе руководству («Не назначено»). Ошибки не пробрасываются. */
  private async afterCreate(doc: Record<string, unknown>, actorId?: string) {
    try {
      if (doc.responsibleId) await this.zones?.recordHandoff({ entity: 'supplyrequest', entityId: doc._id, field: 'responsibleId', to: doc.responsibleId, byUserId: actorId });
      await this.zones?.notifyZone('supply', { type: 'request_new', text: `Новая заявка${doc.num ? ' №' + doc.num : ''}: ${doc.title ?? ''}`, href: `#requests?open=${String(doc._id)}` }, { personId: doc.responsibleId, actorId });
    } catch { /* уведомление не должно ломать создание */ }
  }

  /** ЗО-5: смена ответственного — запись передачи и уведомление новому. */
  private async afterResponsible(id: string, prev: unknown, actorId?: string) {
    try {
      const cur = await this.model.findById(id, { responsibleId: 1, num: 1, title: 1 }).lean().exec() as Record<string, unknown> | null;
      if (!cur || String(cur.responsibleId ?? '') === String(prev ?? '')) return;
      await this.zones?.recordHandoff({ entity: 'supplyrequest', entityId: id, field: 'responsibleId', from: prev, to: cur.responsibleId, byUserId: actorId });
      if (cur.responsibleId) await this.zones?.notifyZone('supply', { type: 'request_assigned', text: `Вам передана заявка${cur.num ? ' №' + cur.num : ''}: ${cur.title ?? ''}`, href: `#requests?open=${id}` }, { personId: cur.responsibleId, actorId });
    } catch { /* история и уведомление не ломают правку */ }
  }

  /** АР.2: артикул заявки → в позицию склада, если у той пусто / автоартикул (правила — stock/article.ts). */
  private async adoptArticle(d: Record<string, unknown> | null) {
    if (d?.materialId && d.article) await this.stock.adoptArticle(d.materialId as Types.ObjectId, d.article, `заявка${d.num ? ' №' + d.num : ''}`).catch(() => undefined);
  }

  /** После смены статуса заявки: вернулась/отменена — автору; пересчёт готовности заказа. Ошибки не пробрасываются. */
  private async afterStatus(prev: Record<string, unknown> | null, next: string | undefined, actorId?: string) {
    try {
      if (!prev) return;
      const kind = requestReturn(prev.status as string | undefined, next);
      if (kind && prev.createdBy) await this.notices.safe({ userId: prev.createdBy as Types.ObjectId, type: 'request_returned', text: requestReturnText(kind, prev.num, prev.title, next!), href: `#requests?open=${String(prev._id)}` }, actorId);
      if (prev.salesOrderId) await this.orders.recheck(prev.salesOrderId, actorId);
      // СВ-11: заказано у поставщика — складу «ждите поставку», бухгалтерии «счёт к оплате» (если не оплачено)
      if (next === 'ordered' && prev.status !== 'ordered') {
        const name = `заявка${prev.num ? ' №' + prev.num : ''}: ${prev.title ?? ''}`, href = `#requests?open=${String(prev._id)}`;
        await this.zones?.notifyZone('stock', { type: 'supply_expected', text: `Ждём поставку — принять на склад: ${name}`, href }, { actorId });
        const paid = (await this.model.findById(prev._id, { paid: 1 }).lean().exec() as { paid?: boolean } | null)?.paid;
        if (!paid) await this.zones?.notifyZone('accounting', { type: 'invoice_to_pay', text: `Счёт к оплате: ${name}`, href }, { actorId });
      }
    } catch { /* уведомление не должно ломать операцию */ }
  }

  /**
   * Карточка заявки шлёт форму целиком. У строки счёта неизменённые сумма, количество и наша компания
   * убираются из правки — иначе любое сохранение (примечание, приоритет) упиралось в финансовый замок счёта.
   */
  async dropUnchanged<T extends SupplyInput>(id: string, dto: T): Promise<T> {
    if (!Types.ObjectId.isValid(id) || !['priceHint', 'qty', 'companyName', 'statusLabel'].some((k) => k in dto)) return dto;
    const cur = await this.model.findById(id, { invoiceId: 1, priceHint: 1, qty: 1, companyId: 1, status: 1, paid: 1 }).lean().exec() as Record<string, unknown> | null;
    if (!cur) return dto;
    const out: T = { ...dto };
    // тот же статус: не трогаем paid/paidAt (иначе дата оплаты сдвигалась на «сейчас», а у «Получено» терялась оплата)
    if (out.statusLabel !== undefined && unchangedRequestStatus(out.statusLabel, cur)) delete out.statusLabel;
    if (!cur.invoiceId) return out;
    const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100);
    if ('priceHint' in out && num(out.priceHint) === num(cur.priceHint)) delete out.priceHint;
    if ('qty' in out && num(out.qty) === num(cur.qty)) delete out.qty;
    if ('companyName' in out) {
      const name = cur.companyId ? (await this.names('organizations', [cur.companyId])).get(String(cur.companyId)) ?? null : null;
      if ((String(out.companyName ?? '').trim() || null) === (name || null)) delete out.companyName;
    }
    return out;
  }

  async update(id: string, dto: SupplyInput, actor?: OverrideActor, guard?: RequestQuantityGuard) {
    await this.assertRequestApi();
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Некорректный id заявки');
    if (guard && (typeof dto.qty !== 'number' || !Number.isFinite(dto.qty) || dto.qty < 0)) {
      throw new BadRequestException('С ожидаемым количеством укажите новое числовое количество');
    }
    const { fields, prev, prevResp } = guard
      ? await this.withArticleReference(undefined, session => this.writeRequestPatch(id, dto, actor, session, guard), true)
      : await this.writeRequestPatch(id, dto, actor);
    if (dto.neededBy !== undefined && Object.keys(dto).length === 1) return this.get(id);
    await this.adoptArticle(await this.model.findById(id, { materialId: 1, article: 1, num: 1 }).lean().exec() as Record<string, unknown> | null);
    await this.afterStatus(prev, fields.status as string | undefined, actor?.id);
    if (dto.responsibleId !== undefined) await this.afterResponsible(id, prevResp, actor?.id);
    return this.get(id, guard?.scope);
  }

  private async writeRequestPatch(id: string, dto: SupplyInput, actor?: OverrideActor, session?: ClientSession, guard?: RequestQuantityGuard) {
    const filter = { _id: id, deletedAt: null, maxHistory: { $ne: true }, ...(guard ? {
      invoiceId: null,
      // Не даём Mongoose привести историческое '' к null по типу Number.
      $expr: { $eq: [{ $ifNull: ['$qty', ''] }, { $literal: guard.expectedQty ?? '' }] },
    } : {}) };
    const options = session ? { session } : {};
    let protectedRow: Record<string, unknown> | undefined;
    if (guard) {
      const current = await this.model.findById(id, {
        materialId: 1, categoryId: 1, invoiceId: 1, deletedAt: 1, qty: 1, status: 1, paid: 1,
      }, options).setOptions({ includeSoftDeleted: true }).lean().exec() as Record<string, unknown> | null;
      if (!current) throw new NotFoundException('Заявка не найдена');
      await assertDocInScope(this.connection, guard.scope, current, undefined, session);
      const quantity = current.qty === '' ? null : current.qty ?? null;
      if (current.deletedAt != null || current.invoiceId != null || quantity !== guard.expectedQty) throw staleError('Заявку');
      protectedRow = current;
      if (dto.statusLabel !== undefined && unchangedRequestStatus(dto.statusLabel, current)) {
        dto = { ...dto };
        delete dto.statusLabel;
      }
    }
    // менеджер правит суммы заявок (решение 2026-10-29, docs/CHECKLIST-MANAGER-ROLE.md); роли без денег суммы не пришлют — их срезает MoneyMask
    // Цена и количество строки счёта — только через PATCH строки с пересчётом amount в транзакции.
    // Финансовая блокировка учитывает приёмку любой строки счёта, а не только текущей заявки.
    const financial = ['priceHint', 'qty', 'invoiceNo', 'invoiceDate', 'supplierName', 'supplierId', 'companyName'].some((k) => k in dto);
    if (financial || dto.statusLabel !== undefined) {
      const cur = await this.model.findById(id, { invoiceId: 1, status: 1, paid: 1, maxHistory: 1, invoiceNo: 1, invoiceDate: 1, supplierName: 1, supplierId: 1, companyId: 1 }, options).lean().exec() as (Record<string, unknown> & { invoiceId?: unknown; status?: string; paid?: boolean }) | null;
      assertOperational(cur);
      if (cur?.invoiceId) {
        // строка счёта — часть счёта: сумма и количество идут через правку строки (контроллер), реквизиты — общие для счёта
        if ('priceHint' in dto || 'qty' in dto) throw new BadRequestException('Сумма и количество позиции счёта меняются в самом счёте — откройте счёт');
        if (financial) throw new BadRequestException('Номер, дата, поставщик и наша компания — общие для всего счёта. Измените их в самом счёте');
        const next = dto.statusLabel === undefined ? null : statusFromLabel(dto.statusLabel);
        if (next?.status === 'cancelled') throw new BadRequestException('Сначала уберите позицию из счёта (кнопка «Убрать» в счёте), затем отменяйте заявку');
        // статус строки счёта ведёт сам счёт: «Оплачен» — оплатой счёта, «Получено» — «Принять», выход — «Убрать»
        // исключение: приход отменён в «Движениях» — принятая строка возвращается в «В работе» с той же оплатой (HARDEN-1)
        const rollback = cur.status === 'received' && next?.status === 'ordered' && !!next.paid === !!cur.paid;
        if (next && !rollback && next.status !== 'received' && (next.status !== cur.status || !!next.paid !== !!cur.paid)) {
          throw new BadRequestException('Статус позиции счёта меняется в счёте: «Счёт оплачен», «Принять» или «Убрать из счёта»');
        }
      } else if (dto.statusLabel !== undefined && cur?.paid) {
        // отмена оплаченной заявки молча стирала расход из «Денег»
        const next = statusFromLabel(dto.statusLabel);
        if (next?.status === 'cancelled') throw new BadRequestException('Заявка оплачена — сначала снимите оплату (статус «В работе»), потом отменяйте');
      }
    }
    const analytics = ['articleId', 'categoryId', 'salesOrderId', 'costCenter', 'costObject'] as const;
    if (analytics.some(k => dto[k] !== undefined) || dto.categoryName !== undefined) {
      const source = await this.model.findOne({ _id: id, deletedAt: null }, null, options).lean().exec() as Record<string, unknown> | null;
      const header = source?.invoiceId ? await this.connection.db!.collection('supplyinvoices').findOne({ _id: source.invoiceId as Types.ObjectId, deletedAt: null }, { ...options, projection: { status: 1, paymentAccountingVersion: 1, paymentSnapshot: 1, undatedPaymentEvidence: 1 } }) : null;
      if (header?.undatedPaymentEvidence?.state === 'pending') throw new ConflictException('Сначала укажите дату оплаты или снимите подтверждение');
      const paidTruth = source?.paid || header?.status === 'paid' || !!header?.paymentSnapshot;
      if (source && paidTruth && header?.paymentAccountingVersion !== 1) {
        const changed = analytics.some(k => dto[k] !== undefined && String(dto[k] || '') !== String(source[k] || ''));
        const category = dto.categoryName !== undefined && source.categoryId ? await this.connection.db!.collection('categories').findOne({ _id: source.categoryId as Types.ObjectId }, { ...options, projection: { name: 1 } }) : null;
        if (changed || (dto.categoryName !== undefined && normText(dto.categoryName) !== normText(category?.name))) throw new ConflictException({ message: source.invoiceId ? 'Классификацию старой оплаты меняйте отдельным действием в денежных операциях' : 'Старая оплаченная заявка без счёта пока доступна только для просмотра классификации', code: 'CLASSIFICATION_SOURCE_LOCKED' });
      }
    }
    const saved = dto.articleId !== undefined || dto.productUrl !== undefined
      ? await this.model.findOne({ _id: id, deletedAt: null }, { articleId: 1, productUrl: 1 }, options).lean().exec() : null;
    const fields = await this.toFields({
      ...dto,
      ...(saved && String(saved.articleId || '') === String(dto.articleId || '') ? { articleId: undefined } : {}),
      ...(saved && dto.productUrl != null && dto.productUrl === saved.productUrl ? { productUrl: undefined } : {}),
    }, session);
    if (protectedRow && ('materialId' in fields || 'categoryId' in fields)) {
      await assertDocInScope(this.connection, guard?.scope, { ...protectedRow, ...fields }, undefined, session);
    }
    const prev = fields.status ? await this.model.findOne({ _id: id, deletedAt: null }, { status: 1, createdBy: 1, num: 1, title: 1, salesOrderId: 1, paid: 1 }, options).lean().exec() as Record<string, unknown> | null : null;
    const prevResp = dto.responsibleId !== undefined ? ((await this.model.findOne({ _id: id, deletedAt: null }, { responsibleId: 1 }, options).lean().exec()) as { responsibleId?: unknown } | null)?.responsibleId : undefined;
    const photoIds = dto.photoIds ? await this.photoOids(dto.photoIds) : undefined;
    const set: Record<string, unknown> = {}, unset: Record<string, ''> = {};
    for (const [k, v] of Object.entries(fields)) (v === undefined ? (unset[k] = '') : (set[k] = v));
    set.editedInApp = true;
    if (fields.paid === false) unset.paidAt = '';
    const analyticsWrite = analytics.some(k => dto[k] !== undefined) || dto.categoryName !== undefined;
    const guardedSourceWrite = analyticsWrite || financial || dto.statusLabel !== undefined;
    const auditFields = isAdminActor(actor) ? (['qty', 'priceHint'] as const).filter(field => field in fields) : [];
    const write = async (session?: ClientSession) => {
      await this.claimRequest(id, session!, fields);
      const row = session && (guardedSourceWrite || 'materialId' in fields)
        ? await this.model.findOne({ _id: id, deletedAt: null }, { invoiceId: 1, status: 1, paid: 1, qty: 1, priceHint: 1, materialId: 1, receivedTo: 1, receiptOrderedQty: 1 }).session(session).lean().exec()
        : null;
      // Проверяем в той же транзакции, что и запись: приёмка могла завершиться после открытия формы.
      if (row && fields.status === 'received' && row.status !== 'received') throw new BadRequestException('«Получено» ставится только кнопкой «Принять» — так товар приходует на склад и ничего не теряется');
      const resetReceipt = row?.status === 'received' && !!fields.status && fields.status !== 'received';
      if (resetReceipt) {
        if (row.receivedTo === 'direct') throw new BadRequestException('Прямую приёмку может отменить администратор действием «Откатить приёмку»');
        const active = await this.connection.db!.collection('stockmovements').countDocuments({ documentRef: `SupplyRequest:${row._id}`, type: 'in', cancelledAt: null, deletedAt: null }, { session });
        if (active) throw new BadRequestException('Сначала отмените приход в Движениях');
      }
      if (row?.invoiceId && (guardedSourceWrite || String(fields.materialId ?? '') !== String(row.materialId ?? ''))) {
        if (financial) throw new BadRequestException('Финансовые поля позиции уже относятся к счёту — откройте счёт');
        const rollback = resetReceipt && fields.status === 'ordered' && !!fields.paid === !!row.paid;
        if (dto.statusLabel !== undefined && !rollback && ((fields.status !== undefined && fields.status !== row.status) || (fields.paid !== undefined && !!fields.paid !== !!row.paid))) throw new ConflictException('Статус позиции уже ведёт счёт — обновите карточку');
        const touched = await this.connection.db!.collection('supplyinvoices').updateOne({ _id: row.invoiceId as Types.ObjectId, deletedAt: null, maxHistory: { $ne: true }, ...(guardedSourceWrite ? { 'undatedPaymentEvidence.state': { $ne: 'pending' } } : {}) }, { $inc: { version: 1 } }, { session });
        if (!touched.matchedCount) throw new ConflictException('Счёт изменился или оплата подтверждена без даты — перечитайте карточку');
      }
      if (photoIds) set.photoIds = photoIds;
      const clear = resetReceipt ? { ...unset, receivedQty: '', receivedAt: '', receivedTo: '', receiveUid: '', privateReceiveReplay: '', receiptSupplier: '', receiptOrderedQty: '' } : unset;
      const values = resetReceipt && Number(row.receiptOrderedQty) > 0 && !('qty' in fields) ? { ...set, qty: row.receiptOrderedQty } : set;
      const written = await this.model.updateOne(filter, { ...(Object.keys(values).length ? { $set: values } : {}), ...(Object.keys(clear).length ? { $unset: clear } : {}) }, { session, ...(photoIds ? { strict: false } : {}) }).exec();
      if (guard && !written.matchedCount) throw staleError('Заявку');
      if (written.matchedCount && row?.status === 'received' && !row.invoiceId) {
        const changed = auditFields.filter(field => (row[field] ?? null) !== (fields[field] ?? null));
        if (changed.length) {
          await this.connection.db!.collection('auditlogs').insertOne({
            action: 'admin.override', entityType: 'SupplyRequest', entityId: row._id, createdAt: new Date(),
            userId: actor?.id && Types.ObjectId.isValid(actor.id) ? new Types.ObjectId(actor.id) : undefined,
            userName: actor?.username,
            details: {
              partial: true,
              before: Object.fromEntries(changed.map(field => [field, row[field] ?? null])),
              after: Object.fromEntries(changed.map(field => [field, fields[field] ?? null])),
              meta: { rule: 'supply.price_after_receipt', reason: dto.reason?.trim() || 'Исправление принятой заявки администратором' },
            },
          }, { session });
        }
      }
      return written;
    };
    const res = session ? await write(session) : await this.withArticleReference(set.articleId, write, true);
    if (!res.matchedCount) throw new NotFoundException('Заявка не найдена');
    return { fields, prev, prevResp };
  }

  /**
   * Оприходовать: приход на склад по умолчанию + статус «received» (как receive() в CRM).
   * Нет привязанного материала — находим по наименованию или заводим новую позицию склада.
   * Флаг C262 не смотрит: приход — срез C265.
   */
  async receive(id: string, dto: SupplyReceiveInput, userId?: string, scope: StockScope | null = null, actor?: SupplyReceiveActor) {
    await this.assertReceiveApi();
    const outcome = await this.receiveRaw(id, dto, actor?.userId ?? userId, scope, actor);
    const out = await this.get(id, scope);
    if (outcome === 'applied') {
      try {
        const so = await this.model.findById(id, { salesOrderId: 1 }).lean().exec() as { salesOrderId?: unknown } | null;
        if (so?.salesOrderId) await this.orders.recheck(so.salesOrderId, actor?.userId ?? userId);
      } catch { /* пересчёт готовности не должен ломать приход */ }
    }
    return out;
  }

  /** Только для данного POST: проверка доступа до возможного ответа из общего кеша. */
  async assertReceiveAccess(id: string, scope: StockScope | null): Promise<void> {
    await this.assertReceiveApi();
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Некорректный id заявки');
    const doc = await this.model.findOne({ _id: id, deletedAt: null }, { materialId: 1, categoryId: 1 }).lean().exec();
    if (!doc) throw new NotFoundException('Заявка не найдена');
    await assertDocInScope(this.connection, scope, doc);
  }

  /** Для подтверждённого набора все приходы одного счёта и квитанция атомарны. */
  async receiveInvoiceStock(invoiceId: string, warehouseId: string, lines: { id: string; quantity: number; clientUid: string }[],
    actor: SupplyReceiveActor, scope: StockScope | null, beforeWrite: (session: ClientSession) => Promise<void>) {
    await this.assertReceiveApi();
    if (!lines.length) throw new BadRequestException('Укажите принятые позиции');
    const orders = await withOrderWrite(this.connection, [], async session => {
      await beforeWrite(session);
      for (const line of lines) {
        const outcome = await this.receiveRaw(line.id, { qty: line.quantity, partial: true, clientUid: line.clientUid },
          actor.userId, scope, actor, { session, invoiceId, warehouseId });
        if (outcome !== 'applied') throw new ConflictException('Эта позиция уже проведена. Обновите счёт');
      }
      return this.model.distinct('salesOrderId', { _id: { $in: lines.map(line => line.id) }, salesOrderId: { $ne: null } }).session(session).exec();
    });
    for (const id of orders) {
      try { await this.orders.recheck(id, actor.userId); } catch { /* пересчёт готовности не меняет факт поставки */ }
    }
  }

  /** Прямая поставка отмеченных строк. Назначение и факт получения фиксируются одной транзакцией. */
  async receiveInvoiceDirect(invoiceId: string, requestIds: string[], target: DirectReceiptTarget, userId?: string, scope: StockScope | null = null,
    beforeWrite?: (session: ClientSession) => Promise<void>) {
    await this.assertReceiveApi();
    if (!requestIds.length) throw new BadRequestException('Отметьте позиции, которые получил объект');
    const invoiceKey = oid(invoiceId, 'счёта');
    const orderKey = target.directOrderId ? oid(target.directOrderId, 'заказа') : undefined;
    const costCenter = target.directCostCenter || 'order';
    const costObject = target.directCostObject?.trim();
    const ids = [...new Set(requestIds.map(value => String(oid(value, 'заявки'))))].map(value => new Types.ObjectId(value));
    const count = await withOrderWrite(this.connection, [], async session => {
      const db = this.connection.db!;
      const invoice = await db.collection('supplyinvoices').findOne({ _id: invoiceKey, deletedAt: null }, { session });
      if (!invoice) throw new NotFoundException('Счёт не найден');
      assertOperational(invoice);
      if (invoice.status === 'cancelled') throw new BadRequestException('Счёт отменён');
      await beforeWrite?.(session);
      const rows = await this.model.find({ _id: { $in: ids }, invoiceId: invoiceKey, deletedAt: null, status: { $ne: 'cancelled' } }).session(session).lean().exec();
      if (rows.length !== ids.length) throw new BadRequestException('Часть позиций уже убрана из счёта или отменена. Обновите карточку');
      if (scope) {
        for (const row of rows) await assertDocInScope(this.connection, scope, row, undefined, session);
      }

      const pending = rows.filter(row => {
        const label = row.num == null ? row.title : `Заявка №${row.num}`;
        const sameOrder = orderKey ? String(row.salesOrderId) === String(orderKey) : !row.salesOrderId && !row.salesOrderLineId;
        const sameDestination = sameOrder && row.costCenter === costCenter && (costObject === undefined || costObject === (row.costObject || ''));
        if (row.status === 'received') {
          if (row.receivedTo === 'direct' && sameDestination) return false;
          throw new ConflictException(`${label} уже получена по другому месту приёмки`);
        }
        if ((row.salesOrderId || (!orderKey && row.salesOrderLineId)) && !sameOrder) {
          throw new ConflictException(orderKey
            ? `${label} связана с другим заказом. Отметьте позиции одного заказа`
            : `${label} уже связана с заказом. Для неё выберите этот заказ`);
        }
        if (Number(row.receivedQty) > 0) throw new ConflictException(`${label} уже частично принята. Для прямой поставки остатка нужна отдельная позиция`);
        if (!(Number(row.qty) > 0)) throw new BadRequestException(`${label}: укажите количество`);
        if (hasUndatedPayment(invoice) && !sameDestination) throw undatedLocked();
        return true;
      });
      if (!pending.length) return 0;
      let orderLabel: string | undefined;
      if (orderKey) {
        await claimStockLinks(db, session, [...pending, { salesOrderId: orderKey }]);
        const order = await db.collection('salesorders').findOne({ _id: orderKey, deletedAt: null, stage: { $ne: 'cancelled' } }, { session });
        if (!order) throw new BadRequestException('Заказ не найден или отменён');
        orderLabel = `Заказ № ${order.productionNo || order.orderNo || '—'}${order.customer ? ' · ' + order.customer : ''}`;
        const lineIds = pending.flatMap(row => row.salesOrderLineId ? [row.salesOrderLineId] : []);
        if (lineIds.length) {
          const count = await db.collection('incomes').countDocuments({ _id: { $in: lineIds }, orderId: orderKey, deletedAt: null }, { session });
          if (count !== new Set(lineIds.map(String)).size) throw new ConflictException('Часть отметок относится к позициям другого заказа');
        }
      }

      await this.markInvoiceReceiptBoundary(invoiceKey, session);
      const at = new Date();
      for (const row of pending) {
        const written = await this.model.updateOne({ _id: row._id, invoiceId: invoiceKey, qty: row.qty, status: row.status, deletedAt: null }, { $set: {
          ...(orderKey ? { salesOrderId: orderKey, orderLabel } : {}),
          costCenter, ...(costObject ? { costObject } : {}), status: 'received', receivedTo: 'direct',
          receivedQty: Number(row.qty), receivedAt: at, editedInApp: true,
        }, ...(!costObject && (costObject === '' || (!orderKey && row.costCenter !== costCenter)) ? { $unset: { costObject: '' } } : {}) }, { session }).exec();
        if (!written.matchedCount) throw new ConflictException('Позиция изменилась во время приёмки. Обновите счёт');
      }
      return pending.length;
    });
    if (count && orderKey) {
      try { await this.orders.recheck(orderKey, userId); } catch { /* пересчёт готовности не меняет факт поставки */ }
    }
    return count;
  }

  /**
   * ЗЯ-1 п.2: «Откатить приёмку» (только администратор). dryRun / без confirm — план с warnings[];
   * confirm + причина — сервер сам отменяет приход на склад (cancelMovement), сбрасывает received*
   * и возвращает заявку в работу. Остатка не хватает (товар уже израсходован) — блок, склад в минус не уходит.
   * Флаг C262 не смотрит: откат прихода — срез C265.
   */
  async rollbackReceipt(id: string, dto: { confirm?: boolean; reason?: string }, actor: OverrideActor, dryRun = false) {
    await this.assertReceiveApi();
    assertAdminActor(actor, 'Откат приёмки');
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Некорректный id заявки');
    const doc = await this.model.findOne({ _id: id, deletedAt: null }).lean().exec() as (Record<string, unknown> & { status?: string; title?: string; unit?: string; qty?: number; paid?: boolean; invoiceId?: unknown; receivedQty?: number; receivedTo?: string; salesOrderId?: unknown }) | null;
    if (!doc) throw new NotFoundException('Заявка не найдена');
    if (doc.status !== 'received') throw new BadRequestException('Заявка не принята на склад — откатывать нечего');
    const moves = await this.connection.db!.collection('stockmovements').find({ documentRef: `SupplyRequest:${id}`, type: 'in', cancelledAt: null, deletedAt: null }).toArray();
    const warnings: string[] = [], blockers: string[] = [];
    const unit = doc.unit ? ` ${doc.unit}` : '';
    const byMaterial = new Map<string, number>();
    for (const m of moves) byMaterial.set(String(m.materialId), (byMaterial.get(String(m.materialId)) ?? 0) + (Number(m.delta ?? m.qty) || 0));
    if (!moves.length) warnings.push(`Товар «${doc.title ?? 'позиция'}» не приходовался на склад (${doc.receivedTo === 'direct' ? 'ушёл сразу в работу' : 'приход уже отменён'}) — склад не изменится, заявка вернётся в работу`);
    for (const [materialId, qty] of byMaterial) {
      warnings.push(`Приход ${qty}${unit} «${doc.title ?? 'позиция'}» будет отменён — остаток на складе уменьшится на ${qty}`);
      const have = Number((await this.stock.getItem(materialId) as { quantity?: number }).quantity) || 0;
      if (have < qty) blockers.push(`Остатка не хватает: на складе ${have}${unit}, а приход ${qty}${unit}. Сначала верните или спишите обратно, потом откатывайте приёмку`);
    }
    if (doc.invoiceId) warnings.push('Строка останется в счёте, статус вернётся на «В работе»; если принятых строк в счёте больше нет, счёт снова можно править');
    if (dryRun) return { dryRun: true, canProceed: !blockers.length, warnings, blockers, relatedAction: 'Отмена прихода на склад и возврат заявки в работу' } satisfies OverridePlan;
    const reason = overrideConfirm(dto);
    if (blockers.length) throw new ConflictException(blockers[0]);
    const status = doc.invoiceId || doc.paid ? 'ordered' : 'requested';
    const plannedQty = Number(doc.receiptOrderedQty);
    await this.writeRequest(id, async session => {
      for (const m of moves) await this.stock.cancelMovement(String(m._id), actor.id, session);
      const change = await this.model.updateOne({ _id: id, deletedAt: null, status: 'received' }, {
        $set: { status, editedInApp: true, ...(Number.isFinite(plannedQty) && plannedQty > 0 ? { qty: plannedQty } : {}) },
        $unset: { receivedQty: '', receivedAt: '', receivedTo: '', receiveUid: '', privateReceiveReplay: '', receiptSupplier: '', receiptOrderedQty: '' },
      }, { session }).exec();
      if (!change.matchedCount) throw new ConflictException('Приёмка уже изменилась');
      if (doc.invoiceId) {
        const left = await this.model.countDocuments({ invoiceId: doc.invoiceId, deletedAt: null,
          $or: [{ status: 'received' }, { receivedQty: { $gt: 0 } }] }).session(session).exec();
        if (!(left > 0)) await this.connection.db!.collection('supplyinvoices').updateOne({ _id: doc.invoiceId },
          { $unset: { receiptBoundaryAt: '' }, $inc: { version: 1 } }, { session });
      }
    });
    await adminOverride(this.audit, {
      rule: 'supply.receipt_rollback', entityType: 'SupplyRequest', entityId: id,
      before: { status: 'received', receivedQty: doc.receivedQty ?? null, receivedTo: doc.receivedTo ?? null, movements: moves.map((m) => String(m._id)) },
      after: { status, cancelledQty: [...byMaterial.values()].reduce((t, q) => t + q, 0) }, reason, actor,
    });
    try { if (doc.salesOrderId) await this.orders.recheck(doc.salesOrderId, actor.id); } catch { /* пересчёт готовности не должен ломать откат */ }
    return this.get(id);
  }

  private async receiveRaw(id: string, dto: SupplyReceiveInput, userId: string | undefined, scope: StockScope | null, actor?: SupplyReceiveActor,
    batch?: { session: ClientSession; invoiceId: string; warehouseId: string }): Promise<'applied' | 'replay'> {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Некорректный id заявки');
    const query = this.model.findOne({ _id: id, deletedAt: null }).select('+receiveUid +privateReceiveReplay');
    if (batch) query.session(batch.session);
    const doc = await query.exec();
    if (!doc) throw new NotFoundException('Заявка не найдена');
    await assertDocInScope(this.connection, scope, doc, undefined, batch?.session);
    assertOperational(doc);
    if (batch && (!doc.materialId || String(doc.invoiceId) !== batch.invoiceId || !(Number(doc.qty) >= Number(dto.qty)))) {
      throw new ConflictException('Проверьте привязку товара и непринятый остаток по счёту');
    }
    const assertMatchingReplay = async (
      row: Pick<SupplyRequest, 'receivedTo' | 'privateReceiveReplay' | 'materialId'>,
      session?: ClientSession,
    ) => {
      if (!userId) throw new ConflictException('Не удалось подтвердить автора приёмки');
      assertReceiptReplay(row.privateReceiveReplay, userId, dto);
      if (row.receivedTo === 'direct' && dto.toStock === false) return;
      const live = await this.connection.db!.collection('stockmovements').findOne({
        clientUid: dto.clientUid, materialId: row.materialId, type: 'in', cancelledAt: null, deletedAt: null,
      }, { projection: { documentRef: 1 }, ...(session ? { session } : {}) });
      if (String(live?.documentRef ?? '').toLowerCase() !== `supplyrequest:${doc._id}`) {
        throw new ConflictException('Приход по этой заявке не подтверждён или отменён — обновите карточку заявки');
      }
    };
    if (doc.status === 'cancelled') throw new BadRequestException('Заявка отменена — принять её нельзя. Верните статус «Заказать» или создайте новую заявку');
    // У прежней части в заявке уже другой ключ. Проверяем движение до ограничения по уменьшившемуся остатку.
    const earlierPart = async () => {
      if (!dto.partial || dto.toStock === false || !dto.clientUid || !doc.materialId || !userId || !dto.qty) return false;
      const live = await this.connection.db!.collection('stockmovements').findOne({
        documentRef: `SupplyRequest:${doc._id}`, materialId: doc.materialId, type: 'in', clientUid: dto.clientUid, cancelledAt: null, deletedAt: null,
      }, { projection: { createdBy: 1, qty: 1 }, session: batch?.session });
      if (!live) return false;
      if (String(live.createdBy) !== userId || live.qty !== dto.qty) {
        throw new ConflictException('Количество или автор не совпадает с исходной приёмкой');
      }
      return true;
    };
    if (dto.clientUid && doc.receiveUid === dto.clientUid) {
      // Старые незакрытые части ещё не имели квитанции. Автор и количество должны совпасть в движении.
      if (!doc.privateReceiveReplay && doc.status !== 'received' && Number(doc.receivedQty) > 0 && await earlierPart()) return 'replay';
      await assertMatchingReplay(doc);
      return 'replay';
    }
    if (Number(doc.receivedQty) > 0 && await earlierPart()) return 'replay';
    if (doc.status === 'received') throw new ConflictException('Заявка уже отмечена как полученная');
    const qty = Number(dto.qty ?? doc.qty);
    if (!Number.isFinite(qty) || !(qty > 0)) throw new BadRequestException('Укажите количество');

    const assertRemaining = (row: Pick<SupplyRequest, 'qty' | 'receivedQty' | 'receiptOrderedQty'>) => {
      const received = Number(row.receivedQty) || 0;
      if (dto.toStock === false && (received > 0 || row.receiptOrderedQty != null || qty !== Number(row.qty))) {
        throw new ConflictException('Прямой поставкой можно принять только целую позицию без складского прихода');
      }
      // Разовая складская поставка допускает расхождение с планом. При приёмке частями qty уже хранит остаток.
      if ((dto.partial || received > 0) && (qty > Number(row.qty) ||
        (row.receiptOrderedQty != null && Number((received + qty).toPrecision(15)) > row.receiptOrderedQty))) {
        throw new ConflictException('Количество превышает непринятый остаток по заявке');
      }
    };
    assertRemaining(doc);
    const initial = doc as unknown as { invoiceId?: Types.ObjectId; costCenter?: string; costObject?: string };
    const assertPendingBasis = (invoice: Record<string, unknown>, source: { qty?: number; costCenter?: string; costObject?: string }) => {
      if (!hasUndatedPayment(invoice)) return;
      if ((dto.partial && qty < Number(source.qty)) || (dto.costCenter !== undefined && dto.costCenter !== (source.costCenter || '')) || (dto.costObject !== undefined && dto.costObject.trim() !== (source.costObject || ''))) throw undatedLocked();
    };
    // Ранний отказ по счёту и повторная проверка связи внутри транзакции.
    if (initial.invoiceId && !batch) {
      const header = await this.connection.db!.collection('supplyinvoices').findOne({ _id: initial.invoiceId, deletedAt: null });
      if (header) assertPendingBasis(header, doc);
    }
    const linkedMaterialId = dto.materialId && Types.ObjectId.isValid(dto.materialId) ? dto.materialId : String(doc.materialId ?? '');
    const writeReceipt = async (session: ClientSession, materialId?: Types.ObjectId): Promise<'applied' | 'replay'> => {
      const fresh = await this.model.findOne({ _id: doc._id, deletedAt: null }).select('+receiveUid +privateReceiveReplay').session(session).lean().exec();
      if (!fresh) throw new NotFoundException('Заявка не найдена');
      await assertDocInScope(this.connection, scope, fresh, undefined, session);
      assertOperational(fresh);
      if (linkedMaterialId && materialId && String(fresh.materialId ?? '') !== String(materialId)) {
        await assertDocInScope(this.connection, scope, { materialId }, 'Эта позиция не из вашего склада', session);
      }
      await claimStockLinks(this.connection.db!, session, [fresh]);
      if (fresh.status === 'received') {
        if (dto.toStock === false && dto.clientUid && fresh.receiveUid === dto.clientUid) {
          await assertMatchingReplay(fresh, session);
          return 'replay';
        }
        throw new ConflictException('Заявка уже отмечена как полученная');
      }
      if (fresh.status === 'cancelled' || Number(fresh.qty) !== Number(doc.qty)) throw new ConflictException('Заявка изменилась во время приёмки — обновите карточку');
      if (materialId && (String(fresh.materialId ?? '') !== String(doc.materialId ?? '') || fresh.unit !== doc.unit || (!linkedMaterialId && (
        fresh.title !== doc.title || fresh.article !== doc.article || String(fresh.categoryId ?? '') !== String(doc.categoryId ?? '')
      )))) throw new ConflictException('Материал заявки изменился во время приёмки — обновите карточку');
      if (dto.clientUid && fresh.receiveUid === dto.clientUid) throw new ConflictException('Эта часть уже принята — обновите карточку');
      assertRemaining(fresh);
      if (dto.toStock === false && await this.connection.db!.collection('stockmovements').findOne({
        documentRef: `SupplyRequest:${fresh._id}`, type: 'in', cancelledAt: null, deletedAt: null,
      }, { session, projection: { _id: 1 } })) {
        throw new ConflictException('По заявке есть действующий складской приход. Проверьте движения до прямой приёмки');
      }
      const header = fresh.invoiceId ? await this.connection.db!.collection('supplyinvoices').findOne({ _id: fresh.invoiceId, deletedAt: null }, { session }) : null;
      if (fresh.invoiceId && !header) throw new BadRequestException('Связанный счёт не найден — приёмка отменена');
      if (header) {
        assertPendingBasis(header, fresh);
        await this.markInvoiceReceiptBoundary(fresh.invoiceId, session);
      }
      const partial = dto.toStock !== false && !!dto.partial && qty < Number(fresh.qty);
      const previouslyReceived = dto.toStock !== false ? Number(fresh.receivedQty) || 0 : 0;
      const receivedQty = partial || previouslyReceived > 0
        ? Number((previouslyReceived + qty).toPrecision(15))
        : qty;
      const costCenter = dto.costCenter || fresh.costCenter || (fresh.salesOrderId ? 'order' : 'workshop');
      const costObject = dto.costObject?.trim() || fresh.costObject;
      const receiveReplay = userId && dto.clientUid
        ? receiptEvidence(userId, dto, qty)
        : undefined;
      const receivedTo = dto.toStock === false ? 'direct' : 'stock';
      const set = {
        ...(!header || !hasUndatedPayment(header) ? { costCenter, ...(costObject ? { costObject } : {}) } : {}),
        ...(materialId ? { materialId } : {}),
        receivedQty,
        ...(header || partial || previouslyReceived > 0 ? { receiptOrderedQty: fresh.receiptOrderedQty ?? Number((Number(fresh.qty) + previouslyReceived).toPrecision(15)) } : {}),
        ...(partial ? { qty: Number((Number(fresh.qty) - qty).toPrecision(15)) } : { status: 'received', receivedAt: new Date(), receivedTo }),
        editedInApp: true, ...(dto.clientUid ? { receiveUid: dto.clientUid } : {}),
        ...(receiveReplay ? { privateReceiveReplay: receiveReplay } : {}),
      };
      const unset = receiveReplay ? undefined : { ...(!dto.clientUid ? { receiveUid: '' } : {}), privateReceiveReplay: '' };
      // Пишем саму заявку в той же транзакции: attach/detach тоже пишет её и получает write-conflict.
      const written = await this.model.updateOne({ _id: fresh._id, deletedAt: null, invoiceId: fresh.invoiceId || null, qty: fresh.qty, status: fresh.status },
        { $set: set, ...(unset ? { $unset: unset } : {}) }, { session }).exec();
      if (!written.matchedCount) throw new ConflictException('Привязка или количество заявки изменились — обновите карточку');
      if (actor) {
        if (!this.audit) throw new InternalServerErrorException('Журнал приёмки недоступен');
        const before = {
          id: String(fresh._id), num: fresh.num, title: fresh.title, materialId: fresh.materialId,
          qty: fresh.qty, status: fresh.status, receivedQty: fresh.receivedQty, receivedTo: fresh.receivedTo,
        };
        const details = {
          partial: true,
          before,
          after: {
            ...before, materialId: materialId ?? fresh.materialId,
            qty: 'qty' in set ? set.qty : fresh.qty, status: partial ? fresh.status : 'received',
            receivedQty,
            receivedTo: partial ? fresh.receivedTo : receivedTo,
          },
          meta: { qty, toStock: dto.toStock !== false, partial },
        };
        await this.audit.log({
          ...actor,
          action: 'supply.request.received',
          entityType: 'SupplyRequest',
          entityId: String(fresh._id),
          details,
        }, session);
      }
      return 'applied';
    };
    if (dto.toStock === false) {
      const session = await this.connection.startSession();
      try { return await session.withTransaction(() => writeReceipt(session)); } finally { await session.endSession(); }
    }
    const partial = !!dto.partial && qty < Number(doc.qty);
    const cancelled = dto.clientUid || partial ? 0 : await this.connection.db!.collection('stockmovements').countDocuments({ documentRef: `SupplyRequest:${id}`, cancelledAt: { $ne: null } });
    const receiptUnit = doc.unit?.trim() || (linkedMaterialId ? undefined : 'шт');
    const movement = { type: 'in' as const, qty, receiptUnit, note: `Приход по заявке${doc.num ? ' №' + doc.num : ''}${partial ? ' (часть)' : ''}`, documentRef: `SupplyRequest:${id}`, clientUid: dto.clientUid ?? (partial ? undefined : `receive:${id}:${doc.receivedQty ?? 0}:${cancelled}`) };
    let materialId = linkedMaterialId;
    if (batch) {
      await this.stock.receiveInSession(materialId, movement, userId, async session => {
        await writeReceipt(session, new Types.ObjectId(materialId));
      }, batch.session, batch.warehouseId, scope);
      return 'applied';
    }
    try {
      if (linkedMaterialId) {
        const materialKey = new Types.ObjectId(linkedMaterialId);
        await this.stock.move(linkedMaterialId, movement, userId, async session => { await writeReceipt(session, materialKey); }, 'receipt');
      } else {
        const name = doc.title?.trim();
        if (!name) throw new BadRequestException('У заявки нет наименования');
        materialId = await this.stock.receiveWithItem({ name, unit: doc.unit, article: doc.article, categoryId: doc.categoryId }, movement, userId,
          async (session, materialKey) => { await writeReceipt(session, materialKey); }, scope);
      }
    } catch (error) {
      if (!(error instanceof ConflictException) || !dto.clientUid) throw error;
      const filter = { _id: doc._id, deletedAt: null, receiveUid: dto.clientUid };
      const ownReceipt = await this.model.findOne(filter).select('+privateReceiveReplay').lean().exec();
      if (ownReceipt) {
        await assertDocInScope(this.connection, scope, ownReceipt);
        await assertMatchingReplay(ownReceipt);
        return 'replay';
      }
      if (await earlierPart()) return 'replay';
      throw error;
    }
    if (!partial && doc.article) await this.stock.adoptArticle(materialId, doc.article, `заявка${doc.num ? ' №' + doc.num : ''}`, scope).catch(() => undefined);
    return 'applied';
  }

  aliases() { return new SupplierAliases(this.connection); }

  /**
   * Лёгкая подсказка «уже заказывали»: по одной строке на название (последняя заявка), без фото и `present`.
   * count — сколько раз заказывали. search — слова через И по названию и артикулу.
   */
  async lookup(q: Record<string, unknown> = {}, scope: StockScope | null = null) {
    const sc = await docScopeMatch(this.connection, scope);
    const limit = Math.min(Math.max(parseInt(String(q.limit ?? ''), 10) || 50, 1), 500);
    const and = searchTokens(q.search).map((tk) => { const re = tokenRegex(tk); return { $or: [{ title: re }, { article: re }] }; });
    const rows = await this.model.aggregate<Record<string, unknown>>([
      { $match: { deletedAt: null, title: { $nin: [null, ''] }, ...sc, ...(and.length ? { $and: and } : {}) } },
      { $sort: { requestDate: -1, _id: -1 } },
      { $group: { _id: { $toLower: '$title' }, last: { $first: '$$ROOT' }, count: { $sum: 1 } } },
      { $sort: { 'last.requestDate': -1, _id: 1 } },
      { $limit: limit },
      { $project: { count: 1, 'last._id': 1, 'last.title': 1, 'last.unit': 1, 'last.article': 1, 'last.categoryId': 1, 'last.supplierId': 1, 'last.priceHint': 1, 'last.materialId': 1 } },
    ]).exec();
    const [sup, cat] = await Promise.all([this.names('organizations', rows.map((r) => (r.last as Doc).supplierId)), this.names('categories', rows.map((r) => (r.last as Doc).categoryId))]);
    const items = rows.map((r) => {
      const d = r.last as Doc;
      return {
        id: String(d._id), title: d.title, unit: d.unit ?? null, article: d.article ?? null,
        categoryId: d.categoryId ? String(d.categoryId) : null, categoryName: d.categoryId ? cat.get(String(d.categoryId)) ?? null : null,
        supplierName: d.supplierId ? sup.get(String(d.supplierId)) ?? null : null, priceHint: d.priceHint ?? null,
        materialId: d.materialId ? String(d.materialId) : null, count: r.count,
      };
    });
    return { items, total: items.length };
  }

  /** Общий источник видов счёта для списка и проверки выбора при сохранении привязки. */
  async invoiceTypes(session?: ClientSession, sheetTypes?: string[]) {
    const db = this.connection.db!;
    const definition = DICT.get('invoiceTypes')!;
    const rows = await db.collection(definition.coll).find(definition.match, { session }).toArray();
    const names = definition.options!(rows as Doc[]).filter(Boolean);
    if (names.length) return uniq(names);
    const imported = sheetTypes ?? (await db.collection('settings').findOne({ key: 'supply.sheetLists' }, { session }))?.value?.invoiceTypes;
    return uniq(['Счет на оплату', 'Счет-договор', 'Счет', 'УПД', ...(Array.isArray(imported) ? imported : [])]);
  }

  /** Названия поставщиков и «наших компаний» — для подсказок в форме. */
  async lookups(scope: StockScope | null = null) {
    const orgs = await this.connection.db!.collection('organizations')
      .find({ deletedAt: null, $or: [{ type: 'supplier' }, { isOurCompany: true }] }, { projection: { name: 1, shortName: 1, type: 1, isOurCompany: 1 } })
      .sort({ name: 1 }).toArray();
    const own = scope ? { _id: { $in: scope.categoryIds.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x)) } } : {};
    const cats = await this.connection.db!.collection('categories').find({ deletedAt: null, type: 'material', ...own }, { projection: { name: 1 } }).sort({ name: 1 }).toArray();
    const lists = ((await this.connection.db!.collection('settings').findOne({ key: 'supply.sheetLists' }))?.value ?? {}) as Record<string, string[] | undefined>;
    const people = uniq([...(await this.model.distinct('requestedBy', { deletedAt: null }).exec()), ...(lists.people ?? [])]);
    // ЗЧ.1: заказчики — один источник (контрагенты + заказы), не «всё, что когда-то вписали» и не список таблицы
    const customers = await customerNames(this.connection.db!);
    const sup = orgs.filter((o) => (o.type as string[] | undefined)?.includes('supplier'));
    // «Справочники» (СП.5): заполненный справочник — единственный источник списка; пустой — старые источники
    const dict = async (k: string) => { const d = DICT.get(k)!; return d.options!((await this.connection.db!.collection(d.coll).find(d.match).toArray()) as Doc[]).filter(Boolean); };
    const [dUnits, dPeople, dInvoice, dServices] = await Promise.all([
      dict('units'), dict('persons'), this.invoiceTypes(undefined, lists.invoiceTypes ?? []), dict('services'),
    ]);
    const or = (d: string[], fallback: string[]) => (d.length ? uniq(d) : fallback);
    return {
      suppliers: sup.map((o) => String(o.shortName || o.name)),
      companies: orgs.filter((o) => o.isOurCompany).map((o) => String(o.shortName || o.name)),
      categories: cats.map((c) => ({ id: String(c._id), name: String(c.name) })),
      /** Для фильтров: поставщики с id и «кто подал». */
      supplierRefs: sup.map((o) => ({ id: String(o._id), name: String(o.shortName || o.name) })),
      requestedBy: or(dPeople, people),
      /** Заказчики — контрагенты-заказчики и заказчики заказов (ЗЧ.1, `partners/customer-names.ts`). */
      customers,
      invoiceTypes: dInvoice,
      services: or(dServices, lists.services ?? []),
      units: or(dUnits, uniq(lists.units ?? [])),
    };
  }
}
