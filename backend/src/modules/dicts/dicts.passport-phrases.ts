import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { mongo } from 'mongoose';
import { checkNode, leavesOf, buildForest, rootIdOf, toNode, type PhraseNode } from '../../common/passport/phrase-tree';
import { reassignProductPassportPhrase } from '../product';
import type { DictBase, Doc } from './dicts.defs';

type Db = mongo.Db;
const s = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const isOid = (v: unknown) => Types.ObjectId.isValid(String(v ?? '')) && String(v).length === 24;
const yes = (v: unknown) => v === true || v === 'true';
const SECTION_RE = /^[a-z][a-z0-9_-]{1,30}$/;

async function liveRefs(db: Db, raw: unknown, dict: string, label: string) {
  if (!Array.isArray(raw) || !raw.every(isOid)) throw new BadRequestException(`${label}: укажите ссылки на записи справочника`);
  const ids = [...new Set(raw.map((x) => String(x).toLowerCase()))].map((x) => new Types.ObjectId(x));
  if (ids.length && (await db.collection('dict_values').countDocuments({ _id: { $in: ids }, dict, deletedAt: null })) !== ids.length) throw new BadRequestException(`${label}: запись справочника не найдена`);
  return ids;
}

/** Живые узлы дерева текстов паспорта. */
const loadNodes = async (db: Db): Promise<PhraseNode[]> => (await db.collection('dict_values').find({ dict: 'passportPhrases', deletedAt: null }).toArray()).map((r) => toNode(r));

/**
 * «Тексты паспорта» (воронка, ПВ 2026-10-25): дерево раздел → варианты → подварианты в `dict_values`. Надстройка над простым
 * списком: проверки структуры при записи, «Используется» по выборам в паспортах и изделиях (`textChoices`), удаление узла с
 * вариантами — отказ. Старые поля (`section`, `categories`, `text`) прежние; выданные паспорта хранят свой снимок текста.
 */
export function passportPhrasesDef(base: DictBase): DictBase {
  const rootOf = (all: PhraseNode[], id: string) => rootIdOf(new Map(all.map((n) => [n.id, n])), id);
  /** Листья, чьи выборы считаются «использованием» узла: сам лист или все листья ветки. */
  const leafIdsOf = (all: PhraseNode[], d: Doc) => {
    const tree = buildForest(all);
    const find = (ns: ReturnType<typeof buildForest>): ReturnType<typeof buildForest>[number] | null => { for (const n of ns) { if (n.id === String(d._id)) return n; const f = find(n.children); if (f) return f; } return null; };
    const node = find(tree);
    return node ? leavesOf(node).map((l) => l.id) : [String(d._id)];
  };
  const legacyField = (d: Doc) => (d.section === 'installation' ? 'installationMethod' : 'purpose');

  return {
    ...base,
    fields: [
      { key: 'name', label: 'Название (у раздела — вопрос)', required: true, wide: true },
      { key: 'section', label: 'Раздел (только у раздела верхнего уровня)', type: 'select', options: [
        { value: 'purpose', label: 'Назначение' }, { value: 'installation', label: 'Установка' }, { value: 'mounting', label: 'Монтаж' },
        { value: 'simple-description', label: 'Предложение краткого описания' },
        { value: 'use', label: 'Правила пользования' }, { value: 'service', label: 'Техническое обслуживание' }, { value: 'general', label: 'Общие указания' },
        { value: 'storage', label: 'Хранение' }, { value: 'transport', label: 'Транспортирование' }, { value: 'repair', label: 'Ремонт' }] },
      { key: 'categories', label: 'Категории', wide: true, hint: 'Коды категорий через запятую: TRN, WRK, BLG (благоустройство), DIO, DSP' },
      { key: 'allCategories', label: 'Для всех категорий', type: 'select', bool: true, options: [{ value: 'true', label: 'да' }] },
      { key: 'required', label: 'Раздел обязателен', type: 'select', bool: true, options: [{ value: 'true', label: 'да' }], hint: 'Только у раздела: без выбора паспорт не выпустить' },
      { key: 'isDefault', label: 'По умолчанию', type: 'select', bool: true, options: [{ value: 'true', label: 'да' }], hint: 'Подставляется, пока не выбран другой вариант' },
      { key: 'text', label: 'Текст (только у конечного варианта)', type: 'textarea', wide: true },
      { key: 'facetValueIds', label: 'Значения признаков', type: 'select', ref: 'productFacetValues', multi: true, wide: true, hint: 'Текст предлагается изделиям с этими значениями признаков (например, «Грузовой блок»); пусто — по категории' },
      { key: 'groupIds', label: 'Группы изделий', type: 'select', ref: 'productGroups', multi: true, wide: true, hint: 'Текст сам подставляется изделиям этих групп (например, «Трибуны»); пусто — по категории' },
      { key: 'kindIds', label: 'Виды для краткого описания', type: 'select', ref: 'passportKinds', multi: true, wide: true },
      { key: 'partIds', label: 'Части для краткого описания', type: 'select', ref: 'passportParts', multi: true, wide: true, hint: 'В тексте «Изделие состоит из {parts}» используются сохранённые формы родительного падежа.' },
      { tech: true, key: 'parentId', label: 'Родитель (id узла; пусто — раздел)', hint: 'Раздел → варианты → подварианты, не больше 4 уровней' },
      { tech: true, key: 'order', label: 'Порядок среди соседей' },
      { tech: true, key: 'installTypeId', label: 'Способ установки (id)', hint: 'У варианта раздела «Установка»: выбор сам ставит способ установки паспорта' },
      { tech: true, key: 'slot', label: 'Номер пункта раздела шаблона', hint: 'У раздела: какой по счёту пункт раздела шаблона заменяет выбранный текст (по умолчанию 1)' },
    ],
    columns: [{ key: 'section', label: 'Раздел' }, { key: 'categories', label: 'Категории' }],
    row: (d) => ({
      name: s(d.name), section: s(d.section), parentId: d.parentId ? String(d.parentId) : '', categories: s(d.categories), allCategories: d.allCategories === true,
      order: d.order ?? 0, required: d.required === true, isDefault: d.isDefault === true, installTypeId: d.installTypeId ? String(d.installTypeId) : '', facetValueIds: ((d.facetValueIds as unknown[]) ?? []).map(String), groupIds: ((d.groupIds as unknown[]) ?? []).map(String), slot: d.slot ?? '', text: String(d.text ?? ''),
      ...(d.section === 'simple-description' ? { partIds: ((d.partIds as unknown[]) ?? []).map(String), kindIds: ((d.kindIds as unknown[]) ?? []).map(String) } : {}),
    }),
    // запрет дублей — среди соседей (одно название под разными разделами допустимо)
    dupKey: (d) => `${d.parentId ? String(d.parentId) : ''}|${s(d.name).toLowerCase()}`,
    toDoc: async (b, isNew, db, id) => {
      const all = await loadNodes(db);
      const cur = id ? all.find((n) => n.id === id) : undefined;
      const others = all.filter((n) => n.id !== id);
      const has = (k: string) => b[k] !== undefined;
      let parentId: string | null = cur?.parentId ?? null;
      if (has('parentId')) {
        const raw = s(b.parentId);
        if (raw && !isOid(raw)) throw new BadRequestException('Некорректный родитель');
        parentId = raw || null;
      }
      const text = has('text') ? String(b.text ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : cur?.text ?? '';
      if (isNew && !parentId && text) throw new BadRequestException('Раздел — это вопрос без текста: текст пишется в вариантах под ним');
      const isDefault = has('isDefault') ? yes(b.isDefault) : cur?.isDefault ?? false;
      const err = checkNode(others, { id, parentId, text, isDefault });
      if (err) throw new BadRequestException(err);
      // раздел: у корня — из формы, у вариантов — раздел корня (для старых запросов и «Используется»)
      let section = has('section') ? s(b.section) : cur?.section ?? '';
      if (parentId) section = others.find((n) => n.id === rootOf(others, parentId!))?.section ?? section;
      else if (!section) throw new BadRequestException('Укажите раздел паспорта (Назначение, Установка…)');
      if (section && !SECTION_RE.test(section)) throw new BadRequestException('Раздел: латинские буквы, цифры и «-» (purpose, installation, mounting…)');
      const installTypeId = has('installTypeId') ? s(b.installTypeId) : cur?.installTypeId ?? '';
      if (installTypeId && !isOid(installTypeId)) throw new BadRequestException('Некорректный способ установки');
      // не пришло при правке — остаются прежние (в PhraseNode этого поля нет, читаем сырую запись)
      const fv = has('facetValueIds') ? (Array.isArray(b.facetValueIds) ? b.facetValueIds : []).map(String)
        : id ? (((await db.collection('dict_values').find({ _id: new Types.ObjectId(id) }).toArray())[0]?.facetValueIds as unknown[]) ?? []).map(String) : [];
      if (!fv.every(isOid)) throw new BadRequestException('Некорректное значение признака');
      const facetValueIds = fv.map((x) => new Types.ObjectId(x));
      const gi = has('groupIds') ? (Array.isArray(b.groupIds) ? b.groupIds : []).map(String)
        : id ? (((await db.collection('dict_values').find({ _id: new Types.ObjectId(id) }).toArray())[0]?.groupIds as unknown[]) ?? []).map(String) : [];
      if (!gi.every(isOid)) throw new BadRequestException('Некорректная группа изделий');
      const groupIds = gi.map((x) => new Types.ObjectId(x));
      const simple = section === 'simple-description';
      const partIds = has('partIds') ? await liveRefs(db, b.partIds, 'passportParts', 'Части изделия') : (cur?.partIds ?? []).map((x) => new Types.ObjectId(x));
      const kindIds = has('kindIds') ? await liveRefs(db, b.kindIds, 'passportKinds', 'Виды изделий') : (cur?.kindIds ?? []).map((x) => new Types.ObjectId(x));
      if (partIds.length && !(simple && parentId && text)) throw new BadRequestException('Части задаются у конечного варианта краткого описания');
      if (kindIds.length && !simple) throw new BadRequestException('Виды задаются у ветки краткого описания');
      if (simple && /\{parts\}/.test(text) && !partIds.length) throw new BadRequestException('Укажите части изделия для подстановки в {parts}');
      const order = has('order') && s(b.order) !== '' ? Number(String(b.order).replace(',', '.')) : cur?.order ?? 0;
      if (!Number.isFinite(order)) throw new BadRequestException('Порядок — число');
      const slot = has('slot') && s(b.slot) !== '' ? Math.floor(Number(b.slot)) : cur?.slot ?? 1;
      if (!Number.isFinite(slot) || slot < 1) throw new BadRequestException('Номер пункта — число от 1');
      return {
        ...(isNew ? { dict: 'passportPhrases', deletedAt: null, createdAt: new Date() } : {}),
        name: s(b.name), section, parentId: parentId ? new Types.ObjectId(parentId) : null, text: text || null,
        categories: has('categories') ? s(b.categories) || null : cur?.categories || null,
        allCategories: has('allCategories') ? (yes(b.allCategories) ? true : null) : cur?.allCategories ? true : null,
        order, isDefault: isDefault ? true : null,
        required: !parentId && (has('required') ? yes(b.required) : cur?.required ?? false) ? true : null,
        slot: parentId ? null : slot,
        installTypeId: installTypeId ? new Types.ObjectId(installTypeId) : null,
        facetValueIds, groupIds,
        ...(simple ? { partIds, kindIds } : {}),
        funnelV: 1, updatedAt: new Date(),
      };
    },
    beforeRemove: async (db, d) => {
      if (await db.collection('dict_values').countDocuments({ dict: 'passportPhrases', deletedAt: null, parentId: d._id })) {
        throw new ConflictException(`У «${s(d.name)}» есть варианты — сначала уберите варианты`);
      }
      // C112 А2: вариант, выбранный у живых изделий (textChoices) или назначенный виду изделий, не удаляется — иначе у них «Выберите заново»
      const id = String(d._id);
      const root = rootOf(await loadNodes(db), id);
      const [products, kinds] = await Promise.all([
        root ? db.collection('products').countDocuments({ deletedAt: null, [`passportDefaults.textChoices.${root}`]: id }) : 0,
        db.collection('dict_values').countDocuments({ dict: 'passportKinds', deletedAt: null, purposeLeafId: d._id }),
      ]);
      if (products || kinds) {
        throw new ConflictException(`«${s(d.name)}» нельзя удалить: он выбран у изделий (${products})${kinds ? ` и назначен видам изделий (${kinds})` : ''} — сначала замените вариант`);
      }
    },
    // «Используется»: выборы воронки в паспортах (textChoices) и изделиях (passportDefaults.textChoices) + старое сравнение по тексту
    usage: async (db, docs) => {
      if (!docs.length) return new Map<string, number>();

      const all = await loadNodes(db);
      const out = new Map<string, number>();
      const tally = new Map<string, Map<string, number>>(); // rootId → leafId → число
      const countBy = async (coll: string, path: string, root: string, extra: Record<string, unknown>) => {
        const rows = await db.collection(coll).aggregate([{ $match: { deletedAt: null, ...extra, [path]: { $nin: [null, ''] } } }, { $group: { _id: '$' + path, n: { $sum: 1 } } }]).toArray();
        const m = tally.get(root) ?? new Map<string, number>();
        for (const r of rows) m.set(String(r._id), (m.get(String(r._id)) ?? 0) + (r.n as number));
        tally.set(root, m);
      };
      for (const root of new Set(docs.map((d) => rootOf(all, String(d._id))).filter((x): x is string => !!x))) {
        await countBy('productpassports', `textChoices.${root}`, root, {});
        await countBy('products', `passportDefaults.textChoices.${root}`, root, {});
      }
      const allLeafIds = [...new Set(docs.flatMap(d => leafIdsOf(all, d)))].filter(isOid);
      const values = allLeafIds.flatMap(key => [key, new Types.ObjectId(key)]);
      const direct = new Map<string, number>();
      for (const [dict, field] of [['passportKinds', 'purposeLeafId'], ['productFacetValues', 'purposePhraseId']]) {
        const refs = await db.collection('dict_values').aggregate([
          { $match: { dict, deletedAt: null, [field]: { $in: values } } },
          { $group: { _id: '$' + field, n: { $sum: 1 } } },
        ]).toArray();
        for (const row of refs) direct.set(String(row._id), (direct.get(String(row._id)) ?? 0) + Number(row.n));
      }
      for (const d of docs) {
        const id = String(d._id);
        const m = tally.get(rootOf(all, id) ?? '');
        let n = 0;
        for (const l of leafIdsOf(all, d)) n += (m?.get(l) ?? 0) + (direct.get(l) ?? 0);
        const text = s(d.text);
        if (text && d.section !== 'simple-description') n += await db.collection('productpassports').countDocuments({ deletedAt: null, [legacyField(d)]: text });
        out.set(id, n);
      }
      return out;
    },
    related: async (db, d) => {
      const all = await loadNodes(db);
      const root = rootOf(all, String(d._id));
      const ids = leafIdsOf(all, d);
      const none = { _id: new Types.ObjectId('000000000000000000000000'), deletedAt: null };
      const pq: Record<string, unknown> = root ? { deletedAt: null, [`textChoices.${root}`]: { $in: ids } } : none;
      const gq: Record<string, unknown> = root ? { deletedAt: null, [`passportDefaults.textChoices.${root}`]: { $in: ids } } : none;
      const [pp, ppTotal, pr, prTotal] = await Promise.all([
        db.collection('productpassports').find(pq).sort({ _id: -1 }).limit(15).project({ passportNumber: 1, name: 1, status: 1 }).toArray(),
        db.collection('productpassports').countDocuments(pq),
        db.collection('products').find(gq).sort({ _id: -1 }).limit(15).project({ name: 1, sku: 1 }).toArray(),
        db.collection('products').countDocuments(gq),
      ]);
      const legacy = s(d.text) && d.section !== 'simple-description' ? await base.related(db, d) : { total: 0, items: [] as { label: string; href?: string }[] };
      return {
        title: 'Паспорта и изделия с этим выбором', total: ppTotal + prTotal + legacy.total,
        items: [
          ...pp.map((p) => ({ label: `Паспорт № ${p.status === 'draft' ? '— (черновик)' : s(p.passportNumber)} ${s(p.name)}`, href: '#passports?of=passports&open=' + String(p._id) })),
          ...pr.map((p) => ({ label: `Изделие ${s(p.name)}`, sub: s(p.sku), href: '#products?open=' + String(p._id) })),
          ...legacy.items,
        ],
      };
    },
    // объединение: черновики паспортов и изделия переходят на вариант, с которым объединяют; выданные хранят свой снимок текста
    reassign: async (db, from, to) => {
      const all = await loadNodes(db);
      const root = rootOf(all, String(from._id));
      const leaf = (d: Doc) => !all.some((n) => n.parentId === String(d._id));
      if (!root || root !== rootOf(all, String(to._id)) || !leaf(from) || !leaf(to)) return 0;
      const a = String(from._id), b = String(to._id);
      const p = await db.collection('productpassports').updateMany({ status: 'draft', [`textChoices.${root}`]: a }, { $set: { [`textChoices.${root}`]: b, updatedAt: new Date() } });
      const g = await reassignProductPassportPhrase(db, root, a, b);
      return p.modifiedCount + g.modifiedCount;
    },
  };
}
