import { ConflictException, ForbiddenException, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { type ClientSession, Connection, Model, type PipelineStage, Types } from 'mongoose';
import { scopeMatch, type StockScope } from '../../common/stock-scope';
import { docScopeMatch } from '../../common/supply-scope';
import { oid } from '../../common/list-query';
import { SupplyBasketLink } from './supply-basket-link.schema';
import { SupplyBasket } from './supply-basket.schema';
import { hasStoredCutting } from './template-cutting';
import { type BasketDetachPreview, type BasketOrderPacket, basketDetachHistoryBlocker, basketDetachPreview, basketOrderPackets, basketReturnBlocker, chooseOrderOrigin, readBasketReturnFacts } from './basket-order-origin';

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
  notes?: string;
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
  ) {}

  async onModuleInit() {
    await this.links.createIndexes();
  }

  async activeRequests(ids: Types.ObjectId[], session?: ClientSession): Promise<LinkedRequest[]> {
    if (!ids.length) return [];
    const db = this.connection.db!;
    const requests = await db.collection<LinkedRequest>('supplyrequests').find({ _id: { $in: ids }, ...ACTIVE_BASKET_REQUEST }, {
      session, projection: { num: 1, title: 1, qty: 1, unit: 1, materialId: 1, categoryId: 1, supplierId: 1, supplierName: 1, priceHint: 1, notes: 1 },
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

  private async orderOriginsByRequest(requestIds: string[], session?: ClientSession) {
    // Квитанции вне видимой страницы тоже могут сделать принадлежность неоднозначной.
    const sources = await this.baskets.find({ $or: [{ 'orderReceipts.result.requestIds': { $in: requestIds } },
      { 'templateOrderReceipt.requestIds': { $in: requestIds } }] }, {
      orderReceipts: 1, returnReceipts: 1, materialIds: 1, templateOrderReceipt: 1,
    }).session(session ?? null).lean().exec();
    const origins = new Map(requestIds.map(id => [id, [] as Array<{ id: string; packet: BasketOrderPacket }>]));
    for (const source of sources) {
      for (const packet of basketOrderPackets(source)) {
        if (source.returnReceipts?.some(receipt => receipt.operationId === packet.operationId)) continue;
        const entry = { id: String(source._id), packet };
        for (const id of packet.requestIds) origins.get(id)?.push(entry);
      }
    }
    return origins;
  }

  async orderOrigins(rows: Array<{ _id?: unknown; invoiceId?: unknown; supplierId?: unknown; status?: unknown; paid?: unknown }>,
    scope: StockScope | null, organizationId?: string | null, allowReturn = false) {
    const matching = new Map(rows.filter(row => row.status === 'ordered').map(row => [String(row._id), row]));
    const ids = [...matching.keys()];
    const output = new Map<string, { id: string; operationId: string; name: string; requestCount: number; canReturn: boolean; returnWithDetach?: BasketDetachPreview; returnBlockedReason?: string }>();
    if (!ids.length) return output;
    const baskets = await this.baskets.find({ ...basketOrganizationFilter(organizationId),
      $or: [{ 'orderReceipts.result.requestIds': { $in: ids } }, { 'templateOrderReceipt.requestIds': { $in: ids } }] },
    { state: 1, name: 1, materialIds: 1, orderReceipts: 1, templateOrderReceipt: 1, returnReceipts: 1 }).lean().exec();
    const candidates = baskets.flatMap(basket => basketOrderPackets(basket)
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
    const toCheck = allowReturn ? visible.filter(({ basket, matches }) => basket.state !== 'removed' && matches.some(id => !matching.get(id)?.paid)) : [];
    const checkedIds = [...new Set(toCheck.flatMap(({ packet }) => packet.requestIds))];
    const [facts, linked, allOrigins] = toCheck.length ? await Promise.all([
      readBasketReturnFacts(this.connection.db!, toCheck.map(({ packet }) => packet)),
      this.links.find({ _id: { $in: checkedIds.map(id => new Types.ObjectId(id)) } }, { _id: 1 }).lean().exec(),
      this.orderOriginsByRequest(checkedIds),
    ]) : [null, [], null];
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
      if (!allowed.has(key)) {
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
      output.set(id, { id: String(basket._id), operationId: packet.operationId,
        name: typeof basket.name === 'string' && basket.name.trim() ? basket.name.trim() : 'Корзина',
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

  async present(rows: LinkedRequest[], money: boolean) {
    const suppliers = [...new Set(rows.map(row => String(row.supplierId ?? '').toLowerCase()).filter(id => Types.ObjectId.isValid(id)))];
    const orgs = suppliers.length ? await this.connection.db!.collection('organizations').find({
      _id: { $in: suppliers.map(id => new Types.ObjectId(id)) },
    }, { projection: { name: 1, shortName: 1 } }).toArray() : [];
    const names = new Map(orgs.map(org => [String(org._id), org.shortName || org.name]));
    return rows.map(({ _id, num, title, qty, unit, materialId, supplierId, supplierName, priceHint, notes }) => ({
      id: String(_id), num, title, qty, unit, cuttingLocked: hasStoredCutting(notes), supplierId: supplierId ? String(supplierId).toLowerCase() : null,
      ...(materialId ? { materialId: String(materialId) } : {}),
      supplierName: names.get(String(supplierId).toLowerCase()) || supplierName || null, ...(money && priceHint !== undefined ? { priceHint } : {}),
    }));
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
