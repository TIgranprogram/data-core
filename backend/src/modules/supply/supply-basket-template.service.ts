import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Connection, type ClientSession, Model, Types } from 'mongoose';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { escapeRe, oid, parseList } from '../../common/list-query';
import { inScope, type StockScope } from '../../common/stock-scope';
import { ProductService, PurchaseNeedsService } from '../product';
import { catalogPurchases } from '../stock/catalog-purchases';
import { StockService } from '../stock/stock.service';
import { MAX_BASKET_QTY } from './dto-baskets';
import { MAX_TEMPLATE_QTY, type BasketTemplateOrderResultDto, type OrderBasketTemplateDto, type SaveBasketTemplateDto } from './dto-basket-templates';
import { SupplyBasketOrderWriter } from './supply-basket-order.writer';
import { SupplyBasket } from './supply-basket.schema';
import { SupplyBasketService } from './supply-basket.service';
import { basketOrganizationFilter } from './supply-basket-links.service';
import { SupplyBasketTemplate, type BasketTemplateRow } from './supply-basket-template.schema';
import { SupplyService, type SupplyBulkInput } from './supply.service';
import { sourceCutting, writeTemplateCutting } from './template-cutting';

type Material = { _id: Types.ObjectId; name?: string; article?: string; unit?: string; categoryId?: Types.ObjectId; deletedAt?: Date | null };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const key = (value: string) => new Types.ObjectId(hash(value).slice(0, 24));
const unitKey = (unit?: string | null) => unit?.trim().toLowerCase() ?? '';
const materialsOf = (rows: { materialId: string }[]) => [...new Set(rows.map(row => row.materialId))].map(id => oid(id, 'номенклатуры'));
const round = (qty: number) => Number(qty.toPrecision(14));

@Injectable()
export class SupplyBasketTemplateService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SupplyBasketTemplate.name) private readonly templates: Model<SupplyBasketTemplate>,
    @InjectModel(SupplyBasket.name) private readonly orderedBaskets: Model<SupplyBasket>,
    private readonly baskets: SupplyBasketService,
    private readonly products: ProductService,
    private readonly productNeeds: PurchaseNeedsService,
    private readonly stock: StockService,
    private readonly supply: SupplyService,
    private readonly writer: SupplyBasketOrderWriter,
  ) {}

  async onModuleInit() {
    await this.templates.createIndexes();
  }

  private async product(id: Types.ObjectId, user: AuthenticatedUser, session?: ClientSession) {
    const [product] = await this.products.purchaseProducts([id], user.organizationId, session);
    if (!product) throw new NotFoundException('Изделие для корзины не найдено');
    return product;
  }

  private async materials(ids: Types.ObjectId[], session?: ClientSession) {
    const rows = await this.connection.db!.collection<Material>('materials').find({ _id: { $in: ids } }, {
      session, projection: { name: 1, article: 1, unit: 1, categoryId: 1, deletedAt: 1 },
    }).toArray();
    return new Map<string, Material>(rows.map(row => [String(row._id), row]));
  }

  private inScope(rows: BasketTemplateRow[], materials: Map<string, Material>, scope: StockScope | null) {
    return !scope || rows.every(row => {
      const material = materials.get(row.materialId);
      return material && inScope(scope, material);
    });
  }

  private async suppliers(rows: BasketTemplateRow[], session?: ClientSession) {
    const ids = [...new Set(rows.flatMap(row => row.supplierId ? [row.supplierId] : []))].map(id => oid(id, 'поставщика'));
    const orgs = await this.connection.db!.collection('organizations').find({ _id: { $in: ids }, deletedAt: null },
      { session, projection: { shortName: 1, name: 1 } }).toArray();
    return new Map<string, string>(orgs.map(org => [String(org._id), org.shortName || org.name || '']));
  }

  private present(template: SupplyBasketTemplate) {
    const { _id, productId, name, revision, baseQty, rows, createdAt, createdBy, sourceBasketId, sourceRevision } = template;
    return { id: String(_id), productId: String(productId), name, revision, baseQty, rows, createdAt,
      createdBy: String(createdBy), sourceBasketId: String(sourceBasketId), sourceRevision };
  }

  private async load(id: string, user: AuthenticatedUser, scope: StockScope | null, session?: ClientSession) {
    const template = await this.templates.findOne({ _id: oid(id, 'шаблона'), ...basketOrganizationFilter(user.organizationId) })
      .session(session ?? null).lean().exec();
    if (!template) throw new NotFoundException('Сохранённая корзина не найдена');
    await this.product(template.productId, user, session);
    const materials = await this.materials(materialsOf(template.rows), session);
    if (!this.inScope(template.rows, materials, scope)) throw new ForbiddenException('В сохранённой корзине есть позиции вне доступного склада');
    return { template, materials };
  }

  productsList(query: Record<string, string>, user: AuthenticatedUser) {
    const p = parseList(query, { sortable: ['name'], defaultSort: 'name', defaultLimit: 20, maxLimit: 100 });
    const search = new RegExp(escapeRe(String(query.search ?? '').trim().slice(0, 200)), 'i');
    return this.products.findPurchaseProducts(search, p.page, p.limit, user.organizationId);
  }

  async list(query: Record<string, string>, user: AuthenticatedUser, scope: StockScope | null) {
    const p = parseList(query, { sortable: ['createdAt'], defaultSort: '-createdAt', defaultLimit: 20, maxLimit: 100 });
    const productId = query.productId ? oid(query.productId, 'изделия') : undefined;
    if (productId) await this.product(productId, user);
    const filter = { ...basketOrganizationFilter(user.organizationId), ...(productId ? { productId } : {}) };
    const sort = { createdAt: -1 as const, _id: -1 as const };
    if (productId && !scope) {
      const [docs, total] = await Promise.all([
        this.templates.find(filter).sort(sort).skip(p.skip).limit(p.limit).lean().exec(),
        this.templates.countDocuments(filter).exec(),
      ]);
      return { items: docs.map(template => this.present(template)), total, page: p.page, limit: p.limit };
    }
    const docs = await this.templates.find(filter).sort(sort).lean().exec();
    const productIds = [...new Set(docs.map(doc => String(doc.productId)))].map(id => new Types.ObjectId(id));
    const [products, materials] = await Promise.all([
      productId ? Promise.resolve([{ _id: productId }]) : this.products.purchaseProducts(productIds, user.organizationId),
      scope ? this.materials(materialsOf(docs.flatMap(doc => doc.rows))) : Promise.resolve(new Map<string, Material>()),
    ]);
    const productsVisible = new Set(products.map(product => String(product._id)));
    const visible = docs.filter(doc => productsVisible.has(String(doc.productId)) && this.inScope(doc.rows, materials, scope));
    return { items: visible.slice(p.skip, p.skip + p.limit).map(doc => this.present(doc)), total: visible.length, page: p.page, limit: p.limit };
  }

  async get(id: string, user: AuthenticatedUser, scope: StockScope | null) {
    return this.present((await this.load(id, user, scope)).template);
  }

  async save(sourceId: string, dto: SaveBasketTemplateDto, user: AuthenticatedUser, scope: StockScope | null) {
    const sourceBasketId = oid(sourceId, 'корзины');
    const _id = key(`C305:save:${String(sourceBasketId)}:${dto.revision}:${dto.baseQty}`);
    const replay = async () => {
      const exists = await this.templates.exists({ _id });
      return exists ? this.get(String(_id), user, scope) : null;
    };
    const previous = await replay();
    if (previous) return previous;
    try {
      const snapshot = await this.connection.transaction(async session => {
        const { basket, linked } = await this.baskets.templateSource(sourceId, dto.revision, scope, user.organizationId, session);
        if (!basket.productId) throw new BadRequestException('Сначала выберите изделие для корзины');
        const productId = String(basket.productId);
        // Свободные заявки можно скопировать в шаблон без изменения их собственного назначения.
        if (basket.rows.some(row => row.rowId && String(row.purchaseProductId) !== productId)
          || linked.some(row => row.purchaseProductId && String(row.purchaseProductId) !== productId)) {
          throw new ConflictException('Для шаблона оставьте в корзине только позиции выбранного изделия');
        }
        const product = await this.product(basket.productId, user, session);
        const originals = linked.flatMap(row => {
          if (!row.materialId) throw new BadRequestException(`Заявка №${row.num ?? '—'} не связана с номенклатурой`);
          if (typeof row.qty !== 'number' || !Number.isFinite(row.qty) || row.qty < 0.000001 || row.qty > MAX_BASKET_QTY) {
            throw new BadRequestException(`Проверьте количество заявки №${row.num ?? '—'}`);
          }
          return sourceCutting({ materialId: String(row.materialId), qty: row.qty, unit: row.unit, name: row.title,
            supplierId: row.supplierId ? String(row.supplierId).toLowerCase() : null, note: row.notes });
        });
        const inputs = [...basket.rows.map(row => ({ ...row, cuttingNeedsReview: undefined })), ...originals];
        if (!inputs.length) throw new BadRequestException('Корзина пуста');
        const materialMap = await this.materials(materialsOf(inputs), session);
        const rows: BasketTemplateRow[] = inputs.map(({ materialId, qty, unit, supplierId, orderLengthM, pipe, note, cuttingNeedsReview }) => {
          const material = materialMap.get(materialId);
          if (!material || material.deletedAt || !material.unit || (unit && unitKey(unit) !== unitKey(material.unit))) {
            throw new ConflictException(`Позиция «${material?.name ?? materialId}» недоступна или её единица измерения изменилась`);
          }
          return { materialId, qty, unit: material.unit, name: material.name, article: material.article, supplierId: supplierId ?? null,
            ...(orderLengthM != null ? { orderLengthM } : {}), ...(pipe ? { pipe } : {}), ...(note?.trim() ? { note: note.trim() } : {}),
            ...(cuttingNeedsReview ? { cuttingNeedsReview: true } : {}) };
        });
        const suppliers = await this.suppliers(rows, session);
        if (rows.some(row => row.supplierId && !suppliers.has(row.supplierId))) throw new ConflictException('Поставщик изменился — обновите корзину');
        for (const row of rows) if (row.supplierId) row.supplierName = suppliers.get(row.supplierId);
        const [saved] = await this.templates.create([{ _id, productId: basket.productId, name: basket.name?.trim() || product.name?.trim() || product.sku,
          revision: 1, baseQty: dto.baseQty, rows, createdBy: oid(user.id, 'сотрудника'), sourceBasketId, sourceRevision: dto.revision,
          organizationId: basket.organizationId }], { session });
        return saved;
      });
      return this.present(snapshot);
    } catch (error) {
      const saved = (error as { code?: number }).code === 11000 ? await replay() : null;
      if (saved) return saved;
      throw error;
    }
  }

  private scale(row: BasketTemplateRow, ratio: number) {
    const scaled = round(row.qty * ratio);
    const length = row.orderLengthM || row.pipe?.lengthM;
    const qty = row.pipe?.unitMode === 'pieces' ? Math.ceil(scaled)
      : row.pipe?.unitMode === 'metres' && length ? round(Math.ceil(round(scaled / length)) * length) : scaled;
    if (!(qty >= 0.000001 && qty <= MAX_BASKET_QTY)) {
      throw new BadRequestException(`Недопустимое количество для «${row.name || row.materialId}»`);
    }
    return { ...row, qty };
  }

  private rowProblem(row: BasketTemplateRow, materials: Map<string, Material>, suppliers: Map<string, string>, rescaled: boolean) {
    const material = materials.get(row.materialId);
    if (!material || material.deletedAt) return 'позиция больше недоступна в каталоге';
    if (unitKey(material.unit) !== unitKey(row.unit)) return 'единица измерения изменилась';
    if (row.supplierId && !suppliers.has(row.supplierId)) return 'поставщик больше недоступен';
    if (rescaled && row.cuttingNeedsReview) return 'нельзя пересчитать раскрой хлыстов из примечания';
    if (row.pipe?.unitMode === 'metres' && !(row.orderLengthM || row.pipe.lengthM)) return 'не указана длина закупочного хлыста';
    return null;
  }

  async preview(id: string, rawQty: string | undefined, user: AuthenticatedUser, scope: StockScope | null) {
    const { template, materials } = await this.load(id, user, scope);
    const qty = rawQty === undefined ? template.baseQty : Number(rawQty);
    if (!Number.isFinite(qty) || qty < 0.000001 || qty > MAX_TEMPLATE_QTY) throw new BadRequestException('Укажите допустимое количество изделий');
    const rows = template.rows.map(row => this.scale(row, qty / template.baseQty));
    const warnings: string[] = [];
    const [suppliers, stock, needs] = await Promise.all([
      this.suppliers(rows),
      this.stock.listItems({ materialIds: materialsOf(rows), limit: 1000 }, scope).catch(() => null),
      this.productNeeds.forProduct(String(template.productId), String(qty), user.organizationId).catch(() => null),
    ]);
    const positions = new Map((stock?.items ?? []).map(item => [item.materialId, item]));
    const purchases = await catalogPurchases(this.connection.db!, [...positions.values()]).catch(() => null);
    if (!stock || !purchases) warnings.push('Складские остатки или открытые закупки сейчас недоступны');
    if (!needs) warnings.push('Сверка с «Что купить» сейчас недоступна');
    else if (needs.missingBlank.length) warnings.push('В текущем составе изделия есть сырьё без выбранной закупочной заготовки');
    const byId = new Map(rows.map(row => [row.materialId, row.unit]));
    if (needs?.items.some(item => byId.has(item.materialId) && unitKey(byId.get(item.materialId)) !== unitKey(item.unit))) {
      warnings.push('Некоторые единицы измерения в составе изделия и сохранённой корзине отличаются');
    }
    const previewRows = rows.map(row => {
      const problem = this.rowProblem(row, materials, suppliers, qty !== template.baseQty);
      if (problem) warnings.push(`«${row.name || row.materialId}»: ${problem}`);
      const stockItem = positions.get(row.materialId);
      if (!stockItem || unitKey(stockItem.unit) !== unitKey(row.unit)) return row;
      const open = purchases?.get(row.materialId)?.openPurchases ?? [];
      const openQty = purchases && open.every(line => unitKey(line.unit) === unitKey(row.unit)) ? round(open.reduce((sum, line) => sum + line.qty, 0)) : undefined;
      if (purchases && openQty === undefined) warnings.push(`«${row.name || row.materialId}»: открытые закупки в разных единицах измерения`);
      return { ...row, onHand: stockItem.quantity, free: stockItem.free, openQty };
    });
    warnings.push('Доступна полная закупка. Для заказа по нехватке нужно подтвердить распределение остатков и открытых закупок');
    return { templateRevision: template.revision, qty, rows: previewRows, warnings: [...new Set(warnings)] };
  }

  private async salesContext(lineId: string | undefined, productId: Types.ObjectId, user: AuthenticatedUser, session?: ClientSession, completed = false) {
    if (!lineId) return undefined;
    if (!sectionOpen(openSectionsFor(user), 'salesorders')) throw new ForbiddenException('Для привязки нужен доступ к «Заказам»');
    const db = this.connection.db!;
    const salesOrderLineId = oid(lineId, 'позиции заказа');
    const line = await db.collection('incomes').findOne({ _id: salesOrderLineId, deletedAt: null, ...(completed ? {} : { cancelledAt: null }) }, { session });
    if (!line || String(line.productId) !== String(productId) || !line.orderId) {
      throw new ConflictException('Позиция заказа не относится к выбранному изделию или больше недоступна');
    }
    const salesOrderId = oid(String(line.orderId), 'заказа');
    const order = await db.collection('salesorders').findOne({ _id: salesOrderId, deletedAt: null,
      ...(completed ? {} : { cancelledAt: null, stage: { $nin: ['cancelled', 'closed', 'shipped'] } }) }, { session });
    if (!order) throw new ConflictException('Заказ закрыт или больше недоступен');
    const company = order.companyId ?? line.companyId;
    if (user.organizationId && String(company ?? '') !== user.organizationId) throw new ForbiddenException('Организация заказа не совпадает с текущей');
    if (!completed && order.companyId && line.companyId && String(order.companyId) !== String(line.companyId)) {
      throw new ConflictException('Организация позиции не совпадает с организацией заказа');
    }
    return { salesOrderId, salesOrderLineId };
  }

  private plannedItems(rows: BasketTemplateRow[]) {
    const groups = new Map<string, { first: BasketTemplateRow; qty: number; notes: Set<string>; lengths: Map<number, number>; unknownQty: number }>();
    for (const row of rows) {
      const key = `${row.materialId}:${row.supplierId ?? ''}`;
      const group = groups.get(key) ?? { first: row, qty: 0, notes: new Set<string>(), lengths: new Map<number, number>(), unknownQty: 0 };
      group.qty = round(group.qty + row.qty);
      const length = row.orderLengthM || row.pipe?.lengthM;
      if (length) group.lengths.set(length, round((group.lengths.get(length) ?? 0) + row.qty));
      else group.unknownQty = round(group.unknownQty + row.qty);
      if (row.note) group.notes.add(row.note);
      groups.set(key, group);
    }
    return [...groups.values()].map(({ first, qty, notes, lengths, unknownQty }): SupplyBulkInput['items'][number] => {
      const cutting = writeTemplateCutting(first.unit, lengths, unknownQty);
      if (cutting) notes.add(cutting);
      const note = [...notes].join('\n');
      if (qty > MAX_BASKET_QTY || note.length > 2000) throw new BadRequestException(`Разделите закупку «${first.name || first.materialId}» на несколько запусков`);
      return { materialId: first.materialId, qty, supplierId: first.supplierId || undefined, note: note || undefined };
    });
  }

  async order(id: string, dto: OrderBasketTemplateDto, user: AuthenticatedUser, scope: StockScope | null): Promise<BasketTemplateOrderResultDto> {
    const operationId = dto.operationId.toLowerCase();
    const lineId = dto.salesOrderLineId?.toLowerCase();
    const templateId = oid(id, 'шаблона');
    const _id = key(`C305:order:${String(templateId)}:${operationId}`);
    const { template, materials } = await this.load(id, user, scope);
    const fingerprint = hash(JSON.stringify({ revision: dto.templateRevision, qty: dto.qty, mode: dto.mode, lineId }));
    const replay = async () => {
      const saved = await this.orderedBaskets.findById(_id).lean().exec();
      if (!saved) return null;
      if (String(saved.createdBy) !== user.id || String(saved.templateOrderOrgId ?? '') !== (user.organizationId ?? '')) {
        throw new ForbiddenException('Квитанция относится к другому сотруднику или организации');
      }
      if (saved.templateOrderHash !== fingerprint || !saved.templateOrderReceipt) throw new ConflictException('Ключ запуска уже использован для другой команды');
      await this.salesContext(lineId, template.productId, user, undefined, true);
      return saved.templateOrderReceipt;
    };
    const previous = await replay();
    if (previous) return previous;
    await this.salesContext(lineId, template.productId, user);
    if (template.revision !== dto.templateRevision) throw new ConflictException('Ревизия сохранённой корзины изменилась');
    if (dto.mode === 'shortage') throw new ConflictException('Заказ по нехватке недоступен без проверенного распределения остатков и открытых закупок');
    const rows = template.rows.map(row => this.scale(row, dto.qty / template.baseQty));
    const assertRows = async (map: Map<string, Material>, session?: ClientSession) => {
      const suppliers = await this.suppliers(rows, session);
      for (const row of rows) {
        const problem = this.rowProblem(row, map, suppliers, dto.qty !== template.baseQty);
        if (problem) throw new ConflictException(`«${row.name || row.materialId}»: ${problem}`);
      }
    };
    await assertRows(materials);
    const plan = await this.supply.planBasketRequests(this.plannedItems(rows), scope, user.id, true);
    const actor = oid(user.id, 'сотрудника');
    try {
      return await this.connection.transaction(async session => {
        const current = await this.load(id, user, scope, session);
        await assertRows(current.materials, session);
        const salesContext = await this.salesContext(lineId, current.template.productId, user, session);
        await this.orderedBaskets.create([{ _id, state: 'submitted', revision: 1, rows: [], materialIds: materialsOf(rows),
          name: template.name, productId: template.productId, templateId, templateRevision: template.revision,
          templateQty: dto.qty, templateScale: dto.qty / template.baseQty, salesOrderLineId: salesContext?.salesOrderLineId,
          createdBy: actor, updatedBy: actor, templateOrderHash: fingerprint, organizationId: template.organizationId,
          ...(user.organizationId ? { templateOrderOrgId: oid(user.organizationId, 'организации') } : {}) }], { session });
        const made = await this.writer.write(plan, [], user.id, scope, session, salesContext);
        const result = { operationId, basketId: String(_id), ...made };
        await this.orderedBaskets.updateOne({ _id }, { $set: { templateOrderReceipt: result } }, { session }).exec();
        return result;
      });
    } catch (error) {
      const saved = (error as { code?: number }).code === 11000 ? await replay() : null;
      if (saved) return saved;
      throw error;
    }
  }
}
