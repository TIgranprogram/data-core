import type { Connection } from 'mongoose';
import { Types } from 'mongoose';
import { isDesignLine } from '../../common/design-line-policy';

type Row = Record<string, unknown>;
type Order = { id: string; lines: Row[] };

/** Сводка одним запросом на заказ. Состояние задачи относится только к совпадающей паре договор и позиция. */
export async function orderDesignStates(db: NonNullable<Connection['db']>, orders: Order[]) {
  const states = new Map<string, { designState: string }>();
  const ids = new Map<string, Types.ObjectId>();
  for (const order of orders) {
    for (const line of order.lines) {
      if (line.cancelledAt || !isDesignLine(line, (line.product as Row | undefined)?.kind)) continue;
      const id = String(line.id);
      if (!Types.ObjectId.isValid(id)) continue;
      ids.set(id, new Types.ObjectId(id));
      states.set(order.id + '/' + id, { designState: 'pending' });
    }
  }
  if (!ids.size) return states;
  const tasks = await db.collection('designtasks').find(
    { incomeId: { $in: [...ids.values()] }, deletedAt: null, status: { $in: ['queue', 'work', 'paused', 'done', 'cancelled'] } },
    { projection: { orderId: 1, incomeId: 1, status: 1 } },
  ).toArray();
  for (const task of tasks) {
    const key = String(task.orderId) + '/' + String(task.incomeId);
    const previous = states.get(key);
    if (!previous) continue;
    if (previous.designState === 'pending' || previous.designState === 'cancelled' || !['done', 'cancelled'].includes(task.status)) {
      states.set(key, { designState: task.status });
    }
  }
  return states;
}
