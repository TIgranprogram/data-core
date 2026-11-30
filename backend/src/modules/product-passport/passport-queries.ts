import { Types, type Connection, type Model } from 'mongoose';
import type { DataVersionService } from '../../common/data-version/data-version.service';
import { parseList } from '../../common/list-query';
import { tokensFilter } from '../../common/text/search-norm';
import type { ProductPassportDocument } from './product-passport.schema';
import { missingFieldsV2 } from './passport-rules';
import { overrideFor } from '../../common/passport/text-overrides';
import { isBriefPresentation, printPhraseRoots } from './passport-presentation';
import { missingChoices, resolveChoices, type PhraseTreeNode } from '../../common/passport/phrase-tree';
import { MODEL_FIELDS, SORT, escapeRe, readinessOf, type Doc } from './passport-consts';
import { presentPrint } from './passport-print-file';
import { installKindOf, type InstallKind } from './passport-variants';
import { mergeProductImages, type ProductImageRow, type PassportImageLike } from './passport-product-images';

/** Что спискам и подсказкам нужно от сервиса паспортов. */
export interface QueriesHost {
  model: Model<ProductPassportDocument>;
  connection: Connection;
  versions?: DataVersionService;
  categoryRules: () => Promise<Map<string, { name?: string; requiredImages?: string; requiredFields?: string; serviceLifeYears?: string; warrantyMonths?: string; standards?: string }>>;
  installs: () => Promise<Map<string, Record<string, unknown>>>;
  withSchemes: (d: Doc, inst: Map<string, Record<string, unknown>>) => unknown;
  oid: (v: unknown) => Types.ObjectId;
  forest: (category?: string) => Promise<PhraseTreeNode[]>;
}

/** Обязательные разделы воронки без выбора (текст, набранный вручную, раздел закрывает) — одно правило для карточки и списка. */
export function choiceMissingIn(forest: PhraseTreeNode[], d: Doc, installKind?: InstallKind): Array<{ label: string; key: string }> {
  const manual = (d.manualText as string[] | undefined) ?? [];
  // C060: раздел, убранный из паспорта изделия или набранный своим текстом, выбора не требует
  const own = (r: PhraseTreeNode) => { const o = overrideFor(d.textOverrides, r.id, r.section); return !!(o.off || o.text); };
  return missingChoices(resolveChoices(printPhraseRoots(forest, isBriefPresentation(d)), d.textChoices as Record<string, string> | undefined), (r) => own(r) || (r.section === 'purpose' && manual.includes('purpose')) || (r.section === 'installation' && (installKind === 'bolted' || manual.includes('installationMethod'))));
}

/** Список, фильтры, модели и готовые тексты паспортов (чтение); вызывается из ProductPassportService. */
export class PassportQueries {
  constructor(private readonly h: QueriesHost) {}

  /**
   * Список: поиск, фильтры (год, месяц, категория, поставщик, заказчик, без картинок, неполные), {items,total,page,limit}.
   * Внутренний режим forPrint сохраняет снимок текста и исходный путь PDF для архиватора.
   */
  async list(q: Record<string, unknown> = {}, { forPrint = false } = {}): Promise<{ items: Doc[]; total: number; page: number; limit: number; incomplete: number }> {
    const p = parseList(q, { sortable: SORT, defaultSort: '-passportNo', defaultLimit: 25 });
    const make = async () => {
      const filter = this.filterOf(q, p.deleted);
      // поиск «как на складе»: «качели двойные» = «двойные качели», ё = е
      const sf = tokensFilter(q.search, ['passportNumber', 'warrantyCode', 'productCode', 'name', 'article', 'customerName', 'objectName', 'orderNo', 'category', 'supplier']);
      if (sf) filter.$and = [...((filter.$and as unknown[]) ?? []), ...sf.$and];
      const docs = await this.h.model.find(filter, forPrint ? undefined : { textSnapshot: 0 }).setOptions({ includeSoftDeleted: true }).sort({ ...p.sort, _id: -1 }).lean().exec();
      // «неполные» считаются правилами, а не запросом — паспортов сотни
      const [cats, inst] = await Promise.all([this.h.categoryRules(), this.h.installs()]);
      // воронка: дерево — один раз на категорию черновиков, не на строку; выпущенные не считаем
      const rowsDocs = docs as unknown as Doc[];
      const forests = new Map<string, PhraseTreeNode[]>();
      for (const c of new Set(rowsDocs.filter((x) => x.status === 'draft' && x.passportCategory).map((x) => String(x.passportCategory)))) forests.set(c, await this.h.forest(c));
      return rowsDocs.map((x) => {
        const forest = x.status === 'draft' && x.passportCategory ? forests.get(String(x.passportCategory)) : undefined;
        const choices = forest ? choiceMissingIn(forest, x, installKindOf(inst.get(String(x.installationTypeId ?? '')))).map((m) => m.label) : [];
        return { ...x, missing: [...missingFieldsV2(this.h.withSchemes(x, inst) as never, cats.get(String(x.passportCategory ?? ''))), ...choices] };
      });
    };
    // скорость С9: расчёт по всем паспортам — один раз, пока паспорта и справочники не менялись; строки общие — копируем
    const rest = Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'page' && k !== 'limit'));
    const all: Array<Doc & { missing: string[] }> = this.h.versions && !forPrint
      ? await this.h.versions.cached('passports.list', ['productpassports', 'dict_values'], JSON.stringify(rest), make) : await make();
    const rows = q.incomplete === '1' || q.incomplete === 'true' ? all.filter((d) => d.missing.length) : all;
    const items = rows.slice(p.skip, p.skip + p.limit).map((d) => ({ ...d }));
    if (!forPrint) {
      await this.attachThumbs(items);
      await this.attachBind(items);
    }
    return { items, total: rows.length, page: p.page, limit: p.limit, incomplete: all.filter((d) => d.missing.length).length };
  }

  /**
   * Заказ → паспорта: группы по заказу (ключ — salesOrderId, иначе нормализованный orderNo; без обоих — «Без заказа»).
   * Фильтры как у списка (readiness, search, year…); аннулированные не входят. Пагинация — по заказам; «Без заказа» — последней.
   */
  async byOrder(q: Record<string, unknown> = {}) {
    const p = parseList(q, { sortable: SORT, defaultSort: '-updatedAt', defaultLimit: 25 });
    const filter = this.filterOf(q, false);
    filter.status = filter.status ?? { $ne: 'annulled' };
    const sf = tokensFilter(q.search, ['passportNumber', 'name', 'article', 'customerName', 'objectName', 'orderNo']);
    if (sf) filter.$and = [...((filter.$and as unknown[]) ?? []), ...sf.$and];
    const docs = (await this.h.model.find(filter, { name: 1, passportNumber: 1, status: 1, readiness: 1, reworkNote: 1, orderNo: 1, salesOrderId: 1, customerName: 1, objectName: 1, date: 1, updatedAt: 1, article: 1, passportCategory: 1 })
      .setOptions({ includeSoftDeleted: true }).sort({ updatedAt: -1, _id: -1 }).lean().exec()) as unknown as Doc[];
    const cats = await this.h.categoryRules().catch(() => new Map<string, { name?: string }>());
    const groups = new Map<string, { orderId: string | null; orderNo: string | null; customerName: string | null; total: number; ready: number; notReady: number; rework: number; items: Doc[]; categories?: Array<{ category: string | null; categoryLabel: string; total: number; items: Doc[] }> }>();
    for (const d of docs) {
      const no = String(d.orderNo ?? '').trim();
      const key = d.salesOrderId ? `id:${d.salesOrderId}` : no ? `no:${no.toLowerCase()}` : 'none';
      const g = groups.get(key) ?? { orderId: d.salesOrderId ? String(d.salesOrderId) : null, orderNo: no || null, customerName: null, total: 0, ready: 0, notReady: 0, rework: 0, items: [] };
      g.orderNo = g.orderNo || no || null;
      g.customerName = g.customerName || (d.customerName as string) || null;
      const r = readinessOf(d);
      g.total++; g[r]++;
      const code = String(d.passportCategory ?? '').trim();
      // category — код типа паспорта; categoryLabel — имя из справочника (нет — сам код; пусто — «Без категории»)
      g.items.push({ ...d, readiness: r, category: code || null, categoryLabel: code ? (cats.get(code)?.name || code) : 'Без категории' });
      groups.set(key, g);
    }
    // внутри заказа — подгруппы по категории (без категории — последней); items остаётся плоским списком
    for (const g of groups.values()) {
      const by = new Map<string, NonNullable<typeof g.categories>[number]>();
      for (const it of g.items) {
        const c = (it.category as string | null) ?? '';
        const e = by.get(c) ?? { category: c || null, categoryLabel: it.categoryLabel as string, total: 0, items: [] };
        e.total++; e.items.push(it); by.set(c, e);
      }
      g.categories = [...by.values()].sort((a, b) => Number(!a.category) - Number(!b.category) || a.categoryLabel.localeCompare(b.categoryLabel, 'ru'));
    }
    const rows = [...groups.entries()].sort((a, b) => Number(a[0] === 'none') - Number(b[0] === 'none')).map(([, g]) => g);
    return { items: rows.slice(p.skip, p.skip + p.limit), total: rows.length, page: p.page, limit: p.limit };
  }

  /** Миниатюра общего вида (галерея, строка списка): `thumb` — маленькая, `photoUrl` — оригинал. */
  async attachThumbs(items: Doc[]) {
    // C151: одна загрузка источников на страницу; issued/annulled продолжают показывать собственный снимок.
    const productIds = [...new Set(items.filter((d) => d.status === 'draft' && Types.ObjectId.isValid(String(d.productId ?? ''))).map((d) => String(d.productId)))];
    const productRows = productIds.length ? await this.h.connection.collection('productphotos').find({
      productId: { $in: productIds.map((id) => new Types.ObjectId(id)) }, purpose: 'passport', kind: 'overview', deletedAt: null,
    }, { projection: { productId: 1, kind: 1, photoId: 1, sortOrder: 1 } }).sort({ sortOrder: 1, createdAt: 1 }).toArray() : [];
    const byProduct = new Map<string, ProductImageRow[]>();
    for (const row of productRows) {
      const key = String(row.productId);
      const rows = byProduct.get(key) ?? [];
      rows.push(row as ProductImageRow);
      byProduct.set(key, rows);
    }
    const first = (d: Doc) => {
      const own = (d.images as PassportImageLike[]) || [];
      const images = d.status === 'draft' ? mergeProductImages(byProduct.get(String(d.productId)) ?? [], own) : own;
      return images.filter((i) => i.kind === 'overview').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0]?.photoId;
    };
    const ids = [...new Map(items.map(first).filter(Boolean).map((id) => [String(id), id])).values()] as Types.ObjectId[];
    if (!ids.length) return;
    const photos = this.h.connection.collection('photos');
    const [orig, thumbs] = await Promise.all([
      photos.find({ _id: { $in: ids } }, { projection: { storageUrl: 1 } }).toArray(),
      photos.find({ parentPhotoId: { $in: ids }, variant: 'thumb' }, { projection: { storageUrl: 1, parentPhotoId: 1 } }).toArray(),
    ]);
    const url = new Map(orig.map((x) => [String(x._id), x.storageUrl as string]));
    const th = new Map(thumbs.map((x) => [String(x.parentPhotoId), x.storageUrl as string]));
    for (const d of items) { const id = first(d); if (!id) continue; d.photoUrl = url.get(String(id)) ?? null; d.thumb = th.get(String(id)) ?? d.photoUrl; }
  }

  /** C062: фирма (`supplierOrg`) и источник печати. Путь файла в список не кладём. */
  private async attachBind(items: Doc[]) {
    for (const d of items) Object.assign(d, presentPrint(d));
    const ids = [...new Set(items.map((d) => (d.supplierOrgId ? String(d.supplierOrgId) : '')).filter((x) => Types.ObjectId.isValid(x)))].map((x) => new Types.ObjectId(x));
    if (!ids.length) { for (const d of items) d.supplierOrg = null; return; }
    const orgs = await this.h.connection.collection('organizations').find({ _id: { $in: ids } }, { projection: { name: 1, shortName: 1 } }).toArray();
    const name = new Map(orgs.map((o) => [String(o._id), String(o.shortName || o.name || '')]));
    for (const d of items) {
      const id = d.supplierOrgId ? String(d.supplierOrgId) : '';
      const n = id ? name.get(id) : '';
      d.supplierOrg = id && n ? { id, name: n } : null;
    }
  }

  /**
   * Готовые тексты для «Описания» (ПС.5): материалы, установка, назначение — все разные варианты из паспортов,
   * с числом паспортов и категориями (в форме сначала — для выбранной категории). Новый текст, сохранённый в паспорте,
   * сам попадает в варианты.
   */
  async phrases(): Promise<Record<string, Array<{ text: string; n: number; categories: string[]; passportCategories: string[] }>>> {
    const out: Record<string, Array<{ text: string; n: number; categories: string[]; passportCategories: string[] }>> = {};
    for (const f of ['materials', 'installationMethod', 'purpose'] as const) {
      const rows = await this.h.model.aggregate([
        { $match: { deletedAt: null, [f]: { $nin: [null, ''] } } },
        { $group: { _id: `$${f}`, n: { $sum: 1 }, categories: { $addToSet: '$category' }, passportCategories: { $addToSet: '$passportCategory' } } }, // ПК: и коды категорий паспорта
        { $sort: { n: -1, _id: 1 } },
      ]).exec();
      out[f] = rows.map((r) => ({ text: String(r._id), n: r.n, categories: (r.categories as unknown[]).filter(Boolean).map(String), passportCategories: ((r.passportCategories as unknown[]) ?? []).filter(Boolean).map(String) }));
    }
    return out;
  }

  /**
   * Модели (артикул + наименование) — для «Новый паспорт → выберите модель» (ПС.5): поля и картинки берутся
   * из последнего паспорта модели; `n` — сколько паспортов выдано.
   */
  async models(): Promise<Doc[]> {
    // скорость С9: один расчёт, пока не менялись паспорта и фото; результат общий — не менять
    return this.h.versions ? this.h.versions.cached('passports.models', ['productpassports', 'photos'], '', () => this.buildModels()) : this.buildModels();
  }

  private async buildModels(): Promise<Doc[]> {
    const groups = await this.h.model.aggregate([
      { $match: { deletedAt: null, name: { $nin: [null, ''] } } },
      { $project: { textSnapshot: 0 } }, // текст паспорта модели не нужен — без него группировка в разы легче
      { $sort: { passportNo: -1 } },
      { $group: { _id: { a: { $ifNull: ['$article', ''] }, n: '$name' }, n: { $sum: 1 }, doc: { $first: '$$ROOT' } } },
      { $sort: { 'doc.category': 1, 'doc.name': 1 } },
    ]).exec();
    const items: Doc[] = groups.map((g) => {
      const d = g.doc as Doc;
      return { id: String(d._id), passportNumber: d.passportNumber, n: g.n, name: d.name, article: d.article ?? '', category: d.category ?? '', productId: d.productId ? String(d.productId) : null,
        ...Object.fromEntries(MODEL_FIELDS.filter((f) => !['productId', 'name', 'category', 'article'].includes(f)).map((f) => [f, d[f] ?? null])),
        images: d.images ?? [],
        // выпуск по изделию без категории падает 400 — такие уходят в конец с причиной
        canPassport: !!d.passportCategory, missing: d.passportCategory ? [] : ['Нет типа паспорта — задайте его в группе или виде изделия'] };
    });
    items.sort((a, b) => Number(!a.canPassport) - Number(!b.canPassport)); // стабильная: порядок по категории/имени сохраняется
    await this.attachThumbs(items);
    return items;
  }

  private filterOf(q: Record<string, unknown>, deleted = false): Doc {
    const f: Doc = { deletedAt: deleted ? { $ne: null } : null };
    // НМ: статус — черновик / выпущен (в т. ч. старые без статуса) / аннулирован
    if (q.status === 'draft' || q.status === 'annulled') f.status = q.status;
    else if (q.status === 'issued') f.$or = [{ status: 'issued' }, { status: { $exists: false }, passportNumber: { $nin: [null, ''] } }];
    const year = Number(q.year), month = Number(q.month);
    if (year) {
      const from = new Date(Date.UTC(year, month ? month - 1 : 0, 1));
      const to = new Date(Date.UTC(month ? year : year + 1, month ? month : 0, 1));
      f.date = { $gte: from, $lt: to };
    }
    if (q.category) f.category = String(q.category);
    if (q.supplierOrgId) f.supplierOrgId = this.h.oid(q.supplierOrgId);
    if (q.customer) f.customerName = new RegExp(`^${escapeRe(String(q.customer))}$`, 'i');
    if (q.productId) f.productId = this.h.oid(q.productId);
    // NAV B1: «Архив паспортов» — старые (перенос: source не 'app', в т. ч. без поля); только чтение
    if (q.legacy === '1' || q.legacy === 'true') f.source = { $nin: ['app', 'ready-file'] };
    // C072: диапазон по числовой части номера (включительно); нечисло — игнорируем
    const from = Number(q.numberFrom) || 0, to = Number(q.numberTo) || 0;
    if (from > 0 || to > 0) f.passportNo = { ...(from > 0 ? { $gte: from } : {}), ...(to > 0 ? { $lte: to } : {}) };
    if (q.salesOrderId) f.salesOrderId = this.h.oid(q.salesOrderId);
    if (q.orderNo) f.orderNo = new RegExp(`^\\s*${escapeRe(String(q.orderNo).trim())}\\s*$`, 'i');
    // готовность: своя или по умолчанию (выпущенный — готов, черновик — не готов); аннулированные не считаются
    if (q.readiness === 'ready' || q.readiness === 'notReady' || q.readiness === 'rework') {
      const issued = [{ status: 'issued' }, { status: { $exists: false }, passportNumber: { $nin: [null, ''] } }];
      const noField = { readiness: { $exists: false } };
      const dflt = q.readiness === 'ready' ? { ...noField, $or: issued } : q.readiness === 'notReady' ? { ...noField, status: 'draft' } : null;
      f.$and = [{ status: { $ne: 'annulled' } }, { $or: dflt ? [{ readiness: q.readiness }, dflt] : [{ readiness: q.readiness }] }];
    }
    if (q.noImages === '1' || q.noImages === 'true') f['images.0'] = { $exists: false };
    return f;
  }

  /**
   * Значения для фильтров: годы, месяцы (при выбранном годе), категории, поставщики, заказчики.
   * Б2 (воронка): каждый признак считается при уже выбранных ОСТАЛЬНЫХ (q — те же параметры, что у списка); без q — как раньше.
   */
  async facets(q: Record<string, unknown> = {}) {
    const without = (...keys: string[]) => { const r = { ...q }; for (const k of keys) delete r[k]; return this.filterOf(r); };
    const yearSel = Number(q.year);
    const [years, months, categories, customers, suppliers] = await Promise.all([
      this.h.model.aggregate([{ $match: { ...without('year', 'month'), date: { $type: 'date' } } }, { $group: { _id: { $year: '$date' }, n: { $sum: 1 } } }, { $sort: { _id: -1 } }]).exec(),
      yearSel ? this.h.model.aggregate([{ $match: without('month') }, { $match: { date: { $type: 'date' } } }, { $group: { _id: { $month: '$date' }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).exec() : Promise.resolve([]),
      this.h.model.aggregate([{ $match: { ...without('category'), category: { $nin: [null, ''] } } }, { $group: { _id: '$category', n: { $sum: 1 } } }, { $sort: { n: -1 } }]).exec(),
      this.h.model.aggregate([{ $match: { ...without('customer'), customerName: { $nin: [null, ''] } } }, { $group: { _id: '$customerName', n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).exec(),
      this.h.model.aggregate([{ $match: without('supplierOrgId') }, { $group: { _id: '$supplierOrgId', name: { $first: '$supplier' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }]).exec(),
    ]);
    const orgs = await this.h.connection.collection('organizations').find({ _id: { $in: suppliers.map((s) => s._id).filter(Boolean) } }, { projection: { name: 1, shortName: 1 } }).toArray();
    const orgName = new Map(orgs.map((o) => [String(o._id), String(o.shortName || o.name)]));
    return {
      years: years.map((y) => ({ value: y._id, n: y.n })),
      months: months.map((m) => ({ value: m._id, n: m.n })),
      categories: categories.map((c) => ({ value: c._id, n: c.n })),
      customers: customers.map((c) => ({ value: c._id, n: c.n })),
      suppliers: suppliers.filter((s) => s._id).map((s) => ({ value: String(s._id), label: orgName.get(String(s._id)) || s.name || '—', n: s.n })),
    };
  }
}
