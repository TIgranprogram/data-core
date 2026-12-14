import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';

const axes = ['length', 'width', 'height'] as const;
type Axis = typeof axes[number];
type Dimensions = Record<Axis, number | null> & { unit: string };
type Measurements =
  | { field: 'dimensions'; expected: Dimensions | null; axis: Axis; value: number | null; unit: string }
  | { field: 'weightKg'; expected: number | null; value: number | null };

const label = 'Укажите один размер изделия или массу и их исходные значения';
const conflict = 'Измерения изделия изменились. Откройте книжку заново и проверьте данные.';
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));

function numberOrNull(value: unknown, expected: boolean): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (expected && value === 0)) throw new BadRequestException(label);
  return value || null;
}

function readDimensions(value: unknown, expected: boolean): Dimensions {
  if (!exact(value, [...axes, 'unit']) || typeof value.unit !== 'string' || value.unit.length === 0) throw new BadRequestException(label);
  const dimensions = { length: numberOrNull(value.length, expected), width: numberOrNull(value.width, expected),
    height: numberOrNull(value.height, expected), unit: value.unit };
  if (expected && axes.every(key => dimensions[key] === null)) throw new BadRequestException(label);
  return dimensions;
}

export const presentWeight = (v: unknown) => Number(v) > 0 ? Number(v) : null;

/** Проекция GET витрины не раскрывает историческое сырое значение. */
export function presentDimensions(v: unknown): Dimensions | null {
  const d = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!d || axes.every(key => presentWeight(d[key]) === null)) return null;
  return { length: presentWeight(d.length), width: presentWeight(d.width), height: presentWeight(d.height), unit: String(d.unit || 'мм') };
}

/** В условной правке допускается только изменение выбранного поля. */
export function measurementChange(dto: Record<string, unknown>): Measurements {
  const expected = dto.expectedMeasurements;
  if (exact(dto, ['weightKg', 'expectedMeasurements']) && exact(expected, ['weightKg'])) {
    return { field: 'weightKg', expected: numberOrNull(expected.weightKg, true), value: numberOrNull(dto.weightKg, false) };
  }
  if (exact(dto, ['dimensions', 'expectedMeasurements']) && exact(expected, ['dimensions'])) {
    const before = expected.dimensions === null ? null : readDimensions(expected.dimensions, true);
    const after = readDimensions(dto.dimensions, false);
    const changed = axes.filter(key => (before?.[key] ?? null) !== after[key]);
    if (changed.length === 1 && after.unit === (before?.unit ?? 'мм')) {
      const [axis] = changed;
      return { field: 'dimensions', expected: before, axis, value: after[axis], unit: after.unit };
    }
  }
  throw new BadRequestException(label);
}

/** Сначала сверяем видимое значение, затем защищаем прочитанный BSON в одной записи. */
export function measurementUpdate(change: Measurements, raw: unknown) {
  const visible = change.field === 'dimensions' ? presentDimensions(raw) : presentWeight(raw);
  if (!isDeepStrictEqual(change.expected, visible)) throw new ConflictException(conflict);
  const compare = raw === undefined
    ? { $eq: [{ $type: `$${change.field}` }, 'missing'] }
    : { $eq: [`$${change.field}`, { $literal: raw }] };
  if (change.field === 'weightKg') return { compare, fields: { weightKg: change.value ?? 0 } };

  // У старых объектов сохраняются единица, непрозрачные поля и исходный вид соседей.
  if (plain(raw)) {
    if (String(raw.unit || 'мм') !== change.unit) throw new ConflictException('У изделия другая единица габаритов. Проверьте её в карточке продукции.');
    return { compare, fields: { [`dimensions.${change.axis}`]: change.value } };
  }
  if (raw === null || raw === undefined || (Array.isArray(raw) && raw.length === 0) || raw === '') {
    return { compare, fields: { dimensions: { [change.axis]: change.value, unit: change.unit } } };
  }
  throw new ConflictException('Измерения изделия записаны в старом формате. Проверьте их в карточке продукции.');
}
