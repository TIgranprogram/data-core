import { BadRequestException, ConflictException } from '@nestjs/common';
import { promises as fs } from 'fs';
import { Types, type ClientSession, type mongo } from 'mongoose';
import { safeUploadPath } from '../uploads/safe-path';

export type SectionKind = 'foundation' | 'mounting';
export type SectionSize = { length: number; width: number };
export type SectionDimensions = SectionSize & { photoId: string };
export type SectionDimensionsTarget = { photoId: string; kind: SectionKind; installationTypeId: string };

type Plan = { code: string; thirdImportKind: SectionKind | null };
export type SectionImage = { kind?: unknown; photoId?: unknown; url?: unknown; standard?: unknown; fromProduct?: unknown };
const allowedCodes: readonly string[] = ['EMBEDDED', 'ON_SURFACE', 'ANCHORS', 'FREESTANDING', 'LAID'];

export function sectionImageKindForPlan(plan: Plan | null | undefined): SectionKind | null {
  return plan && allowedCodes.includes(plan.code) ? plan.thirdImportKind : null;
}

export function sectionUsesProduct(plan: Plan | null | undefined, images: SectionImage[]): boolean {
  const kind = sectionImageKindForPlan(plan);
  return !!kind && images.some(image => image.kind === kind && image.fromProduct === true);
}

function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

export function readSectionDimensions(value: unknown): SectionDimensions | null {
  if (!value || typeof value !== 'object') return null;
  const { length, width, photoId } = value as Record<string, unknown>;
  const id = typeof photoId === 'string' || photoId instanceof Types.ObjectId ? String(photoId) : '';
  return positive(length) && positive(width) && Types.ObjectId.isValid(id)
    ? { length, width, photoId: id.toLowerCase() } : null;
}

/** Набор ключей проверяется также у шаблона, у которого changes/expected описаны как словари. */
export function parseSectionDimensions(value: unknown): SectionDimensions | null {
  if (value === null) return null;
  const pair = readSectionDimensions(value);
  if (!pair || typeof (value as Record<string, unknown>).photoId !== 'string' || Object.keys(value as object).length !== 3) {
    throw new BadRequestException('Укажите длину и ширину сечения в миллиметрах и выберите схему установки');
  }
  return pair;
}

export function parseSectionDimensionsTarget(value: unknown): SectionDimensionsTarget | null {
  if (value === null) return null;
  const { photoId, kind, installationTypeId } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if ((kind !== 'foundation' && kind !== 'mounting') || typeof photoId !== 'string' || typeof installationTypeId !== 'string'
    || !Types.ObjectId.isValid(photoId) || !Types.ObjectId.isValid(installationTypeId) || Object.keys(value as object).length !== 3) {
    throw new BadRequestException('Укажите прежнюю схему и способ установки, открытые в редакторе');
  }
  return { photoId: photoId.toLowerCase(), kind, installationTypeId: installationTypeId.toLowerCase() };
}

export function assertSectionDimensionsTarget(expected: SectionDimensionsTarget | null, actual: SectionDimensionsTarget | null) {
  if (expected?.photoId !== actual?.photoId || expected?.kind !== actual?.kind || expected?.installationTypeId !== actual?.installationTypeId) {
    throw new ConflictException('Схема или способ установки изменились. Перечитайте паспорт');
  }
}

function sameInstallation(installationId: unknown, savedInstallationId: unknown) {
  return !!installationId && String(installationId) === String(savedInstallationId);
}

export function sectionDimensionsForPhoto(
  value: unknown, savedInstallationId: unknown, installationId: unknown, targetPhotoId: unknown,
): SectionDimensions | null {
  const pair = readSectionDimensions(value);
  return pair && sameInstallation(installationId, savedInstallationId) && pair.photoId === String(targetPhotoId) ? pair : null;
}

/** Для ручного ввода по старым данным нужна ровно одна однозначная собственная схема. */
export function projectSectionDimensions(
  plan: Plan | undefined, images: SectionImage[], installationId: unknown, value: unknown, savedInstallationId: unknown,
) {
  const kind = Types.ObjectId.isValid(String(installationId ?? '')) ? sectionImageKindForPlan(plan) : null;
  const ids = kind ? [...new Set(images.filter(i => !i.standard && i.kind === kind && safeUploadPath(i.url)
    && Types.ObjectId.isValid(String(i.photoId ?? ''))).map(i => String(i.photoId)))] : [];
  const pair = readSectionDimensions(value);
  const targetId = pair && ids.includes(pair.photoId) && sameInstallation(installationId, savedInstallationId)
    ? pair.photoId : ids.length === 1 ? ids[0] : null;
  return {
    sectionDimensions: sectionDimensionsForPhoto(pair, savedInstallationId, installationId, targetId),
    sectionDimensionsTarget: kind && targetId ? { kind, photoId: targetId, installationTypeId: String(installationId) } : null,
  };
}

/** Для живого выбора принимать только доступный оригинал из уже отобранного набора схем. */
export async function liveSectionImages(db: mongo.Db, images: SectionImage[], plan: Plan | undefined, session?: ClientSession): Promise<SectionImage[]> {
  const kind = sectionImageKindForPlan(plan);
  if (!kind) return [];
  const ids = [...new Set(images.filter(i => !i.standard && i.kind === kind).map(i => String(i.photoId ?? '')))].filter(id => Types.ObjectId.isValid(id));
  if (!ids.length) return [];
  const photos = await db.collection('photos').find({
    _id: { $in: ids.map(id => new Types.ObjectId(id)) }, deletedAt: null, sourceDeleting: { $ne: true },
    parentPhotoId: null, variant: { $in: [null, 'original'] },
  }, { session, projection: { storageUrl: 1 } }).toArray();
  return photos.filter(photo => safeUploadPath(photo.storageUrl)).map(photo => ({ kind, photoId: String(photo._id), url: photo.storageUrl }));
}

/** Запись по оригиналу сериализуется с удалением через него или через дубликат URL. */
export async function protectSectionPhoto(db: mongo.Db, photoId: string, session: ClientSession) {
  const photos = db.collection('photos');
  const photo = await photos.findOne({
    _id: new Types.ObjectId(photoId), deletedAt: null, sourceDeleting: { $ne: true },
    parentPhotoId: null, variant: { $in: [null, 'original'] },
  }, { session, projection: { storageUrl: 1 } });
  const path = photo && safeUploadPath(photo.storageUrl);
  if (!photo || !path) throw new ConflictException('Схема установки изменилась или недоступна. Перечитайте паспорт');
  const protectedSource = await photos.updateOne({
    _id: photo._id, storageUrl: photo.storageUrl, deletedAt: null, sourceDeleting: { $ne: true },
  }, { $set: { sourceProtected: true } }, { session });
  if (!protectedSource.matchedCount || await photos.findOne({ storageUrl: photo.storageUrl, sourceDeleting: true }, { session, projection: { _id: 1 } })) {
    throw new ConflictException('Схема установки удаляется. Перечитайте паспорт');
  }
  if (!(await fs.stat(path).catch(() => null))?.isFile()) {
    throw new ConflictException('Файл схемы установки отсутствует. Перечитайте паспорт');
  }
}
