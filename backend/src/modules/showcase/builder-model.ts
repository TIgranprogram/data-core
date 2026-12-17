import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { Types } from 'mongoose';
import { previewProductModuleLines, MAX_COMPOSITION_LINES } from '../../common/catalog/composition-line.service';
import { clean, type Doc } from './showcase-common';

export type Fields = Record<string, unknown>;
export type Kind = 'module' | 'product' | 'material';
export type Row = {
  key: string; partId: string; lineType: Kind; refId: string; quantity: number; alternatives: string[];
  original?: Fields;
};
export type Reference = { refId: string; name: string; article: string; unit: string; raw: boolean; materialKind: string };
export const refKey = (row: Row, refId = row.refId) => row.lineType + ':' + refId;
export const nameKey = (s: unknown) => clean(s).toLowerCase().replace(/ё/g, 'е');
export const array = (v: unknown): Fields[] => Array.isArray(v) ? v : [];
export const usesBuilder = (source: Fields) => array(source.composition).some(line => Array.isArray(line?.placements));
export const known = (line: Fields) => ['material', 'product', 'module'].includes(String(line.lineType));

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new BadRequestException(message);
}
export function fields(value: unknown, allowed: string[]): asserts value is Fields {
  check(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => allowed.includes(k)), 'Проверьте поля конструктора');
}
export function list(v: unknown, max = MAX_COMPOSITION_LINES): unknown[] {
  check(Array.isArray(v) && v.length <= max, 'Ожидается список до ' + max + ' строк');
  return v;
}
function ref(v: unknown) {
  check(typeof v === 'string' && /^[a-f\d]{24}$/i.test(v), 'Неверная ссылка на позицию');
  return v.toLowerCase();
}
function quantity(q: unknown) {
  check(typeof q === 'number' && q >= 1e-6 && Number.isSafeInteger(Math.round(q * 1e6)) && Math.round(q * 1e6) / 1e6 === q,
    'Количество должно быть положительным числом с точностью до шести знаков');
  return q;
}

export function versionOf(source: Doc) {
  const snapshot = ['_id', 'updatedAt', '__v', 'composition', 'productModuleIds', 'parts', 'workTypes'].map(k => source[k]);
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
export function checkVersion(source: Doc, version: unknown) {
  check(typeof version === 'string' && version, 'Укажите версию конструктора');
  if (version !== versionOf(source)) throw new ConflictException('Изделие изменилось. Обновите конструктор и повторите');
}

/** Старый lineId у нескольких частей — ссылка без известного распределения. Ничего не делим на глаз. */
export function sourceRows(source: Doc) {
  const rows: Row[] = [];
  const legacy = new Map<string, string[]>();
  for (const p of array(source.parts)) if (p.lineId) {
    const id = String(p.lineId);
    legacy.set(id, [...(legacy.get(id) ?? []), String(p._id)]);
  }
  const lines: Fields[] = array(source.composition).length ? array(source.composition)
    : previewProductModuleLines(source.productModuleIds as unknown[] | undefined);
  const seen = new Set<string>();
  let ambiguous = false;
  lines.forEach((line, index) => {
    if (!known(line)) return;
    const ids = legacy.get(String(line._id)) ?? [];
    const key = String(line._id ?? 'legacy-' + index);
    const placements = array(line.placements);
    if (!placements.length && ids.length > 1) ambiguous = true;
    const places: Fields[] = placements.length ? placements : [{ partRowId: ids.length === 1 ? ids[0] : '', quantity: line.quantity }];
    for (const p of places) {
      const partId = String(p.partRowId ?? '');
      const row = { key: key + ':' + partId, partId, lineType: line.lineType as Kind, refId: String(line.refId),
        quantity: Number(p.quantity), alternatives: Array.isArray(p.alternativeIds) ? p.alternativeIds.map(String) : [], original: line };
      if (seen.has(row.key)) ambiguous = true;
      seen.add(row.key);
      rows.push(row);
    }
  });
  return { rows, ambiguous };
}

export function editableRows(source: Doc) {
  const { rows, ambiguous } = sourceRows(source);
  if (ambiguous) throw new ConflictException('У строки несколько старых связей. Уточните их в частях и работах');
  const parts = new Set(array(source.parts).map(p => String(p._id)));
  if (rows.some(row => row.partId && !parts.has(row.partId))) throw new ConflictException('Не найдена часть для строки состава. Проверьте связи');
  return rows;
}

export function readRows(input: unknown, old: Row[], parts: Map<string, Fields>): Row[] {
  const before = new Map(old.map(r => [r.key, r]));
  const existing = new Map(old.map(r => [refKey(r), r.original]));
  const keys = new Set<string>();
  return list(input).map(r => {
    fields(r, ['key', 'partId', 'lineType', 'refId', 'quantity', 'alternatives']);
    check(typeof r.key === 'string' && r.key.trim() && r.key.length <= 120 && !keys.has(r.key), 'Нужен уникальный ключ строки');
    keys.add(r.key);
    check(typeof r.partId === 'string' && (!r.partId || parts.has(r.partId)), 'Не найдена часть изделия');
    check(typeof r.lineType === 'string' && known(r), 'Неизвестный тип позиции');
    const refId = ref(r.refId);
    const prev = before.get(r.key);
    check(!prev || (prev.lineType === r.lineType && prev.refId === refId), 'Для другой позиции создайте новую строку');
    const alternatives = list(r.alternatives).map(a => { fields(a, ['refId']); return ref(a.refId); });
    return { key: r.key, partId: r.partId ? String(parts.get(r.partId)!._id) : '', lineType: r.lineType as Kind,
      refId, quantity: quantity(r.quantity), alternatives, original: prev?.original ?? existing.get(r.lineType + ':' + refId) };
  });
}

export function selectedRows(input: unknown, old: Row[]): Row[] {
  const choices = new Map<string, string>();
  for (const item of list(input)) {
    fields(item, ['key', 'refId']);
    check(typeof item.key === 'string' && !choices.has(item.key), 'Неверное или повторное место замены');
    choices.set(item.key, ref(item.refId));
  }
  check(choices.size, 'Выберите хотя бы одну замену');
  const rows = old.map(row => {
    const id = choices.get(row.key);
    if (!id) return row;
    check(row.alternatives.includes(id) && id !== row.refId, 'Эта замена не разрешена для выбранной строки');
    choices.delete(row.key);
    return { ...row, refId: id, alternatives: row.alternatives.map(x => x === id ? row.refId : x) };
  });
  check(!choices.size, 'Место замены не найдено');
  return rows;
}

function validateRow(row: Row, refs: Map<string, Reference>) {
  const main = refs.get(refKey(row));
  check(main, 'Позиция удалена или недоступна');
  check(!main.raw, 'Сырьё добавляют в модуль или деталь');
  quantity(row.quantity);
  const seen = new Set([row.refId]);
  for (const id of row.alternatives) {
    const alt = refs.get(refKey(row, id));
    check(alt && !alt.raw, 'Замена недоступна или относится к сырью');
    check(!seen.has(id), 'Повтор в списке замен');
    check(nameKey(main.unit) === nameKey(alt.unit), 'Единицы позиции и замены должны совпадать');
    check(main.materialKind === alt.materialKind, 'Выберите замену того же вида номенклатуры');
    seen.add(id);
  }
  return main;
}

/** Обратная замена после разделения строки может соединить две одинаковые по свойствам строки. */
function properties(line: Fields) {
  const props = { ...line };
  for (const field of ['_id', 'refId', 'quantity', 'sortOrder', 'placements']) delete props[field];
  return props;
}

/** Позиция одна, размещений несколько. Суммируем в миллионных долях, без повторного умножения на qty части. */
export function assemble(source: Doc, parts: Fields[], rows: Row[], refs: Map<string, Reference>) {
  const previous = array(source.composition);
  const old = new Map(previous.filter(known).map(l => [l.lineType + ':' + l.refId, l]));
  if (old.size !== previous.filter(known).length) throw new ConflictException('В прежнем составе дубли. Проверьте строки перед объединением');
  const grouped = new Map<string, Row[]>();
  const places = new Set<string>();
  for (const row of rows) {
    const k = refKey(row);
    const key = k + ':' + row.partId;
    check(!places.has(key), 'Одна позиция в части указана дважды. Сложите количества');
    places.add(key);
    grouped.set(k, [...(grouped.get(k) ?? []), row]);
  }
  const retained = new Set([...old].filter(([key]) => grouped.has(key)).map(([,line]) => String(line._id)));
  const used = new Set<string>();
  const lineIds = new Map<string, Types.ObjectId>();
  const composition: Fields[] = [];
  for (const [k, group] of grouped) {
    const first = group[0];
    const originals = new Set(group.map(r => r.original).filter((l): l is Fields => !!l));
    if (old.has(k)) originals.add(old.get(k)!);
    const base: Fields = { ...(old.get(k) ?? originals.values().next().value ?? {}) };
    if (originals.size > 1 && (!old.has(k) || [...originals].some(l => !isDeepStrictEqual(properties(l), properties(base))))) {
      throw new ConflictException('Замена объединяет разные строки состава. Проверьте их свойства и работы');
    }
    if (base.refId && String(base.refId) !== first.refId) delete base.unitPriceOverride;
    const reuse = base._id && (old.has(k) || !retained.has(String(base._id))) && !used.has(String(base._id));
    const _id = reuse ? base._id as Types.ObjectId : new Types.ObjectId();
    used.add(String(_id));
    let total = 0;
    const placements = group.map(row => {
      validateRow(row, refs);
      total += Math.round(row.quantity * 1e6);
      if (row.original?._id) lineIds.set(String(row.original._id) + ':' + row.partId, _id);
      return { ...(row.partId ? { partRowId: new Types.ObjectId(row.partId) } : {}), quantity: row.quantity,
        alternativeIds: row.alternatives.map(id => new Types.ObjectId(id)) };
    });
    check(Number.isSafeInteger(total), 'Слишком большое количество');
    composition.push({ ...base, _id, lineType: first.lineType, refId: new Types.ObjectId(first.refId), quantity: total / 1e6,
      unit: base.unit ?? refs.get(k)!.unit, sortOrder: base.sortOrder ?? composition.length, placements });
  }
  for (const line of previous.filter(l => !known(l))) { composition.push(line); used.add(String(line._id)); }
  // Сохранение самого lineId недостаточно, когда работа относится только к одному из мест.
  const priorPlaces = new Set(sourceRows(source).rows.filter(r => r.partId && r.original?._id)
    .map(r => String(r.original!._id) + ':' + r.partId));
  const steps = array(source.workTypes);
  for (const step of steps) {
    if (!step.lineId) continue;
    const id = String(step.lineId);
    const place = id + ':' + step.partRowId;
    const linked = lineIds.get(place);
    if (!used.has(id) || (priorPlaces.has(place) && !linked) || (linked && String(linked) !== id)) throw new ConflictException('С этой строкой связаны работы. Сначала уточните маршрут');
  }
  const nextParts = parts.map(p => {
    if (!p.lineId || !previous.some(l => known(l) && String(l._id) === String(p.lineId))) return p;
    const lineId = lineIds.get(String(p.lineId) + ':' + p._id);
    if (lineId) return { ...p, lineId };
    if (steps.some(s => String(s.partRowId) === String(p._id))) throw new ConflictException('С частью связаны работы. Сначала уточните маршрут');
    const next = { ...p };
    delete next.lineId;
    return next;
  });
  return { composition, parts: nextParts };
}
