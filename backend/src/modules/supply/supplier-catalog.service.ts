import { materialPhotoIds } from '../../common/catalog/purchase-line-details';
import { stockCatalogRequest } from '../../common/catalog/catalog-selection';
import { loadLivePhotos, photoObjectIds } from '../../common/product-photos';
import { catalogPipeGroup, pipeSource } from './catalog-pipe-group';
import { photoToFront } from '../../common/photo-main';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createHash } from 'crypto';
import * as ExcelJS from 'exceljs';
import { Connection, Types } from 'mongoose';
import { STOCK_VISIBLE, withPartsOf } from '../../common/catalog/stock-visible';
import { oid, oids } from '../../common/list-query';
import { inScope, scopeMatch, type StockScope } from '../../common/stock-scope';
import { assertDocInScope, docScopeMatch } from '../../common/supply-scope';
import { normSearch } from '../../common/text/search-norm';
import { SupplierAliases } from './supplier-aliases';
import {
  CatRow, ExistingItem, MAX_IMPORT_ROWS, RowStatus, TEMPLATE_COLUMNS, classifyRow, itemKey, normColor, parseDate, parseSheet,
} from './supplier-catalog-import';
import { productUrl } from './product-url';
import { CatalogItemDto, CatalogItemPatchDto } from './dto-catalog';
import {
  collectSupplierCatalogPage, SUPPLIER_CATALOG_SEARCH_FIELDS, supplierSearchDimensions, type CatalogSearchRow,
} from './supplier-catalog-selection';

type Doc = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Source = 'excel' | 'request' | 'stock' | 'manual';

/** Данные для записи одной позиции каталога. */
export interface UpsertData {
  supplierId: Types.ObjectId; article: string; color: string; name: string; unit?: string; price?: number | null;
  priceDate?: Date | null; optGroup?: string; note?: string; materialId?: Types.ObjectId | null; categoryId?: Types.ObjectId | null; productUrl?: string; source: Source;
}

// Из складской записи в прайс передаём только текст размера. Старые нетекстовые значения пропускаем.
function materialSize(m: Doc | undefined, showSize: boolean) {
  if (!showSize || !m || m.deletedAt != null || m.materialKind === 'part' || m.isProfile === true) return {};
  const size = typeof m.assortment === 'string' ? m.assortment.trim() : '';
  return size ? { materialSize: size } : {};
}

/** Строка каталога для материала без предложения (view=all): те же поля, что у предложения, поставщика нет. */
export function materialRow(m: Doc, stockQty: number | null, showSize = false) {
  return {
    ...materialSize(m, showSize), id: 'm:' + String(m._id), kind: 'material', materialId: String(m._id), materialName: String(m.name ?? ''), materialArticle: String(m.article ?? ''),
    name: String(m.name ?? ''), article: String(m.article ?? ''), unit: m.unit ? String(m.unit) : '', categoryId: m.categoryId ? String(m.categoryId) : null,
    stockQty, supplierId: null, supplierName: '', supplierInn: '', color: '', priceHint: null, priceDate: null, optGroup: '', note: '', productUrl: null, source: 'material',
    inStock: null, photoUrl: '', photos: [], thumb: '', priceHistory: [], updatedAt: null,
  };
}

const STALE_DAYS = 180;
const DAY = 86400000;

// Сырые поля могут быть пустыми или иметь старый неподдерживаемый тип.
const visiblePrice = { $cond: [
  { $and: [
    { $in: [{ $type: '$priceHint' }, ['int', 'long', 'double']] },
    { $gt: ['$priceHint', -Infinity] }, { $lt: ['$priceHint', Infinity] },
  ] },
  '$priceHint', null,
] };
const visiblePriceDate = { $let: {
  vars: { last: { $arrayElemAt: [{ $cond: [{ $isArray: '$priceHistory' }, '$priceHistory', []] }, -1] } },
  in: { $let: {
    vars: { date: { $ifNull: ['$priceDate', '$$last.date'] } },
    in: { $cond: [{ $eq: [{ $type: '$$date' }, 'date'] }, '$$date', null] },
  } },
} };

const noPriceMatch = { $expr: { $eq: [visiblePrice, null] } };
const stalePriceMatch = () => ({ $expr: { $and: [
  { $ne: [visiblePrice, null] },
  // BSON null расположен перед датами. Поэтому неизвестная дата тоже просрочена.
  { $lt: [visiblePriceDate, new Date(Date.now() - STALE_DAYS * DAY)] },
] } });

/** Каталог поставщиков v2: список, счётчики, правка, импорт/экспорт Excel. Таблица одна — `supplieritems`. */
@Injectable()
export class SupplierCatalogService {
  constructor(@InjectConnection() private readonly conn: Connection) {}

  private get items() { return this.conn.db!.collection('supplieritems'); }
  private coll(n: string) { return this.conn.db!.collection(n); }

  // ───────── список и счётчики ─────────

  /** Категории материалов: id → parentId (для поддеревьев). */
  private async catParents() {
    const cats = await this.coll('categories').find({ type: 'material' }, { projection: { name: 1, parentId: 1 } }).toArray();
    return { cats, parent: new Map(cats.map((c) => [String(c._id), c.parentId ? String(c.parentId) : null])) };
  }

  /** Виртуальные группы для чтения. Ссылки материалов и предложений сохраняют исходную категорию. */
  private async pipeIndex(scope?: StockScope | null) {
    const { cats } = await this.catParents();
    const sources = cats.filter(c => pipeSource(String(c.name)));
    const categoryIds = sources.map(c => c._id);
    const categoryNames = new Map(sources.map(c => [String(c._id), String(c.name)]));
    const select = { categoryId: { $in: [...categoryIds, ...categoryIds.map(String)] }, deletedAt: null };
    const [materials, linked, offerScope] = await Promise.all([
      this.coll('materials').find({ $and: [select, { ...STOCK_VISIBLE }, scopeMatch(scope)] }, { projection: { categoryId: 1, name: 1, dimensions: 1, materialGrade: 1, assortment: 1 } }).toArray(),
      this.offerMaterialIds(),
      docScopeMatch(this.conn, scope),
    ]);
    const offers = await this.items.find({
      deletedAt: null, $and: [offerScope, { $or: [{ categoryId: select.categoryId }, { materialId: { $in: materials.map(m => m._id) } }] }],
    }, { projection: { categoryId: 1, materialId: 1, name: 1, supplierId: 1 } }).toArray();
    const byId = new Map(materials.map(m => [String(m._id), m]));
    const linkedIds = new Set(linked.map(String));
    const groups = new Map<string, { id: string; name: string; materials: Types.ObjectId[]; offers: Types.ObjectId[]; suppliers: Map<string, number> }>();
    const groupFor = (categoryId: unknown, material: Doc, offerName?: string) => {
      const key = catalogPipeGroup(categoryNames.get(String(categoryId)) || '', material, offerName);
      let group = groups.get(key.id);
      if (!group) { group = { ...key, materials: [], offers: [], suppliers: new Map() }; groups.set(key.id, group); }
      return group;
    };
    for (const m of materials) if (!linkedIds.has(String(m._id))) groupFor(m.categoryId, m).materials.push(m._id);
    for (const o of offers) {
      const material = byId.get(String(o.materialId));
      const g = groupFor(material?.categoryId ?? o.categoryId, material ?? {}, o.name);
      g.offers.push(o._id);
      const supplier = String(o.supplierId);
      g.suppliers.set(supplier, (g.suppliers.get(supplier) || 0) + 1);
    }
    return { groups, sourceIds: categoryIds.map(String) };
  }

  /**
   * Условия поиска: название, артикул (и примечание у предложений) либо название категории —
   * на плитках написано «Метизы», человек так и ищет (находка ИИ-тестировщика 2026-11-11, AIT-6).
   */
  private async searchOr(s: string, withNote: boolean): Promise<Doc[]> {
    const re = new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const or: Doc[] = [];
    const size = supplierSearchDimensions(s);
    if (size) {
      const { text: dimensionsText } = size;
      or.push({ name: dimensionsText }, { article: dimensionsText });
      if (withNote) or.push({ note: dimensionsText });
      const dimensions = size.values.map(axis => ({ $elemMatch: axis }));
      const dimensionsOr = [{ assortment: dimensionsText }, { dimensions: { $all: dimensions } }];
      if (withNote) {
        const ids = await this.coll('materials').distinct('_id', { deletedAt: null, $or: [...dimensionsOr, { name: dimensionsText }] });
        if (ids.length) or.push({ materialId: { $in: ids } });
      } else or.push(...dimensionsOr);
      return or;
    }
    or.push({ name: re }, { article: re });
    if (withNote) or.push({ note: re });
    const hit = await this.searchCategories(re);
    if (hit.length) or.push({ categoryId: { $in: hit } });
    return or;
  }

  private async searchCategories(text: RegExp) {
    const { cats } = await this.catParents();
    const hit = cats.filter((c) => text.test(String(c.name ?? ''))).map((c) => c._id as Types.ObjectId);
    return hit.length ? this.withDescendants(hit) : [];
  }

  /** Выбранные категории + все их потомки. */
  private async withDescendants(ids: Types.ObjectId[]) {
    const { parent } = await this.catParents();
    const want = new Set(ids.map(String));
    const res = new Set(want);
    for (const id of parent.keys()) {
      for (let cur: string | null = id, depth = 0; cur && depth < 20; cur = parent.get(cur) ?? null, depth++) {
        if (want.has(cur)) { res.add(id); break; }
      }
    }
    return [...res].map((s) => new Types.ObjectId(s));
  }

  private async filter(q: Record<string, string | undefined>, scope?: StockScope | null, pipeOffers?: Types.ObjectId[]): Promise<Doc> {
    const f: Doc = { deletedAt: null };
    const sup = oids(q.supplierId), mat = oids(q.materialId);
    if (sup.length) f.supplierId = { $in: sup };
    if (q.categoryId?.startsWith('pipe:')) f._id = { $in: pipeOffers ?? (await this.pipeIndex(scope)).groups.get(q.categoryId)?.offers ?? [] };
    else if (q.categoryId === 'none') f.categoryId = null;
    else {
      const cat = oids(q.categoryId);
      if (cat.length) f.categoryId = { $in: await this.withDescendants(cat) };
    }
    if (mat.length) f.materialId = { $in: mat };
    if (q.unmatched === '1') f.materialId = null;
    if (q.noPrice === '1' || q.stale === '1') {
      f.$and = [
        ...(q.noPrice === '1' ? [noPriceMatch] : []),
        ...(q.stale === '1' ? [stalePriceMatch()] : []),
      ];
    }
    const s = String(q.search ?? '').trim();
    if (s) f.$or = await this.searchOr(s, true);
    if (scope) f.$and = [...((f.$and as unknown[] | undefined) ?? []), await docScopeMatch(this.conn, scope)]; // склады (WZ)
    return f;
  }

  private async present(docs: Doc[], scope?: StockScope | null, showSize = false) {
    const orgIds = [...new Set(docs.map((d) => String(d.supplierId)))].filter((s) => Types.ObjectId.isValid(s)).map((s) => new Types.ObjectId(s));
    const matIds = [...new Set(docs.map((d) => d.materialId && String(d.materialId)).filter(Boolean))].map((s) => new Types.ObjectId(s as string));
    const [orgs, mats, stock] = await Promise.all([
      orgIds.length ? this.coll('organizations').find({ _id: { $in: orgIds } }, { projection: { name: 1, shortName: 1, inn: 1 } }).toArray() : [],
      matIds.length ? this.coll('materials').find({ $and: [{ _id: { $in: matIds } }, scopeMatch(scope)] }, { projection: { name: 1, article: 1, stockQty: 1,
        ...(showSize ? { assortment: 1, deletedAt: 1, materialKind: 1, isProfile: 1 } : {}),
      } }).toArray() : [],
      // остаток — из storageitems (ДМ.5); materials.stockQty — запасной, если записей нет
      matIds.length ? this.coll('storageitems').aggregate([{ $match: { materialId: { $in: matIds }, deletedAt: null } }, { $group: { _id: '$materialId', qty: { $sum: '$quantity' } } }]).toArray() : [],
    ]);
    const sq = new Map(stock.map((x) => [String(x._id), Number(x.qty) || 0]));
    const pu = await loadLivePhotos(this.conn.db!, docs.flatMap(d => photoObjectIds(d.photoIds)));
    const on = new Map(orgs.map((o) => [String(o._id), o]));
    const mn = new Map(mats.map((m) => [String(m._id), m]));
    // Между выбором ID и чтением карточки материал мог перейти на другой склад.
    return docs.filter((d) => !scope || !d.materialId || mn.has(String(d.materialId))).map((d) => {
      const ph = photoObjectIds(d.photoIds).flatMap(p => {
        const photo = pu.get(String(p));
        return photo ? [{ id: photo.id, url: photo.url, thumb: photo.thumb }] : [];
      });
      const o =on.get(String(d.supplierId)), m = d.materialId ? mn.get(String(d.materialId)) : undefined;
      const last = Array.isArray(d.priceHistory) && d.priceHistory.length ? d.priceHistory[d.priceHistory.length - 1] : null;
      const priceDate = d.priceDate ?? last?.date ?? null;
      return {
        photos: ph, thumb: ph[0]?.thumb ?? (d.photoUrl ? String(d.photoUrl) : ''),
        id: String(d._id), supplierId: String(d.supplierId), supplierName: o ? String(o.shortName || o.name) : '', supplierInn: o?.inn ? String(o.inn) : '',
        article: String(d.article ?? ''), name: String(d.name ?? ''), color: d.color ? String(d.color) : '', unit: d.unit ? String(d.unit) : '',
        priceHint: typeof d.priceHint === 'number' && Number.isFinite(d.priceHint) ? d.priceHint : null,
        priceDate: priceDate instanceof Date ? priceDate.toISOString() : null,
        optGroup: d.optGroup ? String(d.optGroup) : '', note: d.note ? String(d.note) : '', productUrl: typeof d.productUrl === 'string' ? d.productUrl : null, source: d.source ?? 'excel',
        ...materialSize(m, showSize),
        materialId: d.materialId ? String(d.materialId) : null, materialName: m ? String(m.name) : '', materialArticle: m ? String(m.article ?? '') : '',
        stockQty: d.materialId && sq.has(String(d.materialId)) ? sq.get(String(d.materialId))! : m && typeof m.stockQty === 'number' ? m.stockQty : null,
        categoryId: d.categoryId ? String(d.categoryId) : null, inStock: d.inStock ?? null, photoUrl: d.photoUrl ?? '',
        priceHistory: (d.priceHistory ?? []).map((h: Doc) => ({ price: h.price, date: h.date instanceof Date ? h.date.toISOString() : null, source: h.source })),
        updatedAt: d.updatedAt instanceof Date ? d.updatedAt.toISOString() : null,
      };
    });
  }

  private async one(id: string) {
    return (await this.present([(await this.items.findOne({ _id: oid(id) }))!]))[0];
  }

  /** Одна позиция — карточка открывается по ссылке и после обновления страницы (не только из списка). */
  /** Склады (WZ): позиция каталога должна быть из своего склада (чтение и запись по id), иначе 403. */
  async assertItem(id: string, scope: StockScope | null): Promise<void> {
    if (!scope) return;
    const d = await this.items.findOne({ _id: oid(id) }, { projection: { materialId: 1, categoryId: 1 } });
    if (d) await assertDocInScope(this.conn, scope, d, 'Эта позиция каталога не из вашего склада');
  }

  async get(id: string, scope?: StockScope | null, showSize = false) {
    // строка «позиция склада без предложения» (view=all) имеет id `m:<materialId>` — открыть её по прямой ссылке (ИИ-тестировщик 2026-11-10: «Некорректный id записи»)
    if (id.startsWith('m:')) {
      const m = await this.coll('materials').findOne({ _id: oid(id.slice(2)), deletedAt: null });
      if (!m) throw new NotFoundException('Позиция склада не найдена — возможно, удалена');
      await assertDocInScope(this.conn, scope, { materialId: m._id, categoryId: m.categoryId }, 'Эта позиция не из вашего склада');
      return (await this.presentMaterials([m], showSize && inScope(scope, { _id: m._id, categoryId: m.categoryId })))[0];
    }
    const d = await this.items.findOne({ _id: oid(id), deletedAt: null });
    if (!d) throw new NotFoundException('Позиция каталога не найдена — возможно, удалена');
    await assertDocInScope(this.conn, scope, d, 'Эта позиция каталога не из вашего склада');
    const [row] = await this.present([d], scope, showSize);
    if (!row) throw new ForbiddenException('Эта позиция каталога не из вашего склада');
    return row;
  }

  async addPhoto(id: string, photoId: string) {
    const pid = oid(photoId, 'фото');
    if (!(await this.coll('photos').countDocuments({ _id: pid }))) throw new NotFoundException('Фото не найдено — загрузите ещё раз');
    const r = await this.items.updateOne({ _id: oid(id), deletedAt: null }, { $addToSet: { photoIds: pid }, $set: { updatedAt: new Date() } });
    if (!r.matchedCount) throw new NotFoundException('Позиция каталога не найдена');
    return this.one(id);
  }

  async mainPhoto(id: string, photoId: string) {
    await photoToFront((f, u) => this.items.updateOne(f, u), { _id: oid(id), deletedAt: null }, oid(photoId, 'фото'));
    return this.one(id);
  }

  async removePhoto(id: string, photoId: string) {
    const r = await this.items.updateOne({ _id: oid(id), deletedAt: null }, { $pull: { photoIds: oid(photoId, 'фото') } as Doc, $set: { updatedAt: new Date() } });
    if (!r.matchedCount) throw new NotFoundException('Позиция каталога не найдена');
    return this.one(id);
  }

  /** Значение для сортировки должно совпадать с тем, что показано пользователю. */
  private sortValue(q: Record<string, string | undefined>): Doc | null {
    const sort = q.sort?.replace(/^-/, '');
    if (sort === 'price') return visiblePrice;
    if (sort === 'priceDate') return visiblePriceDate;
    return null;
  }

  private sortOf(q: Record<string, string | undefined>, metric: boolean, combined = false): Record<string, 1 | -1> {
    const dir = q.dir === 'desc' || q.sort?.startsWith('-') ? -1 : 1;
    const tail: Record<string, 1> = combined ? { _id: 1, k: 1 } : { _id: 1 };
    return metric ? { missing: 1, value: dir, name: 1, ...tail } : { name: dir, ...tail };
  }

  private missingMetric() {
    return { $set: { missing: { $cond: [{ $eq: ['$value', null] }, 1, 0] } } };
  }

  private async offerPage(filter: Doc, q: Record<string, string | undefined>, page: number, limit: number) {
    const value = this.sortValue(q);
    const skip = (page - 1) * limit;
    if (!value) {
      // Обычное название остаётся индексным запросом без агрегации.
      return this.items.find(filter).sort(this.sortOf(q, false)).skip(skip).limit(limit).toArray();
    }
    const rows = await this.items.aggregate([
      { $match: filter },
      { $project: { name: 1, value } },
      this.missingMetric(),
      { $sort: this.sortOf(q, true) },
      { $skip: skip }, { $limit: limit }, { $project: { _id: 1 } },
    ], { allowDiskUse: true }).toArray();
    if (!rows.length) return [];
    const docs = await this.items.find({ $and: [filter, { _id: { $in: rows.map((row) => row._id) } }] }).toArray();
    const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
    return rows.flatMap((row) => {
      const doc = byId.get(String(row._id));
      return doc ? [doc] : [];
    });
  }

  /** Материалы, у которых есть хотя бы одно живое предложение. */
  private offerMaterialIds() {
    return this.items.distinct('materialId', { deletedAt: null, materialId: { $ne: null } });
  }

  /** view=all: фильтр материалов БЕЗ предложений; null — материалы в этой выборке не нужны. */
  private async materialFilter(q: Record<string, string | undefined>, scope: StockScope | null | undefined, pipeMaterials?: Types.ObjectId[]): Promise<Doc | null> {
    if (oids(q.supplierId).length || oids(q.materialId).length || q.unmatched === '1' || q.noPrice === '1' || q.stale === '1') return null;
    const and: Doc[] = [{ deletedAt: null }, { _id: { $nin: await this.offerMaterialIds() } }];
    if (!withPartsOf(q.withParts)) and.push({ ...STOCK_VISIBLE }); // C057: детали PDM и сортаменты скрыты
    if (q.categoryId?.startsWith('pipe:')) and.push({ _id: { $in: pipeMaterials ?? (await this.pipeIndex(scope)).groups.get(q.categoryId)?.materials ?? [] } });
    else if (q.categoryId === 'none') and.push({ categoryId: null });
    else {
      const cat = oids(q.categoryId);
      if (cat.length) and.push({ categoryId: { $in: await this.withDescendants(cat) } });
    }
    const s = String(q.search ?? '').trim();
    if (s) and.push({ $or: await this.searchOr(s, false) });
    if (scope) and.push(scopeMatch(scope));
    return { $and: and };
  }

  /** Строка каталога для материала без предложения (view=all). */
  private async presentMaterials(mats: Doc[], showSize = false) {
    const ids = mats.map((m) => m._id);
    const stock = ids.length ? await this.coll('storageitems').aggregate([{ $match: { materialId: { $in: ids }, deletedAt: null } }, { $group: { _id: '$materialId', qty: { $sum: '$quantity' } } }]).toArray() : [];
    const sq = new Map(stock.map((x) => [String(x._id), Number(x.qty) || 0]));
    // фото позиции склада: без них карточка «без поставщика» не показывала только что добавленное фото (владелец 2026-11-12)
    const pu = await loadLivePhotos(this.conn.db!, mats.flatMap(materialPhotoIds));
    return mats.map((m) => {
      const photos = materialPhotoIds(m).flatMap(p => {
        const photo = pu.get(String(p));
        return photo ? [{ id: photo.id, url: photo.url, thumb: photo.thumb }] : [];
      });
      return { ...materialRow(m, sq.get(String(m._id)) ?? (typeof m.stockQty === 'number' ? m.stockQty : null), showSize), photos, thumb: photos[0]?.thumb ?? '' };
    });
  }

  private async catalogFacetKeys(
    q: Record<string, string | undefined>,
    scope: StockScope | null | undefined,
    page: number,
    limit: number,
    request: ReturnType<typeof stockCatalogRequest>,
    exportOrder = false,
  ) {
    const combined = q.view === 'all';
    const onlyMaterials = combined && q.supplierId === 'none';
    const group = q.categoryId?.startsWith('pipe:') ? (await this.pipeIndex(scope)).groups.get(q.categoryId) : undefined;
    const basis = { ...q, search: undefined };
    const offers = onlyMaterials ? null : await this.filter(basis, scope, group?.offers ?? []);
    const materials = combined ? await this.materialFilter(basis, scope, group?.materials ?? []) : null;
    const search = String(q.search ?? '').trim();
    const size = supplierSearchDimensions(search);
    const hit = search && !size ? await this.searchCategories(new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')) : [];
    const value = exportOrder ? null : this.sortValue(q);
    const materialProjection: Doc = {
      ...SUPPLIER_CATALOG_SEARCH_FIELDS, ...(value ? { value: { $literal: null } } : {}), k: { $literal: 'm' },
    };
    const offerProjection: Doc = {
      ...SUPPLIER_CATALOG_SEARCH_FIELDS, ...(value ? { value } : {}), ...(size ? { materialId: 1 } : {}),
      ...(exportOrder ? { supplierId: 1 } : {}), k: { $literal: 'o' },
    };
    const pipeline: Doc[] = offers ? [
      { $match: offers }, { $project: offerProjection },
    ] : [
      { $match: materials ?? { _id: { $in: [] } } }, { $project: materialProjection },
    ];
    if (offers && materials) pipeline.push({ $unionWith: { coll: 'materials', pipeline: [
      { $match: materials }, { $project: materialProjection },
    ] } });
    // Сортировка совпадает со штатным списком, в том числе с нулевой и отсутствующей ценой.
    const byMetric = !!value && !onlyMaterials;
    if (byMetric) pipeline.push(this.missingMetric());
    pipeline.push({ $sort: exportOrder ? { supplierId: 1, name: 1, _id: 1 } : this.sortOf(onlyMaterials && value ? {} : q, byMetric, combined) });
    if (size && offers) pipeline.push(
      { $lookup: {
        from: 'materials', let: { material: '$materialId' }, as: 'linked',
        pipeline: [
          { $match: { $and: [{ _id: { $ne: null }, deletedAt: null, $expr: { $eq: ['$_id', '$$material'] } }, scopeMatch(scope)] } },
          { $project: { _id: 0, name: 1, assortment: 1, dimensions: 1 } }, { $limit: 1 },
        ],
      } },
      { $set: { linked: { $arrayElemAt: ['$linked', 0] } } },
    );
    const store = offers ? this.items : this.coll('materials');
    const candidates = store.aggregate<CatalogSearchRow>(pipeline, { allowDiskUse: true, batchSize: 128 });
    const { rows, total, catalogFacets } = await collectSupplierCatalogPage(candidates, {
      ...request, search, categoryHits: new Set(hit.map(String)), skip: (page - 1) * limit, limit, stopAtLimit: exportOrder,
    });
    return { rows, offers, materials, combined, total, catalogFacets };
  }

  /** Список «вся номенклатура»: предложения + материалы без предложений, сортировка и страницы на сервере. */
  private async listAll(q: Record<string, string | undefined>, scope: StockScope | null | undefined, page: number, limit: number, showSize: boolean) {
    const group = q.categoryId?.startsWith('pipe:') ? (await this.pipeIndex(scope)).groups.get(q.categoryId) : undefined;
    const mf = await this.materialFilter(q, scope, group?.materials ?? []);
    const noOffers = q.supplierId === 'none'; // «Без поставщика» — предложений нет совсем
    const offers = noOffers ? {} : await this.filter(q, scope, group?.offers ?? []);
    if (!mf && !noOffers) { // материалы не нужны — как раньше, но с kind
      const [docs, total] = await Promise.all([this.offerPage(offers, q, page, limit), this.items.countDocuments(offers)]);
      return { items: (await this.present(docs, scope, showSize)).map((r) => ({ kind: 'offer', ...r })), total, page, limit };
    }
    if (noOffers) {
      const f = mf ?? { _id: { $in: [] } };
      const sort = this.sortOf(this.sortValue(q) ? {} : q, false);
      const [docs, total] = await Promise.all([
        this.coll('materials').find(f).sort(sort).skip((page - 1) * limit).limit(limit).toArray(),
        this.coll('materials').countDocuments(f),
      ]);
      return { items: await this.presentMaterials(docs, showSize), total, page, limit };
    }
    const value = this.sortValue(q);
    const pipe: Doc[] = [
      { $match: offers },
      { $project: { name: 1, ...(value ? { value } : {}), k: { $literal: 'o' } } },
      { $unionWith: { coll: 'materials', pipeline: [
        { $match: mf },
        { $project: { name: 1, ...(value ? { value: { $literal: null } } : {}), k: { $literal: 'm' } } },
      ] } },
      ...(value ? [this.missingMetric()] : []),
      { $sort: this.sortOf(q, !!value, true) },
      { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { k: 1 } }], total: [{ $count: 'n' }] } },
    ];
    const [res] = await this.items.aggregate(pipe, { allowDiskUse: true }).toArray();
    const rows = (res?.rows ?? []) as Doc[];
    const total = Number(res?.total?.[0]?.n ?? 0);
    const items = await this.hydrateCataloguePage(rows, offers, mf, scope, true, showSize);
    return { items, total, page, limit };
  }

  private async hydrateCataloguePage(rows: Doc[], offers: Doc | null, materials: Doc | null, scope: StockScope | null | undefined, combined: boolean, showSize = false) {
    const offerIds = rows.filter((r) => r.k === 'o').map((r) => r._id), matIds = rows.filter((r) => r.k === 'm').map((r) => r._id);
    const [od, md] = await Promise.all([
      offerIds.length && offers ? this.items.find({ $and: [offers, { _id: { $in: offerIds } }] }).toArray() : [],
      matIds.length && materials ? this.coll('materials').find({ $and: [materials, { _id: { $in: matIds } }] }).toArray() : [],
    ]);
    const linked = md.length ? await this.items.distinct('materialId', { deletedAt: null, materialId: { $in: matIds } }) : [];
    const linkedIds = new Set(linked.map(String));
    const shown = new Map<string, Doc>([...(await this.present(od, scope, showSize)).map((r) => ['o' + r.id, combined ? { kind: 'offer', ...r } : r] as [string, Doc]),
      ...(await this.presentMaterials(md.filter((m) => !linkedIds.has(String(m._id))), showSize)).map((r) => ['m' + r.materialId, r] as [string, Doc])]);
    return rows.map((r) => shown.get(r.k + String(r._id))).filter((x): x is Doc => !!x);
  }

  async list(q: Record<string, string | undefined>, scope?: StockScope | null, showSize = false) {
    const page = Math.max(1, parseInt(String(q.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(String(q.limit ?? '100'), 10) || 100));
    const request = stockCatalogRequest(q);
    if (request.includeCounts || Object.keys(request.selection).length) {
      const { rows, offers, materials, combined, total, catalogFacets } = await this.catalogFacetKeys(q, scope, page, limit, request);
      const items = await this.hydrateCataloguePage(rows, offers, materials, scope, combined, showSize);
      return { items, total, page, limit, ...(catalogFacets ? { catalogFacets } : {}) };
    }
    if (q.view === 'all') return this.listAll(q, scope, page, limit, showSize);
    const f = await this.filter(q, scope);
    const [docs, total] = await Promise.all([
      this.offerPage(f, q, page, limit),
      this.items.countDocuments(f),
    ]);
    return { items: await this.present(docs, scope, showSize), total, page, limit };
  }

  /** Левая панель: «Все», поставщики с числом, категории с числом, «Не сопоставлено», «Без цены / старая цена». */
  async counts(scope?: StockScope | null) {
    const base: Doc = scope ? { deletedAt: null, $and: [await docScopeMatch(this.conn, scope)] } : { deletedAt: null };
    const [bySup, byCat, all, noCategory, unmatched, noPrice, old, noSupplier] = await Promise.all([
      this.items.aggregate([{ $match: base }, { $group: { _id: '$supplierId', n: { $sum: 1 }, cats: { $addToSet: '$categoryId' } } }]).toArray(),
      this.items.aggregate([{ $match: { ...base, categoryId: { $ne: null } } }, { $group: { _id: '$categoryId', n: { $sum: 1 } } }]).toArray(),
      this.items.countDocuments(base),
      this.items.countDocuments({ ...base, categoryId: null }),
      this.items.countDocuments({ ...base, materialId: null }),
      this.items.countDocuments({ ...base, ...noPriceMatch }),
      this.items.countDocuments({ ...base, ...stalePriceMatch() }),
      // материалы без живых предложений (view=all, «Без поставщика»)
      this.coll('materials').countDocuments({ $and: [{ deletedAt: null }, { _id: { $nin: await this.offerMaterialIds() } }, { ...STOCK_VISIBLE }, scopeMatch(scope)] }),
    ]);
    const [orgs, cats, pipes] = await Promise.all([
      bySup.length ? this.coll('organizations').find({ _id: { $in: bySup.map((x) => x._id) } }, { projection: { name: 1, shortName: 1 } }).toArray() : [],
      this.catParents(), this.pipeIndex(scope),
    ]);
    const on = new Map(orgs.map((o) => [String(o._id), String(o.shortName || o.name)]));
    const cn = new Map(cats.cats.map((c) => [String(c._id), String(c.name)]));
    // счётчик по поддереву: позиция учитывается в своей категории и во всех предках
    const own = new Map(byCat.map((x) => [String(x._id), x.n as number]));
    const sub = new Map<string, number>();
    for (const [id, n] of own) {
      for (let cur: string | null = id, d = 0; cur && d < 20; cur = cats.parent.get(cur) ?? null, d++) sub.set(cur, (sub.get(cur) ?? 0) + n);
    }
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ru');
    return {
      all, noCategory, unmatched, noPrice, stale: old, noSupplier,
      pipeSourceCategoryIds: pipes.sourceIds,
      pipeCategories: [...pipes.groups.values()].map(g => ({ id: g.id, name: g.name, noSupplier: g.materials.length, count: g.materials.length + g.offers.length, own: g.materials.length + g.offers.length, parentId: null })).sort(byName),
      suppliers: bySup.map((x) => ({ id: String(x._id), name: on.get(String(x._id)) ?? '(поставщик удалён)', count: x.n,
        // категории его позиций (null — «Без категории»): левая воронка показывает поставщиков выбранной категории
        pipeCounts: Object.fromEntries([...pipes.groups.values()].map(g => [g.id, g.suppliers.get(String(x._id)) || 0])),
        cats: ((x.cats ?? []) as unknown[]).map((c) => (c ? String(c) : 'none')).concat([...pipes.groups.values()].filter(g => g.suppliers.has(String(x._id))).map(g => g.id)) })).sort(byName),
      categories: [...sub].map(([id, count]) => ({ id, name: cn.get(id) ?? '(категория удалена)', parentId: cats.parent.get(id) ?? null, count, own: own.get(id) ?? 0 })).sort(byName),
    };
  }

  // ───────── запись ─────────

  private insertOffer(d: UpsertData) {
    const now = new Date();
    const date = d.priceDate ?? now;
    const hasPrice = typeof d.price === 'number';
    return this.items.insertOne({
      // vendorArticle — старый уникальный индекс (supplierId, vendorArticle, organizationId) на проде: без него вторая позиция поставщика даёт дубль null
      supplierId: d.supplierId, article: d.article, vendorArticle: d.article, name: d.name, ...(d.color ? { color: d.color } : {}),
      ...(d.productUrl ? { productUrl: d.productUrl } : {}),
      ...(d.unit ? { unit: d.unit } : {}), ...(d.optGroup ? { optGroup: d.optGroup } : {}), ...(d.note ? { note: d.note } : {}),
      ...(d.materialId ? { materialId: d.materialId } : {}), ...(d.categoryId ? { categoryId: d.categoryId } : {}),
      ...(hasPrice ? { priceHint: d.price, priceDate: date } : {}),
      source: d.source, priceHistory: hasPrice ? [{ price: d.price, date, source: d.source }] : [],
      deletedAt: null, createdAt: now, updatedAt: now,
    });
  }

  /** Записать одну позицию. Для stock/request существующую не перетираем — только дополняем пустое. */
  async upsertOne(ex: Doc | undefined, d: UpsertData): Promise<'created' | 'updated' | 'same'> {
    const now = new Date();
    const date = d.priceDate ?? now;
    const hasPrice = typeof d.price === 'number';
    if (!ex) {
      await this.insertOffer(d);
      return 'created';
    }
    const fillOnly = d.source === 'stock' || d.source === 'request';
    const set: Doc = {};
    const put = (k: string, v: unknown) => { if (v !== undefined && v !== null && v !== '' && (!fillOnly || ex[k] === undefined || ex[k] === null || ex[k] === '') && String(ex[k] ?? '') !== String(v)) set[k] = v; };
    if (!fillOnly) put('name', d.name);
    put('unit', d.unit); put('optGroup', d.optGroup); put('note', d.note); put('productUrl', d.productUrl); put('materialId', d.materialId); put('categoryId', d.categoryId);
    const push: Doc = {};
    if (hasPrice && (!fillOnly || ex.priceHint == null) && d.price !== ex.priceHint) {
      set.priceHint = d.price; set.priceDate = date;
      push.priceHistory = { price: d.price, date, source: d.source };
    }
    if (ex.deletedAt) set.deletedAt = null;
    if (!Object.keys(set).length) return 'same';
    if (!fillOnly) set.source = d.source;
    set.updatedAt = now;
    await this.items.updateOne({ _id: ex._id }, { $set: set, ...(push.priceHistory ? { $push: push } : {}) });
    return 'updated';
  }

  private async materialsBy(ids: Types.ObjectId[]) {
    const mats = ids.length ? await this.coll('materials').find({ _id: { $in: ids } }, { projection: { name: 1, unit: 1, categoryId: 1, article: 1 } }).toArray() : [];
    return new Map(mats.map((m) => [String(m._id), m]));
  }

  /** Массовая запись (скрипт catalog-from-stock): ключ supplierId+article+color, без артикула — `manual:<materialId>`. */
  async bulk(items: CatalogItemDto[]) {
    const res = { created: 0, updated: 0, same: 0, errors: [] as string[] };
    const mats = await this.materialsBy(items.map((i) => i.materialId).filter(Boolean).map((i) => new Types.ObjectId(i)));
    for (const [i, it] of items.entries()) {
      const article = (it.article ?? '').trim() || (it.materialId ? `manual:${it.materialId}` : '');
      if (!article) { res.errors.push(`#${i + 1}: нет артикула и материала`); continue; }
      if (!Types.ObjectId.isValid(String(it.supplierId ?? ''))) { res.errors.push(`#${i + 1}: неверный поставщик «${it.supplierId}»`); continue; }
      const color = normColor(it.color);
      const m = it.materialId ? mats.get(it.materialId) : undefined;
      const supplierId = new Types.ObjectId(it.supplierId);
      try {
      const ex = await this.items.findOne({ supplierId, article, color: color || { $in: [null, ''] } as any }); // eslint-disable-line @typescript-eslint/no-explicit-any
      const r = await this.upsertOne(ex ?? undefined, {
        supplierId, article, color, name: it.name, unit: it.unit || (m?.unit as string), price: it.price ?? null, priceDate: parseDate(it.priceDate),
        note: it.note, productUrl: it.productUrl === ex?.productUrl ? undefined : productUrl(it.productUrl), materialId: m ? m._id : null, categoryId: m?.categoryId ?? null, source: it.source ?? 'manual',
      });
      res[r]++;
      } catch (e) { res.errors.push(`#${i + 1} ${article}: ${(e as Error).message}`); } // строка с ошибкой не роняет весь пакет
    }
    return res;
  }

  private offerKey(supplierId: Types.ObjectId, article: string, color: string) {
    return { supplierId, $or: [{ article }, { vendorArticle: article }], color: color || { $in: [null, ''] } };
  }

  private duplicateOffer() {
    return new ConflictException('Предложение с таким артикулом и цветом у поставщика уже есть');
  }

  /** Явное добавление к материалу: существующее предложение сохраняет свою связь. */
  async createOnly(dto: CatalogItemDto, scope?: StockScope | null) {
    const supplierId = oid(dto.supplierId, 'поставщика');
    const materialId = oid(dto.materialId ?? '', 'материала');
    const article = dto.article?.trim() || 'manual:' + materialId;
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Укажите название предложения');
    const url = productUrl(dto.productUrl);
    const color = normColor(dto.color);
    const [material, supplier] = await Promise.all([
      this.coll('materials').findOne({ _id: materialId, deletedAt: null }, { projection: { categoryId: 1, unit: 1 } }),
      this.coll('organizations').findOne({ _id: supplierId, deletedAt: null, isOurCompany: { $ne: true } }, { projection: { _id: 1 } }),
    ]);
    if (!material) throw new NotFoundException('Материал не найден');
    if (!inScope(scope, material)) throw new ForbiddenException('Эта позиция не из вашего склада');
    if (!supplier) throw new NotFoundException('Поставщик не найден');
    const priceDate = parseDate(dto.priceDate);
    if (dto.priceDate && !priceDate) throw new BadRequestException('Укажите дату цены');
    if (await this.items.findOne(this.offerKey(supplierId, article, color), { projection: { _id: 1 } })) throw this.duplicateOffer();
    try {
      const { insertedId } = await this.insertOffer({
        supplierId, article, color, name, unit: dto.unit || material.unit, price: dto.price, priceDate,
        note: dto.note, materialId, categoryId: material.categoryId, productUrl: url, source: dto.source ?? 'manual',
      });
      return this.one(String(insertedId));
    } catch (e) {
      if ((e as { code?: number }).code === 11000) throw this.duplicateOffer();
      throw e;
    }
  }

  /** Правка позиции из панели. */
  async patch(id: string, dto: CatalogItemPatchDto, scope: StockScope | null) {
    const ex = await this.items.findOne({ _id: oid(id), deletedAt: null });
    if (!ex) throw new NotFoundException('Позиция каталога не найдена');
    await assertDocInScope(this.conn, scope, ex, 'Эта позиция каталога не из вашего склада');
    const set: Doc = { updatedAt: new Date() };
    const unset: Doc = {};
    for (const k of ['name', 'unit', 'note', 'optGroup', 'inStock'] as const) if (dto[k] !== undefined) set[k] = dto[k];
    if (dto.productUrl !== undefined && dto.productUrl !== ex.productUrl) {
      const url = productUrl(dto.productUrl);
      if (url) set.productUrl = url;
      else unset.productUrl = '';
    }
    const article = dto.article === undefined ? String(ex.article ?? ex.vendorArticle ?? '') : dto.article?.trim() ?? '';
    const color = dto.color === undefined ? ex.color ?? '' : normColor(dto.color);
    if (dto.article !== undefined && !article) throw new BadRequestException('Укажите артикул предложения');
    if ((dto.article !== undefined || dto.color !== undefined) && (article !== ex.article || color !== (ex.color ?? ''))) {
      if (await this.items.findOne({ ...this.offerKey(ex.supplierId, article, color), _id: { $ne: ex._id } }, { projection: { _id: 1 } })) {
        throw this.duplicateOffer();
      }
      if (dto.article !== undefined) { set.article = article; set.vendorArticle = article; }
      if (dto.color !== undefined) {
        if (color) set.color = color;
        else unset.color = '';
      }
    }
    if (dto.name !== undefined && !dto.name.trim()) throw new BadRequestException('Название не может быть пустым');
    if (dto.materialId !== undefined) {
      if (dto.materialId === null) { unset.materialId = ''; unset.categoryId = ''; }
      else {
        const m = (await this.materialsBy([oid(dto.materialId, 'материала')])).get(dto.materialId);
        if (!m) throw new BadRequestException('Материал не найден');
        set.materialId = m._id;
        if (m.categoryId) set.categoryId = m.categoryId;
        if (!ex.unit && m.unit) set.unit = m.unit;
      }
    }
    const upd: Doc = { $set: set };
    if (Object.keys(unset).length) upd.$unset = unset;
    const priceDate = dto.priceDate === undefined ? null : parseDate(dto.priceDate);
    if (dto.priceDate !== undefined && !priceDate) throw new BadRequestException('Укажите дату цены');
    if (priceDate) set.priceDate = priceDate;
    if (dto.price !== undefined && dto.price !== ex.priceHint) {
      const date = priceDate ?? new Date();
      set.priceHint = dto.price; set.priceDate = date;
      upd.$push = { priceHistory: { price: dto.price, date, source: 'manual' } };
    }
    try {
      const updated = await this.items.findOneAndUpdate({
        _id: ex._id, deletedAt: null, materialId: ex.materialId ?? null, categoryId: ex.categoryId ?? null,
      }, upd, { returnDocument: 'after' });
      if (!updated) throw new ConflictException('Позиция каталога изменилась. Откройте её заново');
      return (await this.present([updated]))[0];
    } catch (e) {
      if ((e as { code?: number }).code === 11000) throw this.duplicateOffer();
      throw e;
    }
  }

  async remove(id: string) {
    const r = await this.items.updateOne({ _id: oid(id), deletedAt: null }, { $set: { deletedAt: new Date(), updatedAt: new Date() } });
    if (!r.matchedCount) throw new NotFoundException('Позиция каталога не найдена');
    return { ok: true };
  }

  // ───────── Excel ─────────

  private async readMatrix(buffer: Buffer): Promise<unknown[][]> {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buffer as unknown as ArrayBuffer); } catch { throw new BadRequestException('Не удалось прочитать файл: нужен .xlsx'); }
    const ws = wb.getWorksheet('Прайс') ?? wb.worksheets[0];
    if (!ws) throw new BadRequestException('Excel: лист не найден');
    const m: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const line: unknown[] = [];
      row.eachCell({ includeEmpty: true }, (cell, c) => { line[c - 1] = cell.value; });
      m[n - 1] = line;
    });
    return m;
  }

  /** Разбор + сопоставление + статусы (общий для предпросмотра и записи). */
  private async plan(buffer: Buffer, supplierId: string | undefined, money: boolean) {
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const { rows, headerRow } = parseSheet(await this.readMatrix(buffer));
    if (headerRow < 0) throw new BadRequestException('Excel: не найдена колонка «Артикул поставщика». Скачайте шаблон.');
    if (!rows.length) throw new BadRequestException('Excel: нет строк для импорта');
    if (rows.length > MAX_IMPORT_ROWS) throw new BadRequestException(`Excel: больше ${MAX_IMPORT_ROWS} строк — разделите файл`);
    // До сопоставления: даже статус изменения цены не должен раскрывать её совпадение.
    if (!money && rows.some(row => row.price !== null)) throw new ForbiddenException('Для загрузки цен нужен доступ к деньгам. Уберите цены из файла.');
    const chosen = supplierId ? oid(supplierId, 'поставщика') : null;

    const orgs = await this.coll('organizations').find({ deletedAt: null }, { projection: { name: 1, shortName: 1, inn: 1 } }).toArray();
    const byInn = new Map(orgs.filter((o) => o.inn).map((o) => [String(o.inn).replace(/\s/g, ''), o]));
    const byName = new Map<string, Doc>();
    for (const o of orgs) for (const n of [o.name, o.shortName]) if (n) byName.set(normSearch(String(n)), o);
    const orgById = new Map(orgs.map((o) => [String(o._id), o]));
    const chosenOrg = chosen ? orgById.get(String(chosen)) : undefined;
    if (chosen && !chosenOrg) throw new BadRequestException('Поставщик не найден');

    // поставщик строки: ИНН → название в файле → выбранный в окне
    const sup = new Map<CatRow, Doc | undefined>();
    for (const r of rows) {
      if (r.errors.length && !r.article) { sup.set(r, undefined); continue; }
      let o: Doc | undefined;
      if (r.inn) { o = byInn.get(r.inn); if (!o) r.errors.push('неизвестный ИНН поставщика'); }
      else if (r.supplier) { o = byName.get(normSearch(r.supplier)); if (!o) r.errors.push('неизвестный поставщик «' + r.supplier + '»'); }
      else { o = chosenOrg; if (!o) r.errors.push('не указан поставщик'); }
      sup.set(r, o);
    }

    // существующие позиции нужных поставщиков (с удалёнными — ключ уникален)
    const supIds = [...new Set([...sup.values()].filter(Boolean).map((o) => String(o!._id)))].map((s) => new Types.ObjectId(s));
    const existing = supIds.length ? await this.items.find({ supplierId: { $in: supIds } }).toArray() : [];
    const exMap = new Map(existing.map((e) => [`${e.supplierId}|${itemKey(e.article, e.color)}`, e]));

    // наш материал: «Наш артикул», иначе алиасы поставщика
    const arts = [...new Set(rows.map((r) => r.ourArticle).filter(Boolean))];
    const mats = arts.length ? await this.coll('materials').find({ article: { $in: arts }, deletedAt: null }, { projection: { name: 1, unit: 1, categoryId: 1, article: 1 } }).toArray() : [];
    const matByArt = new Map(mats.map((m) => [String(m.article), m]));
    const aliases = new SupplierAliases(this.conn);
    const out: Array<{ row: CatRow; org?: Doc; ex?: Doc; mat?: Doc; status: RowStatus }> = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const org = sup.get(r);
      let mat = r.ourArticle ? matByArt.get(r.ourArticle) : undefined;
      if (r.ourArticle && !mat) r.errors.push('«Наш артикул» не найден в складе');
      if (!mat && org && !r.errors.length) {
        const hit = (await aliases.match(String(org.name), [{ name: r.name, article: r.article }]))[0];
        if (hit?.article) mat = await this.coll('materials').findOne({ article: hit.article, deletedAt: null }, { projection: { name: 1, unit: 1, categoryId: 1, article: 1 } }) ?? undefined;
      }
      const ex = org ? exMap.get(`${org._id}|${itemKey(r.article, r.color)}`) : undefined;
      if (org && !r.errors.length) {
        const k = `${org._id}|${itemKey(r.article, r.color)}`;
        if (seen.has(k)) r.errors.push('повтор артикула и цвета в файле');
        seen.add(k);
      }
      out.push({ row: r, org, ex, mat, status: classifyRow(r, ex && ({ ...ex, materialId: ex.materialId ? String(ex.materialId) : null } as ExistingItem), mat ? String(mat._id) : null) });
    }
    return { hash, out };
  }

  private async duplicateOf(hash: string) {
    return !!(await this.coll('catalog_imports').findOne({ hash }));
  }

  /** Предпросмотр: ничего не пишет. */
  async preview(buffer: Buffer, supplierId: string | undefined, money: boolean) {
    const { hash, out } = await this.plan(buffer, supplierId, money);
    const counts = { total: out.length, new: 0, price: 0, update: 0, same: 0, error: 0 };
    for (const o of out) counts[o.status]++;
    return {
      hash, duplicate: await this.duplicateOf(hash), counts,
      rows: out.map(({ row, org, ex, mat, status }) => ({
        rowNum: row.rowNum, status, errors: row.errors, supplierName: org ? String(org.shortName || org.name) : '',
        article: row.article, name: row.name, color: row.color, unit: row.unit, price: row.price, oldPrice: money && typeof ex?.priceHint === 'number' ? ex.priceHint : null,
        priceDate: row.priceDate ? row.priceDate.toISOString() : null, optGroup: row.optGroup, note: row.note,
        ourArticle: row.ourArticle, materialId: mat ? String(mat._id) : null, materialName: mat ? String(mat.name) : '',
      })),
    };
  }

  /** Запись: строки с ошибками пропускаются, остальные применяются; изменение цены — в историю. */
  async apply(buffer: Buffer, supplierId: string | undefined, userId: string | undefined, money: boolean) {
    const { hash, out } = await this.plan(buffer, supplierId, money);
    const res = { hash, created: 0, updated: 0, same: 0, errors: 0, errorRows: [] as Array<{ rowNum: number; article: string; errors: string[] }> };
    for (const { row, org, ex, mat, status } of out) {
      if (status === 'error') { res.errors++; res.errorRows.push({ rowNum: row.rowNum, article: row.article, errors: row.errors }); continue; }
      if (status === 'same') { res.same++; continue; }
      const r = await this.upsertOne(ex, {
        supplierId: org!._id, article: row.article, color: row.color, name: row.name, unit: row.unit, price: row.price,
        priceDate: row.priceDate, optGroup: row.optGroup, note: row.note, materialId: mat?._id ?? null, categoryId: mat?.categoryId ?? null, source: 'excel',
      });
      res[r === 'created' ? 'created' : r === 'updated' ? 'updated' : 'same']++;
    }
    const { errorRows: _skip, ...stat } = res; // eslint-disable-line @typescript-eslint/no-unused-vars
    await this.coll('catalog_imports').insertOne({ ...stat, at: new Date(), userId: userId ? new Types.ObjectId(userId) : null, supplierId: supplierId ? new Types.ObjectId(supplierId) : null });
    return res;
  }

  private async book(columns: { title: string; width: number }[], rows: unknown[][]) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Прайс');
    ws.addRow(columns.map(c => c.title));
    rows.forEach((r) => ws.addRow(r));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; });
    return { wb, ws };
  }

  /** Пустой шаблон: лист «Прайс» с примером и лист «Инструкция». */
  async template(): Promise<Buffer> {
    const { wb } = await this.book(TEMPLATE_COLUMNS, [['AB-100', 'Труба 40х40 стальная', 'серый', 'м', 120.5, '01.10.2026', 'Металл', '', '', 'пример — удалите строку']]);
    const ins = wb.addWorksheet('Инструкция');
    ins.getColumn(1).width = 110;
    [
      'Колонки со звёздочкой (*) обязательны: «Артикул поставщика» и «Название у поставщика».',
      'Поставщика выберите в окне загрузки. Для общего файла добавьте колонку «ИНН поставщика» (или «Поставщик») — она главнее выбора.',
      'Позиция узнаётся по поставщику, артикулу и цвету. Та же позиция в новом файле обновляется, а не дублируется.',
      'Изменилась цена — старая остаётся в истории цен. Позиции, которых нет в файле, не удаляются.',
      '«Наш артикул» связывает позицию с материалом склада. Пусто — найдём по запомненным названиям поставщика, иначе останется «не сопоставлено».',
      'Дата цены: ДД.ММ.ГГГГ. Цена: число, можно «640,00 р.». Не больше 5000 строк в файле.',
      'Строки с ошибками в предпросмотре пропускаются, остальные загружаются.',
    ].forEach((t) => ins.addRow([t]));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** Экспорт по текущему фильтру: колонки шаблона + «Остаток», «ИНН поставщика», «Поставщик» — файл можно исправить и залить обратно. */
  async export(q: Record<string, string | undefined>, scope: StockScope | null, showMoney: boolean): Promise<Buffer> {
    const request = stockCatalogRequest(q);
    let view: Doc[] = [];
    if (q.supplierId !== 'none') {
      if (request.includeCounts || Object.keys(request.selection).length) {
        const { rows, offers } = await this.catalogFacetKeys({ ...q, view: undefined }, scope, 1, 20000,
          { selection: request.selection, includeCounts: false }, true);
        view = await this.hydrateCataloguePage(rows, offers, null, scope, false);
      } else {
        const docs = await this.items.find(await this.filter(q, scope)).sort({ supplierId: 1, name: 1 }).limit(20000).toArray();
        view = await this.present(docs, scope);
      }
    }
    // XLSX отправляется напрямую, маскирование JSON к нему не применяется.
    const columns = TEMPLATE_COLUMNS.filter(c => showMoney || (c.field !== 'price' && c.field !== 'priceDate'));
    const { wb } = await this.book([
      ...columns, { title: 'Остаток', width: 10 }, { title: 'ИНН поставщика', width: 16 }, { title: 'Поставщик', width: 28 },
    ], view.map(v => [
      v.article, v.name, v.color, v.unit,
      ...(showMoney ? [v.priceHint ?? '', v.priceDate ? v.priceDate.slice(0, 10).split('-').reverse().join('.') : ''] : []),
      v.optGroup, v.materialArticle, v.materialName, v.note, v.stockQty ?? '', v.supplierInn, v.supplierName,
    ]));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
