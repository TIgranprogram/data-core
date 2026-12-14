import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types, type ClientSession, type mongo } from 'mongoose';
import {
  assertSectionDimensionsTarget, parseSectionDimensions, parseSectionDimensionsTarget, projectSectionDimensions,
  protectSectionPhoto, sectionDimensionsForPhoto, sectionImageKindForPlan,
} from './section-dimensions';

const ids = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()].map(String);
const install = new Types.ObjectId().toHexString();
const embedded = { code: 'EMBEDDED', thirdImportKind: 'foundation' as const };
const pair = { length: 328, width: 310.5, photoId: ids[0] };
const image = { kind: 'foundation', photoId: ids[0], url: '/uploads/c327-photo.png' };
const target = { kind: 'foundation', photoId: ids[0], installationTypeId: install };

describe('C327: связка размера и изображения разреза', () => {
  it('пара состоит из двух положительных конечных чисел и точного ID', () => {
    expect(parseSectionDimensions(pair)).toEqual(pair);
    expect(parseSectionDimensions(null)).toBeNull();
    for (const value of [
      { ...pair, length: 0 }, { ...pair, width: -1 }, { ...pair, width: Infinity }, { ...pair, width: NaN },
      { ...pair, width: '310,5' }, { ...pair, width: null }, { width: pair.width, photoId: pair.photoId },
      { ...pair, photoId: 'other' }, { ...pair, installationTypeId: install },
    ]) expect(() => parseSectionDimensions(value)).toThrow(BadRequestException);
  });

  it('выбор учитывает реальный профиль, а не только kind', () => {
    expect(sectionImageKindForPlan(embedded)).toBe('foundation');
    for (const code of ['ON_SURFACE', 'ANCHORS', 'FREESTANDING', 'LAID']) {
      expect(sectionImageKindForPlan({ code, thirdImportKind: 'mounting' })).toBe('mounting');
    }
    for (const code of ['BOLTED', 'CONCRETE_POSTS', 'FENCE_POSTS', 'UNKNOWN']) {
      expect(sectionImageKindForPlan({ code, thirdImportKind: 'foundation' })).toBeNull();
    }
  });

  it('замена фото или установки исключает пару, старое фото и стандартная схема не подставляются', () => {
    expect(projectSectionDimensions(embedded, [image], install, pair, install)).toEqual({ sectionDimensions: pair, sectionDimensionsTarget: target });
    expect(sectionDimensionsForPhoto(pair, install, install, ids[1])).toBeNull();
    expect(projectSectionDimensions(embedded, [image], ids[2], pair, install)).toMatchObject({ sectionDimensions: null });
    expect(projectSectionDimensions(embedded, [{ ...image, standard: true }], install, pair, install))
      .toEqual({ sectionDimensions: null, sectionDimensionsTarget: null });
    const another = { ...image, photoId: ids[1] };
    expect(projectSectionDimensions(embedded, [image, another], install, undefined, undefined)).toEqual({ sectionDimensions: null, sectionDimensionsTarget: null });
    expect(projectSectionDimensions(embedded, [image, another], install, pair, install)).toEqual({ sectionDimensions: pair, sectionDimensionsTarget: target });
    expect(projectSectionDimensions(embedded, [another], install, pair, install))
      .toEqual({ sectionDimensions: null, sectionDimensionsTarget: { ...target, photoId: ids[1] } });
  });

  it('одинаковое фото не скрывает смену установки', () => {
    expect(() => assertSectionDimensionsTarget(parseSectionDimensionsTarget(target), parseSectionDimensionsTarget(target))).not.toThrow();
    expect(() => assertSectionDimensionsTarget(parseSectionDimensionsTarget(target), parseSectionDimensionsTarget({ ...target, installationTypeId: ids[2] }))).toThrow(ConflictException);
    expect(() => assertSectionDimensionsTarget(null, null)).not.toThrow();
    expect(() => parseSectionDimensionsTarget(undefined)).toThrow(BadRequestException);
  });

  it('захват защищает оригинал в той же сессии и отклоняет параллельное удаление через URL', async () => {
    const session = {} as ClientSession;
    const findOne = jest.fn().mockResolvedValueOnce({ _id: new Types.ObjectId(ids[0]), storageUrl: image.url }).mockResolvedValueOnce({ _id: ids[1] });
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const db = { collection: () => ({ findOne, updateOne }) } as unknown as mongo.Db;
    await expect(protectSectionPhoto(db, ids[0], session)).rejects.toThrow(ConflictException);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(ids[0]), storageUrl: image.url, deletedAt: null, sourceDeleting: { $ne: true } },
      { $set: { sourceProtected: true } }, { session },
    );
    expect(findOne).toHaveBeenLastCalledWith({ storageUrl: image.url, sourceDeleting: true }, { session, projection: { _id: 1 } });
  });
});
