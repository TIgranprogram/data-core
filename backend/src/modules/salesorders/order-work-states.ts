import { Types, type Connection } from 'mongoose';

type Order = { id: string; stage?: string; lines: Record<string, unknown>[] };
const priority = { cancelled: 0, done: 1, waiting: 2, work: 2 };
type State = keyof typeof priority;

/** Открытое задание важнее истории выпуска, отмена видна только без других фактов. */
export async function orderWorkStates(db: NonNullable<Connection['db']>, orders: Order[]) {
  const states = new Map<string, { workState: State }>();
  const ids: Types.ObjectId[] = [];
  const products = new Map<string, unknown>();
  for (const order of orders) {
    if (order.stage === 'cancelled') continue;
    for (const line of order.lines) {
      const id = String(line.id);
      if (line.cancelledAt || !Types.ObjectId.isValid(id)) continue;
      ids.push(new Types.ObjectId(id));
      products.set(order.id + '/' + id, line.productId);
    }
  }
  if (!ids.length) return states;
  const tasks = await db.collection<{ orderId?: Types.ObjectId; incomeId: Types.ObjectId; productId?: Types.ObjectId; status: State; seq: number }>('worktasks').find(
    { incomeId: { $in: ids }, deletedAt: null, moduleWork: null, moduleKey: null, status: { $in: Object.keys(priority) as State[] } },
    { projection: { orderId: 1, incomeId: 1, productId: 1, status: 1, seq: 1 } },
  ).toArray();
  for (const task of tasks.sort((a, b) => b.seq - a.seq)) {
    const key = String(task.orderId) + '/' + String(task.incomeId);
    if (!products.has(key)) continue;
    const productId = products.get(key);
    if (productId && task.productId && String(productId) !== String(task.productId)) continue;
    const previous = states.get(key);
    if (!previous || priority[task.status] > priority[previous.workState]) states.set(key, { workState: task.status });
  }
  return states;
}
