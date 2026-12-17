import { attachIncomeNewProductRequest, confirmRequestLines, pendingRequestLinesFilter } from '../../common/income-owner-port';
import { claimWritableOrders, withOrderWrite } from '../../common/order-archive/write';
import { isStale, staleError } from '../../common/versioned';
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import { escapeRe, oid, parseList } from '../../common/list-query';
import { loadPhotos } from '../../common/photos';
import { checkLine } from '../../common/line-type';
import { aliasKey } from '../matching/matching-rules';
import { ModuleRef } from '@nestjs/core';
import { DesignService } from '../design/design.service';
import { ShowcaseService } from '../showcase/showcase.service';
import { ZonesService } from '../zones/zones.service';
import type { CreateProductRequestDto } from './dto';
import { mergePhotoIds, qtySum, requestKey, similarRequests } from './product-request-rules';
import { ProductRequest, ProductRequestDocument } from './product-request.schema';
import { prepareProductRequestCollections, reserveProductRequestKey, retryProductRequestCreation } from './product-request-key';

type Doc = Record<string, unknown>;
type RequestRecord = ProductRequest & { _id: Types.ObjectId };
type AttachedRequest = { id: Types.ObjectId; created: boolean; title: string; key: string; orderNo: string };
const uid = (id?: string) => (id && Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : undefined);
const LIVE = { deletedAt: null, cancelledAt: null };

/**
 * Заявки на создание нового изделия (ORDER-LINES). Менеджер добавляет в заказ «Новое изделие» — позиция получает `productRequestId`;
 * проектировщик подтверждает (создаётся изделие в «Продукции», позиции привязываются) или отклоняет как дубль (позиции переходят на
 * существующее изделие). Пишет `productrequests` и поля сопоставления в `incomes`; в `products` — только через ShowcaseService.create.
 * После привязки изделия — авто проектирование, если заказ полностью распределён.
 */
@Injectable()
export class ProductRequestsService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(ProductRequest.name) private readonly model: Model<ProductRequestDocument>,
    private readonly showcase: ShowcaseService,
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly zones?: ZonesService,
  ) {}

  private get db() { return this.connection.db!; }

  async onModuleInit() {
    await prepareProductRequestCollections(this.db, this.model.collection.name);
  }

  /** Вызывающий открывает новую транзакцию при первом конфликте резерва имени. */
  retryCreation<T>(transaction: () => Promise<T>): Promise<T> {
    return retryProductRequestCreation(transaction);
  }

  /** Открытая заявка читает текущую очередь, закрытая читает фактических участников решения. */
  private lines(req: RequestRecord, session?: ClientSession) {
    const filter = req.status === 'open' ? pendingRequestLinesFilter(req._id)
      : { ...LIVE, ...(req.resolvedIncomeIds ? { _id: { $in: req.resolvedIncomeIds } } : { productRequestId: req._id }) };
    return this.db.collection('incomes').find(filter, { session }).sort({ createdAt: 1, _id: 1 }).toArray() as Promise<Doc[]>;
  }

  async isOpen(requestId: Types.ObjectId, session: ClientSession): Promise<boolean> {
    return !!(await this.model.exists({ _id: requestId, status: 'open', deletedAt: null }).session(session).exec());
  }

  /** Пересчитать qtyTotal заявки (после добавления/правки/удаления позиции). */
  async recalc(requestId: unknown, session?: ClientSession): Promise<void> {
    if (!requestId) return;
    const _id = requestId as Types.ObjectId;
    const req = await this.model.findOne({ _id, deletedAt: null }).session(session ?? null).lean().exec();
    if (req) await this.model.updateOne({ _id }, { $set: { qtyTotal: qtySum(await this.lines(req, session)) } }, { session }).exec();
  }

  private async openByKey(title: string, key: string, photos: Types.ObjectId[], description: string | undefined, session: ClientSession, userId?: string) {
    await reserveProductRequestKey(this.db, key, session);
    // Старые дубли остаются в истории с прежними связями. Новые привязки идут к самой ранней живой заявке.
    const req = await this.model.findOne({ status: 'open', titleKey: key, deletedAt: null })
      .sort({ createdAt: 1, _id: 1 }).session(session).lean().exec();
    if (!req) {
      const [doc] = await this.model.create([{ title, titleKey: key, description, photoIds: photos, status: 'open', createdBy: uid(userId) }], { session });
      return { id: doc._id, created: true };
    }
    const merged = mergePhotoIds(req.photoIds ?? [], photos);
    const set: Doc = {};
    if (merged.length !== (req.photoIds?.length ?? 0)) set.photoIds = merged.map(x => new Types.ObjectId(x));
    if (!req.description && description) set.description = description;
    if (Object.keys(set).length) await this.model.updateOne({ _id: req._id }, { $set: set }, { session }).exec();
    return { id: req._id, created: false };
  }

  private async liveIncome(incomeId: Types.ObjectId, session: ClientSession, expectedVersion?: number) {
    const income = await this.db.collection('incomes').findOne({ _id: incomeId, deletedAt: null }, { session });
    if (!income) throw new NotFoundException('Позиция не найдена');
    if (isStale({ version: income.version }, expectedVersion)) throw staleError('Позицию');
    if (income.cancelledAt) throw new NotFoundException('Позиция не найдена');
    return income;
  }

  /** Договор уже захвачен владельцем операции. Данные позиции читаются из той же сессии. */
  async attachIncomeInSession(incomeId: Types.ObjectId, session: ClientSession, userId?: string, bumpVersion = true): Promise<AttachedRequest> {
    return this.attachIncome(await this.liveIncome(incomeId, session), session, userId, bumpVersion);
  }

  private async attachIncome(income: Doc & { _id: Types.ObjectId }, session: ClientSession, userId?: string, bumpVersion = true): Promise<AttachedRequest> {
    if (income.matchingMode === 'manual') throw new ConflictException('Для исходной строки вручную выберите существующее изделие');
    checkLine('new_product', (k) => (k === 'productId' ? undefined : income[k]));
    const title = String(income.title).trim();
    const key = requestKey(title);
    if (!key) throw new BadRequestException('Укажите наименование');
    const photos = (income.photoIds as Types.ObjectId[] | undefined) ?? [];
    const request = await this.openByKey(title, key, photos, String(income.notes ?? '').trim() || undefined, session, userId);
    await attachIncomeNewProductRequest(this.db, income._id, request.id, session, bumpVersion);
    await this.recalc(request.id, session);
    if (income.productRequestId && String(income.productRequestId) !== String(request.id)) await this.recalc(income.productRequestId, session);
    return { ...request, title, key, orderNo: String(income.orderNo ?? '') };
  }

  async notifyCreated(request: Pick<AttachedRequest, 'created' | 'title' | 'orderNo'>, userId?: string) {
    if (!request.created) return;
    await this.zones?.notifyZone('design', {
      type: 'product_request',
      text: `Новая заявка на создание изделия: «${request.title}»${request.orderNo ? `, заказ ${request.orderNo}` : ''}`,
      href: '#design?tab=requests',
    }, { actorId: userId }).catch(() => undefined);
  }

  /** Создать заявку из позиции (`incomeId`) или по названию; то же название — та же открытая заявка. */
  async create(dto: CreateProductRequestDto, userId?: string) {
    if (dto.incomeId) {
      const incomeId = oid(dto.incomeId, 'позиции');
      const r = await this.retryCreation(() => withOrderWrite(this.connection, [], async session => {
        const income = await this.liveIncome(incomeId, session, dto.expectedVersion);
        await claimWritableOrders(this.db, session, [income.orderId], dto.expectedVersion !== undefined);
        return this.attachIncome(income, session, userId);
      }));
      await this.notifyCreated(r, userId);
      return { ...(await this.get(String(r.id))), created: r.created, similar: await this.similar(r.key, String(r.id)) };
    }
    const title = String(dto.title ?? '').trim();
    const key = requestKey(title);
    if (!key) throw new BadRequestException('Укажите название нового изделия');
    const photos = (dto.photoIds ?? []).map(x => new Types.ObjectId(x));
    const r = await this.retryCreation(() => withOrderWrite(this.connection, [], session => this.openByKey(title, key, photos, dto.description?.trim() || undefined, session, userId)));
    await this.notifyCreated({ ...r, title, orderNo: '' }, userId);
    return { ...(await this.get(String(r.id))), created: r.created, similar: await this.similar(key, String(r.id)) };
  }

  /** Подсказка «это то же изделие?»: открытые заявки с похожим названием. */
  private async similar(key: string, exceptId: string) {
    const open = await this.model.find({ status: 'open' }).select('title titleKey').lean().exec();
    return similarRequests(key, open.filter((r) => String(r._id) !== exceptId)).map((r) => ({ id: String(r._id), title: r.title }));
  }

  async count() {
    return { open: await this.model.countDocuments({ status: 'open' }).exec() };
  }

  /** Список: `status` open (умолч.) | confirmed | rejected | all; `search` — по названию. */
  async list(q: Record<string, unknown> = {}) {
    const p = parseList(q, { sortable: ['createdAt', 'title'], defaultSort: '-createdAt', defaultLimit: 50 });
    const st = String(q.status ?? 'open');
    const filter: Doc = { deletedAt: null };
    if (st !== 'all') filter.status = ['open', 'confirmed', 'rejected'].includes(st) ? st : 'open';
    const needle = String(q.search ?? q.q ?? '').trim();
    if (needle) filter.title = new RegExp(escapeRe(needle), 'i');
    const [docs, total] = await Promise.all([
      this.model.find(filter).sort({ ...p.sort, _id: -1 }).skip(p.skip).limit(p.limit).lean().exec(),
      this.model.countDocuments(filter).exec(),
    ]);
    const openIds = docs.filter(d => d.status === 'open').map(d => d._id);
    const legacyIds = docs.filter(d => d.status !== 'open' && !d.resolvedIncomeIds).map(d => d._id);
    const resolvedIds = docs.flatMap(d => d.status === 'open' ? [] : (d.resolvedIncomeIds ?? []));
    const selectors = [
      ...(openIds.length ? [pendingRequestLinesFilter({ $in: openIds })] : []),
      ...(legacyIds.length ? [{ productRequestId: { $in: legacyIds } }] : []),
    ];
    const incomes = this.db.collection('incomes');
    const [linkedStats, resolvedLines] = await Promise.all([
      selectors.length ? incomes.aggregate([
        { $match: { ...LIVE, $or: selectors } },
        { $group: { _id: '$productRequestId', lines: { $sum: 1 }, qty: { $sum: { $ifNull: ['$qty', 0] } }, orders: { $addToSet: '$orderId' }, orderNos: { $addToSet: '$orderNo' } } },
      ]).toArray() : [],
      resolvedIds.length ? incomes.find({ ...LIVE, _id: { $in: resolvedIds } }, { projection: { qty: 1, orderId: 1, orderNo: 1 } }).toArray() : [],
    ]);
    const byLine = new Map(resolvedLines.map(line => [String(line._id), line]));
    const byRequest = new Map(linkedStats.map(stat => [String(stat._id), stat]));
    const photos = await loadPhotos(this.db, docs.map((d) => d.photoIds?.[0]).filter(Boolean) as Types.ObjectId[]);
    return {
      items: docs.map((d) => {
        const resolved = d.status !== 'open' && d.resolvedIncomeIds
          ? d.resolvedIncomeIds.map(id => byLine.get(String(id))).filter(line => line !== undefined) : undefined;
        const stats = resolved ? { qty: qtySum(resolved.map(line => ({ qty: line.qty }))), lines: resolved.length, orders: resolved.map(line => line.orderId), orderNos: resolved.map(line => line.orderNo) }
          : byRequest.get(String(d._id));
        const ph = d.photoIds?.[0] ? photos.get(String(d.photoIds[0])) : undefined;
        return {
          id: String(d._id), _id: String(d._id), title: d.title, description: d.description ?? null, status: d.status, productId: d.productId ? String(d.productId) : null,
          qtyTotal: Number(stats?.qty ?? 0), lineCount: stats?.lines ?? 0, orderCount: new Set((stats?.orders ?? []).filter(Boolean).map(String)).size,
          orderNos: [...new Set((stats?.orderNos ?? []).filter(Boolean))].sort(), photo: ph ? { url: ph.url, thumb: ph.thumb } : null,
          createdBy: d.createdBy ? String(d.createdBy) : null, createdAt: d.createdAt ?? null, confirmedAt: d.confirmedAt ?? null,
        };
      }),
      total, page: p.page, limit: p.limit,
    };
  }

  /** Карточка заявки: позиции и заказы, где она встречается (без цен). */
  async get(id: string) {
    const req = await this.model.findOne({ _id: oid(id, 'заявки'), deletedAt: null }).lean().exec();
    if (!req) throw new NotFoundException('Заявка не найдена');
    const lines = await this.lines(req);
    const photoIds = mergePhotoIds(req.photoIds ?? [], lines.flatMap((l) => (l.photoIds as unknown[] | undefined) ?? [])).map((x) => new Types.ObjectId(x));
    const photos = await loadPhotos(this.db, photoIds);
    const orderIds = [...new Set(lines.map((l) => String(l.orderId ?? '')).filter(Boolean))];
    const orders = orderIds.length ? await this.db.collection('salesorders').find({ _id: { $in: orderIds.map((x) => new Types.ObjectId(x)) } }, { projection: { orderNo: 1, customer: 1, productionNo: 1 } }).toArray() : [];
    return {
      id: String(req._id), _id: String(req._id), title: req.title, description: req.description ?? null, status: req.status,
      productId: req.productId ? String(req.productId) : null, qtyTotal: qtySum(lines), createdBy: req.createdBy ? String(req.createdBy) : null,
      createdAt: req.createdAt ?? null, confirmedAt: req.confirmedAt ?? null,
      photos: photoIds.map((p) => photos.get(String(p))).filter(Boolean),
      lines: lines.map((l) => ({ id: String(l._id), orderId: l.orderId ? String(l.orderId) : null, orderNo: (l.orderNo as string | undefined) ?? null, customer: (l.customer as string | undefined) ?? null, title: l.title, qty: l.qty ?? null, unit: l.unit ?? null })),
      orders: orders.map((o) => ({ id: String(o._id), orderNo: o.orderNo ?? null, customer: o.customer ?? null, productionNo: o.productionNo ?? null })),
    };
  }

  private async open(id: string, session: ClientSession) {
    const req = await this.model.findOne({ _id: oid(id, 'заявки'), deletedAt: null }).session(session).lean().exec();
    if (!req) throw new NotFoundException('Заявка не найдена');
    if (req.status !== 'open') throw new ConflictException(req.status === 'confirmed' ? 'Заявка уже подтверждена' : 'Заявка уже закрыта как дубль');
    return req;
  }

  /** Записать решение и его фактических участников в той же транзакции, что и алиасы. */
  private async resolve(req: RequestRecord, lines: Doc[], productId: Types.ObjectId, status: 'confirmed' | 'rejected', session: ClientSession, userId?: string) {
    const now = new Date();
    const by = uid(userId);
    const resolvedIncomeIds = lines.map(line => line._id as Types.ObjectId);
    await confirmRequestLines(this.db, req._id, resolvedIncomeIds, productId, by, now, session);
    for (const key of new Set(lines.map((l) => aliasKey(l.title)).filter(Boolean))) {
      await this.db.collection('productaliases').updateOne({ key }, { $set: { productId, lastAt: now, updatedAt: now }, $inc: { count: 1 }, $setOnInsert: { createdAt: now } }, { upsert: true, session });
    }
    const changed = await this.model.updateOne({ _id: req._id, status: 'open', deletedAt: null }, {
      $set: { status, productId, confirmedAt: now, confirmedBy: by, resolvedIncomeIds, qtyTotal: qtySum(lines) },
    }, { session }).exec();
    if (!changed.matchedCount) throw new ConflictException('Заявка уже закрыта — перечитайте её');
  }

  private async autoDesign(lines: Doc[], userId?: string) {
    // Полностью распределённый заказ → задачи проектирования
    const orderIds = [...new Set(lines.map((l) => String(l.orderId ?? '')).filter((id) => Types.ObjectId.isValid(id)))];
    try {
      const design = this.moduleRef.get(DesignService, { strict: false });
      for (const oidStr of orderIds) await design.autoFromOrderIfReady(oidStr, userId);
    } catch { /* DesignModule ещё не готов */ }
  }

  /**
   * Подтвердить: создаётся изделие в «Продукции» (поля как в «+ Создать изделие»: артикул, группа, раздел, паспорт…;
   * название, описание, фото, цена по умолчанию — из заявки), позиции привязываются.
   */
  async confirm(id: string, body: Doc, userId?: string) {
    const result = await withOrderWrite(this.connection, [], async session => {
      const req = await this.open(id, session);
      const lines = await this.lines(req, session);
      await claimWritableOrders(this.db, session, lines.map(line => line.orderId));
      const price = lines.map((l) => Number(l.unitPrice)).find((x) => x > 0);
      const photoIds = mergePhotoIds(req.photoIds ?? [], lines.flatMap((l) => (l.photoIds as unknown[] | undefined) ?? []));
      const product = await this.showcase.createRecord({
        name: req.title, ...(req.description ? { description: req.description } : {}), ...(photoIds.length ? { photoIds } : {}), ...(price ? { price } : {}),
        ...body,
      }, { requireType: true }, session);
      await this.resolve(req, lines, product.id, 'confirmed', session, userId);
      return { lines, product };
    });
    await this.autoDesign(result.lines, userId);
    const product = await this.showcase.get(String(result.product.id));
    return { ...(await this.get(id)), linked: result.lines.length, product: result.product.skuWarning ? { ...product, skuWarning: result.product.skuWarning } : product };
  }

  /** «Это дубль»: изделие не создаётся, позиции заявки переходят на существующее изделие. */
  async reject(id: string, productId: string, userId?: string) {
    const pid = oid(productId, 'изделия');
    const lines = await withOrderWrite(this.connection, [], async session => {
      const req = await this.open(id, session);
      if (!(await this.db.collection('products').findOne({ _id: pid, deletedAt: null }, { session, projection: { _id: 1 } }))) throw new NotFoundException('Изделие не найдено — выберите из списка');
      const lines = await this.lines(req, session);
      await claimWritableOrders(this.db, session, lines.map(line => line.orderId));
      await this.resolve(req, lines, pid, 'rejected', session, userId);
      return lines;
    });
    await this.autoDesign(lines, userId);
    return { ...(await this.get(id)), linked: lines.length };
  }
}
