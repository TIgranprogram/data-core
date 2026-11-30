import type { Connection, Types } from 'mongoose';
import { loadLinePhotos } from '../../common/photos';
import { sortLines } from '../../common/text/production-seq';

/** Договоры внутри группы уже упорядочены так же, как в карточке заказа. */
export async function orderPositionThumbs(db: NonNullable<Connection['db']>, groups: Map<string, Types.ObjectId[]>) {
  const result = new Map<string, string[]>();
  const ids = [...groups.values()].flat();
  if (!ids.length) return result;
  const lines = await db.collection('incomes').find(
    { orderId: { $in: ids }, deletedAt: null, cancelledAt: null },
    { projection: { orderId: 1, lineNo: 1, createdAt: 1, photoIds: 1, productId: 1 } },
  ).toArray();
  const photos = await loadLinePhotos(db, lines);
  const byContract = new Map<string, typeof lines>();
  for (const line of lines) {
    const id = String(line.orderId);
    const rows = byContract.get(id) ?? [];
    rows.push(line);
    byContract.set(id, rows);
  }
  for (const [key, contracts] of groups) {
    const thumbs = new Set<string>();
    for (const contract of contracts) {
      for (const line of sortLines(byContract.get(String(contract)) ?? [])) {
        const photo = photos.get(String(line._id));
        if (photo) thumbs.add(photo.thumb);
        if (thumbs.size === 4) break;
      }
      if (thumbs.size === 4) break;
    }
    result.set(key, [...thumbs]);
  }
  return result;
}
