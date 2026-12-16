import { ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { type ClientSession, Connection, Model, type PipelineStage, Types } from 'mongoose';
import { scopeMatch, type StockScope } from '../../common/stock-scope';
import { docScopeMatch } from '../../common/supply-scope';
import { oid } from '../../common/list-query';
import { SupplyBasketLink } from './supply-basket-link.schema';
import { SupplyBasket } from './supply-basket.schema';
import { ProductService } from '../product';
import { loadBasketLineDetails, type BasketLineDetails } from '../../common/catalog/purchase-line-details';
import { hasStoredCutting } from './template-cutting';
import { type BasketDetachPreview, type BasketOrderPacket, basketDetachHistoryBlocker, basketDetachPreview, currentBasketOrderPackets, DRAFT_BASKET_RETURN_BLOCK, draftOrderChange, basketReturnBlocker, chooseOrderOrigin, readBasketReturnFacts, unreleasedBasketOrderIds } from './basket-order-origin';

export type BasketDocument = SupplyBasket & { _id: Types.ObjectId };

export function basketOrganizationFilter(organizationId?: string | null) {
  return organizationId ? { organizationId: { $in: [oid(organizationId, 'организации'), null] } } : {};
}

export interface LinkedRequest {
  _id: Types.ObjectId;
  num?: number;
  title?: string;
  qty?: number;
  unit?: string;
  materialId?: Types.ObjectId;
  categoryId?: Types.ObjectId;
  supplierId?: Types.ObjectId | string | null;
  supplierName?: string;
  priceHint?: number;
  purchaseProductId?: Types.ObjectId | null;
  status?: string;
  invoiceId?: Types.ObjectId | string | null;
  notes?: string;
  article?: string;
  color?: string;
  photoIds?: unknown;
}

export const ACTIVE_BASKET_REQUEST = {
  status: 'requested', deletedAt: null, invoiceId: null, paid: { $ne: true }, paidAt: null,
  invoiceNo: { $in: [null, ''] }, invoiceDate: null, receivedQty: { $not: { $gt: 0 } }, receivedAt: null, receivedTo: null,
};

@Injectable()
export class SupplyBasketLinksService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SupplyBasketLink.name) private readonly links: Model<SupplyBasketLink>,
    @InjectModel(SupplyBasket.name) private readonly baskets: Model<SupplyBasket>,
    private readonly products: ProductService,
  ) {}

  async onModuleInit() {
    await this.links.createIndexes();
  }

  async activeRequests(ids: Types.ObjectId[], session?: ClientSession): Promise<LinkedRequest[]> {
    if (!ids.length) return [];
    const db = this.connection.db!;
    const requests = await db.collection<LinkedRequest>('supplyrequests').find({ _id: { $in: ids }, ...ACTIVE_BASKET_REQUEST }, {
      session, projection: { num: 1, title: 1, qty: 1, unit: 1, materialId: 1, categoryId: 1, supplierId: 1, supplierName: 1, priceHint: 1, notes: 1, article: 1, color: 1, photoIds: 1, purchaseProductId: 1 },
    }).toArray();
    const refs = requests.map(request => `SupplyRequest:${String(request._id)}`);
    if (!refs.length) return requests;
    const moves = await db.collection('stockmovements').distinct('documentRef',
      { documentRef: { $in: refs }, type: 'in', deletedAt: null, cancelledAt: null }, { session });
    const received = new Set(moves);
    return requests.filter(request => !received.has(`SupplyRequest:${String(request._id)}`));
  }

  private async scopedIds(ids: Types.ObjectId[], scope: StockScope, session?: ClientSession) {
    if (!ids.length) return new Set<string>();
    const criteria = await docScopeMatch(this.connection, scope, session);
    const docs = await this.connection.db!.collection('supplyrequests')
      .find({ _id: { $in: ids }, ...criteria }, { session, projection: { _id: 1 } }).toArray();
    return new Set(docs.map(doc => String(doc._id)));
  }

  async assertScope(ids: Types.ObjectId[], scope: StockScope | null, session?: ClientSession) {
    if (scope && (await this.scopedIds(ids, scope, session)).size !== ids.length) {
      throw new ForbiddenException('В корзине есть заявки вне доступного склада');
    }
  }

  async byBasket(ids: Types.ObjectId[], session?: ClientSession) {
    const links = ids.length ? await this.links.find({ basketId: { $in: ids } }).session(session ?? null).lean().exec() : [];
    const active = new Map((await this.activeRequests(links.map(link => link._id), session)).map(request => [String(request._id), request]));
    const grouped = new Map<string, LinkedRequest[]>();
    for (const link of links) {
      const request = active.get(String(link._id));
      if (!request) continue;
      const key = String(link.basketId);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(request);
    }
    return grouped;
  }

  async visible(scope: StockScope | null, organizationId?: string | null) {
    const pipeline: PipelineStage[] = [{ $match: { state: 'draft', ...basketOrganizationFilter(organizationId) } }];
    if (scope) pipeline.push(
      { $lookup: { from: 'materials', localField: 'materialIds', foreignField: '_id', as: 'materials' } },
      { $match: { $nor: [{ materials: { $elemMatch: { $nor: [{ $and: [{ deletedAt: null }, scopeMatch(scope)] }] } } }],
        $expr: { $eq: [{ $size: '$materials' }, { $size: '$materialIds' }] } } },
      { $unset: 'materials' },
    );
    pipeline.push({ $sort: { updatedAt: -1, _id: -1 } });
    const baskets = await this.baskets.aggregate<BasketDocument>(pipeline).exec();
    const byBasket = await this.byBasket(baskets.map(basket => basket._id));
    if (!scope) return { baskets, byBasket };
    const ids = [...byBasket.values()].flatMap(rows => rows.map(row => row._id));
    const allowed = await this.scopedIds(ids, scope);
    return {
      baskets: baskets.filter(basket => (byBasket.get(String(basket._id)) ?? []).every(row => allowed.has(String(row._id)))),
      byBasket,
    };
  }

  private async orderOriginsByRequest(requestIds: string[], session?: ClientSession, activeOnly = false) {
    // Квитанции вне видимой страницы тоже могут сделать принадлежность неоднозначной.
    const sources = await this.baskets.find({ ...(activeOnly ? { state: { $ne: 'removed' } } : {}), $or: [{ 'orderReceipts.result.requestIds': { $in: requestIds } },
      { 'templateOrderReceipt.requestIds': { $in: requestIds } }, { 'orderDraftChanges.added.requestId': { $in: requestIds } }] }, {
      orderReceipts: 1, orderDraftChanges: 1, returnReceipts: 1, materialIds: 1, templateOrderReceipt: 1,
    }).session(session ?? null).lean().exec();
    const origins = new Map(requestIds.map(id => [id, [] as Array<{ id: string; packet: BasketOrderPacket }>]));
    for (const source of sources) {
      for (const packet of currentBasketOrderPackets(source)) {
        if (source.returnReceipts?.some(receipt => receipt.operationId === packet.operationId)) continue;
        const entry = { id: String(source._id), packet };
        for (const id of packet.requestIds) origins.get(id)?.push(entry);
      }
    }
    return origins;
  }

  async productSummaries(baskets: Array<{ productId?: Types.ObjectId | null }>, organizationId?: string | null) {
    const ids = [...new Set(baskets.flatMap(basket => basket.productId ? [String(basket.productId)] : []))]
      .map(id => new Types.ObjectId(id));
    const rows = ids.length ? await this.products.purchaseProducts(ids, organizationId) : [];
    return new Map(rows.map(row => [String(row._id), row]));
  }

  private async orderRows(packet: BasketOrderPacket, session?: ClientSession) {
    const ids = packet.requestIds.map(id => new Types.ObjectId(id));
    const db = this.connection.db!;
    const requests = await db.collection<LinkedRequest>('supplyrequests').find({
      _id: { $in: ids }, deletedAt: null, status: { $in: ['ordered', 'received'] },
    }, { session, projection: { num: 1, title: 1, qty: 1, unit: 1, materialId: 1, supplierId: 1, supplierName: 1,
      priceHint: 1, notes: 1, status: 1, invoiceId: 1, article: 1, color: 1, photoIds: 1, purchaseProductId: 1 } }).toArray();
    const linked = await this.links.exists({ _id: { $in: ids } }).session(session ?? null);
    if (linked || requests.length !== ids.length || requests.some(row => row.invoiceId && !packet.invoiceIds.includes(String(row.invoiceId)))) {
      throw new NotFoundException('Партия заказа больше не действует');
    }
    const byId = new Map(requests.map(row => [String(row._id), row]));
    return packet.requestIds.map(id => byId.get(id)!);
  }

  private async assertOrderScope(packet: BasketOrderPacket, rows: LinkedRequest[], scope: StockScope | null, session?: ClientSession) {
    if (!scope) return;
    await this.assertScope(rows.map(row => row._id), scope, session);
    const materialIds = [...new Set([...packet.materialIds, ...rows.flatMap(row => row.materialId ? [row.materialId] : [])].map(String))]
      .map(id => new Types.ObjectId(id));
    const count = await this.connection.db!.collection('materials')
      .countDocuments({ $and: [{ _id: { $in: materialIds }, deletedAt: null }, scopeMatch(scope)] }, { session });
    if (count !== materialIds.length) throw new ForbiddenException('В партии есть позиции вне доступного склада');
  }

  async orderView(basket: BasketDocument, operationId: string, scope: StockScope | null, money: boolean, organizationId?: string | null, showProduct = false) {
    const packets = currentBasketOrderPackets(basket).filter(packet => packet.operationId === operationId);
    if (packets.length !== 1 || basket.returnReceipts?.some(receipt => receipt.operationId === operationId)) {
      throw new NotFoundException('Партия заказа не найдена');
    }
    const [packet] = packets;
    const rows = await this.orderRows(packet);
    const origins = await this.orderOriginsByRequest(packet.requestIds, undefined, true);
    const isSource = rows.every(row => {
      const origin = chooseOrderOrigin(origins.get(String(row._id)) ?? [], row.invoiceId);
      return origin?.id === String(basket._id) && origin.packet.operationId === operationId;
    });
    if (!isSource) throw new NotFoundException('Партия заказа не найдена');
    await this.assertOrderScope(packet, rows, scope);
    const assignments = rows.map(row => ({ productId: row.purchaseProductId === undefined ? basket.productId : row.purchaseProductId }));
    const distinct = new Set(assignments.map(row => String(row.productId ?? '')));
    const [requests, products] = await Promise.all([this.present(rows, money), showProduct ? this.productSummaries(assignments, organizationId) : new Map()]);
    const product = distinct.size === 1 ? products.get(distinct.values().next().value!) : undefined;
    return { id: String(basket._id), operationId, name: basket.name?.trim() || 'Корзина',
      productId: product ? String(product._id) : null, ...(product ? { productName: product.name, productSku: product.sku } : {}),
      requests: requests.map((row, i) => {
        const assignment = products.get(String(assignments[i].productId));
        return { ...row, status: rows[i].status, ...(assignment ? { purchaseProduct: {
          id: String(assignment._id), name: assignment.name, sku: assignment.sku,
        } } : {}) };
      }) };
  }

  async invoiceBasketDraft(
    basketId: string, operationId: string, invoiceId: string, requestIds: string[],
    scope: StockScope | null, organizationId: string | null | undefined, session: ClientSession,
  ) {
    const basket = await this.baskets.findOne({ _id: oid(basketId, 'корзины'), state: { $ne: 'removed' },
      ...basketOrganizationFilter(organizationId) }).session(session).lean().exec();
    if (!basket) throw new NotFoundException('Исходная корзина не найдена');
    const packets = currentBasketOrderPackets(basket).filter(packet => packet.operationId === operationId);
    if (packets.length !== 1 || basket.returnReceipts?.some(receipt => receipt.operationId === operationId)
      || !packets[0].invoiceIds.includes(invoiceId)) {
      throw new ConflictException('Счёт больше не относится к этой операции корзины');
    }
    const [packet] = packets;
    const rows = await this.orderRows(packet, session);
    const actual = rows.filter(row => String(row.invoiceId) === invoiceId);
    const expected = new Set(requestIds);
    if (actual.length !== expected.size || actual.some(row => !expected.has(String(row._id)))) {
      throw new ConflictException('Состав счета изменился — обновите корзину');
    }
    await this.assertOrderScope(packet, rows, scope, session);
    await this.assertOrderOrigin(basket._id, packet, session);
    return basket;
  }

  private invoiceBasketDraftChange(
    basket: BasketDocument, operationId: string, removeIds: string[],
    added: Array<{ _id: Types.ObjectId; materialId: Types.ObjectId }>,
  ) {
    const previous = draftOrderChange(basket, operationId);
    const removed = new Set(removeIds);
    const originalRemoved = new Set(removed);
    const remaining = (previous?.added ?? []).filter(line => {
      originalRemoved.delete(line.requestId);
      return !removed.has(line.requestId);
    });
    return {
      operationId,
      added: [...remaining, ...added.map(row => ({ requestId: String(row._id), materialId: row.materialId }))],
      removedRequestIds: [...(previous?.removedRequestIds ?? []), ...originalRemoved],
      ...(previous?.adoptedInvoiceIds ? { adoptedInvoiceIds: previous.adoptedInvoiceIds } : {}),
    };
  }

  async writeInvoiceDraftSources(
    sources: Array<{ basket: BasketDocument; operationId: string; ids: string[] }>,
    removed: Set<string>, added: Array<{ _id: Types.ObjectId; materialId: Types.ObjectId }>, actor: string, session: ClientSession,
  ) {
    const batches = new Map<string, { basket: BasketDocument; changes: ReturnType<SupplyBasketLinksService['invoiceBasketDraftChange']>[] }>();
    for (const { basket, operationId, ids } of sources) {
      const selected = ids.filter(id => removed.has(id));
      if (!selected.length && !added.length) continue;
      const key = String(basket._id);
      const batch = batches.get(key) ?? { basket, changes: [] };
      batch.changes.push(this.invoiceBasketDraftChange(basket, operationId, selected, added));
      batches.set(key, batch);
    }
    for (const { basket, changes } of batches.values()) {
      const operations = new Set(changes.map(change => change.operationId));
      const result = await this.baskets.updateOne({ _id: basket._id, revision: basket.revision },
        { $set: { orderDraftChanges: [...(basket.orderDraftChanges ?? []).filter(entry => !operations.has(entry.operationId)), ...changes],
          updatedBy: oid(actor, 'сотрудника') }, $inc: { revision: 1 } }, { session }).exec();
      if (result.modifiedCount !== 1) throw new ConflictException('Корзина изменилась — обновите карточку');
    }
  }

  async writeInvoiceBasketDraft(
    basket: BasketDocument, operationId: string, removeIds: string[],
    added: Array<{ _id: Types.ObjectId; materialId: Types.ObjectId }>, actor: string, session: ClientSession,
  ) {
    await this.writeInvoiceDraftSources([{ basket, operationId, ids: removeIds }], new Set(removeIds), added, actor, session);
  }

  async invoiceDraftSources(
    invoiceId: string, ids: string[], scope: StockScope | null, organizationId: string | null | undefined, session: ClientSession,
  ) {
    const candidates = await this.orderOriginsByRequest(ids, session);
    const groups = new Map<string, { basketId: string; operationId: string; ids: string[] }>();
    for (const id of ids) {
      const entries = candidates.get(id) ?? [];
      const origin = chooseOrderOrigin(entries, invoiceId);
      if (!origin?.packet.invoiceIds.includes(invoiceId)) throw new ConflictException('Исходную корзину позиции не удалось подтвердить');
      const { operationId } = origin.packet;
      const key = `${origin.id}:${operationId}`;
      const group = groups.get(key) ?? { basketId: origin.id, operationId, ids: [] };
      group.ids.push(id);
      groups.set(key, group);
    }
    const sources: Array<{ basket: BasketDocument; operationId: string; ids: string[] }> = [];
    for (const { basketId, operationId, ids: groupIds } of groups.values()) {
      const basket = await this.invoiceBasketDraft(basketId, operationId, invoiceId, groupIds, scope, organizationId, session);
      sources.push({ basket, operationId, ids: groupIds });
    }
    return sources;
  }

  async basketMergeOrigins(
    invoiceId: string, ids: string[], scope: StockScope | null, organizationId?: string | null, session?: ClientSession, exactGroup = true,
  ) {
    const candidates = await this.orderOriginsByRequest(ids, session);
    const groups = new Map<string, { id: string; packet: BasketOrderPacket; requestIds: string[] }>();
    for (const id of ids) {
      const origin = chooseOrderOrigin(candidates.get(id) ?? [], invoiceId);
      if (!origin?.packet.invoiceIds.includes(invoiceId)) throw new ConflictException('Исходную корзину позиции не удалось подтвердить');
      const key = `${origin.id}:${origin.packet.operationId}`;
      if (!groups.has(key)) groups.set(key, { ...origin, requestIds: [] });
      groups.get(key)!.requestIds.push(id);
    }
    const output: Array<{ basket: BasketDocument; operationId: string }> = [];
    for (const { id, packet, requestIds } of groups.values()) {
      const basket = await this.baskets.findOne({ _id: oid(id, 'корзины'), state: { $ne: 'removed' },
        ...basketOrganizationFilter(organizationId) }).session(session ?? null).lean().exec();
      if (!basket) throw new ForbiddenException('Исходная корзина недоступна');
      const rows = await this.orderRows(packet, session);
      if (scope) {
        const linked = (await this.byBasket([basket._id], session)).get(String(basket._id)) ?? [];
        await this.assertOrderScope({ ...packet, materialIds: [...(basket.materialIds ?? []), ...packet.materialIds] },
          [...rows, ...linked], scope, session);
      }
      const actual = rows.filter(row => String(row.invoiceId) === invoiceId);
      if (exactGroup ? actual.length !== requestIds.length || actual.some(row => !requestIds.includes(String(row._id)))
        : requestIds.some(id => !actual.some(row => String(row._id) === id))) {
        throw new ConflictException('Состав группы изменился — обновите доску');
      }
      output.push({ basket, operationId: packet.operationId });
    }
    return output;
  }

  /** Для переноса достаточно действующей операции заказа. Возможность вернуть всю
   * партию не требуется: у отдельных заявок уже мог появиться поставщик. */
  async orderedInvoiceSource(
    basketId: string, operationId: string, requestIds: string[], scope: StockScope | null,
    organizationId: string | null | undefined, session: ClientSession, replayInvoiceId?: string,
  ) {
    const basket = await this.baskets.findOne({ _id: oid(basketId, 'корзины'), state: { $ne: 'removed' },
      ...basketOrganizationFilter(organizationId) }).session(session).lean().exec();
    if (!basket) throw new ForbiddenException('Исходная корзина недоступна');
    const packets = currentBasketOrderPackets(basket).filter(packet => packet.operationId === operationId);
    if (packets.length !== 1 || basket.returnReceipts?.some(receipt => receipt.operationId === operationId)
      || requestIds.some(id => !packets[0].requestIds.includes(id))) {
      throw new ConflictException('Исходная операция или её состав изменились — обновите доску');
    }
    const [packet] = packets;
    const rows = await this.orderRows(packet, session);
    const selected = new Set(requestIds);
    if (rows.some(row => selected.has(String(row._id)) && (row.status !== 'ordered'
      || (replayInvoiceId ? String(row.invoiceId) !== replayInvoiceId : row.invoiceId != null)))) {
      throw new ConflictException('Позиции уже перемещены или перестали быть заказанными');
    }
    if (scope) {
      const linked = (await this.byBasket([basket._id], session)).get(String(basket._id)) ?? [];
      await this.assertOrderScope({ ...packet, materialIds: [...(basket.materialIds ?? []), ...packet.materialIds] },
        [...rows, ...linked], scope, session);
    }
    await this.assertOrderOrigin(basket._id, packet, session);
    return { basket, operationId };
  }

  async markBasketInvoiceMerge(
    source: { basket: BasketDocument; operationId: string }, targets: Array<{ basket: BasketDocument; operationId: string }>,
    targetInvoiceId: string, actor: string, session: ClientSession,
  ) {
    return this.markInvoiceMergeOrigins([source, ...targets], actor, session, { source, targetInvoiceId });
  }

  async markTargetBasketInvoiceMerge(
    targets: Array<{ basket: BasketDocument; operationId: string }>, actor: string, session: ClientSession, claimedBasketId?: string,
  ) {
    return this.markInvoiceMergeOrigins(targets, actor, session, undefined, claimedBasketId);
  }

  private async markInvoiceMergeOrigins(
    origins: Array<{ basket: BasketDocument; operationId: string }>, actor: string, session: ClientSession,
    moved?: { source: { basket: BasketDocument; operationId: string }; targetInvoiceId: string }, claimedBasketId?: string,
  ) {
    const changes = new Map<string, { basket: BasketDocument; next: NonNullable<SupplyBasket['orderDraftChanges']> }>();
    for (const origin of origins) {
      const { basket, operationId } = origin;
      const key = String(basket._id);
      if (!changes.has(key)) changes.set(key, { basket, next: [...(basket.orderDraftChanges ?? [])] });
      const { next } = changes.get(key)!;
      const index = next.findIndex(entry => entry.operationId === operationId);
      const change = next[index] ?? { operationId, added: [], removedRequestIds: [] };
      const result = moved && origin === moved.source
        ? { ...change, adoptedInvoiceIds: [...new Set([...(change.adoptedInvoiceIds ?? []), moved.targetInvoiceId])] } : change;
      if (index < 0) next.push(result);
      else next[index] = result;
    }
    for (const { basket, next } of changes.values()) {
      const result = await this.baskets.updateOne({ _id: basket._id, revision: basket.revision }, {
        $set: { orderDraftChanges: next, updatedBy: oid(actor, 'сотрудника') },
        ...(String(basket._id) !== claimedBasketId ? { $inc: { revision: 1 } } : {}),
      }, { session }).exec();
      if (!result.matchedCount) throw new ConflictException('Корзина изменилась — обновите доску');
    }
  }

  private async returnLineBasket(id: string, scope: StockScope | null, organizationId: string | null | undefined, session: ClientSession) {
    const basket = await this.baskets.findOne({ _id: oid(id, 'корзины'), state: { $ne: 'removed' },
      ...basketOrganizationFilter(organizationId) }).session(session).lean().exec();
    if (!basket) throw new ForbiddenException('Корзина назначения недоступна');
    const linked = (await this.byBasket([basket._id], session)).get(String(basket._id)) ?? [];
    await this.assertOrderScope({ operationId: '', requestIds: [], invoiceIds: [], materialIds: basket.materialIds }, linked, scope, session);
    return { basket, linked };
  }

  async assertReturnedLinesVisible(basketId: string, requestIds: string[], scope: StockScope | null,
    organizationId: string | null | undefined, session: ClientSession) {
    await this.returnLineBasket(basketId, scope, organizationId, session);
    await this.assertScope(requestIds.map(id => oid(id, 'заявки')), scope, session);
  }

  async placeReturnedInvoiceLines(source: { basket: BasketDocument; operationId: string }, chosen: string[], actor: string,
    scope: StockScope | null, organizationId: string | null | undefined, session: ClientSession,
    targetBasketId?: string, targetRevision?: number) {
    const target = await this.returnLineBasket(targetBasketId || String(source.basket._id), scope, organizationId, session);
    const same = target.basket._id.equals(source.basket._id);
    if (targetBasketId && (target.basket.revision !== targetRevision || target.basket.state !== 'draft')) {
      throw new ConflictException('Корзина назначения изменилась — обновите доску');
    }
    // Закрытая корзина хранит квитанции заказа. Возвращать в неё строки нельзя.
    const fresh = !targetBasketId && (target.basket.state !== 'draft' || (!target.basket.rows.length && !target.linked.length));
    const ids = chosen.map(id => oid(id, 'заявки'));
    if (!same && String(target.basket.salesOrderLineId ?? '') !== String(source.basket.salesOrderLineId ?? '')) {
      throw new ConflictException('Корзина назначения относится к другому заказу');
    }
    const targetProduct = String(target.basket.productId ?? '');
    if (!same && targetProduct !== String(source.basket.productId ?? '')) {
      const valid = !source.basket.salesOrderLineId && await this.connection.db!.collection('supplyrequests').countDocuments({
        _id: { $in: ids }, purchaseProductId: target.basket.productId ?? { $exists: true },
      }, { session }) === ids.length;
      if (!valid) throw new ConflictException('У выбранных заявок другое назначение изделия');
    }
    if ((await this.membership(ids, session)).length) throw new ConflictException('Заявки уже находятся в корзине — обновите доску');
    const previous = draftOrderChange(source.basket, source.operationId);
    const changes = (source.basket.orderDraftChanges ?? []).filter(entry => entry.operationId !== source.operationId);
    changes.push({ operationId: source.operationId, added: previous?.added ?? [],
      ...(previous?.adoptedInvoiceIds ? { adoptedInvoiceIds: previous.adoptedInvoiceIds } : {}),
      removedRequestIds: [...new Set([...(previous?.removedRequestIds ?? []), ...chosen])] });
    const updatedBy = oid(actor, 'сотрудника');
    const changed = await this.baskets.updateOne({ _id: source.basket._id, revision: source.basket.revision }, {
      $set: { orderDraftChanges: changes, updatedBy, ...(fresh ? { state: 'submitted' } : {}) }, $inc: { revision: 1 },
    }, { session }).exec();
    if (!changed.matchedCount) throw new ConflictException('Исходная корзина изменилась — обновите доску');
    const destinationId = fresh ? new Types.ObjectId() : target.basket._id;
    if (fresh) {
      const { productId, salesOrderLineId, organizationId: owner } = source.basket;
      await this.baskets.create([{ _id: destinationId, state: 'draft', revision: 1, rows: [], materialIds: [],
        createdBy: updatedBy, updatedBy, productId, salesOrderLineId,
        organizationId: owner ?? (organizationId ? oid(organizationId, 'организации') : undefined) }], { session });
    } else if (!same) {
      const received = await this.baskets.updateOne({ _id: target.basket._id, revision: target.basket.revision, state: 'draft' }, {
        $set: { updatedBy }, $inc: { revision: 1 },
      }, { session }).exec();
      if (!received.matchedCount) throw new ConflictException('Корзина назначения изменилась — обновите доску');
    }
    await this.transfer(ids, undefined, destinationId, session);
    return { basketId: String(destinationId), revision: fresh ? 1 : target.basket.revision + 1 };
  }

  async invoiceOrigin(invoiceId: string, requestIds: string[], scope: StockScope | null, organizationId?: string | null) {
    if (!requestIds.length) return undefined;
    const baskets = await this.baskets.find({ state: { $ne: 'removed' },
      $or: [{ 'orderReceipts.result.requestIds': { $in: requestIds } }, { 'templateOrderReceipt.requestIds': { $in: requestIds } }, { 'orderDraftChanges.added.requestId': { $in: requestIds } }],
    }, { organizationId: 1, materialIds: 1, orderReceipts: 1, orderDraftChanges: 1, templateOrderReceipt: 1, returnReceipts: 1 }).lean().exec();
    const ids = new Set(requestIds);
    const candidates = baskets.flatMap(basket => currentBasketOrderPackets(basket)
      .filter(packet => !basket.returnReceipts?.some(receipt => receipt.operationId === packet.operationId)
        && packet.requestIds.some(id => ids.has(id)))
      .map(packet => ({ basket, packet })));
    if (candidates.length !== 1) return undefined;
    const [{ basket, packet }] = candidates;
    if (!packet.invoiceIds.includes(invoiceId) || !requestIds.every(id => packet.requestIds.includes(id))
      || (organizationId && basket.organizationId && String(basket.organizationId) !== organizationId)) return undefined;
    try {
      const rows = await this.orderRows(packet);
      await this.assertOrderScope(packet, rows, scope);
      const current = rows.filter(row => String(row.invoiceId) === invoiceId);
      if (current.length !== requestIds.length || !current.every(row => ids.has(String(row._id)))) return undefined;
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof NotFoundException) return undefined;
      throw error;
    }
    return { kind: 'order' as const, basketId: String(basket._id), operationId: packet.operationId };
  }

  async orderOrigins(rows: Array<{ _id?: unknown; invoiceId?: unknown; supplierId?: unknown; status?: unknown; paid?: unknown; purchaseProductId?: Types.ObjectId | null }>,
    scope: StockScope | null, organizationId?: string | null, allowReturn = false, showProduct = false) {
    const matching = new Map(rows.filter(row => row.status === 'ordered').map(row => [String(row._id), row]));
    const ids = [...matching.keys()];
    const output = new Map<string, { id: string; operationId: string; name: string; requestCount: number; productId?: string; productName?: string; productSku?: string; canReturn: boolean; returnWithDetach?: BasketDetachPreview; returnBlockedReason?: string }>();
    if (!ids.length) return output;
    const baskets = await this.baskets.find({ state: { $ne: 'removed' }, ...basketOrganizationFilter(organizationId),
      $or: [{ 'orderReceipts.result.requestIds': { $in: ids } }, { 'templateOrderReceipt.requestIds': { $in: ids } }, { 'orderDraftChanges.added.requestId': { $in: ids } }] },
    { state: 1, name: 1, productId: 1, materialIds: 1, orderReceipts: 1, orderDraftChanges: 1, templateOrderReceipt: 1, returnReceipts: 1 }).lean().exec();
    const candidates = baskets.flatMap(basket => currentBasketOrderPackets(basket)
      .filter(packet => !basket.returnReceipts?.some(receipt => receipt.operationId === packet.operationId))
      .map(packet => ({ basket, packet, matches: packet.requestIds.filter(id => matching.has(id)) }))
      .filter(entry => entry.matches.length));
    if (!candidates.length) return output;
    let visible = candidates;
    if (scope) {
      const byBasket = await this.byBasket(baskets.map(basket => basket._id));
      const requestIds = [...new Set(candidates.flatMap(({ basket, packet }) => [
        ...packet.requestIds, ...(byBasket.get(String(basket._id)) ?? []).map(row => String(row._id)),
      ]))].map(id => new Types.ObjectId(id));
      const materialIds = [...new Set(candidates.flatMap(({ basket, packet }) => [...basket.materialIds, ...packet.materialIds].map(String)))]
        .map(id => new Types.ObjectId(id));
      const [allowed, materials] = await Promise.all([
        this.scopedIds(requestIds, scope),
        this.connection.db!.collection('materials').find({ $and: [{ _id: { $in: materialIds }, deletedAt: null }, scopeMatch(scope)] },
          { projection: { _id: 1 } }).toArray(),
      ]);
      const knownMaterials = new Set(materials.map(doc => String(doc._id)));
      visible = candidates.filter(({ basket, packet }) => packet.requestIds.every(id => allowed.has(id))
        && (byBasket.get(String(basket._id)) ?? []).every(row => allowed.has(String(row._id)))
        && [...basket.materialIds, ...packet.materialIds].every(id => knownMaterials.has(String(id))));
    }
    const toCheck = allowReturn ? visible.filter(({ basket, packet, matches }) => !draftOrderChange(basket, packet.operationId) && basket.state !== 'removed' && matches.some(id => !matching.get(id)?.paid)) : [];
    const checkedIds = [...new Set(toCheck.flatMap(({ packet }) => packet.requestIds))];
    const [facts, linked, allOrigins] = toCheck.length ? await Promise.all([
      readBasketReturnFacts(this.connection.db!, toCheck.map(({ packet }) => packet)),
      this.links.find({ _id: { $in: checkedIds.map(id => new Types.ObjectId(id)) } }, { _id: 1 }).lean().exec(),
      this.orderOriginsByRequest(checkedIds),
    ]) : [null, [], null];
    const products = showProduct ? await this.productSummaries([
      ...visible.map(({ basket }) => basket), ...rows.map(row => ({ productId: row.purchaseProductId })),
    ], organizationId) : new Map();
    const knownLinks = new Set(linked.map(link => String(link._id)));
    const byRequest = new Map<string, typeof visible>();
    for (const entry of visible) for (const id of entry.matches) {
      if (!byRequest.has(id)) byRequest.set(id, []);
      byRequest.get(id)!.push(entry);
    }
    const allowed = new Map<string, { canReturn: boolean; returnWithDetach?: BasketDetachPreview; returnBlockedReason?: string }>();
    for (const [id, entries] of byRequest) {
      const row = matching.get(id);
      const owner = chooseOrderOrigin(entries, row?.invoiceId);
      if (!owner) continue;
      const { basket, packet } = owner;
      const key = `${String(basket._id)}:${packet.operationId}`;
      if (draftOrderChange(basket, packet.operationId)) {
        allowed.set(key, { canReturn: false, returnBlockedReason: DRAFT_BASKET_RETURN_BLOCK });
      } else if (!allowed.has(key)) {
        const ready = basket.state !== 'removed' && facts !== null && allOrigins !== null && packet.requestIds.every(requestId => {
          const origin = chooseOrderOrigin(allOrigins.get(requestId) ?? [], facts.requests.get(requestId)?.invoiceId);
          return !knownLinks.has(requestId) && origin?.id === String(basket._id) && origin.packet.operationId === packet.operationId;
        });
        const canReturn = ready && !basketReturnBlocker(packet, facts);
        const returnWithDetach = ready && !canReturn ? basketDetachPreview(packet, facts) : undefined;
        const returnBlockedReason = ready && !canReturn && !returnWithDetach
          ? basketDetachHistoryBlocker(packet, facts) || 'Состав партии или счета не позволяет безопасно вернуть корзину'
          : undefined;
        allowed.set(key, { canReturn, ...(returnWithDetach ? { returnWithDetach } : {}),
          ...(returnBlockedReason ? { returnBlockedReason } : {}) });
      }
      const productId = row?.purchaseProductId === undefined ? basket.productId : row.purchaseProductId;
      const product = products.get(String(productId));
      output.set(id, { id: String(basket._id), operationId: packet.operationId,
        name: typeof basket.name === 'string' && basket.name.trim() ? basket.name.trim() : 'Корзина',
        ...(product ? { productId: String(product._id), productName: product.name, productSku: product.sku } : {}),
        requestCount: packet.requestIds.length, ...(row?.paid ? { canReturn: false } : allowed.get(key)!) });
    }
    return output;
  }

  async assertOrderOrigin(basketId: Types.ObjectId, packet: BasketOrderPacket, session: ClientSession) {
    const { requestIds, operationId } = packet;
    const origins = await this.orderOriginsByRequest(requestIds, session);
    const matches = (id: string, invoiceId?: unknown) => {
      const origin = chooseOrderOrigin(origins.get(id) ?? [], invoiceId);
      return origin?.id === String(basketId) && origin.packet.operationId === operationId;
    };
    if (requestIds.every(id => matches(id))) return;
    const docs = await this.connection.db!.collection('supplyrequests').find({ _id: { $in: requestIds.map(id => new Types.ObjectId(id)) } },
      { session, projection: { invoiceId: 1 } }).toArray();
    if (docs.length === requestIds.length && docs.every(doc => matches(String(doc._id), doc.invoiceId))) return;
    throw new ConflictException('Исходную корзину для всех заявок не удалось однозначно определить');
  }

  async present(rows: LinkedRequest[], money: boolean, details?: Promise<Map<string, BasketLineDetails>>) {
    const suppliers = [...new Set(rows.map(row => String(row.supplierId ?? '').toLowerCase()).filter(id => Types.ObjectId.isValid(id)))];
    const db = this.connection.db!;
    const [orgs, lineDetails] = await Promise.all([
      suppliers.length ? db.collection('organizations').find({
        _id: { $in: suppliers.map(id => new Types.ObjectId(id)) },
      }, { projection: { name: 1, shortName: 1 } }).toArray() : [],
      details ?? loadBasketLineDetails(db, rows).then(result => result.byRequest),
    ]);
    const names = new Map(orgs.map(org => [String(org._id), org.shortName || org.name]));
    return rows.map(({ _id, num, title, qty, unit, materialId, supplierId, supplierName, priceHint, notes }) => ({
      id: String(_id), num, title, qty, unit, ...lineDetails.get(String(_id)), cuttingLocked: hasStoredCutting(notes), supplierId: supplierId ? String(supplierId).toLowerCase() : null,
      ...(materialId ? { materialId: String(materialId) } : {}),
      supplierName: names.get(String(supplierId).toLowerCase()) || supplierName || null, ...(money && priceHint !== undefined ? { priceHint } : {}),
    }));
  }

  async claimActiveMoveRows(ids: Types.ObjectId[], session: ClientSession) {
    if (!ids.length) return;
    const result = await this.connection.db!.collection('supplyrequests').updateMany({ _id: { $in: ids }, ...ACTIVE_BASKET_REQUEST },
      { $inc: { basketPlacementVersion: 1 } }, { session });
    if (result.matchedCount !== ids.length) throw new ConflictException('Позиции уже переместили — обновите доску');
  }

  async freeInvoiceRequestIds(ids: Types.ObjectId[], session?: ClientSession) {
    if (!ids.length) return new Set<string>();
    const strings = ids.map(String);
    const memberships = await this.links.find({ _id: { $in: ids } }).select('_id').session(session ?? null).lean().exec();
    const linked = new Set(memberships.map(row => String(row._id)));
    // Сырые ссылки учитываются и в повреждённых квитанциях, и в удалённых корзинах.
    const keys = [...strings, ...ids];
    const baskets = await this.baskets.find({ $or: [
      { 'orderReceipts.result.requestIds': { $in: keys } },
      { 'orderReceipts.linkedRequestIds': { $in: keys } },
      { 'templateOrderReceipt.requestIds': { $in: keys } },
      { 'orderDraftChanges.added.requestId': { $in: keys } },
    ] }, { orderReceipts: 1, templateOrderReceipt: 1, orderDraftChanges: 1, returnReceipts: 1, materialIds: 1 })
      .session(session ?? null).lean().exec();
    for (const basket of baskets) {
      for (const id of unreleasedBasketOrderIds(basket)) linked.add(id);
    }
    return new Set(strings.filter(id => !linked.has(id)));
  }

  async assertFreeInvoiceRequests(ids: Types.ObjectId[], session: ClientSession) {
    if ((await this.freeInvoiceRequestIds(ids, session)).size !== ids.length) {
      throw new ConflictException('Часть позиций относится к корзине — переносите её с доски');
    }
  }

  membership(ids: Types.ObjectId[], session: ClientSession) {
    return this.links.find({ _id: { $in: ids } }).session(session).lean().exec();
  }

  async transfer(ids: Types.ObjectId[], source: Types.ObjectId | undefined, target: Types.ObjectId | undefined, session: ClientSession) {
    if (!source && target) {
      await this.links.insertMany(ids.map(_id => ({ _id, basketId: target })), { session });
      return;
    }
    const filter = { _id: { $in: ids }, basketId: source };
    const changed = target ? (await this.links.updateMany(filter, { $set: { basketId: target } }, { session })).modifiedCount
      : (await this.links.deleteMany(filter, { session })).deletedCount;
    if (changed !== ids.length) throw new ConflictException('Позиции уже переместили — обновите доску');
  }

  async release(basketId: Types.ObjectId, session: ClientSession) {
    await this.links.deleteMany({ basketId }, { session });
  }
}
