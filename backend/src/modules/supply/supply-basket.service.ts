import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { type ClientSession, Connection, Model, Types } from 'mongoose';
import { oid } from '../../common/list-query';
import { currentBasketName, loadBasketLineDetails, type BasketLineDetails } from '../../common/catalog/purchase-line-details';
import { scopeMatch, type StockScope } from '../../common/stock-scope';
import { MAX_BASKET_QTY, type BasketRequestMoveDto, type BasketRowDto, type CreateBasketDto, type OrderBasketDto, type OrderBasketResultDto, type ReturnBasketDetachInvoiceDto, type SubmitBasketDto, type UpdateBasketDto } from './dto-baskets';
import { basketOrganizationFilter, type BasketDocument as Basket, type LinkedRequest, SupplyBasketLinksService } from './supply-basket-links.service';
import { SupplyBasket, type StoredBasketRow } from './supply-basket.schema';
import { ProductService } from '../product';
import { SupplyBasketOrderWriter } from './supply-basket-order.writer';
import { basketOrderPackets, draftOrderChange, DRAFT_BASKET_RETURN_BLOCK } from './basket-order-origin';
import { AuditService } from '../audit/audit.service';
import { SupplyService } from './supply.service';

const conflict = () => new ConflictException('Корзина изменилась или уже отправлена — обновите её');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function normalizedRows(rows: BasketRowDto[]): BasketRowDto[] {
  return rows.map(({ materialId, qty, name, article, unit, category, type, grade, supplierId, supplierName, orderLengthM, pipe, note }) => ({
    materialId: materialId.toLowerCase(), qty, name, article, unit, category, type, grade,
    supplierId: supplierId?.toLowerCase() ?? null, supplierName, orderLengthM,
    pipe: pipe ? { unitMode: pipe.unitMode, lengthM: pipe.lengthM, material: pipe.material } : pipe,
    note,
  }));
}

// Квитанции защищают повтор команды. Пустая корзина больше не является местом назначения.
function emptied(basket: Basket) {
  const submitted = basketOrderPackets(basket).some(packet =>
    !basket.returnReceipts?.some(receipt => receipt.operationId === packet.operationId));
  return { state: submitted ? 'submitted' as const : 'removed' as const, rows: [], materialIds: [], name: null,
    ...(submitted ? {} : { productId: null, salesOrderLineId: null, templateId: null }) };
}

/** Строки с разной длиной остаются в черновике, но дают одну заявку на материал. */
function basketOrder(rows: BasketRowDto[]) {
  const result = new Map<string, { qty: number; supplierId?: string }>();
  for (const row of rows) {
    const previous = result.get(row.materialId);
    const supplierId = row.supplierId ?? undefined;
    if (previous && previous.supplierId !== supplierId) {
      throw new BadRequestException('Для одной позиции укажите одного поставщика или разделите корзину');
    }
    const qty = (previous?.qty ?? 0) + row.qty;
    if (Number(qty.toPrecision(15)) > MAX_BASKET_QTY) {
      throw new BadRequestException('Разделите корзину: общее количество одной позиции слишком велико');
    }
    result.set(row.materialId, { qty, supplierId });
  }
  return result;
}

function preserveRowProducts(rows: BasketRowDto[], previous: StoredBasketRow[]): StoredBasketRow[] {
  const saved = new Map(previous.flatMap(row => row.rowId ? [[row.rowId, row] as const] : []));
  const keptIds = new Set(rows.flatMap(row => row.rowId ? [row.rowId.toLowerCase()] : []));
  const protectedMaterials = new Set([...saved.entries()].filter(([id]) => !keptIds.has(id)).map(([, row]) => row.materialId));
  const used = new Set<string>();
  const normalized = normalizedRows(rows);
  return normalized.map((row, i) => {
    const key = rows[i].rowId?.toLowerCase();
    if (!key) {
      if (protectedMaterials.has(row.materialId)) throw new ConflictException('Обновите корзину, чтобы сохранить назначение изделия');
      return row;
    }
    const from = saved.get(key);
    if (!from || used.has(key) || from.materialId !== row.materialId) throw conflict();
    used.add(key);
    return { ...row, rowId: key, purchaseProductId: from.purchaseProductId };
  });
}

function basketMaterialIds(rows: BasketRowDto[]) {
  return [...new Set(rows.map(row => row.materialId))].map(id => new Types.ObjectId(id));
}

function normalizedItems(items: SubmitBasketDto['items']) {
  return items.map(line => ({ materialId: line.materialId.toLowerCase(), qty: line.qty,
    supplierId: line.supplierId?.toLowerCase(), note: line.note?.trim() || undefined }));
}

function assertOrderItems(rows: BasketRowDto[], items: ReturnType<typeof normalizedItems>) {
  const byMaterial = basketOrder(rows);
  if (items.length !== byMaterial.size || new Set(items.map(item => item.materialId)).size !== items.length || items.some(item => {
    const expected = byMaterial.get(item.materialId);
    return !expected || item.qty !== Number(expected.qty.toPrecision(15)) || item.supplierId !== expected.supplierId;
  })) throw new BadRequestException('Строки отправки не совпадают с сохранённой корзиной');
}

@Injectable()
export class SupplyBasketService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SupplyBasket.name) private readonly model: Model<SupplyBasket>,
    private readonly supply: SupplyService,
    private readonly orderWriter: SupplyBasketOrderWriter,
    private readonly links: SupplyBasketLinksService,
    private readonly products: ProductService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    // В production autoIndex отключён; создаём только индекс новой служебной коллекции.
    await this.model.createIndexes();
  }

  private present(basket: Basket, details?: Map<string, BasketLineDetails>, linkedRequests: Awaited<ReturnType<SupplyBasketLinksService['present']>> = [],
    product?: { _id: Types.ObjectId; name?: string; sku?: string }) {
    const { _id, state, rows, revision, createdAt, updatedAt, createdBy, updatedBy, name, templateId, templateRevision, templateQty, templateScale, salesOrderLineId } = basket;
    return { id: String(_id), state, rows: rows.map(stored => {
      const row = { ...stored };
      delete row.purchaseProductId;
      const material = details?.get(String(row.materialId).toLowerCase());
      return { ...(material?.color ? { color: material.color } : {}), ...row, ...currentBasketName(row, material),
        ...(!(typeof row.article === 'string' && row.article.trim()) && material?.article ? { article: material.article } : {}),
        photo: material?.photo ?? null, ...(material?.photos ? { photos: material.photos } : {}) };
    }),
      revision, createdAt, updatedAt, createdBy, updatedBy, linkedRequests, name: name ?? null, productId: product ? String(product._id) : null,
      productName: product?.name, productSku: product?.sku, templateId, templateRevision, templateQty, templateScale, salesOrderLineId };
  }

  private async presentOne(basket: Basket, linked: LinkedRequest[], money: boolean, organizationId?: string | null, showProduct = true) {
    const details = loadBasketLineDetails(this.connection.db!, linked, basket.materialIds);
    const [{ byMaterial }, requests, products] = await Promise.all([
      details, this.links.present(linked, money, details.then(result => result.byRequest)),
      showProduct ? this.links.productSummaries([basket], organizationId) : new Map(),
    ]);
    return this.present(basket, byMaterial, requests, products.get(String(basket.productId)));
  }

  private async metadata(dto: CreateBasketDto | UpdateBasketDto, organizationId?: string | null, oldOwner?: Types.ObjectId) {
    const productId = dto.productId == null ? dto.productId : oid(dto.productId, 'изделия');
    const [product] = productId ? await this.products.purchaseProducts([productId], organizationId ?? oldOwner?.toString()) : [];
    if (productId && !product) throw new NotFoundException('Изделие для корзины не найдено');
    const owner = product ? oldOwner ?? product.organizationId ?? (organizationId ? oid(organizationId, 'организации') : undefined) : undefined;
    return { ...(dto.name !== undefined ? { name: dto.name?.trim() || null } : {}), ...(productId !== undefined ? { productId } : {}),
      ...(owner ? { organizationId: owner } : {}) };
  }

  private async assertMaterials(ids: Types.ObjectId[], scope: StockScope | null, requireActive = false, session?: ClientSession) {
    if (!ids.length || (!scope && !requireActive)) return;
    const filter = { _id: { $in: ids }, deletedAt: null };
    const materials = this.connection.db!.collection('materials');
    if (requireActive && await materials.countDocuments(filter, { session }) !== ids.length) {
      throw new BadRequestException('Некоторых позиций нет в каталоге');
    }
    if (scope && await materials.countDocuments({ $and: [filter, scopeMatch(scope)] }, { session }) !== ids.length) {
      throw new ForbiddenException('В корзине есть позиции вне доступного склада');
    }
  }

  private async data(input: BasketRowDto[], scope: StockScope | null, previous: StoredBasketRow[] = []) {
    const rows = preserveRowProducts(input, previous);
    basketOrder(rows);
    const materialIds = basketMaterialIds(rows);
    await this.assertMaterials(materialIds, scope, true);
    return { rows, materialIds };
  }

  private async load(id: string, organizationId?: string | null, session?: ClientSession) {
    const basket = await this.model.findOne({ _id: oid(id, 'корзины'), ...basketOrganizationFilter(organizationId) }).session(session ?? null).lean().exec();
    if (!basket || basket.state === 'removed') throw new NotFoundException('Корзина не найдена');
    return basket;
  }

  private async assertBasket(basket: Basket, scope: StockScope | null, session?: ClientSession) {
    await this.assertMaterials(basket.materialIds, scope, false, session);
    const linked = (await this.links.byBasket([basket._id], session)).get(String(basket._id)) ?? [];
    await this.links.assertScope(linked.map(row => row._id), scope, session);
    return linked;
  }

  private async draft(id: string, scope: StockScope | null, organizationId?: string | null, revision?: number, session?: ClientSession) {
    const basket = await this.load(id, organizationId, session);
    const linked = await this.assertBasket(basket, scope, session);
    if (revision !== undefined && (basket.state !== 'draft' || basket.revision !== revision)) throw conflict();
    if (basket.state !== 'draft') throw new NotFoundException('Корзина не найдена');
    return { basket, linked };
  }

  async list(scope: StockScope | null, money: boolean, organizationId?: string | null, showProduct = true) {
    const { baskets: drafts, byBasket } = await this.links.visible(scope, organizationId);
    const baskets = drafts.filter(basket => basket.rows.length || byBasket.get(String(basket._id))?.length);
    const rows = baskets.flatMap(basket => byBasket.get(String(basket._id)) ?? []);
    const details = loadBasketLineDetails(this.connection.db!, rows, baskets.flatMap(basket => basket.materialIds));
    const [{ byMaterial }, requests, products] = await Promise.all([
      details, this.links.present(rows, money, details.then(result => result.byRequest)),
      showProduct ? this.links.productSummaries(baskets, organizationId) : new Map(),
    ]);
    const named = new Map(requests.map(request => [request.id, request]));
    const items = baskets.map(basket => this.present(basket, byMaterial,
      (byBasket.get(String(basket._id)) ?? []).map(row => named.get(String(row._id))!), products.get(String(basket.productId))));
    return { items, total: items.length };
  }

  async get(id: string, scope: StockScope | null, money: boolean, organizationId?: string | null, showProduct = true) {
    const { basket, linked } = await this.draft(id, scope, organizationId);
    return this.presentOne(basket, linked, money, organizationId, showProduct);
  }

  async getOrder(id: string, operationId: string, scope: StockScope | null, money: boolean, organizationId?: string | null, showProduct = false) {
    const basket = await this.load(id, organizationId);
    return this.links.orderView(basket, operationId.toLowerCase(), scope, money, organizationId, showProduct);
  }

  async create(dto: CreateBasketDto, actor: string, scope: StockScope | null, money: boolean, organizationId?: string | null, showProduct = true) {
    const actorId = oid(actor, 'сотрудника');
    const _id = dto.clientUid ? new Types.ObjectId(hash(`C301:create:${actorId}:${dto.clientUid.toLowerCase()}`).slice(0, 24)) : new Types.ObjectId();
    const metadata = await this.metadata(dto, organizationId);
    const rows = normalizedRows(dto.rows);
    const createHash = dto.clientUid ? hash(JSON.stringify(metadata.name || metadata.productId
      ? { rows, name: metadata.name, productId: metadata.productId } : rows)) : undefined;
    const replay = async () => {
      if (!createHash) return null;
      const existing = await this.model.findOne({ _id, ...basketOrganizationFilter(organizationId) }).lean().exec();
      if (!existing) return null;
      if (existing.createHash !== createHash || existing.state === 'removed') throw conflict();
      const linked = await this.assertBasket(existing, scope);
      return this.presentOne(existing, existing.state === 'submitted' ? [] : linked, money, organizationId, showProduct);
    };
    const previous = await replay();
    if (previous) return previous;
    const data = await this.data(dto.rows, scope);
    try {
      const basket = await this.model.create({ _id, revision: 1, state: 'draft', ...data, ...metadata, createdBy: actorId, updatedBy: actorId, createHash });
      return this.presentOne(basket, [], money, organizationId, showProduct);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        const winner = await replay();
        if (winner) return winner;
      }
      throw error;
    }
  }

  async update(id: string, dto: UpdateBasketDto, actor: string, scope: StockScope | null, money: boolean, organizationId?: string | null, showProduct = true) {
    if (dto.linkedEdits?.length) {
      await this.supply.assertBasketReturnAllowed();
      const resolved = await this.connection.transaction(async session => {
        const { basket, linked } = await this.draft(id, scope, organizationId, dto.revision, session);
        const data = dto.rows === undefined ? {} : await this.data(dto.rows, scope, basket.rows);
        const metadata = await this.metadata(dto, organizationId, basket.organizationId);
        const next = await this.model.findOneAndUpdate({ _id: basket._id, revision: dto.revision, state: 'draft' }, {
          $set: { ...data, ...metadata, updatedBy: oid(actor, 'сотрудника') }, $inc: { revision: 1 },
        }, { session, new: true }).lean().exec();
        if (!next) throw conflict();
        const edits = dto.linkedEdits!;
        const byId = new Map(linked.map(row => [String(row._id), row]));
        if (new Set(edits.map(edit => edit.requestId.toLowerCase())).size !== edits.length) throw new BadRequestException('Заявка повторяется в редакторе');
        for (const edit of edits) {
          const row = byId.get(edit.requestId.toLowerCase());
          if (!row || (row.qty ?? null) !== (edit.expectedQty ?? null)
            || String(row.supplierId ?? '').toLowerCase() !== (edit.expectedSupplierId ?? '').toLowerCase()) {
            throw new ConflictException('Заявка изменилась — обновите корзину');
          }
          if (edit.detach) await this.links.transfer([row._id], basket._id, undefined, session);
          else await this.supply.editBasketRequest(row, edit, session);
        }
        const current = (await this.links.byBasket([basket._id], session)).get(String(basket._id)) ?? [];
        if (!next.rows.length && !current.length) {
          const close = emptied(basket);
          const result = await this.model.updateOne({ _id: next._id, revision: next.revision, state: 'draft' },
            { $set: close }, { session }).exec();
          if (!result.modifiedCount) throw conflict();
          await this.links.release(basket._id, session);
          Object.assign(next, close);
        }
        return { next, current };
      });
      this.supply.invalidateBasketReturn();
      return this.presentOne(resolved.next, resolved.current, money, organizationId, showProduct);
    }
    const { basket: before, linked } = await this.draft(id, scope, organizationId, dto.revision);
    const { _id, organizationId: owner, rows: previousRows } = before;
    const [data, metadata] = await Promise.all([dto.rows === undefined ? {} : this.data(dto.rows, scope, previousRows), this.metadata(dto, organizationId, owner)]);
    const basket = await this.model.findOneAndUpdate({ _id, revision: dto.revision, state: 'draft' }, {
      $set: { ...data, ...metadata, updatedBy: oid(actor, 'сотрудника'),
        ...(previousRows.length && dto.rows?.length === 0 && !linked.length ? emptied(before) : {}) }, $inc: { revision: 1 },
    }, { new: true }).lean().exec();
    if (!basket) throw conflict();
    return this.presentOne(basket, linked, money, organizationId, showProduct);
  }

  async remove(id: string, rawRevision: string, scope: StockScope | null, organizationId?: string | null) {
    const revision = Number(rawRevision);
    if (typeof rawRevision !== 'string' || !/^[1-9]\d{0,15}$/.test(rawRevision) || !Number.isSafeInteger(revision)) {
      throw new BadRequestException('Укажите актуальную версию корзины');
    }
    await this.connection.transaction(async session => {
      const { basket: { _id, createHash, moveHash, orderReceipts, templateOrderReceipt, returnReceipts } } = await this.draft(id, scope, organizationId, revision, session);
      const filter = { _id, revision, state: 'draft' };
      // Сохраняем ключи и квитанции для запоздалых повторов команд.
      const changed = createHash || moveHash || orderReceipts?.length || templateOrderReceipt || returnReceipts?.length
        ? (await this.model.updateOne(filter, { $set: { state: 'removed', rows: [], materialIds: [], name: null, productId: null, salesOrderLineId: null, templateId: null, moveHashes: [] } }, { session }).exec()).modifiedCount
        : (await this.model.deleteOne(filter, { session }).exec()).deletedCount;
      if (!changed) throw conflict();
      await this.links.release(_id, session);
    });
  }

  async moveRequests(dto: BasketRequestMoveDto, actor: string, scope: StockScope | null, organizationId?: string | null) {
    const sourceId = dto.source?.id.toLowerCase();
    const explicitTarget = dto.target?.id.toLowerCase();
    if ((!sourceId && !explicitTarget && !dto.newBasketUid) || (explicitTarget && dto.newBasketUid)
      || (sourceId && sourceId === explicitTarget)) {
      throw new BadRequestException('Укажите разные источник и назначение переноса');
    }
    const requestIds = dto.requestIds.map(id => id.toLowerCase());
    const rowIndexes = (dto.rowIndexes ?? []).slice().sort((x, y) => x - y);
    const hasRaw = rowIndexes.length > 0;
    const wholeGroup = dto.supplierId !== undefined;
    if ((!requestIds.length && !hasRaw) || (hasRaw && (!sourceId || !explicitTarget)) || (wholeGroup && !sourceId)
      || new Set(rowIndexes).size !== rowIndexes.length) throw new BadRequestException('Укажите точные позиции и корзины переноса');
    const selected = new Set(rowIndexes);
    const supplierKey = (id: unknown) => id ? String(id).toLowerCase() : null;
    if (new Set(requestIds).size !== requestIds.length) throw new BadRequestException('В переносе повторяется заявка');
    const ids = requestIds.map(id => new Types.ObjectId(id));
    const actorId = oid(actor, 'сотрудника');
    const uid = dto.newBasketUid?.toLowerCase();
    const newBasketId = uid ? new Types.ObjectId(hash(`C304:move:${actorId}:${uid}`).slice(0, 24)) : undefined;
    const targetId = explicitTarget ?? newBasketId?.toString();
    const moveHash = hash(JSON.stringify({ actorId, sourceId, sourceRevision: dto.source?.revision, targetId, targetRevision: dto.target?.revision,
      requestIds: [...requestIds].sort(), ...(hasRaw ? { rowIndexes } : {}),
      ...(wholeGroup ? { supplierId: supplierKey(dto.supplierId) } : {}) }));
    const result = { ...(sourceId ? { sourceId } : {}), ...(targetId ? { targetId } : {}), requestIds, ...(hasRaw ? { rowIndexes } : {}) };
    const run = () => this.connection.transaction(async session => {
      const source = sourceId ? await this.model.findOne({ _id: oid(sourceId, 'корзины'),
        ...basketOrganizationFilter(organizationId) }).session(session).lean().exec() : undefined;
      if (sourceId && (!source || (source.state !== 'draft' && !source.moveHashes?.includes(moveHash)))) {
        throw new NotFoundException('Корзина не найдена');
      }
      const linked = source ? await this.assertBasket(source, scope, session) : [];
      const target = explicitTarget ? (await this.draft(explicitTarget, scope, organizationId, undefined, session)).basket
        : newBasketId ? await this.model.findOne({ _id: newBasketId, ...basketOrganizationFilter(organizationId) }).session(session).lean().exec() : undefined;
      if (newBasketId && target) {
        if (target.state !== 'draft' || target.moveHash !== moveHash) throw conflict();
        await this.assertBasket(target, scope, session);
      }

      const active = await this.links.activeRequests(ids, session);
      if (active.length !== ids.length) throw new ConflictException('В «Формировать» можно переносить только действующие заявки без счёта, оплаты и приёмки');
      await this.links.assertScope(ids, scope, session);
      const memberships = await this.links.membership(ids, session);
      const byId = new Map(memberships.map(link => [String(link._id), String(link.basketId)]));
      const receiptOwner = source ?? target;
      if (hasRaw && receiptOwner?.moveHashes?.includes(moveHash)) return result;
      if (!hasRaw && requestIds.every(id => byId.get(id) === targetId)) {
        if (newBasketId ? target?.moveHash === moveHash : receiptOwner?.moveHashes?.includes(moveHash)) return result;
        throw conflict();
      }
      if ((source && source.state !== 'draft') || (newBasketId && target)) throw conflict();
      if ((source && source.revision !== dto.source?.revision) || (target && target.revision !== dto.target?.revision)) throw conflict();
      if (!requestIds.every(id => byId.get(id) === sourceId)) throw new ConflictException('Позиции уже переместили — обновите доску');
      const movedRows = source?.rows.filter((_, index) => selected.has(index)) ?? [];
      if (movedRows.length !== rowIndexes.length) throw new ConflictException('Строки каталога изменились — обновите корзину');
      if ((hasRaw || wholeGroup) && new Set([...movedRows, ...active].map(row => supplierKey(row.supplierId))).size !== 1) {
        throw new ConflictException('Выберите позиции одного поставщика');
      }
      const wanted = new Set(requestIds);
      if (wholeGroup && source) {
        const key = supplierKey(dto.supplierId);
        if (source.rows.some((row, i) => (supplierKey(row.supplierId) === key) !== selected.has(i))
          || linked.some(row => (supplierKey(row.supplierId) === key) !== wanted.has(String(row._id)))) {
          throw new ConflictException('Состав группы изменился — обновите корзину');
        }
      }
      if (hasRaw && source && target && (String(source.salesOrderLineId ?? '') !== String(target.salesOrderLineId ?? '')
        || (source.salesOrderLineId && String(source.productId ?? '') !== String(target.productId ?? '')))) {
        throw new ConflictException('Корзина назначения относится к другому заказу');
      }
      const sourceRows = source?.rows.filter((_, index) => !selected.has(index)) ?? [];
      const changingProduct = source && target && String(source.productId ?? '') !== String(target.productId ?? '');
      const targetRows = [...(target?.rows ?? []), ...movedRows.map(row => changingProduct && !row.rowId
        ? { ...row, rowId: String(new Types.ObjectId()), purchaseProductId: source.productId ? String(source.productId) : null }
        : row)];
      if (hasRaw) {
        if (targetRows.length > 200) throw new ConflictException('В корзине допускается до 200 позиций каталога');
        basketOrder(targetRows);
      }

      const close = source && !sourceRows.length && linked.every(row => wanted.has(String(row._id)));
      for (const basket of [source, target]) {
        if (!basket) continue;
        const rows = basket === source ? sourceRows : targetRows;
        const changed = await this.model.updateOne({ _id: basket._id, revision: basket.revision, state: 'draft' },
          { $set: { updatedBy: actorId, ...(hasRaw ? { rows, materialIds: basketMaterialIds(rows) } : {}),
            ...(basket === receiptOwner ? { moveHashes: [moveHash] } : {}),
            ...(basket === source && close ? emptied(basket) : {}) }, $inc: { revision: 1 } }, { session }).exec();
        if (!changed.modifiedCount) throw conflict();
      }
      if (newBasketId) {
        await this.model.create([{ _id: newBasketId, state: 'draft', revision: 1, rows: [], materialIds: [],
          createdBy: actorId, updatedBy: actorId, moveHash, organizationId: source?.organizationId }], { session });
      }
      if (ids.length) {
        await this.links.claimActiveMoveRows(ids, session);
        // При первом добавлении свободная заявка наследует шапку. При выходе шапка за ней не следует.
        if (source && String(source.productId ?? '') !== String(target?.productId ?? '')) {
          const purchaseProductId = target || newBasketId ? source.productId ?? null : null;
          await this.connection.db!.collection('supplyrequests').updateMany(
            { _id: { $in: ids }, purchaseProductId: { $exists: false } },
            { $set: { purchaseProductId } }, { session });
        }
        await this.links.transfer(ids, source?._id, target?._id ?? newBasketId, session);
      }
      if (source && close) await this.links.release(source._id, session);
      return result;
    });
    try {
      return await run();
    } catch (error) {
      // Первый commit с тем же ключом или с тем же исходным ID уже мог выиграть гонку.
      if ((error as { code?: number }).code === 11000) return run();
      throw error;
    }
  }

  async submit(id: string, dto: SubmitBasketDto, actor: string, scope: StockScope | null, organizationId?: string | null) {
    const items = normalizedItems(dto.items);
    const submitHash = hash(JSON.stringify({ revision: dto.revision, items }));
    const basket = await this.load(id, organizationId);
    await this.assertBasket(basket, scope);
    const receipt = (current: Basket) => {
      if (current.submitHash !== submitHash || !current.receipt) throw conflict();
      return { items: current.receipt, total: current.receipt.length };
    };
    if (basket.state === 'submitted') return receipt(basket);
    if (basket.revision !== dto.revision) throw conflict();

    assertOrderItems(basket.rows, items);

    const planned = await this.orderWriter.plan(items, basket.rows, basket.productId, scope, actor);
    const outcome = await this.connection.transaction(async session => {
      await this.assertBasket(basket, scope, session);
      // Захват корзины, создание заявок и сохранение квитанции — один commit.
      // После ошибки записи ни одна заявка не остаётся, а корзину можно исправить.
      const claimed = await this.model.updateOne({ _id: basket._id, revision: dto.revision, state: 'draft' },
        { $set: { state: 'submitted', rows: [], submitHash, updatedBy: oid(actor, 'сотрудника') } }, { session }).exec();
      if (!claimed.modifiedCount) {
        const current = await this.model.findOne({ _id: basket._id, ...basketOrganizationFilter(organizationId) }).session(session).lean().exec();
        if (!current || current.state !== 'submitted') throw conflict();
        return { result: receipt(current) };
      }
      const created = await this.supply.insertBasketRequests(planned, scope, session);
      await this.links.release(basket._id, session);
      const responses = created.map(doc => ({ id: String(doc._id), num: doc.num!, materialId: String(doc.materialId),
        qty: doc.qty, unit: doc.unit, status: 'requested' as const, ...(doc.supplierId ? { supplierId: String(doc.supplierId) } : {}) }));
      await this.model.updateOne({ _id: basket._id }, { $set: { receipt: responses } }, { session }).exec();
      return { result: { items: responses, total: responses.length }, created };
    });
    if (outcome.created) await this.supply.notifyBasketRequests(outcome.created, actor);
    return outcome.result;
  }

  async order(id: string, dto: OrderBasketDto, actor: string, scope: StockScope | null, organizationId?: string | null): Promise<OrderBasketResultDto> {
    const { revision, selection, rowIndex } = dto;
    const attach = dto.mode === 'attachToDraft';
    const rowIndexes = (dto.rowIndexes ?? []).slice().sort((a, b) => a - b);
    const operationId = dto.operationId.toLowerCase();
    const supplierId = dto.supplierId?.toLowerCase();
    const items = normalizedItems(dto.items);
    const requestIds = (dto.requestIds ?? []).map(id => id.toLowerCase()).sort();
    const requestKeys = new Set(requestIds);
    if (!attach && (dto.targetInvoiceId || dto.targetVersion !== undefined || dto.targetRequestIds || dto.rowIndexes)) {
      throw new BadRequestException('Поля целевого счёта относятся только к добавлению в черновик');
    }
    if (attach && (!supplierId || !dto.targetInvoiceId || dto.targetVersion === undefined || !dto.targetRequestIds?.length
      || !['supplier', 'requests', 'catalog'].includes(selection)
      || new Set(rowIndexes).size !== rowIndexes.length
      || (selection !== 'supplier' && rowIndexes.length > 0)
      || (selection === 'requests' && requestIds.length !== 1))) {
      throw new BadRequestException('Укажите поставщика, точный состав группы, счёт и его версию');
    }
    const target = attach ? { invoiceId: dto.targetInvoiceId!.toLowerCase(), version: dto.targetVersion,
      ids: dto.targetRequestIds!.map(id => id.toLowerCase()).sort(), rowIndexes, actor } : undefined;
    const orderHash = hash(JSON.stringify({ revision, selection, supplierId: dto.supplierId === null ? null : supplierId, items,
      ...(requestIds.length ? { requestIds } : {}), rowIndex, ...(target ? { target } : {}) }));
    const replay = async (current: Basket, session?: ClientSession) => {
      const saved = current.orderReceipts?.find(entry => entry.result.operationId === operationId);
      if (!saved) return null;
      await this.assertBasket(current, scope, session);
      if (saved.hash !== orderHash) throw conflict();
      await this.assertMaterials(saved.materialIds, scope, false, session);
      await this.links.assertScope(saved.linkedRequestIds ?? [], scope, session);
      if (target) await this.orderWriter.assertAttachReplay(target.invoiceId, scope, session);
      return saved.result;
    };

    const basket = await this.model.findOne({ _id: oid(id, 'корзины'), ...basketOrganizationFilter(organizationId) }).lean().exec();
    if (!basket) throw new NotFoundException('Корзина не найдена');
    const saved = await replay(basket);
    if (saved) return saved;
    if (basket.state !== 'draft' || basket.revision !== revision) throw conflict();
    if (!attach && (selection === 'supplier' ? !supplierId : dto.supplierId !== undefined)) {
      throw new BadRequestException('Поставщик указывается только для заказа одной группы');
    }
    if (requestKeys.size !== requestIds.length || (selection === 'requests' && (!requestKeys.size || items.length))) {
      throw new BadRequestException('Укажите уникальные исходные заявки без строк каталога');
    }
    if (selection === 'catalog' ? rowIndex == null || requestKeys.size !== 0 : rowIndex !== undefined) {
      throw new BadRequestException('Индекс строки применяется только к одной позиции каталога');
    }

    const matchesSelection = (row: BasketRowDto | LinkedRequest) => selection === 'all'
      || ((selection === 'supplier' || selection === 'unassigned')
        && (row.supplierId ? String(row.supplierId).toLowerCase() : undefined) === supplierId);
    const selectLinked = (rows: LinkedRequest[]) => {
      const selected = rows.filter(row => selection === 'requests' ? requestKeys.has(String(row._id)) : matchesSelection(row));
      if (selected.length !== requestIds.length || selected.some(row => !requestKeys.has(String(row._id))
        || (attach && String(row.supplierId).toLowerCase() !== supplierId))) {
        throw new ConflictException('Состав заявок изменился — обновите корзину');
      }
      return selected;
    };
    const matchRow = (row: BasketRowDto, index: number) => selection === 'catalog' ? index === rowIndex : matchesSelection(row);
    const selected = basket.rows.filter(matchRow);
    if (attach && ((selection === 'supplier' && basket.rows.some((row, i) => matchRow(row, i) !== rowIndexes.includes(i)))
      || selected.some(row => row.supplierId?.toLowerCase() !== supplierId))) {
      throw new ConflictException('Состав группы или поставщик изменился — обновите корзину');
    }
    if (attach && (new Set(selected.map(row => row.materialId)).size !== selected.length
      || (selected.length && basket.salesOrderLineId))) {
      throw new ConflictException('Выберите отдельную строку каталога или закажите позицию из её заказа');
    }
    const selectedLinks = selectLinked(await this.assertBasket(basket, scope));
    if (!selected.length && !selectedLinks.length) throw new BadRequestException('В выбранной группе нет позиций');
    assertOrderItems(selected, items);
    const rows = basket.rows.filter((row, index) => !matchRow(row, index));
    const orderedMaterialIds = basketMaterialIds(selected);
    // Закрытая корзина сохраняет складскую область для запоздалого повтора сохранения.
    const planned = await this.orderWriter.plan(items, selected, basket.productId, scope, actor);
    return this.connection.transaction(async session => {
      const claimed = await this.model.updateOne({ _id: basket._id, revision, state: 'draft' }, {
        $set: { updatedBy: oid(actor, 'сотрудника') },
        $inc: { revision: 1 },
      }, { session }).exec();
      if (!claimed.modifiedCount) {
        const current = await this.model.findOne({ _id: basket._id, ...basketOrganizationFilter(organizationId) }).session(session).lean().exec();
        const previous = current && await replay(current, session);
        if (previous) return previous;
        throw conflict();
      }

      const linked = await this.assertBasket(basket, scope, session);
      const ordering = selectLinked(linked);
      const remaining = rows.length + linked.length - ordering.length;
      const linkedRequestIds = ordering.map(row => row._id);
      const ordered = attach
        ? await this.orderWriter.attach(planned, selected, ordering, dto, actor, scope, organizationId, String(basket._id), session)
        : await this.orderWriter.write(planned, ordering, actor, scope, session);
      if (!remaining) await this.links.release(basket._id, session);
      else if (linkedRequestIds.length) await this.links.transfer(linkedRequestIds, basket._id, undefined, session);
      const result = { operationId, revision: revision + 1, remaining, ...ordered };
      await this.model.updateOne({ _id: basket._id }, {
        $set: { state: remaining ? 'draft' : 'submitted', rows, materialIds: remaining ? basketMaterialIds(rows) : orderedMaterialIds },
        $push: { orderReceipts: { hash: orderHash, materialIds: orderedMaterialIds, linkedRequestIds, result },
          ...(attach ? { orderDraftChanges: { operationId, added: [], removedRequestIds: [] } } : {}) },
      }, { session }).exec();
      return result;
    });
  }

  templateSource(id: string, revision: number, scope: StockScope | null, organizationId: string | null | undefined, session: ClientSession) {
    return this.draft(id, scope, organizationId, revision, session);
  }

  async returnOrder(id: string, rawOperationId: string, actor: string, scope: StockScope | null, organizationId?: string | null, rawDetach?: ReturnBasketDetachInvoiceDto) {
    const _id = oid(id, 'корзины');
    const operationId = rawOperationId.toLowerCase();
    const detachInvoice = rawDetach ? { id: rawDetach.id.toLowerCase(), version: rawDetach.version } : undefined;
    const detachHash = detachInvoice ? hash(JSON.stringify(detachInvoice)) : undefined;
    const actorId = oid(actor, 'сотрудника');
    const outcome = await this.connection.transaction(async session => {
      const basket = await this.model.findOne({ _id, ...basketOrganizationFilter(organizationId) }).session(session).lean().exec();
      if (!basket) throw new NotFoundException('Корзина не найдена');
      const saved = basket.returnReceipts?.find(receipt => receipt.operationId === operationId);
      const matching = basketOrderPackets(basket).filter(packet => packet.operationId === operationId);
      if (matching.length !== 1) throw new ConflictException('Исходную квитанцию заказа не удалось подтвердить');
      const [packet] = matching;
      const ids = packet.requestIds.map(id => new Types.ObjectId(id));
      await this.assertBasket(basket, scope, session);
      await this.assertMaterials(packet.materialIds, scope, false, session);
      await this.links.assertScope(ids, scope, session);
      if (saved) {
        if (saved.detachHash !== detachHash) throw new ConflictException('Партия уже возвращена по другому подтверждению');
        return { result: { basketId: saved.destinationId || String(_id), operationId, requestIds: saved.requestIds }, changed: false };
      }
      if (draftOrderChange(basket, operationId)) throw new ConflictException(DRAFT_BASKET_RETURN_BLOCK);
      if (basket.state === 'removed') throw new ConflictException('Исходная корзина удалена — возврат невозможен');
      await this.supply.assertBasketReturnAllowed();
      if ((await this.links.membership(ids, session)).length) throw new ConflictException('Заявки уже находятся в корзине — обновите доску');
      await this.links.assertOrderOrigin(_id, packet, session);
      const returnedAt = new Date();
      const destination = basket.state === 'draft' ? _id : new Types.ObjectId();
      if (!destination.equals(_id)) {
        const { organizationId: owner, productId, salesOrderLineId, templateId, templateRevision, templateQty, templateScale } = basket;
        await this.model.create([{ _id: destination, state: 'draft', rows: [], materialIds: [], revision: 1,
          organizationId: owner, productId, salesOrderLineId, templateId, templateRevision, templateQty, templateScale,
          createdBy: actorId, updatedBy: actorId }], { session });
      }
      const changed = await this.model.updateOne({ _id, revision: basket.revision, state: basket.state,
        'returnReceipts.operationId': { $ne: operationId } }, {
        $set: { updatedBy: actorId },
        $inc: { revision: 1 },
        $push: { returnReceipts: { operationId, destinationId: String(destination), requestIds: packet.requestIds, returnedAt, returnedBy: actorId, ...(detachHash ? { detachHash } : {}) } },
      }, { session }).exec();
      if (changed.modifiedCount !== 1) throw conflict();
      await this.orderWriter.returnToDraft(packet, ids, session, detachInvoice);
      await this.links.transfer(ids, undefined, destination, session);
      if (detachInvoice) await this.audit.log({ action: 'supply.invoice.deleted', entityType: 'SupplyInvoice', entityId: detachInvoice.id, userId: actor,
        details: { meta: { operationId, basketId: String(_id), invoiceVersion: detachInvoice.version, requestIds: packet.requestIds } } }, session);
      await this.audit.log({ action: 'supply.basket.order.returned', entityType: 'SupplyBasket', entityId: _id, userId: actor,
        details: { meta: { operationId, requestIds: packet.requestIds, invoiceIds: packet.invoiceIds } } }, session);
      return { result: { basketId: String(destination), operationId, requestIds: packet.requestIds }, changed: true };
    });
    if (outcome.changed) this.supply.invalidateBasketReturn();
    return outcome.result;
  }
}
