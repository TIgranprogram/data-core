import { ExpenseArticlesService } from '../expense-articles/expense-articles.service';
import { FINANCIAL_ARTICLE_KEYS, financialAliasType } from '../expense-articles/financial-article-writer';
import { stockScopeFor } from '../../common/stock-scope';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataVersionService } from '../../common/data-version/data-version.service';
import { effectiveRoles } from '../../common/roles-hierarchy';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import { Types } from 'mongoose';
import { DICT, DICTS, DICT_UI, type DictDef, type Doc, norm, translit, uiFields } from './dicts.defs';
import { AuditService } from '../audit/audit.service';
import { dictionaryDuplicateKey, dictionaryMergeBlocked, mergeScope, rowMergeBlocked } from './dicts-merge-policy';
import { trackMoved, type MovedLog } from './dicts.moved';
import { withOrderWrite } from '../../common/order-archive/write';
import { matchesAll, searchTokens } from '../../common/text/search-norm';

const mergeMetaFields = new Set(['mergeScope', 'duplicateKey', 'mergeBlocked', 'mergeTargetBlocked']);
const s = (v: unknown) => String(v ?? '').trim();
/** Поля `unsetEmpty`, пришедшие пустыми (null или ''): их нельзя писать — уникальный sparse-индекс считает null значением. */
export const emptyKeys = (d: Pick<DictDef, 'unsetEmpty'>, doc: Record<string, unknown>) =>
  (d.unsetEmpty ?? []).filter((k) => k in doc && s(doc[k]) === '');

/** Сходство названий (биграммы, коэффициент Дайса) — «похоже на …» при переносе значений. */
function similarity(a: string, b: string) {
  const g = (t: string) => { const x = ` ${norm(t)} `; const m = new Map<string, number>(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const A = g(a), B = g(b); let both = 0, n = 0;
  for (const [k, v] of A) { both += Math.min(v, B.get(k) ?? 0); n += v; }
  for (const v of B.values()) n += v;
  return n ? (2 * both) / n : 0;
}

/**
 * «Справочники» (TASKS СП.4–СП.8): один раздел для всех выпадающих списков приложения.
 * Строка справочника — `<ключ справочника>:<ObjectId>`; описание справочников — `dicts.defs.ts`.
 */
@Injectable()
export class DictsService {
  constructor(@InjectConnection() private readonly connection: Connection, @Optional() private readonly versions?: DataVersionService, @Optional() private readonly audit?: AuditService, @Optional() private readonly articles?: ExpenseArticlesService) {}
  private get db() { return this.connection.db!; }

  /** Правка справочника с `editRoles` (группа «Паспорта» — директор и админ); остальные — как раньше (менеджер+ по @Roles). */
  assertCanEdit(key: string, user?: { role?: string; isOwner?: boolean } | null) {
    if (stockScopeFor(user)) throw new ForbiddenException('Справочники для вашей роли закрыты');
    const roles = this.def(key).editRoles;
    if (!roles || user?.isOwner === true || effectiveRoles(user?.role).some((r) => roles.includes(r))) return;
    throw new ForbiddenException('Этот справочник правят директор и администратор');
  }

  private def(key: string): DictDef {
    const d = DICT.get(key);
    if (!d) throw new NotFoundException('Нет такого справочника');
    return d;
  }
  private oid(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Некорректный id записи');
    return new Types.ObjectId(id);
  }
  private async docs(d: DictDef, extra?: Record<string, unknown>) {
    return (await this.db.collection(d.coll).find(extra ? { ...d.match, ...extra } : d.match).toArray()) as Doc[];
  }
  private async one(d: DictDef, id: string, session?: ClientSession) {
    if (FINANCIAL_ARTICLE_KEYS.has(d.key) && this.articles) {
      this.oid(id);
      const doc = (await this.articles.docs({ includeDeleted: true })).find(x => String(x._id) === id), type = financialAliasType(d.key);
      if (!doc || (type && (doc.type || 'expense') !== type)) throw new NotFoundException('Статья не найдена');
      return doc as Doc;
    }
    const doc = (await this.db.collection(d.coll).findOne({ ...d.match, _id: this.oid(id) }, { session })) as Doc | null;
    if (!doc) throw new NotFoundException('Запись не найдена (возможно, удалена)');
    return doc;
  }
  private readonly historicMergeReason = 'Значение используется в сохранённом паспорте — объединить без потери истории нельзя';

  private async historicMergeRefs(d: DictDef, rows: Doc[], session?: ClientSession) {
    const field = d.key === 'passportElements' ? 'elements' : d.key === 'passportMaterials' ? 'materialIds' : null;
    if (!field || !rows.length) return new Set<string>();
    const ids = rows.flatMap(row => [row._id, String(row._id), String(row._id).toUpperCase()]);
    const passports = this.db.collection('productpassports');
    const out = new Set<string>();
    for (const path of [field, `revisions.data.${field}`]) {
      const known = new Set(ids.map(value => String(value).toLowerCase()));
      const refs = await passports.distinct(path, { status: { $ne: 'draft' }, [path]: { $in: ids } }, { session });
      for (const ref of refs) {
        const key = String(ref).toLowerCase();
        if (known.has(key)) out.add(key);
      }
    }
    return out;
  }

  private item(d: DictDef, doc: Doc, historic = false) {
    const id = String(doc._id);
    const mergeTargetBlocked = rowMergeBlocked(d, doc);
    return { ...d.row(doc), id, _id: id, dict: d.key, updatedAt: doc.updatedAt ?? null,
      mergeScope: mergeScope(d.key, doc) || 'global', duplicateKey: dictionaryDuplicateKey(d, doc),
      mergeTargetBlocked, mergeBlocked: mergeTargetBlocked ?? (historic ? this.historicMergeReason : null) };
  }

  /** Администратор (и владелец) — занятое значение удаляет только он. */
  private isAdmin(user?: { role?: string; isOwner?: boolean } | null) {
    return user?.isOwner === true || effectiveRoles(user?.role).includes('admin');
  }
  /** Занято ли значение: быстрая проверка одной записи (без подсчёта всей коллекции). */
  private async isBusy(d: DictDef, doc: Doc) {
    if (d.untracked) return false;
    return d.busy ? d.busy(this.db, doc) : ((await d.usage(this.db, [doc])).get(String(doc._id)) ?? 0) > 0;
  }
  /** Списки выбора для полей-ссылок формы: ключ справочника → [{ value, label }]. */
  private async refsOf(d: DictDef) {
    const refs: Record<string, { value: string; label: string }[]> = {};
    for (const f of d.fields) if (f.ref === 'users') refs.users = await this.loginOptions();
    for (const f of d.fields) if (typeof f.ref === 'string' && f.ref !== 'users') { const rd = this.def(f.ref); refs[f.ref] = (await this.docs(rd, f.refMatch)).map((x) => ({ value: String(x._id), label: rd.name(x) })).sort((a, b) => a.label.localeCompare(b.label, 'ru')); }
    return refs;
  }

  /** C050: входы для выбора у сотрудника — действующие, не «устройства». */
  private async loginOptions() {
    const rows = await this.db.collection('users').find({ deletedAt: null, isActive: { $ne: false }, accountType: { $ne: 'device' } }, { projection: { username: 1, displayName: 1 } }).toArray();
    return rows.map((u) => ({ value: String(u._id), label: String(u.displayName || u.username || '') })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  }

  /** Для полей-ссылок (select + ref): рядом с id — название (workTypeId → workTypeName, parentId → parentName). */
  private refNames<T extends Record<string, unknown>>(d: DictDef, row: T, refs: Record<string, { value: string; label: string }[]>): T {
    const out: Record<string, unknown> = { ...row };
    // несколько значений: categoryIds → categoryNames (названия через запятую)
    for (const f of d.fields) if (typeof f.ref === 'string' && f.multi && Array.isArray(row[f.key])) out[f.key.replace(/Ids$/, '') + 'Names'] = (row[f.key] as unknown[]).map((v) => refs[f.ref as string]?.find((r) => r.value === String(v))?.label ?? '').filter(Boolean).join(', ');
    for (const f of d.fields) if (typeof f.ref === 'string' && !f.multi && row[f.key] !== undefined) out[f.key.replace(/Id$/, '') + 'Name'] = refs[f.ref]?.find((r) => r.value === String(row[f.key]))?.label ?? '';
    return out as T;
  }

  /** Группы и справочники со счётчиками — левая колонка экрана. */
  async groups() {
    const out: { group: string; items: { key: string; title: string; hint: string; count: number; sections: string[] }[] }[] = [];
    for (const d of DICTS) {
      if (d.key === 'expenseArticles' || d.key === 'incomeArticles') continue; // Совместимые адреса не дублируют один справочник в каталоге.
      const n = await this.db.collection(d.coll).countDocuments(d.match);
      let g = out.find((x) => x.group === d.group);
      if (!g) out.push((g = { group: d.group, items: [] }));
      g.items.push({ key: d.key, title: d.title, hint: d.hint, count: n, sections: d.sections, ...(d.editRoles ? { editRoles: d.editRoles } : {}) });
    }
    return { items: out };
  }

  /** Строки справочника: названия, свои колонки. Без «используется» (его даёт `usage` по одной записи); исключение — «Тексты паспорта». Поля формы — для правой панели. */
  async list(key: string, search?: string) {
    const d = this.def(key);
    const docs = await this.docs(d);
    // дерево «Тексты паспорта» показывает «используется»: считает кэшируемый подсчёт по версиям данных
    const used = key === 'passportPhrases'
      ? this.versions ? await this.versions.cached('dicts.usage', ['dict_values', 'productpassports', 'products'], key, () => d.usage(this.db, docs)) : await d.usage(this.db, docs)
      : null;
    const tk = searchTokens(search); // слова в любом порядке, ё = е, M10 = М10
    const refs = await this.refsOf(d);
    const historic = await this.historicMergeRefs(d, docs);
    const items = docs.map((x) => ({ ...this.item(d, x, historic.has(String(x._id))), ...(used ? { used: used.get(String(x._id)) ?? 0 } : {}) }) as Record<string, unknown>)
      .map((x) => this.refNames(d, x, refs))
      .filter((x) => matchesAll(tk, ...Object.entries(x)
        .filter(([field, value]) => !mergeMetaFields.has(field) && (typeof value === 'string' || typeof value === 'number'))
        .map(([, value]) => value)))
      .sort((a, b) => {
        // Группы изделий: по номеру (для артикула), без номера — в конце; иначе по названию
        if (key === 'productGroups') {
          const na = Number((a as { groupNo?: unknown }).groupNo);
          const nb = Number((b as { groupNo?: unknown }).groupNo);
          const aa = Number.isFinite(na) ? na : 999;
          const bb = Number.isFinite(nb) ? nb : 999;
          if (aa !== bb) return aa - bb;
        }
        return String((a as { name?: unknown }).name).localeCompare(String((b as { name?: unknown }).name), 'ru');
      });
    await this.attachPhotos(d, items);
    const locked = d.locked ? docs.flatMap((x) => { const reason = d.locked!(x); return reason ? [{ id: String(x._id), code: s(x.code), reason }] : []; }) : [];
    return { items, total: items.length, page: 1, limit: items.length, dict: { key: d.key, title: d.title, newTitle: DICT_UI[d.key]?.newTitle, group: d.group, hint: d.hint, columns: d.columns, fields: uiFields(d), refs, sections: d.sections, refBy: d.refBy, locked, mergeBlocked: dictionaryMergeBlocked(d) } };
  }

  async get(key: string, id: string) {
    const d = this.def(key);
    const doc = await this.one(d, id);
    const refs = await this.refsOf(d);
    const historic = await this.historicMergeRefs(d, [doc]);
    const row = this.item(d, doc, historic.has(String(doc._id))) as Record<string, unknown>;
    Object.assign(row, this.refNames(d, row, refs));
    await this.attachPhotos(d, [row]);
    if (key === 'passportPhrases') {
      const usedMap = await d.usage(this.db, [doc]);
      row['used'] = usedMap.get(String(doc._id)) ?? 0;
    }
    return { ...row, ...(FINANCIAL_ARTICLE_KEYS.has(key) && this.articles ? { treeRevision: await this.articles.revision() } : {}), dictInfo: { title: d.title, fields: uiFields(d), refs } };
  }

  /** Связь значения с данными: занято ли и в каких разделах. Быстрая проверка наличия, без подсчёта. */
  async usage(key: string, id: string) {
    const d = this.def(key);
    const doc = await this.one(d, id);
    const busy = await this.isBusy(d, doc);
    const historic = (await this.historicMergeRefs(d, [doc])).has(String(doc._id));
    return { busy: busy || historic, sections: busy || historic ? d.sections : [], tracked: !d.untracked, locked: d.locked?.(doc) ?? null,
      mergeBlocked: rowMergeBlocked(d, doc) ?? (historic ? this.historicMergeReason : null) };
  }

  /** Поля-картинки (photo/photos): к строке — `photos: { id: { url, thumb } }` для показа и формы. */
  private async attachPhotos(d: DictDef, rows: Record<string, unknown>[]) {
    const pf = d.fields.filter((f) => f.type === 'photo' || f.type === 'photos');
    if (!pf.length) return;
    const ids = [...new Set(rows.flatMap((r) => pf.flatMap((f) => (Array.isArray(r[f.key]) ? (r[f.key] as unknown[]) : r[f.key] ? [r[f.key]] : []).map(String))))].filter((x) => Types.ObjectId.isValid(x));
    if (!ids.length) return;
    const photos = await this.db.collection('photos').find({ _id: { $in: ids.map((x) => new Types.ObjectId(x)) } }, { projection: { storageUrl: 1, thumbId: 1 } }).toArray();
    const thumbs = await this.db.collection('photos').find({ _id: { $in: photos.map((p) => p.thumbId).filter(Boolean) } }, { projection: { storageUrl: 1 } }).toArray();
    const tUrl = new Map(thumbs.map((t) => [String(t._id), t.storageUrl as string]));
    const map = Object.fromEntries(photos.map((p) => [String(p._id), { url: p.storageUrl as string, thumb: tUrl.get(String(p.thumbId)) ?? (p.storageUrl as string) }]));
    for (const r of rows) r.photos = map;
  }

  private async checkDuplicate(d: DictDef, doc: Doc, exceptId?: string) {
    if (!norm(d.name(doc))) throw new BadRequestException('Укажите название');
    const key = (x: Doc) => dictionaryDuplicateKey(d, x);
    const n = key(doc);
    const dup = (await this.docs(d)).find((x) => key(x) === n && String(x._id) !== exceptId);
    if (dup) throw new ConflictException(`«${d.name(dup)}» уже есть в справочнике «${d.title}»`);
  }

  /** Новая запись без кода — код из названия: латиница, «_», верхний регистр, уникален в справочнике (CODE, CODE_2…). */
  private async withCode(d: DictDef, body: Record<string, unknown>) {
    if (!d.fields.some((f) => f.key === 'code' && f.lockAfterCreate) || s(body.code)) return body;
    const base = translit(s(body.name)).replace(/-/g, '_').toUpperCase();
    if (!base) throw new BadRequestException('Укажите название — код сделается из него');
    const used = new Set((await this.docs(d)).map((x) => s(x.code).toUpperCase()));
    let code = base;
    for (let i = 2; used.has(code); i++) code = `${base}_${i}`;
    return { ...body, code };
  }

  /** Код существующей записи не меняется: на него ссылаются тексты, изделия и паспорта. Не пришёл — остаётся прежний. */
  private lockedCode(d: DictDef, cur: Doc, body: Record<string, unknown>) {
    if (!d.fields.some((f) => f.key === 'code' && f.lockAfterCreate)) return body;
    const old = s(cur.code);
    if (!old || body.code === undefined) return old ? { ...body, code: old } : body;
    if (s(body.code) !== old) throw new BadRequestException('Код нельзя менять: на него ссылаются тексты и изделия');
    return body;
  }

  async create(key: string, body: Record<string, unknown>) {
    if (FINANCIAL_ARTICLE_KEYS.has(key) && this.articles) return this.get(key, await this.articles.write(key, 'create', undefined, body));
    const d = this.def(key);
    body = await this.withCode(d, body ?? {});
    const doc = await d.toDoc(body, true, this.db);
    for (const k of emptyKeys(d, doc)) delete doc[k];
    await this.checkDuplicate(d, doc as Doc);
    const r = await this.db.collection(d.coll).insertOne(doc);
    return this.get(key, String(r.insertedId));
  }

  /**
   * Правка. У справочника со строковой связью (`refBy: 'name'`) смена названия сначала переносится по данным (каскад),
   * вместе с записью справочника. Ответ: запись, `moved` и число пропущенных архивных целей, если они встретились.
   */
  async update(key: string, id: string, body: Record<string, unknown>) {
    if (FINANCIAL_ARTICLE_KEYS.has(key) && this.articles) return { ...(await this.get(key, await this.articles.write(key, 'update', id, body))), moved: 0 };
    const d = this.def(key);
    const cur = await this.one(d, id);
    body = this.lockedCode(d, cur, body ?? {});
    const set = await d.toDoc(body, false, this.db, id);
    if (set.updatedAt instanceof Date && cur.updatedAt instanceof Date && set.updatedAt <= cur.updatedAt) {
      set.updatedAt = new Date(cur.updatedAt.getTime() + 1);
    }
    const next = { ...cur, ...set } as Doc;
    await this.checkDuplicate(d, next, id);
    const rk = d.renameKey ?? d.name;
    const renamed = d.refBy === 'name' && norm(rk(cur)) !== norm(rk(next));
    const unset = Object.fromEntries(emptyKeys(d, set).map((k) => [k, '']));
    for (const k of Object.keys(unset)) delete set[k];
    const update = Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set };
    if (!renamed) {
      const changed = await this.db.collection(d.coll).updateOne({ _id: cur._id, deletedAt: null, updatedAt: cur.updatedAt ?? null }, update);
      if (!changed.matchedCount) throw new ConflictException('Значение изменилось — обновите список');
      return { ...(await this.get(key, id)), moved: 0 };
    }
    const { moved, archiveSkipped } = await withOrderWrite(this.connection, [], async session => {
      const log: MovedLog = { ids: [], truncated: false };
      const moved = await d.reassign(trackMoved(this.db, log, session), cur, next);
      const changed = await this.db.collection(d.coll).updateOne({ _id: cur._id, deletedAt: null, updatedAt: cur.updatedAt ?? null }, update, { session });
      if (!changed.matchedCount) throw new ConflictException('Значение изменилось — обновите список');
      return { moved, archiveSkipped: log.archiveSkipped ? { archiveSkipped: log.archiveSkipped } : {} };
    });
    await this.audit?.log({ action: 'dict.renamed', entityType: 'DictItem', entityId: id, details: { meta: { dict: key, from: d.name(cur), to: d.name(next), moved, ...archiveSkipped } } });
    return { ...(await this.get(key, id)), moved, ...archiveSkipped };
  }

  /** Удалить (в корзину). Встроенное не удаляется; занятое — только администратор и только заменой («Объединить с…»). */
  async remove(key: string, id: string, user?: { role?: string; isOwner?: boolean } | null, body: Record<string, unknown> = {}) {
    if (FINANCIAL_ARTICLE_KEYS.has(key) && this.articles) {
      await this.articles.write(key, 'remove', id, body); return { ...(await this.get(key, id)), deleted: true };
    }
    const d = this.def(key);
    const doc = await this.one(d, id);
    const lock = d.locked?.(doc);
    if (lock) throw new ConflictException(`«${d.name(doc)}» — ${lock.toLowerCase()}: удалить нельзя`);
    await d.beforeRemove?.(this.db, doc);
    const historic = (await this.historicMergeRefs(d, [doc])).size > 0;
    if (await this.isBusy(d, doc) || historic) {
      if (!this.isAdmin(user)) throw new ForbiddenException('Удаление занятого значения доступно администратору');
      const blocked = dictionaryMergeBlocked(d) ?? (historic ? this.historicMergeReason : null);
      if (blocked) throw new ConflictException(blocked);
      throw new ConflictException(`«${d.name(doc)}» используется в записях. Удалить нельзя — замените на другое значение («Объединить с…»), записи перейдут к нему.`);
    }
    const removed = await this.db.collection(d.coll).updateOne({ _id: doc._id, deletedAt: null, updatedAt: doc.updatedAt ?? null }, { $set: { deletedAt: new Date(), ...(d.softDelete ?? {}) } });
    if (!removed.matchedCount) throw new ConflictException('Значение изменилось — обновите список');
    return { id, deleted: true };
  }

  async restore(key: string, id: string, body: Record<string, unknown> = {}) {
    if (FINANCIAL_ARTICLE_KEYS.has(key) && this.articles) return this.get(key, await this.articles.write(key, 'restore', id, body));
    const d = this.def(key);
    const _id = this.oid(id);
    const unset = Object.fromEntries(Object.keys(d.softDelete ?? {}).map((k) => [k, true]));
    const r = await this.db.collection(d.coll).updateOne({ _id }, { $set: { deletedAt: null, ...unset } });
    if (!r.matchedCount) throw new NotFoundException('Запись не найдена');
    return this.get(key, id);
  }

  /** Объединить дубль: всё связанное с `id` переходит к `intoId`, дубль — в корзину. Занятое значение — только администратор. */
  async merge(key: string, id: string, intoId: string, user?: { role?: string; isOwner?: boolean } | null, expectedTargetUpdatedAt?: unknown) {
    const d = this.def(key);
    const blocked = dictionaryMergeBlocked(d);
    if (blocked) throw new ConflictException(blocked);
    const canonical = (value: string) => this.oid(value.startsWith(`${key}:`) ? value.slice(key.length + 1) : value).toHexString();
    if (!intoId) throw new BadRequestException('Выберите, с чем объединить');
    const source = canonical(id), into = canonical(intoId);
    if (source === into) throw new BadRequestException('Выберите другое значение');
    const [from, to] = await Promise.all([this.one(d, source), this.one(d, into)]);
    for (const row of [from, to]) {
      const reason = rowMergeBlocked(d, row);
      if (reason) throw new ConflictException(reason);
    }
    const lock = d.locked?.(from);
    if (lock) throw new ConflictException(`«${d.name(from)}» — ${lock.toLowerCase()}: объединить нельзя`);
    const scope = mergeScope(d.key, from);
    if (scope !== mergeScope(d.key, to)) throw new ConflictException('Значения относятся к разным областям — выберите подходящую запись');
    const stamp = (value: unknown) => value instanceof Date ? value.toISOString() : value ?? null;
    if (expectedTargetUpdatedAt !== undefined) {
      if (expectedTargetUpdatedAt !== null && (typeof expectedTargetUpdatedAt !== 'string' || !Number.isFinite(Date.parse(expectedTargetUpdatedAt)))) {
        throw new BadRequestException('Некорректная версия записи для объединения');
      }
      if (stamp(expectedTargetUpdatedAt) !== stamp(to.updatedAt)) throw new ConflictException('Цель объединения изменилась — обновите список');
    }
    if (!this.isAdmin(user) && (await this.isBusy(d, from))) throw new ForbiddenException('Удаление занятого значения доступно администратору');
    const { moved, log } = await withOrderWrite(this.connection, [], async session => {
      // Обе записи пишутся в одной транзакции. Конкурентный перенос, правка или удаление цели
      // конфликтуют даже при повторе транзакции: версия берётся из исходного чтения.
      const coll = this.db.collection(d.coll);
      const currentFrom = await this.one(d, source, session), currentTo = await this.one(d, into, session);
      if (rowMergeBlocked(d, currentFrom) || rowMergeBlocked(d, currentTo)
        || stamp(from.updatedAt) !== stamp(currentFrom.updatedAt) || stamp(to.updatedAt) !== stamp(currentTo.updatedAt)
        || [currentFrom, currentTo].some(row => mergeScope(d.key, row) !== scope)) {
        throw new ConflictException('Значение изменилось — обновите список');
      }
      if (d.key === 'productGroups' && await this.db.collection('categories').countDocuments(
        { type: 'product', deletedAt: null, parentId: { $in: [from._id, source] } }, { session, limit: 1 },
      )) throw new ConflictException('У исходной группы есть вложенные группы — сначала разберите их вручную');
      // Часть старых экземпляров печатается с чтением справочников. Не скрываем их исходник.
      if ((await this.historicMergeRefs(d, [from], session)).has(source)) throw new ConflictException(this.historicMergeReason);
      const now = new Date(Math.max(Date.now(), ...[from, to].map(row => row.updatedAt instanceof Date ? row.updatedAt.getTime() + 1 : 0)));
      const claim = await coll.updateOne({ ...d.match, _id: to._id, deletedAt: null, mergedInto: null, updatedAt: to.updatedAt ?? null },
        { $set: { updatedAt: now } }, { session });
      if (!claim.matchedCount) throw new ConflictException('Цель объединения изменилась — обновите список');
      const changed = await coll.updateOne({ ...d.match, _id: from._id, deletedAt: null, mergedInto: null, updatedAt: from.updatedAt ?? null },
        { $set: { deletedAt: now, updatedAt: now, mergedInto: to._id, ...(d.softDelete ?? {}) } }, { session });
      if (!changed.matchedCount) throw new ConflictException('Значение изменилось — обновите список');
      const log: MovedLog = { ids: [], truncated: false };
      const moved = await d.reassign(trackMoved(this.db, log, session), from, to);
      return { moved, log };
    });
    const archiveSkipped = log.archiveSkipped ? { archiveSkipped: log.archiveSkipped } : {};
    await this.audit?.log({ action: 'dict.merged', entityType: 'DictItem', entityId: id, details: { meta: { dict: key, into, moved, movedIds: log.ids, ...archiveSkipped, ...(log.truncated ? { movedIdsTruncated: true } : {}) } } });
    return { ...(await this.get(key, into)), moved, ...archiveSkipped };
  }

  /** Значения из Google-таблицы и из самих данных, которых ещё нет в справочнике (СП.6): с подсказкой «похоже на». */
  async candidates(key: string) {
    const d = this.def(key);
    if (!d.candidates) return { items: [], total: 0 };
    const [list, docs] = await Promise.all([d.candidates(this.db), this.docs(d)]);
    const items = list.map((c) => {
      let best: { name: string; score: number } | null = null;
      for (const x of docs) { const sc = similarity(c.name, d.name(x)); if (sc >= 0.6 && (!best || sc > best.score)) best = { name: d.name(x), score: Math.round(sc * 100) / 100 }; }
      return { ...c, similar: best };
    });
    return { items, total: items.length };
  }

  /** Перенести выбранные значения в справочник (только то, что выбрал человек). */
  async importNames(key: string, names: unknown) {
    const d = this.def(key);
    if (!d.fromName) throw new BadRequestException('Этот справочник заполняется вручную');
    const list = [...new Map((Array.isArray(names) ? names : []).map((n) => String(n ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).map((n) => [norm(n), n])).values()];
    if (!list.length) throw new BadRequestException('Отметьте, что добавить');
    const have = new Set((await this.docs(d)).map((x) => norm(d.name(x))));
    let added = 0;
    for (const n of list) {
      const doc = await d.fromName(n, this.db);
      if (have.has(norm(d.name(doc as Doc)))) continue;
      await this.db.collection(d.coll).insertOne(doc);
      have.add(norm(d.name(doc as Doc))); added++;
    }
    return { added };
  }

  /** Значения для выпадающих списков (используется в `/supply/lookups`). */
  async options(key: string): Promise<string[]> {
    const d = this.def(key);
    return d.options ? d.options(await this.docs(d)).filter(Boolean) : [];
  }
}
