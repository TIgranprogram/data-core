import { exerciseInstructions, type ExerciseInstructions } from '../../common/passport/exercise-instructions';
import { parseModules, type PassportModule } from '../../common/passport/modules';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { parseChoices } from '../../common/passport/phrase-tree';
import { parseOverrides, type TextOverrides } from '../../common/passport/text-overrides';
import { parseJoints, WhenError } from '../../common/passport/traits';
import type { SimpleDescription } from '../../common/passport/simple-description';
import { readSectionDimensions, type SectionDimensions } from '../../common/passport/section-dimensions';

/**
 * Значения паспорта по умолчанию у изделия каталога (БЗ-6 Э4b): `products.passportDefaults` — только новое поле
 * (коллекция общая с kppdf). «Выпустить паспорт» подставляет их в новый паспорт; запасной путь — последний паспорт модели.
 */
export const PASSPORT_CATEGORY_CODES = ['DIO', 'DSP', 'TRN', 'WRK', 'BLG'] as const;
export const MANUAL_TEXT_KEYS = ['description', 'purpose', 'installationMethod'] as const;
export const NUMS = ['ageFrom', 'ageTo', 'heightMin', 'heightMax', 'weightMax', 'maxUsers', 'fallHeight', 'siteLength', 'siteWidth', 'serviceLifeYears', 'warrantyMonths', 'foundationDepth'] as const; // foundationDepth — глубина Г, мм (iLogic «Схема установки», 2026-11-13)
export const PRESENTATION_DEFAULT_KEYS = ['simpleDescription', 'manualDescription', 'manualPurpose', 'manualInstall', 'exerciseInstructions', 'sectionDimensions', 'sectionDimensionsInstallationId'] as const;

export interface PassportDefaults {
  passportCategory?: string;
  exerciseInstructions?: ExerciseInstructions;
  simpleDescription?: SimpleDescription<Types.ObjectId>;
  sectionDimensions?: SectionDimensions | null;
  sectionDimensionsInstallationId?: string | null;
  /** C100: вид изделия (id записи справочника «Виды изделий», строкой) — свой вид изделия главнее вида группы. */
  kindId?: string;
  elements?: Types.ObjectId[]; materialIds?: Types.ObjectId[]; installationTypeId?: Types.ObjectId | null; isKit?: boolean;
  /** ПВ: выбор текстов воронкой { id раздела: id конечного варианта } (справочник «Тексты паспорта»). */
  textChoices?: Record<string, string>;
  /** C060: свои тексты изделия по разделам { id раздела: { text?, off? } } — вместо варианта справочника / раздел убран. */
  textOverrides?: TextOverrides;
  /** C054: соединения конструкции (bolts / welds / solid) — по ним считаются условные пункты текста паспорта. */
  joints?: string[];
  /** C095: модули сборного изделия (название, габариты, количество, рисунок) — переходят в новый паспорт. */
  modules?: PassportModule[];
  /** C132: description / purpose / installationMethod — берутся из своего текста изделия, а не собираются по справочникам. */
  manualText?: string[];
  [k: string]: unknown;
}

const oidOf = (v: unknown, what: string) => {
  if (!Types.ObjectId.isValid(String(v ?? ''))) throw new BadRequestException(`Некорректная ссылка: ${what}`);
  return new Types.ObjectId(String(v));
};

/** Тело запроса → значения для записи; пустые поля не сохраняются, неизвестные — отбрасываются. */
export function normalizePassportDefaults(b: Record<string, unknown>): PassportDefaults {
  const out: PassportDefaults = {};
  if (b.exerciseInstructions !== undefined && b.exerciseInstructions !== null) out.exerciseInstructions = exerciseInstructions(b.exerciseInstructions);
  const raw = String(b.passportCategory ?? '').trim();
  const cat = raw === 'MAF' ? 'BLG' : raw; // старый код (2026-10-25: MAF → BLG)
  if (cat) {
    if (!(PASSPORT_CATEGORY_CODES as readonly string[]).includes(cat)) throw new BadRequestException(`Тип паспорта: одна из ${PASSPORT_CATEGORY_CODES.join(', ')}`);
    out.passportCategory = cat;
  }
  const kindId = String(b.kindId ?? '').trim();
  if (kindId) out.kindId = oidOf(kindId, 'вид изделия').toHexString();
  for (const k of ['elements', 'materialIds'] as const) {
    if (b[k] === undefined || b[k] === null) continue;
    if (!Array.isArray(b[k])) throw new BadRequestException(`${k}: список`);
    const ids = (b[k] as unknown[]).map((x) => oidOf(x, k));
    if (ids.length) out[k] = ids;
  }
  if (b.installationTypeId) out.installationTypeId = oidOf(b.installationTypeId, 'способ установки');
  if (typeof b.isKit === 'boolean') out.isKit = b.isKit;
  const tc = parseChoices(b.textChoices);
  if (tc) out.textChoices = tc;
  const to = parseOverrides(b.textOverrides);
  if (to) out.textOverrides = to;
  try {
    const joints = parseJoints(b.joints);
    if (joints) out.joints = joints;
  } catch (e) { if (e instanceof WhenError) throw new BadRequestException(e.message); throw e; }
  // C132: какие тексты изделия (описание, назначение, монтаж) идут в паспорт как вписанные вручную
  if (Array.isArray(b.manualText)) { const mt = [...new Set((b.manualText as unknown[]).map(String).filter((k) => (MANUAL_TEXT_KEYS as readonly string[]).includes(k)))]; if (mt.length) out.manualText = mt; }
  if (b.modules !== undefined) { const mods = parseModules(b.modules); if (mods.length) out.modules = mods; }
  for (const k of NUMS) {
    const raw = b[k];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(String(raw).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${k}: неотрицательное число`);
    out[k] = n;
  }
  // C133: точное число мест (скамья, трибуна) — целое от 1; пусто — не задано (не 0)
  const seats = b.seatsCount;
  if (seats !== undefined && seats !== null && String(seats).trim() !== '') {
    const n = Number(String(seats).replace(',', '.'));
    if (!Number.isInteger(n) || n < 1) throw new BadRequestException('Количество мест: целое число от 1');
    out.seatsCount = n;
  }
  return out;
}

/** Для ответа API: ObjectId → строки. */
export function presentPassportDefaults(d: PassportDefaults | null | undefined) {
  if (!d) return null;
  const defaults = { ...d };
  delete defaults.sectionDimensionsInstallationId;
  return {
    ...defaults,
    ...(d.elements ? { elements: d.elements.map(String) } : {}),
    ...(d.materialIds ? { materialIds: d.materialIds.map(String) } : {}),
    ...(d.installationTypeId ? { installationTypeId: String(d.installationTypeId) } : {}),
    ...(d.simpleDescription ? { simpleDescription: { ...d.simpleDescription, partIds: (d.simpleDescription.partIds ?? []).map(String) } } : {}),
    ...(d.sectionDimensions !== undefined ? { sectionDimensions: readSectionDimensions(d.sectionDimensions) } : {}),
  };
}

/** Старый PUT и массовая отмена заменяют только прежние настройки. Выражение читает текущую версию в самой операции. */
export function legacyDefaultsReplacement(value: PassportDefaults) {
  const keep = { $arrayToObject: { $filter: {
    input: { $objectToArray: { $ifNull: ['$passportDefaults', {}] } },
    as: 'entry',
    cond: { $in: ['$$entry.k', PRESENTATION_DEFAULT_KEYS] },
  } } };
  if (Object.keys(value).length) return { $mergeObjects: [{ $literal: value }, keep] };
  return { $let: { vars: { keep }, in: { $cond: [{ $eq: ['$$keep', {}] }, '$$REMOVE', '$$keep'] } } };
}

/**
 * Дополнение значений по умолчанию (массовая правка): поля заменяются, а выбор текстов `textChoices` сливается по разделам —
 * иначе пакетная правка одного раздела стёрла бы чужие выборы. Пустое значение раздела снимает выбор.
 */
export function mergePassportDefaults(cur: Record<string, unknown> | null | undefined, inc: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(cur ?? {}), ...inc };
  if (cur?.textChoices || inc.textChoices) {
    const tc = Object.fromEntries(Object.entries({ ...((cur?.textChoices as Record<string, unknown>) ?? {}), ...((inc.textChoices as Record<string, unknown>) ?? {}) }).filter(([, v]) => v));
    if (Object.keys(tc).length) merged.textChoices = tc; else delete merged.textChoices;
  }
  return merged;
}
