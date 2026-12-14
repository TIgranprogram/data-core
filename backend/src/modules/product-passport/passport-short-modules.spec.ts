import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Types, type ClientSession } from 'mongoose';
import sharp from 'sharp';
import { protectShortModuleSources, publicShortModuleUrls, shortModuleSources } from './passport-short-modules';

describe('C324: рисунки ручных модулей короткого паспорта', () => {
  const productId = new Types.ObjectId();
  const own = new Types.ObjectId(), corrupt = new Types.ObjectId(), foreign = new Types.ObjectId();
  const ownUpper = String(own).toUpperCase();
  const selected = (photoId: string, qty = 1) => ({ name: 'Одинаковое название', qty, photoId });
  let folder: string, previous: string | undefined;

  beforeAll(async () => {
    previous = process.env.UPLOAD_DIR;
    folder = await mkdtemp(join(tmpdir(), 'datacore-c324-modules-'));
    process.env.UPLOAD_DIR = folder;
    await sharp({ create: { width: 10, height: 6, channels: 3, background: '#ff0011' } }).png().toFile(join(folder, 'drawn.png'));
    await writeFile(join(folder, 'corrupt.png'), 'Это не рисунок');
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = previous;
    await rm(folder, { recursive: true, force: true });
  });

  it('без рисунков не читает связи и файлы', async () => {
    const collection = jest.fn();
    expect(await shortModuleSources({ collection } as never, productId, [{ name: 'Эскиз не нужен', qty: 3 }])).toEqual({ issues: [], sources: new Map() });
    expect(collection).not.toHaveBeenCalled();
  });

  it('запрашивает только связи с текущим изделием, отличает битый и чужой рисунок, сохраняет ID строки', async () => {
    const links = jest.fn(() => ({ toArray: async () => [{ photoId: own }, { photoId: corrupt }] }));
    const photos = jest.fn(() => ({ toArray: async () => [
      { _id: own, storageUrl: '/uploads/drawn.png' }, { _id: corrupt, storageUrl: '/uploads/corrupt.png' },
    ] }));
    const write = jest.fn();
    const db = { collection: (name: string) => ({ find: name === 'productphotos' ? links : photos, updateOne: write }) } as never;
    const modules = [selected(ownUpper, 3), selected(String(foreign), 7), selected(String(corrupt), 2), selected(String(own), 9)];
    const result = await shortModuleSources(db, String(productId), modules);
    expect(links).toHaveBeenCalledWith(
      { productId, purpose: 'passport', kind: 'module', photoId: { $in: [own, foreign, corrupt] }, deletedAt: null },
      expect.anything(),
    );
    expect(photos).toHaveBeenCalledWith(expect.objectContaining({
      _id: { $in: [own, corrupt] }, deletedAt: null, variant: { $in: [null, 'original'] }, sourceDeleting: { $ne: true },
    }), expect.anything());
    expect(result.issues).toEqual([
      expect.objectContaining({ key: 'modules:2', label: 'Модуль 2 «Одинаковое название»: рисунок недоступен или не читается' }),
      expect.objectContaining({ key: 'modules:3', label: 'Модуль 3 «Одинаковое название»: рисунок недоступен или не читается' }),
    ]);
    expect(result.sources).toEqual(new Map([[ownUpper, { id: own, url: '/uploads/drawn.png' }], [String(own), { id: own, url: '/uploads/drawn.png' }]]));
    expect(write).not.toHaveBeenCalled();
  });

  it('защищает оригинал с тем же URL в переданной транзакции только один раз', async () => {
    const session = {} as ClientSession;
    const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
    const findOne = jest.fn(async () => null);
    const db = { collection: () => ({ updateOne, findOne }) } as never;
    const modules = [selected(ownUpper), selected(String(own), 5)];
    const source = { id: own, url: '/uploads/drawn.png' };
    await protectShortModuleSources(db, modules, new Map([[ownUpper, source], [String(own), source]]), session);
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledWith({
      _id: own, storageUrl: source.url, deletedAt: null, sourceDeleting: { $ne: true },
    }, { $set: { sourceProtected: true } }, { session });
    expect(findOne).toHaveBeenCalledWith({ storageUrl: source.url, sourceDeleting: true }, { session, projection: { _id: 1 } });
  });

  it.each(['оригинал', 'алиас'])('гонка удаления: %s не закрепляется', async (deleting) => {
    const session = {} as ClientSession;
    const updateOne = jest.fn(async () => ({ matchedCount: deleting === 'оригинал' ? 0 : 1 }));
    const findOne = jest.fn(async () => ({ _id: new Types.ObjectId() }));
    const db = { collection: () => ({ updateOne, findOne }) } as never;
    const modules = [{ name: 'Без рисунка', qty: 2 }, selected(String(own), 6)];
    await expect(protectShortModuleSources(db, modules, new Map([[String(own), { id: own, url: '/uploads/drawn.png' }]]), session))
      .rejects.toMatchObject({ status: 409, response: {
        message: 'Модуль 2 «Одинаковое название»: рисунок недоступен или не читается',
        missing: [expect.objectContaining({ key: 'modules:2' })],
      } });
  });

  it('показывает в книге только публичные URL выбранных рисунков из замороженной карты', () => {
    expect(publicShortModuleUrls([selected(ownUpper), selected(String(corrupt))], {
      [ownUpper]: '/uploads/drawn.png', [String(corrupt)]: '/uploads/../private.png', [String(foreign)]: '/uploads/foreign.png',
    })).toEqual({ [ownUpper]: '/uploads/drawn.png' });
  });
});
