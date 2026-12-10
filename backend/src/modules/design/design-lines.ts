import type { ClientSession, Connection, Types } from 'mongoose';
import { isDesignLine } from '../../common/design-line-policy';

type Db = NonNullable<Connection['db']>;
type Row = Record<string, unknown>;
type Oid = Types.ObjectId;
type DesignLock = { _id: Oid; openIncomeId: Oid; orderId?: Oid | null; seq: number };

export async function loadDesignProducts(db: Db, lines: Row[], session?: ClientSession, projection: Row = {}): Promise<Map<string, Row>> {
  const ids = [...new Map(lines.filter((l) => l.productId).map((l) => [String(l.productId), l.productId as Types.ObjectId])).values()];
  const products = ids.length ? await db.collection('products').find(
    { _id: { $in: ids }, deletedAt: null }, { session, projection: { ...projection, kind: 1 } },
  ).toArray() : [];
  return new Map(products.map((p) => [String(p._id), p]));
}

export function designLineAllowed(line: Row, products: ReadonlyMap<string, Row>): boolean {
  return isDesignLine(line, products.get(String(line.productId))?.kind);
}

/** Уникальный индекс блокирует позицию по openIncomeId независимо от статуса и договора задачи. */
export async function loadDesignLineLocks(db: Db, ids: Oid[], session?: ClientSession): Promise<Map<string, DesignLock>> {
  const locks = ids.length ? await db.collection<DesignLock>('designtasks').find(
    { openIncomeId: { $in: ids } }, { session, projection: { openIncomeId: 1, orderId: 1, seq: 1 } },
  ).toArray() : [];
  return new Map(locks.map((lock) => [String(lock.openIncomeId), lock]));
}

