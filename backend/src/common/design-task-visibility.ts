import type { Connection } from 'mongoose';
import { DESIGN_LINE_PROJECTION, isSuppressedDesignTask, UNASSIGNED_DESIGN_QUEUE } from './design-line-policy';

type Db = NonNullable<Connection['db']>;
type Row = Record<string, unknown>;

/** Дополнительный фильтр для активных списков и счётчиков до пагинации. */
export async function designTaskVisibility(db: Db, scope: Row = { deletedAt: null }): Promise<Row> {
  const candidates = await db.collection('designtasks').find(
    { $and: [scope, { ...UNASSIGNED_DESIGN_QUEUE, incomeId: { $ne: null } }] },
    { projection: { incomeId: 1, orderId: 1, status: 1, assigneeId: 1, deletedAt: 1 } },
  ).toArray();
  if (!candidates.length) return {};
  const incomeIds = [...new Map(candidates.map((task) => [String(task.incomeId), task.incomeId])).values()];
  const incomes = await db.collection('incomes').find(
    { _id: { $in: incomeIds }, deletedAt: null, cancelledAt: null }, { projection: DESIGN_LINE_PROJECTION },
  ).toArray();
  const productIds = [...new Map(incomes.filter((line) => line.productId).map((line) => [String(line.productId), line.productId])).values()];
  const products = productIds.length ? await db.collection('products').find(
    { _id: { $in: productIds }, deletedAt: null }, { projection: { kind: 1 } },
  ).toArray() : [];
  const byIncome = new Map(incomes.map((line) => [String(line._id), line]));
  const kinds = new Map(products.map((product) => [String(product._id), product.kind]));
  const hiddenIds = candidates.filter((task) => {
    const line = byIncome.get(String(task.incomeId));
    return isSuppressedDesignTask(task, line, kinds.get(String(line?.productId)));
  }).map((task) => task._id);
  return hiddenIds.length ? { $nor: [{ _id: { $in: hiddenIds }, ...UNASSIGNED_DESIGN_QUEUE }] } : {};
}
