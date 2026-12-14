import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { mongo } from 'mongoose';
import { moveOrderedRef } from '../../common/catalog/ordered-refs';
import { reassignProductCategory } from '../product';
import type { DictBase, Doc } from './dicts.defs';

type Db = mongo.Db;
const s = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const GROUP_NO_RE = /^\d{2}$/;
const isOid = (v: unknown) => Types.ObjectId.isValid(String(v ?? '')) && String(v).length === 24;
/** Живые группы изделий (внутри разделов) и сами разделы. */
const GROUPS = { type: 'product', deletedAt: null, parentId: { $ne: null } };
const SECTIONS = { type: 'product', deletedAt: null, parentId: null };

/* C145: на экране только слова — коды (BLG/TRN…) остаются value, не в подписи */
export const PP_FIELD: import('./dicts.defs').Field = { key: 'passportCategory', label: 'Тип паспорта', type: 'select', hint: 'Изделия этой группы получают её в паспорте сами. Свой тип, заданный в изделии вручную, главнее. Пусто — берётся из раздела', options: [{ value: 'DIO', label: 'Детское игровое' }, { value: 'DSP', label: 'Детское спортивное' }, { value: 'TRN', label: 'Уличный тренажёр' }, { value: 'WRK', label: 'Воркаут' }, { value: 'BLG', label: 'Благоустройство' }] };
/** Код типа паспорта из тела запроса: пусто — снять; неизвестный — 400. */
export function ppCode(v: unknown): string | null {
  const c = s(v);
  if (!c) return null;
  if (!PP_FIELD.options!.some((o) => o.value === c)) throw new BadRequestException('Тип паспорта: одна из ' + PP_FIELD.options!.map((o) => o.value).join(', '));
  return c;
}

/** Вид изделия группы из тела запроса: пусто — снять; нет такого вида — 400; категория вида не совпадает с категорией группы — 400. */
async function kindRef(db: Db, v: unknown, groupCategory: string | null): Promise<Types.ObjectId | null> {
  const id = s(v);
  if (!id) return null;
  if (!isOid(id)) throw new BadRequestException('Некорректный вид изделия');
  const kind = await db.collection('dict_values').findOne({ _id: new Types.ObjectId(id), dict: 'passportKinds', deletedAt: null }, { projection: { name: 1, passportCategory: 1 } });
  if (!kind) throw new BadRequestException('Вид изделия не найден — выберите из списка');
  if (groupCategory && s(kind.passportCategory) && s(kind.passportCategory) !== groupCategory) throw new BadRequestException(`Вид «${s(kind.name)}» относится к другому типу паспорта, чем группа`);
  return kind._id as Types.ObjectId;
}

type Ctx = { translit: (t: string) => string };

/** slug и skuPrefix обязательны в схеме CRM (оба уникальны) — подбираем свободные. */
async function crmKeys(db: Db, name: string, translit: Ctx['translit']) {
  const base = translit(name) || 'product';
  let slug = base, i = 1;
  while (await db.collection('categories').findOne({ type: 'product', slug })) slug = `${base}-${++i}`;
  const pBase = base.replace(/-/g, '').slice(0, 3).toUpperCase() || 'PRD';
  let skuPrefix = pBase; i = 1;
  while (await db.collection('categories').findOne({ skuPrefix })) skuPrefix = `${pBase}${++i}`;
  return { slug, skuPrefix };
}

const countProducts = (db: Db, ids: unknown[]) => db.collection('products').aggregate([{ $match: { deletedAt: null, categoryId: { $in: ids } } }, { $group: { _id: '$categoryId', n: { $sum: 1 } } }]).toArray();

/**
 * «Группы изделий» и «Разделы изделий» (2026-10-25): живут в `categories` (type product), как их создаёт карточка изделия
 * (`showcase.ensureCategory`), но с номером группы `groupNo` — он даёт первые две цифры артикула. `groupNo` в схеме CRM нет —
 * пишется сырым `db.collection`. Номер уникален среди живых групп и после первой записи не меняется.
 */
const sectionPhraseRefs = (groupIds: unknown) => ({ dict: 'passportPhrases', deletedAt: null, groupIds });

async function qtyByPhraseGroup(db: Db, ids: unknown[]) {
  return db.collection('dict_values').aggregate([
    { $match: sectionPhraseRefs({ $in: ids }) }, { $unwind: '$groupIds' },
    { $match: { groupIds: { $in: ids } } }, { $group: { _id: '$groupIds', n: { $sum: 1 } } },
  ]).toArray();
}

async function replacePhraseGroup(db: Db, from: Doc, to: Doc) {
  return (await db.collection('dict_values').updateMany(
    sectionPhraseRefs(from._id), moveOrderedRef('groupIds', from._id, to._id))).modifiedCount;
}

export function productGroupDefs({ translit }: Ctx): DictBase[] {
  const groups: DictBase = {
    key: 'productGroups', group: 'Склад и позиции', title: 'Группы изделий',
    hint: 'Зачем: каталог групп продукции и артикулы. Пример: группа «Тренажёры» №12 → артикулы 12…. Здесь же тип паспорта и вид изделия по умолчанию для группы.',
    coll: 'categories', match: GROUPS,
    columns: [{ key: 'groupNo', label: 'Номер' }, { key: 'parentName', label: 'Раздел' }],
    fields: [
      { key: 'name', label: 'Название', required: true, wide: true },
      { key: 'groupNo', label: 'Номер группы', required: true, lockAfterCreate: true, hint: 'Первые две цифры артикула изделий этой группы; менять нельзя — иначе путаница в артикулах' },
      { key: 'parentId', label: 'Раздел', type: 'select', ref: 'productSections', required: true, hint: 'Нет нужного раздела — сначала создайте его в «Разделах изделий»' },
      PP_FIELD,
      { key: 'passportKindId', label: 'Вид изделия по умолчанию', type: 'select', ref: 'passportKinds', hint: 'Изделия группы получают этот вид: что это за изделие, назначение и тип паспорта берутся из него. Своё значение изделия главнее. Пусто — вид выбирается у каждого изделия' },
    ],
    name: (d) => s(d.name),
    row: (d) => ({ name: s(d.name), groupNo: s(d.groupNo), parentId: d.parentId ? String(d.parentId) : '', passportCategory: s(d.passportCategory), passportKindId: d.passportKindId ? String(d.passportKindId) : '' }),
    toDoc: async (b, isNew, db, id) => {
      const name = s(b.name);
      if (!name) throw new BadRequestException('Укажите название группы');
      const cur = id ? await db.collection('categories').findOne({ _id: new Types.ObjectId(id) }) : null;
      // раздел: не пришёл при правке — остаётся прежний
      let parentId: unknown = cur?.parentId ?? null;
      if (b.parentId !== undefined || isNew) {
        if (!isOid(b.parentId)) throw new BadRequestException('Выберите раздел');
        const sec = await db.collection('categories').findOne({ ...SECTIONS, _id: new Types.ObjectId(String(b.parentId)) });
        if (!sec) throw new BadRequestException('Раздел не найден — выберите из списка');
        parentId = sec._id;
      }
      // Дубль по названию — подсказываем пользователю до проверки номера
      const nameDup = await db.collection('categories').findOne(
        { ...GROUPS, parentId, name, ...(id ? { _id: { $ne: new Types.ObjectId(id) } } : {}) },
        { projection: { name: 1, groupNo: 1 } },
      );
      if (nameDup) throw new ConflictException(`Группа «${s(nameDup.name)}» уже существует${s(nameDup.groupNo) ? ` (№${s(nameDup.groupNo)})` : ''} — найдите её в списке.`);
      // номер: две цифры, уникален среди живых групп; у группы с номером не меняется
      const had = s(cur?.groupNo);
      const raw = b.groupNo === undefined ? had : s(b.groupNo);
      if (!raw) throw new BadRequestException('Укажите номер группы — две цифры, например 12');
      if (!GROUP_NO_RE.test(raw)) throw new BadRequestException('Номер группы — ровно две цифры, например 12');
      if (had && raw !== had) throw new BadRequestException('Номер группы нельзя менять: он уже вошёл в артикулы изделий');
      const dup = await db.collection('categories').findOne({ ...GROUPS, groupNo: raw, ...(id ? { _id: { $ne: new Types.ObjectId(id) } } : {}) }, { projection: { name: 1 } });
      if (dup) throw new ConflictException(`Номер ${raw} уже занят группой «${s(dup.name)}»`);
      const passportCategory = b.passportCategory === undefined ? (cur?.passportCategory ?? null) : ppCode(b.passportCategory);
      const passportKindId = b.passportKindId === undefined ? (cur?.passportKindId ?? null) : await kindRef(db, b.passportKindId, passportCategory);
      if (!isNew) return { name, parentId, groupNo: raw, passportCategory, passportKindId, updatedAt: new Date() };
      return { name, ...(await crmKeys(db, name, translit)), type: 'product', parentId, groupNo: raw, passportCategory, passportKindId, sortOrder: 0, isActive: true, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
    },
    beforeRemove: async (db, d) => {
      const n = await db.collection('products').countDocuments({ deletedAt: null, categoryId: d._id });
      const phrases = await db.collection('dict_values').countDocuments(sectionPhraseRefs(d._id));
      if (phrases && !n) throw new ConflictException('Группа указана в текстах паспорта. Перенесите ссылки через «Объединить с…».');
      if (n > 0) throw new ConflictException(`В группе «${s(d.name)}» есть изделия (${n}) — удалить нельзя. Перенесите их через «Объединить с…» в другую группу.`);
    },
    usage: async (db, docs) => {
      const counts = new Map((await countProducts(db, docs.map((d) => d._id))).map((r) => [String(r._id), r.n as number]));
      const ids = docs.map(d => d._id);
      const phrases = await qtyByPhraseGroup(db, ids);
      for (const phrase of phrases) counts.set(String(phrase._id), (counts.get(String(phrase._id)) ?? 0) + Number(phrase.n));
      return counts;
    },
    related: async (db, d) => {
      const q = { deletedAt: null, categoryId: d._id };
      const phrases = db.collection('dict_values'), ph = sectionPhraseRefs(d._id);
      const [rows, total, texts, textTotal] = await Promise.all([
        db.collection('products').find(q).sort({ name: 1 }).limit(15).project({ name: 1, sku: 1 }).toArray(), db.collection('products').countDocuments(q),
        phrases.find(ph).limit(15).project({ name: 1 }).toArray(), phrases.countDocuments(ph),
      ]);
      return { title: 'Изделия и тексты паспорта группы', total: total + textTotal, items: [
        ...rows.map((r) => ({ label: s(r.name), sub: s(r.sku), href: '#products?open=' + String(r._id) })),
        ...texts.map((r) => ({ label: s(r.name), href: '#dicts?d=passportPhrases&open=' + String(r._id) })),
      ] };
    },
    reassign: async (db, from, to) => {
      const products = await reassignProductCategory(db, from._id, to._id);
      return products + await replacePhraseGroup(db, from, to);
    },
  };

  const sections: DictBase = {
    key: 'productSections', group: 'Склад и позиции', title: 'Разделы изделий',
    hint: 'Зачем: крупные разделы каталога. Пример: «Спорт» → группы «Тренажёры», «Воркаут». Тип паспорта раздела — запасной, если у группы свой не задан.',
    coll: 'categories', match: SECTIONS,
    columns: [],
    fields: [{ key: 'name', label: 'Название', required: true, wide: true }, { ...PP_FIELD, hint: 'Для групп раздела, у которых своя категория не задана. Пусто — не задана' }],
    name: (d) => s(d.name),
    row: (d) => ({ name: s(d.name), passportCategory: s(d.passportCategory) }),
    toDoc: async (b, isNew, db, id) => {
      const name = s(b.name);
      if (!name) throw new BadRequestException('Укажите название раздела');
      const cur = id ? await db.collection('categories').findOne({ _id: new Types.ObjectId(id) }, { projection: { passportCategory: 1 } }) : null;
      const passportCategory = b.passportCategory === undefined ? (cur?.passportCategory ?? null) : ppCode(b.passportCategory);
      if (!isNew) return { name, passportCategory, updatedAt: new Date() };
      return { name, passportCategory, ...(await crmKeys(db, name, translit)), type: 'product', parentId: null, sortOrder: 0, isActive: true, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
    },
    beforeRemove: async (db, d) => {
      const n = await db.collection('categories').countDocuments({ ...GROUPS, parentId: d._id });
      if (n > 0) throw new ConflictException(`В разделе «${s(d.name)}» есть группы (${n}) — удалить нельзя. Сначала перенесите группы в другой раздел.`);
    },
    usage: async (db, docs) => {
      const ids = docs.map(d => d._id);
      const groups = await db.collection('categories').aggregate([{ $match: { ...GROUPS, parentId: { $in: ids } } }, { $group: { _id: '$parentId', n: { $sum: 1 } } }]).toArray();
      const counts = new Map(groups.map((r) => [String(r._id), r.n as number]));
      for (const ref of [...await countProducts(db, ids), ...await qtyByPhraseGroup(db, ids)]) {
        counts.set(String(ref._id), (counts.get(String(ref._id)) ?? 0) + Number(ref.n));
      }
      return counts;
    },
    related: async (db, d) => {
      const q = { ...GROUPS, parentId: d._id };
      const phrases = db.collection('dict_values'), ph = sectionPhraseRefs(d._id);
      const products = db.collection('products'), pr = { deletedAt: null, categoryId: d._id };
      const [rows, total, texts, textTotal, direct, productTotal] = await Promise.all([
        db.collection('categories').find(q).sort({ name: 1 }).limit(15).project({ name: 1, groupNo: 1 }).toArray(), db.collection('categories').countDocuments(q),
        phrases.find(ph).limit(15).project({ name: 1 }).toArray(), phrases.countDocuments(ph),
        products.find(pr).limit(15).project({ name: 1, sku: 1 }).toArray(), products.countDocuments(pr),
      ]);
      return { title: 'Группы, изделия и тексты паспорта раздела', total: total + textTotal + productTotal, items: [
        ...rows.map((r) => ({ label: s(r.name), sub: r.groupNo ? `№ ${s(r.groupNo)}` : '', href: '#dicts?d=productGroups&of=dict&open=' + String(r._id) })),
        ...direct.map((r) => ({ label: s(r.name), sub: s(r.sku), href: '#products?open=' + String(r._id) })),
        ...texts.map((r) => ({ label: s(r.name), href: '#dicts?d=passportPhrases&open=' + String(r._id) })),
      ] };
    },
    reassign: async (db, from, to) => {
      const groups = await db.collection('categories').updateMany({ ...GROUPS, parentId: from._id }, { $set: { parentId: to._id, updatedAt: new Date() } });
      return groups.modifiedCount + await reassignProductCategory(db, from._id, to._id) + await replacePhraseGroup(db, from, to);
    },
  };
  return [groups, sections];
}
