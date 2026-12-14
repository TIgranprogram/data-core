import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession, type mongo } from 'mongoose';
import { ShortModuleImageError, type PassportModule } from '../../common/passport/modules';
import { safeUploadPath } from '../../common/uploads/safe-path';
import { readPassportImage } from './passport-image-files';
import type { ReadinessItem } from './passport-presentation';

export type ShortModuleSource = { id: Types.ObjectId; url: string };

export const isModuleBlocker = (issue: { key: string }) => issue.key === 'modules' || issue.key.startsWith('modules:');
const isModuleUrl = (url: string) => !!safeUploadPath(url) && url.split('/').slice(2).every((part) => part && part !== '.');

/** Книга показывает URL из снимка даже после отвязки рисунка от шаблона. */
export function publicShortModuleUrls(modules: PassportModule[], saved: Record<string, string>) {
  return Object.fromEntries(modules.flatMap((m) => {
    const url = m.photoId && saved[m.photoId];
    return url && isModuleUrl(url) ? [[m.photoId, url]] : [];
  }));
}

/** У нового short рисунок берётся только из действующей связи модуля с этим изделием. */
export async function shortModuleSources(db: mongo.Db, productId: unknown, modules: PassportModule[], session?: ClientSession) {
  const issues: ReadinessItem[] = [];
  const sources = new Map<string, ShortModuleSource>();
  const ids = [...new Set(modules.flatMap((m) => m.photoId ? [m.photoId.toLowerCase()] : []))].map((id) => new Types.ObjectId(id));
  if (!ids.length) return { issues, sources };
  const links = Types.ObjectId.isValid(String(productId ?? '')) ? await db.collection('productphotos').find({
    productId: new Types.ObjectId(String(productId)), purpose: 'passport', kind: 'module', photoId: { $in: ids }, deletedAt: null,
  }, { session, projection: { photoId: 1 } }).toArray() : [];
  const linked = [...new Set(links.map((link) => String(link.photoId)))].map((id) => new Types.ObjectId(id));
  const photos = linked.length ? await db.collection('photos').find({
    _id: { $in: linked }, deletedAt: null, sourceDeleting: { $ne: true }, parentPhotoId: null,
    variant: { $in: [null, 'original'] },
  }, { session, projection: { storageUrl: 1 } }).toArray() : [];
  const byId = new Map(photos.map((p) => [String(p._id), p]));
  const checked = new Map<string, boolean>();
  for (const [index, module] of modules.entries()) {
    if (!module.photoId) continue;
    const id = module.photoId.toLowerCase();
    const photo = byId.get(id);
    const url = String(photo?.storageUrl ?? '');
    if (!checked.has(id)) {
      // Загружаем безопасный канонический URL оригинала, а не миниатюру или произвольный путь.
      checked.set(id, !!(isModuleUrl(url) && await readPassportImage(url).catch(() => undefined)));
    }
    if (photo && checked.get(id)) sources.set(module.photoId, { id: photo._id, url });
    else issues.push(ShortModuleImageError.issue(index, module.name));
  }
  return { issues, sources };
}

/** Закрепить именно декодированный оригинал в той же транзакции, что выдаёт номер. */
export async function protectShortModuleSources(db: mongo.Db, modules: PassportModule[], sources: Map<string, ShortModuleSource>, session: ClientSession) {
  const protectedIds = new Set<string>();
  for (const [index, module] of modules.entries()) {
    if (!module.photoId) continue;
    const source = sources.get(module.photoId);
    if (!source) throw new ShortModuleImageError(index, module.name);
    const id = String(source.id);
    if (protectedIds.has(id)) continue;
    const result = await db.collection('photos').updateOne({
      _id: source.id, storageUrl: source.url, deletedAt: null, sourceDeleting: { $ne: true },
    }, { $set: { sourceProtected: true } }, { session });
    // Удаление через дубликат URL также захватывает оригинал.
    if (!result.matchedCount || await db.collection('photos').findOne({ storageUrl: source.url, sourceDeleting: true }, { session, projection: { _id: 1 } })) {
      const issue = ShortModuleImageError.issue(index, module.name);
      throw new ConflictException({ message: issue.label, missing: [issue] });
    }
    protectedIds.add(id);
  }
}
