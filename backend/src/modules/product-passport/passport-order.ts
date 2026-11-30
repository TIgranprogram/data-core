import { epochOf, passportContextToken, selectionOf } from '../../common/passport/line-source';
import { effectiveAttachment, selectedAttachments } from '../productattachments/attachment-availability';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import { passportCategoryFor, type PpCat } from '../../common/passport/form-values';
import { resolveKinds } from '../../common/passport/kind';
import { isIssued } from './passport-consts';
import { loadPhotos } from '../../common/photos';
import { variantOf, type PassportVariant } from './passport-variants';
import { changedDraftNames, printedTitle, PRINT_NAME_FIELDS, type DraftNameReader } from './passport-print-name';

type Doc = Record<string, unknown>;
type Db = NonNullable<Connection['db']>;
type Presentation = { presentationVersion: 1; variant: PassportVariant };

/** Что плану и выпуску по заказу нужно от сервиса паспортов. */
export interface OrderHost {
  db: () => Db;
  draftPrintName: DraftNameReader;
  /** Чего не хватает у изделия (шаблон): список подписей. */
  templateMissing: (productId: string, variant?: string, presentationVersion?: 1) => Promise<string[]>;
  /** Черновик на позицию. title оставлен для совместимости host; автоматически имя берётся из изделия. `supplierOrgId` — выбранная фирма, если в заказе её ещё нет. */
  createDraft: (incomeId: string, title?: string, supplierOrgId?: string, context?: { salesOrderId: string; productId: string } & Presentation) => Promise<{ id: string; presentationVersion?: number; variant?: string }>;
  lineMissing?: (passportId: string, supplierOrgId?: string) => Promise<string[]>;
  /** Дописать фирму в черновик без поставщика (выпуск пачки, когда в заказе фирмы нет). */
  setSupplier?: (passportId: string, supplierOrgId: string, expected?: Presentation) => Promise<void>;
  /** Есть ли «наша фирма» — поставщик новых паспортов по умолчанию. */
  hasOurSupplier: () => Promise<boolean>;
  issue: (id: string, expected?: Presentation) => Promise<unknown>;
  discard: (id: string) => Promise<void>;
}

export interface OrderFirm { id: string; name: string; hasSeal: boolean; hasSignature: boolean }

export interface PlanLine {
  incomeId: string;
  lineNo: number | null;
  title: string;
  productId: string | null;
  productName: string | null;
  /** Название на обложке PDF сайта или исходное имя загруженного файла. */
  printName: string | null;
  printFileName: string | null;
  /** артикул изделия (sku) */
  article: string | null;
  /** тип паспорта изделия (название): свой или от группы каталога; null — не задан */
  categoryName: string | null;
  /** фото изделия (миниатюра для строки плана; пользователь 14.11) */
  photo?: { url: string; thumb: string } | null;
  qty: number | null;
  passport: { id: string; number: string | null; status: 'draft' | 'issued'; presentationVersion?: 1; variant?: PassportVariant } | null;
  /** issued — уже выпущен; ready — можно выпускать; blocked — чего-то не хватает */
  state: 'issued' | 'attached' | 'ready' | 'blocked';
  source: 'site' | 'attachment';
  selection: ReturnType<typeof selectionOf>;
  passportEpoch: number;
  contextToken: string;
  attachment: ReturnType<typeof effectiveAttachment>['attachment'];
  sitePassports: Array<{ id: string; number: string | null; status: 'draft' | 'issued'; presentationVersion?: 1; variant?: PassportVariant }>;
  missing: string[];
}

export interface SkipLine { incomeId: string; title: string; reason: string }

const MAX_MISSING = 5;
const CHECK_PARALLEL = 8;
const brief = (labels: string[]) => (labels.length > MAX_MISSING ? [...labels.slice(0, MAX_MISSING), `и ещё ${labels.length - MAX_MISSING}`] : labels);

async function orderOf(db: Db, orderId: string) {
  const _id = Types.ObjectId.isValid(orderId) ? new Types.ObjectId(orderId) : null;
  const order = _id ? await db.collection('salesorders').findOne({ _id, deletedAt: null }, { projection: { orderNo: 1, customer: 1, companyId: 1 } }) : null;
  if (!order) throw new NotFoundException('Заказ не найден');
  return order;
}

const firmName = (org: Doc) => String(org.shortName || org.name || 'Фирма');
/** Фирма для экрана: название и есть ли печать / подпись (assets role seal / signature) — окно печати заказа (C104). */
const firmOf = (org: Doc): OrderFirm => ({ id: String(org._id), name: firmName(org), hasSeal: ((org.assets as Doc[] | undefined) || []).some((a) => a.role === 'seal'), hasSignature: ((org.assets as Doc[] | undefined) || []).some((a) => a.role === 'signature') });

/** Наша фирма заказа (`companyId`), если запись живая. */
async function orderFirm(db: Db, companyId: unknown): Promise<OrderFirm | null> {
  if (!companyId || !Types.ObjectId.isValid(String(companyId))) return null;
  const org = await db.collection('organizations').findOne(
    { _id: new Types.ObjectId(String(companyId)), isOurCompany: true, deletedAt: null },
    { projection: { name: 1, shortName: 1, assets: 1 } },
  );
  return org ? firmOf(org) : null;
}

/** Все наши фирмы — выбор в панели, когда у заказа фирмы нет (C075). */
async function ourFirmList(db: Db): Promise<OrderFirm[]> {
  const rows = await db.collection('organizations').find(
    { isOurCompany: true, deletedAt: null },
    { projection: { name: 1, shortName: 1, assets: 1 } },
  ).sort({ name: 1 }).toArray();
  return rows.map(firmOf);
}

/**
 * План «Паспорта на весь заказ»: по каждой позиции — изделие, количество, паспорт, готовность и чего не хватает.
 * `firm` — наша фирма из заказа; `firmChoices` — наши фирмы.
 * `supplierOrgId` — выбранная в панели фирма, ещё не записанная в заказ: снимает тупик «Выберите фирму» только для этого плана.
 */
export async function orderPlan(h: OrderHost, orderId: string, variant?: string, supplierOrgId?: string, presentationVersion?: 1) {
  const db = h.db();
  const order = await orderOf(db, orderId);
  const incomes = await db.collection('incomes').find({ orderId: order._id, deletedAt: null, cancelledAt: null }, { projection: { title: 1, qty: 1, lineNo: 1, productId: 1, lineType: 1, orderId: 1, passportEpoch: 1, passportSelection: 1, cancelledAt: 1, deletedAt: 1 } }).sort({ lineNo: 1, _id: 1 }).toArray();
  // отменённые позиции в план не идут; число — для строки «Отменено в заказе: N» (пользователь 14.11)
  const cancelled = await db.collection('incomes').countDocuments({ orderId: order._id, deletedAt: null, cancelledAt: { $ne: null } });
  const attachments = await selectedAttachments(db, incomes);
  const ids = incomes.map((i) => i._id);
  const pass = ids.length ? await db.collection('productpassports').find({ incomeId: { $in: ids }, deletedAt: null, status: { $ne: 'annulled' } }, { projection: { ...PRINT_NAME_FIELDS, incomeId: 1, passportNumber: 1, supplierOrgId: 1 } }).sort({ createdAt: 1 }).toArray() : [];
  const byIncome = new Map<string, Doc>();
  const duplicates = new Set<string>();
  for (const p of pass) {
    const key = String(p.incomeId);
    const had = byIncome.get(key);
    if (had) duplicates.add(key);
    if (!had || (!isIssued(had) && isIssued(p as Doc))) byIncome.set(key, p); // прежний план выбирает выпущенный перед черновиком
  }
  const pids = [...new Set(incomes.filter((i) => i.productId).map((i) => String(i.productId)))];
  const prods = pids.length ? await db.collection('products').find({ _id: { $in: pids.map((x) => new Types.ObjectId(x)) }, ...(presentationVersion === 1 ? { deletedAt: null } : {}) }, { projection: { name: 1, sku: 1, deletedAt: 1, categoryId: 1, 'passportDefaults.passportCategory': 1, 'passportDefaults.kindId': 1, mainPhotoId: 1, photoIds: 1 } }).toArray() : [];
  const photoOf = (p: Doc) => (p.mainPhotoId ?? (p.photoIds as Types.ObjectId[] | undefined)?.[0]) as Types.ObjectId | undefined;
  const phs = await loadPhotos(db as never, prods.map(photoOf).filter((x): x is Types.ObjectId => !!x));
  const pphoto = new Map(prods.map((p) => { const f = photoOf(p as Doc); const ph = f ? phs.get(String(f)) : undefined; return [String(p._id), ph ? { url: ph.url, thumb: ph.thumb } : null]; }));
  const liveProducts = new Set(prods.filter(p => !p.deletedAt).map(p => String(p._id)));
  const pname = new Map(prods.map((p) => [String(p._id), String(p.name ?? '')]));
  const draftNames = await changedDraftNames(pass, prods, h.draftPrintName);
  // C086: справочник и группы с родителями загружаются пакетно, независимо от числа позиций заказа.
  const cats = (prods.length ? await db.collection('dict_values').find({ dict: 'passportCategories', deletedAt: null }, { projection: { code: 1, name: 1, catalogNames: 1 } }).toArray() : []) as unknown as PpCat[];
  const catNames = new Map(cats.map((c) => [String(c.code), String(c.name ?? c.code)]));
  const groupIds = [...new Set(prods.filter((p) => !(p.passportDefaults as { passportCategory?: string } | undefined)?.passportCategory?.trim() && p.categoryId).map((p) => String(p.categoryId)))];
  const groups = groupIds.length ? await db.collection('categories').find({ _id: { $in: groupIds.map((id) => new Types.ObjectId(id)) }, deletedAt: null }, { projection: { name: 1, parentId: 1, passportCategory: 1, passportKindId: 1 } }).toArray() : [];
  const parentIds = [...new Set(groups.filter((g) => g.parentId).map((g) => String(g.parentId)))];
  const parents = parentIds.length ? await db.collection('categories').find({ _id: { $in: parentIds.map((id) => new Types.ObjectId(id)) }, deletedAt: null }, { projection: { name: 1, passportCategory: 1 } }).toArray() : [];
  const parentById = new Map(parents.map((p) => [String(p._id), p]));
  const byGroup = new Map<string, string | null>();
  for (const g of groups) {
    const parent = parentById.get(String(g.parentId));
    const inherited = passportCategoryFor({ group: parent ? String(g.name) : null, type: String((parent ?? g).name) }, cats, { group: parent ? String(g.passportCategory ?? '') : '', type: String((parent ?? g).passportCategory ?? '') });
    byGroup.set(String(g._id), inherited?.name ?? null);
  }
  // C100: категория вида изделия главнее категории группы; группы уже прочитаны выше (категории заново не читаются)
  const noOwn = prods.filter((p) => !String((p.passportDefaults as { passportCategory?: string } | undefined)?.passportCategory ?? '').trim());
  const kinds = await resolveKinds(db, noOwn, new Map(groups.map((g) => [String(g._id), g])));
  const pcat = new Map<string, string | null>();
  for (const p of prods) {
    const own = String((p.passportDefaults as { passportCategory?: string } | undefined)?.passportCategory ?? '').trim() || (kinds.get(String(p._id))?.kind?.passportCategory ?? '');
    const gid = p.categoryId ? String(p.categoryId) : '';
    pcat.set(String(p._id), own ? catNames.get(own) ?? own : (gid ? byGroup.get(gid) ?? null : null));
  }
  const psku = new Map(prods.map((p) => [String(p._id), p.sku ? String(p.sku) : null]));
  const lines: PlanLine[] = [];
  const firm = await orderFirm(db, order.companyId);
  const firmChoices = await ourFirmList(db);
  const picked = !firm && supplierOrgId ? firmChoices.find((f) => f.id === String(supplierOrgId)) ?? null : null;
  let ourSupplier: boolean | null = null;
  // Р8 (C112): проверки изделий идут пачками по 8, а не по одной подряд (50 позиций — десятки секунд)
  const templateChecks = new Map<string, string[]>();
  const toCheck = [...new Set(incomes.filter((i) => {
    if (selectionOf(i).mode === 'attachment') return false;
    const p = byIncome.get(String(i._id));
    return i.productId && (presentationVersion === 1 ? !p && pname.has(String(i.productId)) : !p || (!isIssued(p) && p.presentationVersion !== 1));
  }).map((i) => String(i.productId)))];
  for (let at = 0; at < toCheck.length; at += CHECK_PARALLEL) {
    const part = toCheck.slice(at, at + CHECK_PARALLEL);
    const res = await Promise.all(part.map((id) => presentationVersion === 1 ? h.templateMissing(id, variant, presentationVersion) : h.templateMissing(id, variant)));
    part.forEach((id, k) => templateChecks.set(id, res[k]));
  }
  for (const inc of incomes) {
    const p = byIncome.get(String(inc._id));
    const duplicate = presentationVersion === 1 && duplicates.has(String(inc._id));
    const issued = !!p && !duplicate && isIssued(p);
    const productId = inc.productId ? String(inc.productId) : null;
    const selection = selectionOf(inc);
    const attached = selection.mode === 'attachment';
    const file = attachments.get(String(selection.attachmentId));
    const effective = attached ? effectiveAttachment(inc, file, !!productId && liveProducts.has(productId)) : { attachment: null, missing: [] };
    const sitePassports = pass.filter(p => String(p.incomeId) === String(inc._id)).map(p => ({ id: String(p._id), number: isIssued(p as Doc) ? String(p.passportNumber ?? '') : null, status: isIssued(p as Doc) ? 'issued' as const : 'draft' as const, ...(p.presentationVersion === 1 ? { presentationVersion: 1 as const, variant: variantOf(p.variant) } : {}) }));
    let missing: string[] = [];
    if (!attached && !issued) {
      if (duplicate) missing = ['На позицию найдено несколько живых паспортов'];
      else if (presentationVersion === 1 && order.companyId && !firm) missing = ['В заказе указана удалённая или чужая фирма'];
      else if (presentationVersion === 1 && firm && supplierOrgId && supplierOrgId !== firm.id) missing = ['Фирма панели отличается от фирмы заказа'];
      else if (!productId) missing = ['К позиции не привязано изделие'];
      else if (presentationVersion === 1 && !pname.has(productId)) missing = ['Изделие не найдено'];
      else if (presentationVersion === 1 && p && p.presentationVersion !== 1) missing = ['У позиции есть черновик прежней формы'];
      else if (p?.presentationVersion === 1 && h.lineMissing) missing = brief(await h.lineMissing(String(p._id), (firm ?? picked)?.id));
      else missing = brief(templateChecks.get(productId) ?? []);
    }
    // выпуск требует фирму: у черновика; иначе фирма заказа или выбранная в панели (C075); иначе одна наша (C062)
    if (!attached && !issued && productId && !missing.length && !p?.supplierOrgId && !firm && !picked) {
      ourSupplier ??= await h.hasOurSupplier();
      if (!ourSupplier) missing = ['Выберите фирму'];
    }
    lines.push({
      incomeId: String(inc._id), lineNo: (inc.lineNo as number) ?? null, title: String(inc.title ?? ''), productId, productName: productId ? pname.get(productId) ?? null : null, article: productId ? psku.get(productId) ?? null : null, categoryName: productId ? pcat.get(productId) ?? null : null, photo: productId ? pphoto.get(productId) ?? null : null, qty: (inc.qty as number) ?? null,
      ...(attached || duplicates.has(String(inc._id))
        ? { printName: null, printFileName: effective.attachment?.originalName || null }
        : printedTitle(p, productId && pname.get(productId), draftNames)),
      source: attached ? 'attachment' : 'site', selection, passportEpoch: epochOf(inc), contextToken: passportContextToken(inc, file?.selectionGeneration), attachment: effective.attachment, sitePassports,
      passport: !attached && p && !duplicate ? { id: String(p._id), number: issued ? String(p.passportNumber ?? '') : null, status: issued ? 'issued' : 'draft', ...(p.presentationVersion === 1 ? { presentationVersion: 1, variant: variantOf(p.variant) } : {}) } : null,
      state: attached ? effective.missing.length ? 'blocked' : 'attached' : issued ? 'issued' : missing.length ? 'blocked' : 'ready', missing: attached ? effective.missing : missing,
    });
  }
  const count = (s: PlanLine['state']) => lines.filter((l) => l.state === s).length;
  return {
    orderId: String(order._id), orderNo: (order.orderNo as string) ?? null, customerName: (order.customer as string) ?? null,
    total: lines.length, issued: count('issued'), attached: count('attached'), completed: count('issued') + count('attached'), ready: count('ready'), blocked: count('blocked'), lines,
    firm, firmChoices, cancelled,
  };
}

/**
 * Выпуск паспортов для готовых позиций заказа. Каждый паспорт — своя транзакция выпуска (номер из счётчика атомарно);
 * неготовые и уже выпущенные пропускаются с причиной, повтор не плодит дубли (черновик позиции переиспользуется).
 */
export async function orderIssue(h: OrderHost, orderId: string, opts: { lines?: string[]; variant?: string; supplierOrgId?: string; presentationVersion?: 1 } = {}) {
  // Р3 (C112): выпуск одного заказа идёт по одному — двойной клик и вторая вкладка получают понятный отказ, а не гонку за номерами
  if (issuing.has(orderId)) throw new ConflictException('Выпуск паспортов этого заказа уже идёт — дождитесь окончания и обновите заказ');
  issuing.add(orderId);
  try { return await issueLines(h, orderId, opts); } finally { issuing.delete(orderId); }
}

/** Заказы, по которым выпуск идёт прямо сейчас (в этом процессе; сервер данных один). */
const issuing = new Set<string>();

async function issueLines(h: OrderHost, orderId: string, opts: { lines?: string[]; variant?: string; supplierOrgId?: string; presentationVersion?: 1 }) {
  const plan = await orderPlan(h, orderId, opts.variant, opts.supplierOrgId, opts.presentationVersion);
  // фирма панели — только пока в заказе своей нет; записанная в заказ важнее
  const pick = !plan.firm && opts.supplierOrgId && plan.firmChoices.some((f) => f.id === String(opts.supplierOrgId)) ? String(opts.supplierOrgId) : undefined;
  const want = opts.lines?.length ? new Set(opts.lines.map(String)) : null;
  const issued: Array<{ incomeId: string; passportId: string }> = [];
  const skipped: SkipLine[] = [];
  for (const l of plan.lines) {
    if (want && !want.has(l.incomeId)) continue;
    const skip = (reason: string) => skipped.push({ incomeId: l.incomeId, title: l.title, reason });
    if (l.source === 'attachment') { skip('SOURCE_ATTACHMENT: выбран вложенный паспорт'); continue; }
    if (l.state === 'issued') { skip(`Паспорт № ${l.passport?.number} уже выпущен`); continue; }
    if (l.state === 'blocked') { skip(`Не готово: ${l.missing.join(', ')}`); continue; }
    const fresh = !l.passport;
    let id = l.passport?.id;
    const expected: Presentation | undefined = opts.presentationVersion === 1 || l.passport?.presentationVersion === 1
      ? { presentationVersion: 1, variant: l.passport?.variant ?? variantOf(opts.variant) }
      : undefined;
    try {
      if (!id) {
        const draft = expected
          ? await h.createDraft(l.incomeId, undefined, pick, { salesOrderId: plan.orderId, productId: l.productId!, ...expected })
          : await h.createDraft(l.incomeId, undefined, pick);
        if (expected && (draft.presentationVersion !== expected.presentationVersion || draft.variant !== expected.variant)) {
          throw new ConflictException('У позиции уже есть паспорт другой версии или варианта — перечитайте план');
        }
        id = draft.id;
      }
      const supplier = opts.presentationVersion === 1 ? plan.firm?.id ?? pick : pick;
      if (supplier && h.setSupplier) {
        if (expected) await h.setSupplier(id, supplier, expected);
        else await h.setSupplier(id, supplier);
      }
      if (expected) await h.issue(id, expected);
      else await h.issue(id);
      issued.push({ incomeId: l.incomeId, passportId: id });
    }
    catch (e) {
      if (fresh && id && opts.presentationVersion !== 1) await h.discard(id).catch(() => undefined); // v1 мог вернуть уже существующий черновик
      skip(`Не выпущен: ${(e as { response?: { message?: string } }).response?.message ?? (e as Error).message}`);
    }
  }
  if (want) for (const id of want) if (!plan.lines.some((l) => l.incomeId === id)) skipped.push({ incomeId: id, title: '', reason: 'Позиции нет в этом заказе' });
  return { orderId: plan.orderId, issued, skipped, counts: { issued: issued.length, skipped: skipped.length } };
}
