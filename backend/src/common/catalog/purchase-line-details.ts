import type { Connection, Types } from 'mongoose';
import type { LinePhoto } from '../photos';
import { loadLivePhotos, photoObjectIds } from '../product-photos';

type Db = NonNullable<Connection['db']>;
type RequestSource = { _id: unknown; materialId?: unknown; unit?: unknown; article?: unknown; color?: unknown; photoIds?: unknown };
type MaterialSource = { _id: Types.ObjectId; deletedAt?: Date | null; name?: string; unit?: string; metal?: string; article?: unknown; colors?: unknown; mainPhotoId?: unknown; photoIds?: unknown };
type Photo = NonNullable<LinePhoto>;
export type BasketLineDetails = { catalogName?: string; catalogUnit?: string; article?: string; color?: string; photo: LinePhoto; photos?: Photo[] };

const label = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const key = (id: unknown) => String(id ?? '').toLowerCase();

export function allowsMaterialAppearance(requestArticle: unknown, materialArticle: unknown) {
  const request = label(requestArticle)?.toLocaleUpperCase('ru');
  const material = label(materialArticle)?.toLocaleUpperCase('ru');
  return !request || !material || request === material;
}

// Название из справочника доступно только для текущего варианта. Снимок заявки не переписываем.
export function currentBasketName(row: { article?: unknown; color?: unknown; unit?: unknown; pipe?: unknown },
  item?: Pick<BasketLineDetails, 'catalogName' | 'catalogUnit' | 'article' | 'color'>) {
  if (!item?.catalogName || row.pipe || (label(row.article) && !item.article) ||
      !allowsMaterialAppearance(row.article, item.article) || (label(row.color) && label(row.color) !== item.color) ||
      (label(row.unit) && item.catalogUnit && label(row.unit) !== item.catalogUnit)) return {};
  return { catalogName: item.catalogName };
}

export function materialPhotoIds(material: Pick<MaterialSource, 'mainPhotoId' | 'photoIds'>) {
  return photoObjectIds([...new Set([material.mainPhotoId, ...list(material.photoIds)].map(key))]);
}

export async function loadBasketLineDetails(db: Db, requests: RequestSource[], materialIds: unknown[] = []) {
  const ids = photoObjectIds([...new Set([...materialIds, ...requests.map(request => request.materialId)].map(key))]);
  const materials = ids.length ? await db.collection<MaterialSource>('materials')
    .find({ _id: { $in: ids }, deletedAt: null }, { projection: { name: 1, unit: 1, metal: 1, article: 1, colors: 1, mainPhotoId: 1, photoIds: 1 } }).toArray() : [];
  const loaded = await loadLivePhotos(db, [
    ...requests.flatMap(request => list(request.photoIds)),
    ...materials.flatMap(materialPhotoIds),
  ]);
  const photosOf = (ids: unknown[]) => [...new Set(ids.map(key))].flatMap(id => {
    const found = loaded.get(id);
    return found ? [{ url: found.url, thumb: found.thumb }] : [];
  });
  const imageFields = (photos: Photo[]) => ({ photo: photos[0] ?? null, ...(photos.length ? { photos } : {}) });
  const byMaterial = new Map(materials.map((material): [string, BasketLineDetails] => {
    const colors = [...new Set(list(material.colors).map(label).filter(Boolean))];
    return [key(material._id), {
      catalogName: material.metal !== 'pipe' ? label(material.name) : undefined, catalogUnit: label(material.unit),
      article: label(material.article), color: colors.length === 1 ? colors[0] : undefined,
      ...imageFields(photosOf(materialPhotoIds(material))),
    }];
  }));
  const byRequest = new Map(requests.map((request): [string, BasketLineDetails] => {
    const material = byMaterial.get(key(request.materialId));
    const appearance = allowsMaterialAppearance(request.article, material?.article) ? material : undefined;
    const own = photosOf(list(request.photoIds));
    const known = new Set(own.map(photo => photo.url));
    const photos = [...own, ...(appearance?.photos ?? []).filter(photo => !known.has(photo.url))];
    return [key(request._id), { ...currentBasketName(request, material), article: label(request.article) ?? material?.article,
      color: label(request.color) ?? appearance?.color, ...imageFields(photos) }];
  }));
  return { byMaterial, byRequest };
}
