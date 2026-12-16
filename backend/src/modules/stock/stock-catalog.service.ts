import { photoToFront } from '../../common/photo-main';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { normText } from '../../common/text/norm-text';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import { escapeRe, oid } from '../../common/list-query';
import { inScope, scopeMatch, type StockScope } from '../../common/stock-scope';
import { isUsedByCrm, isUsedInComposition } from '../../common/catalog/catalog-references';
import { CounterService } from '../counter/counter.service';
import { Material, MaterialDocument } from '../material/material.schema';
import { type ArticleDecision, decideArticle, isAutoArticle } from './article';
import { STOCK_VISIBLE } from '../../common/catalog/stock-visible';
import { CategoryResolver } from '../../common/catalog/category-resolver';
import { assertCoordinateFree, coordinateGuard } from './stock-coordinate';
import type { StockCoordinateDto } from './stock-coordinate.dto';
import { metalKind, mergeDims } from './metal';
import { QrService } from '../qr/qr.service';
import { StockCoreService } from './stock-core.service';
import { StockSearchService } from './stock-search.service';
import { StockCatalogNameService } from './stock-catalog-name.service';
import { StockBulk } from './stock-bulk';
import { StorageItem, StorageItemDocument } from './schemas/storage-item.schema';
import type { StockItemInput } from './stock.types';

const catalogNamePattern = (name: string) => new RegExp(`^\\s*${escapeRe(name.trim()).replace(/\s+/g, '\\s+')}\\s*$`, 'i');

/** Карточка позиции: создание, правка, фото, корзина, артикулы. */
@Injectable()
export class StockCatalogService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(StorageItem.name) private readonly storage: Model<StorageItemDocument>,
    @InjectModel(Material.name) private readonly materials: Model<MaterialDocument>,
    private readonly counter: CounterService,
    private readonly core: StockCoreService,
    private readonly search: StockSearchService,
    private readonly names: StockCatalogNameService,
    @Optional() private readonly qr?: QrService,
  ) {}

  private readonly logger = new Logger(StockCatalogService.name);

  /** C043: массовая правка отмеченных позиций и «Отменить» — подробности в stock-bulk.ts. */
  private readonly bulkOps = new StockBulk({
    db: () => this.connection.db!,
    resolveCategory: (dto) => this.resolveItemCategory(dto),
    markEdited: (_id) => this.core.markEdited(_id),
  });

  /** Внешняя транзакция импорта синхронизируется с обычным созданием на складе. */
  acquireNames(names: string[], session: ClientSession) {
    return this.names.acquire(names, session);
  }

  /** Материал с таким же наименованием (без учёта регистра и лишних пробелов). */
  async findMaterialByName(name: string, session?: ClientSession, stockOnly = false): Promise<MaterialDocument | null> {
    if (!name.trim()) return null;
    return this.materials.findOne({ name: catalogNamePattern(name), deletedAt: null, ...(stockOnly ? STOCK_VISIBLE : {}) }).session(session ?? null).exec();
  }

  /** Новая покупная номенклатура и заявка сохраняются вместе, без складского размещения. */
  withRequestMaterial<T>(
    input: { name: string; unit?: string; categoryId?: Types.ObjectId; photoIds?: Types.ObjectId[] },
    scope: StockScope | null | undefined,
    write: (materialId: Types.ObjectId, session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const name = input.name.trim().replace(/\s+/g, ' ');
    return this.names.run([name], async session => {
      const existing = await this.findMaterialByName(name, session, true);
      if (!inScope(scope, existing ?? { categoryId: input.categoryId })) {
        throw new ForbiddenException('Эта позиция не из вашего склада');
      }
      if (existing) return write(existing._id as Types.ObjectId, session);
      // Только при создании новой позиции. У существующей галереей управляют отдельно.
      const [material] = await this.materials.create([{
        name,
        ...(input.photoIds?.length ? { photoIds: input.photoIds, mainPhotoId: input.photoIds[0] } : {}),
        article: await this.autoArticle(session),
        materialKind: 'purchased',
        unit: input.unit?.trim() || 'шт',
        categoryId: input.categoryId,
        stockQty: 0,
      }], { session });
      return write(material._id as Types.ObjectId, session);
    });
  }

  /** Авто-артикул для позиции без артикула (в CRM поле обязательно): СКЛ-<год>-<номер>. */
  autoArticle(session?: ClientSession) {
    return session ? this.nextCatalogCode('MaterialArticle', 'СКЛ', session) : this.counter.next('MaterialArticle', 'СКЛ');
  }

  /** Внутренний код по префиксу категории — как MaterialService. */
  async skuFor(categoryId?: Types.ObjectId, session?: ClientSession): Promise<string | undefined> {
    if (!categoryId) return undefined;
    const cat = await this.connection.db!.collection('categories').findOne({ _id: categoryId }, { session });
    return cat?.skuPrefix ? (session ? this.nextCatalogCode('Material', String(cat.skuPrefix), session) : this.counter.next('Material', String(cat.skuPrefix))) : undefined;
  }

  private async nextCatalogCode(entity: string, prefix: string, session: ClientSession): Promise<string> {
    const year = new Date().getFullYear();
    // Тот же формат/счётчик, но без вложенной независимой транзакции CounterService.
    const result = await this.connection.db!.collection<{ seq: number }>('counters').findOneAndUpdate(
      { entity, prefix, year }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session },
    );
    return `${prefix}-${year}-${String(result?.seq ?? 1).padStart(3, '0')}`;
  }

  private resolveItemCategory(dto: StockItemInput): Promise<Types.ObjectId | undefined> {
    return dto.categoryId && Types.ObjectId.isValid(dto.categoryId)
      ? Promise.resolve(new Types.ObjectId(dto.categoryId))
      : new CategoryResolver(this.connection).resolve(dto.categoryName);
  }

  private async findStrictCategory(dto: StockItemInput, session: ClientSession) {
    const categories = this.connection.db!.collection('categories');
    const active = { type: 'material', deletedAt: null, isActive: { $ne: false } };
    const options = { projection: { name: 1 }, session };
    if (dto.categoryId) {
      return Types.ObjectId.isValid(dto.categoryId)
        ? categories.findOne({ ...active, _id: new Types.ObjectId(dto.categoryId) }, options)
        : null;
    }
    const key = normText(dto.categoryName);
    if (!key) return null;
    const rows = await categories.find(active, options).toArray();
    return rows.find((category) => normText(category.name) === key) ?? null;
  }

  /** Новая позиция: материал + строка остатка (0). Позиция с тем же наименованием не дублируется. */
  /** СМ.4: все позиции — из категорий роли, иначе 403. */
  assertInScope(materialIds: string[], scope: StockScope | null | undefined) {
    return this.core.assertMaterials(materialIds, scope);
  }

  /** СМ.4: новая позиция роли — только в её категории; категория не указана — первая своя. */
  async scopeNewItem(dto: StockItemInput, scope: StockScope): Promise<StockItemInput> {
    const own0 = new Set(scope.categoryIds);
    if (dto.categoryId) { if (own0.has(String(dto.categoryId))) return dto; throw new ForbiddenException('Эта категория не из вашего раздела склада'); }
    if (!dto.categoryName?.trim()) {
      if (scope.noCategory) return dto; // «Основной»: позиция без категории — его
      if (!scope.categoryIds.length) throw new ForbiddenException('Укажите категорию из вашего раздела склада');
      return { ...dto, categoryId: scope.categoryIds[0] };
    }
    const own = await this.connection.db!.collection('categories').find({ _id: { $in: scope.categoryIds.map((x) => new Types.ObjectId(x)) } }, { projection: { name: 1 } }).toArray();
    const hit = own.find((c) => normText(c.name) === normText(dto.categoryName));
    if (!hit) throw new ForbiddenException('Эта категория не из вашего раздела склада');
    return { ...dto, categoryId: String(hit._id) };
  }

  createFromCoordinate(dto: StockCoordinateDto, scope: StockScope) {
    return this.saveItem(dto, scope, true, dto);
  }

  createItem(dto: StockItemInput, scope?: StockScope | null, createOnly = false, categoryRequired = false) {
    return this.saveItem(dto, scope, createOnly, undefined, categoryRequired);
  }

  private async saveItem(dto: StockItemInput, scope?: StockScope | null, createOnly = false, coordinate?: StockCoordinateDto, categoryRequired = false) {
    const name = String(dto.name ?? '').trim();
    if (!name) throw new BadRequestException('Укажите наименование');
    if (scope) dto = await this.scopeNewItem(dto, scope);
    // Для старого режима сохраняем подготовку справочника вне повторяемой транзакции.
    const preliminary = coordinate ? null : await this.findMaterialByName(name);
    if (preliminary && !inScope(scope, preliminary)) throw new ForbiddenException('Эта позиция не из вашего склада');
    const legacyCategoryId = createOnly ? undefined : await this.resolveItemCategory(dto);
    const needsCategory = Boolean(dto.categoryId || normText(dto.categoryName) || categoryRequired || coordinate || (scope && !scope.noCategory));
    const locks = coordinate ? [name, coordinateGuard(coordinate)] : [name];
    const result = await this.names.run(locks, async (session) => {
      const category = createOnly && needsCategory ? await this.findStrictCategory(dto, session) : null;
      if (createOnly && needsCategory && !category) throw new BadRequestException('Выберите действующую категорию материалов этой зоны');
      const categoryId = category?._id ?? legacyCategoryId;
      if (coordinate && category && scope) {
        if (metalKind(category.name) !== coordinate.kind) throw new BadRequestException('Вид материала не соответствует категории.');
        await assertCoordinateFree(this.connection, coordinate, category._id, scope, session);
      }
      const saved = await this.persistItem(name, dto, categoryId, session, { scope, createOnly });
      if (createOnly) await this.ensureStorage(saved.id, dto, session);
      return saved;
    });
    // У обычного POST повтор чинит оборванный шаг. При добавлении в зону дубль отклоняется, поэтому строка остатка создаётся вместе с материалом.
    if (!createOnly) await this.finishItem(result.id, dto, true, result.reused);
    else if (dto.weightG !== undefined) await this.core.setWeightG(result.id, dto.weightG);
    await this.ensureItemQr(result.id);
    return this.search.getItem(String(result.id), createOnly ? scope : undefined);
  }

  /** C165: карточка и запись прихода используют один снимок и складскую блокировку имени. */
  async withReceiptItem(
    { categoryId, name, ...input }: { name: string; unit?: string; article?: string; categoryId?: Types.ObjectId },
    scope: StockScope | null,
    receive: (materialId: Types.ObjectId, session: ClientSession) => Promise<void>,
  ): Promise<string> {
    const materialId = await this.names.run([name], async session => {
      const matches = await this.materials.find({ name: catalogNamePattern(name), deletedAt: null }, { categoryId: 1 })
        .limit(2).session(session).lean().exec();
      if (matches.some(item => !inScope(scope, item))) throw new ForbiddenException('Эта позиция не из вашего склада');
      if (matches.length > 1) throw new ConflictException('Есть несколько позиций с таким названием. Выберите позицию в карточке заявки.');
      if (matches.length) {
        await receive(matches[0]._id, session);
        return matches[0]._id;
      }
      const category = categoryId && await this.connection.db!.collection('categories').findOne(
        { _id: categoryId, type: 'material', deletedAt: null }, { projection: { _id: 1 }, session },
      );
      const { id } = await this.insertItem(name, { name, ...input, invoiceName: name }, category?._id, session, scope);
      await receive(id, session);
      return id;
    });
    await this.ensureItemQr(materialId);
    return String(materialId);
  }

  private async persistItem(
    name: string, dto: StockItemInput, categoryId: Types.ObjectId | undefined, session: ClientSession,
    { scope, createOnly }: { scope?: StockScope | null; createOnly?: boolean } = {},
  ) {
    // Поиск в транзакции после записи блокировки решает, создавать ли материал.
    const existing = await this.findMaterialByName(name, session);
    if (existing) {
      if (!inScope(scope, existing)) throw new ForbiddenException('Эта позиция не из вашего склада');
      if (createOnly) throw new ConflictException('Материал с таким названием уже есть. Найдите его в списке.');
      await this.patchMaterial(existing, { ...dto, name: undefined, ...(existing.invoiceName ? { invoiceName: undefined } : {}) }, categoryId, session, scope);
      return { id: existing._id as Types.ObjectId, reused: true };
    }
    return this.insertItem(name, dto, categoryId, session, scope);
  }

  private async insertItem(name: string, dto: StockItemInput, categoryId: Types.ObjectId | undefined, session: ClientSession, scope?: StockScope | null) {
    if (!inScope(scope, { categoryId })) throw new ForbiddenException('Эта позиция не из вашего склада');
    if (dto.article?.trim()) await this.assertArticleFree(dto.article.trim(), undefined, session, scope);
    const [material] = await this.materials.create([{
      name, unit: dto.unit?.trim() || 'шт', article: dto.article?.trim() || (await this.autoArticle(session)),
      sku: await this.skuFor(categoryId, session), categoryId, notes: dto.notes, weightKg: dto.weightKg,
      ...(dto.fullName?.trim() ? { fullName: dto.fullName.trim() } : {}), ...(dto.invoiceName?.trim() ? { invoiceName: dto.invoiceName.trim() } : {}),
      ...(dto.assortment?.trim() ? { assortment: dto.assortment.trim() } : {}), ...(dto.materialGrade?.trim() ? { materialGrade: dto.materialGrade.trim() } : {}),
      ...(dto.typeName?.trim() ? { typeName: dto.typeName.trim() } : {}),
      ...(dto.dims ? { dimensions: mergeDims([], dto.dims) } : {}),
      ...(typeof dto.washed === 'boolean' ? { washed: dto.washed } : {}),
    }], { session });
    return { id: material._id as Types.ObjectId, reused: false };
  }

  private async ensureItemQr(id: Types.ObjectId) {
    await this.qr?.ensureCode('S', id).catch((error) => this.logger.warn(`QR не выдан: ${error?.message ?? error}`));
  }

  private async finishItem(_id: Types.ObjectId, dto: StockItemInput, ensureStorage: boolean, edited: boolean): Promise<void> {
    if (ensureStorage || dto.minQuantity !== undefined || dto.weightKg !== undefined) await this.ensureStorage(_id, dto);
    if (dto.weightG !== undefined) await this.core.setWeightG(_id, dto.weightG);
    if (edited) await this.core.markEdited(_id);
  }

  private async ensureStorage(_id: Types.ObjectId, dto: StockItemInput, session?: ClientSession): Promise<void> {
    const wh = await this.core.defaultWarehouse(session);
    const set = { ...(dto.minQuantity !== undefined ? { minQuantity: dto.minQuantity ?? 0 } : {}), ...(dto.weightKg !== undefined ? { weightKg: dto.weightKg } : {}) };
    const run = () => this.storage.updateOne(
      { warehouseId: wh._id, materialId: _id, zoneName: null },
      { $setOnInsert: { warehouseId: wh._id, materialId: _id, quantity: 0, reservedQty: 0, isActive: true, deletedAt: null, photos: [], ...(dto.minQuantity === undefined ? { minQuantity: 0 } : {}) },
        ...(Object.keys(set).length ? { $set: set } : {}) },
      { upsert: true, ...(session ? { session } : {}) },
    ).exec();
    try { await run(); } catch (error) {
      const e = error as { code?: number; keyPattern?: Record<string, number> };
      if (session || e.code !== 11000 || e.keyPattern?.warehouseId !== 1 || e.keyPattern?.materialId !== 1) throw error;
      await run(); // параллельный post-commit upsert уже вставил ту же строку
    }
  }

  private withExistingMaterial<T>(_id: Types.ObjectId, work: (session: ClientSession) => Promise<T>) {
    // Первое чтение задаёт нижнюю границу времени снимка. Живую карточку или корзину проверяет work внутри транзакции.
    return this.names.run([], work, session => this.materials.collection.findOne({ _id }, { session, projection: { _id: 1 } }));
  }

  async updateItem(materialId: string, dto: StockItemInput, scope?: StockScope | null) {
    if (!Types.ObjectId.isValid(materialId)) throw new BadRequestException('Некорректный id позиции');
    const _id = new Types.ObjectId(materialId);
    const categoryId = await this.resolveItemCategory(dto);
    await this.withExistingMaterial(_id, async (session) => {
      const mat = await this.materials.findOne({ _id, deletedAt: null }).session(session).exec();
      if (!mat) throw new NotFoundException('Позиция не найдена');
      // Старое и новое имя — в одном фиксированном порядке. Stale Material даст WriteConflict и retry callback.
      await this.names.acquire([mat.name, dto.name?.trim() || mat.name], session);
      if (dto.name?.trim()) {
        const twin = await this.findMaterialByName(dto.name.trim(), session);
        if (twin && String(twin._id) !== materialId) throw new ConflictException('Позиция с таким наименованием уже существует');
      }
      await this.patchMaterial(mat, dto, categoryId, session, scope);
    });
    await this.finishItem(_id, dto, false, true);
    return this.search.getItem(materialId);
  }

  private async patchMaterial(mat: MaterialDocument, dto: StockItemInput, categoryId: Types.ObjectId | undefined, session: ClientSession, scope?: StockScope | null): Promise<void> {
    const _id = mat._id as Types.ObjectId;
    const set: Record<string, unknown> = {};
    if (dto.name?.trim()) set.name = dto.name.trim();
    if (dto.unit?.trim()) set.unit = dto.unit.trim();
    if (dto.article?.trim() && dto.article.trim() !== mat.article) {
      // АР.3: артикул уникален; прежний автоартикул остаётся внутренним кодом; откуда — «вручную»
      await this.assertArticleFree(dto.article.trim(), _id, session, scope);
      set.article = dto.article.trim();
      await this.connection.db!.collection('materials').updateOne({ _id }, { $set: { articleSource: 'вручную', articleSetAt: new Date(), ...(isAutoArticle(mat.article) && mat.article ? { internalArticle: mat.article } : {}) } }, { session });
    }
    if (dto.notes !== undefined) set.notes = dto.notes;
    if (dto.fullName !== undefined) set.fullName = dto.fullName.trim() || null;
    if (dto.invoiceName !== undefined) set.invoiceName = dto.invoiceName.trim() || null;
    if (dto.weightKg !== undefined) set.weightKg = dto.weightKg;
    for (const k of ['assortment', 'materialGrade'] as const) if (dto[k] !== undefined) set[k] = dto[k]?.trim() || null;
    // C043: ручной тип позиции; пусто — стереть (тип снова вычисляется из названия)
    if (dto.typeName !== undefined) set.typeName = dto.typeName?.trim() || null;
    if (dto.washed !== undefined) set.washed = dto.washed;
    if (dto.dims) set.dimensions = mergeDims(mat.dimensions, dto.dims);
    if (categoryId) set.categoryId = categoryId;
    if (Object.keys(set).length) await this.materials.updateOne({ _id, deletedAt: null }, { $set: set }, { session }).exec();
  }

  async addPhoto(materialId: string, photoId: string) {
    if (!Types.ObjectId.isValid(materialId) || !Types.ObjectId.isValid(photoId)) throw new BadRequestException('Некорректный id');
    const _id = new Types.ObjectId(materialId);
    const pid = new Types.ObjectId(photoId);
    const res = await this.materials.updateOne({ _id, deletedAt: null }, { $addToSet: { photoIds: pid } }).exec();
    if (!res.matchedCount) throw new NotFoundException('Позиция не найдена');
    await this.materials.updateOne({ _id, $or: [{ mainPhotoId: null }, { mainPhotoId: { $exists: false } }] }, { $set: { mainPhotoId: pid } }).exec();
    return this.search.getItem(materialId);
  }

  /** Сделать фото главным: первое в списке и mainPhotoId (его читает CRM). */
  async mainPhoto(materialId: string, photoId: string) {
    const _id = oid(materialId, 'позиции'); const pid = oid(photoId, 'фото');
    await photoToFront((f, u) => this.materials.updateOne(f, u).exec(), { _id, deletedAt: null }, pid);
    await this.materials.updateOne({ _id }, { $set: { mainPhotoId: pid } }).exec();
    await this.core.markEdited(_id);
    return this.search.getItem(materialId);
  }

  async removePhoto(materialId: string, photoId: string) {
    const _id = oid(materialId, 'позиции'); const pid = oid(photoId, 'фото');
    const m = await this.materials.findOne({ _id, deletedAt: null }, { photoIds: 1, mainPhotoId: 1 }).lean().exec();
    if (!m) throw new NotFoundException('Позиция не найдена');
    const rest = ((m.photoIds ?? []) as Types.ObjectId[]).filter((p) => String(p) !== String(pid));
    const main = String(m.mainPhotoId ?? '') === String(pid) ? rest[0] ?? null : m.mainPhotoId ?? null;
    await this.materials.updateOne({ _id }, { $set: { photoIds: rest, mainPhotoId: main } }).exec();
    await this.core.markEdited(_id);
    return this.search.getItem(materialId);
  }
  /** Артикул уже у другой позиции — 409 с названием доступной позиции (АР.3: артикул уникален в общей схеме). */
  private async assertArticleFree(article: string, self?: Types.ObjectId, session?: ClientSession, scope?: StockScope | null) {
    const twin = await this.materials.findOne({ article: new RegExp(`^\\s*${escapeRe(article)}\\s*$`, 'i'), deletedAt: null, ...(self ? { _id: { $ne: self } } : {}) }, { name: 1, categoryId: 1 }).session(session ?? null).lean().exec();
    if (twin && !inScope(scope, twin)) throw new ConflictException(`Артикул «${article}» уже используется`);
    if (twin) throw new ConflictException(`Артикул «${article}» уже у позиции «${twin.name}» — это одна и та же позиция? Тогда объедините их или поправьте артикул`);
  }

  /**
   * Артикул из заявки / листа в позицию (АР.2): только если у позиции пусто или автоартикул СКЛ-… (он остаётся
   * внутренним кодом); свой артикул позиции не перезаписывается (расхождение — в «Требуют заполнения», fill-audit).
   * source — откуда: «заявка №14», «Google-таблица, лист «Склад»».
   */
  async adoptArticle(materialId: Types.ObjectId | string, incoming: unknown, source: string, scope?: StockScope | null): Promise<ArticleDecision> {
    if (!materialId || !Types.ObjectId.isValid(String(materialId))) return 'skip';
    const _id = new Types.ObjectId(String(materialId));
    const db = this.connection.db!;
    const active = { _id, deletedAt: null };
    const allowed = scope ? { $and: [active, scopeMatch(scope)] } : active;
    const mat = await db.collection('materials').findOne(allowed, { projection: { article: 1 } });
    if (!mat) return 'skip';
    const inc = String(incoming ?? '').trim();
    const taken = inc && !isAutoArticle(inc) ? !!(await db.collection('materials').findOne({ _id: { $ne: _id }, deletedAt: null, article: new RegExp(`^\\s*${escapeRe(inc)}\\s*$`, 'i') }, { projection: { _id: 1 } })) : false;
    const d = decideArticle(mat.article, inc, taken);
    if (d !== 'set') return d;
    try {
      const result = await db.collection('materials').updateOne({ ...allowed, article: mat.article ?? null }, {
        $set: { article: inc, articleSource: source, articleSetAt: new Date(), ...(mat.article ? { internalArticle: mat.article } : {}) },
      });
      return result.matchedCount ? 'set' : 'skip';
    } catch { return 'duplicate'; } // уникальный индекс (другое написание того же артикула)
  }

  /**
   * В корзину: только пустая позиция (без остатка и брони) и не используемая в CRM.
   * Иначе 409 с объяснением, что сделать.
   */
  async removeItem(materialId: string) {
    const _id = oid(materialId, 'позиции');
    const item = await this.search.getItem(materialId);
    if (item.quantity > 0) throw new ConflictException(`На складе остаток ${item.quantity} ${item.unit ?? ''} — сначала спишите его или сделайте корректировку до 0`.replace(/\s+—/, ' —'));
    if (item.reservedQty > 0) throw new ConflictException(`По позиции есть бронь ${item.reservedQty} — сначала снимите бронь`);
    const db = this.materials.db;
    if ((await isUsedInComposition(db, 'material', _id)) || (await isUsedByCrm(db, 'material', _id))) {
      throw new ConflictException('Позиция используется в CRM (состав изделий, калькуляции или закупки) — удалить нельзя');
    }
    const now = new Date();
    await this.materials.updateOne({ _id, deletedAt: null }, { $set: { deletedAt: now } }).exec();
    await this.core.markEdited(_id);
    await this.storage.updateMany({ materialId: _id, deletedAt: null }, { $set: { deletedAt: now } }).exec();
    return { id: materialId, deleted: true };
  }

  async restoreItem(materialId: string) {
    const _id = oid(materialId, 'позиции');
    const when = await this.withExistingMaterial(_id, async (session) => {
      const mat = await this.materials.findOne({ _id, deletedAt: { $ne: null } }).setOptions({ includeSoftDeleted: true }).session(session).lean().exec();
      if (!mat) throw new NotFoundException('Позиции нет в корзине');
      await this.names.acquire([mat.name], session);
      const twin = await this.findMaterialByName(mat.name, session);
      if (twin) throw new ConflictException(`Уже есть позиция «${twin.name}» — переименуйте её или удалите, потом восстановите эту`);
      await this.materials.updateOne({ _id }, { $set: { deletedAt: null } }, { session }).setOptions({ includeSoftDeleted: true }).exec();
      return (mat as { deletedAt?: Date }).deletedAt;
    });
    // Строки остатка, удалённые вместе с позицией, возвращаются вместе с ней
    await this.storage.updateMany({ materialId: _id, deletedAt: when }, { $set: { deletedAt: null } }).setOptions({ includeSoftDeleted: true }).exec();
    return this.search.getItem(materialId);
  }

  /** C043: массовая правка отмеченных позиций — подробности в stock-bulk.ts. */
  bulkUpdate(dto: Parameters<StockBulk['run']>[0]) {
    return this.bulkOps.run(dto);
  }

  /** C043: «Отменить» массовую правку позиций — прежние значения возвращаются. */
  bulkRestore(dto: Parameters<StockBulk['restore']>[0]) {
    return this.bulkOps.restore(dto);
  }

}
