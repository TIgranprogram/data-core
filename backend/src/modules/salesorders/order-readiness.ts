import type { Connection, Types } from 'mongoose';
import { DESIGN_LINE_PROJECTION, isSuppressedDesignTask, UNASSIGNED_DESIGN_QUEUE } from '../../common/design-line-policy';

type Db = NonNullable<Connection['db']>;
type ObjectId = Types.ObjectId;

/**
 * Готовность заказа к отгрузке — подсказка менеджеру, этап сам не меняется (решение 2026-10-28).
 * Считается из того, что уже есть: задачи проектирования, заявки снабжения, брони склада, позиции.
 */
export interface ReadinessFacts { lines: number; openDesign: number; openRequests: number; activeReservations: number; issued: number; workTotal: number; openWork: number; assemblyPending?: number }
/** `state` — подробнее, чем `ok`: 'unknown' = проверить нечем (C068-1: броней и выдач по заказу не было — пункт не зелёный, но и не мешает). */
export interface ReadinessCheck { key: string; label: string; ok: boolean; hint: string; href: string; state?: 'ok' | 'wait' | 'unknown' }
export interface Readiness { ready: boolean; checks: ReadinessCheck[] }

export const EMPTY_FACTS: ReadinessFacts = { lines: 0, openDesign: 0, openRequests: 0, activeReservations: 0, issued: 0, workTotal: 0, openWork: 0 };

const left = (n: number, one: string, many: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : many}`;

/** Пункты готовности с подсказкой «что осталось»; `key` — № заказа или id договора, `firstId` — договор для ссылки. */
export function readinessChecks(f: ReadinessFacts, key: string, firstId: string): Readiness {
  const checks: ReadinessCheck[] = [
    { key: 'lines', label: 'В заказе есть позиции', ok: f.lines > 0, hint: f.lines > 0 ? '' : 'Добавьте позиции в договор', href: `#salesorders?open=${firstId}` },
    { key: 'design', label: 'Проектирование завершено', ok: f.openDesign === 0, hint: f.openDesign ? `Не закончено: ${left(f.openDesign, 'задача', 'задач')}` : '', href: `#design?q=${encodeURIComponent(key)}` },
    { key: 'requests', label: 'Все заявки получены', ok: f.openRequests === 0, hint: f.openRequests ? `Ждём: ${left(f.openRequests, 'заявка', 'заявок')}` : '', href: `#requests?q=${encodeURIComponent(key)}` },
    f.activeReservations === 0 && f.issued === 0
      ? { key: 'issued', label: 'Материалы со склада: не бронировались и не выдавались', ok: true, state: 'unknown', hint: 'Проверьте, нужны ли материалы со склада под этот заказ', href: `#salesorders?open=${firstId}` }
      : { key: 'issued', label: 'Материалы со склада выданы', ok: f.activeReservations === 0, hint: f.activeReservations ? `Не выдано: ${left(f.activeReservations, 'бронь', 'броней')}` : '', href: `#salesorders?open=${firstId}` },
  ];
  // «Изготовлено»: только если по заказу запускались задания «В работе»; нет заданий — пункта нет
  if (f.workTotal > 0) checks.splice(2, 0, {
    key: 'made', label: 'Изделия изготовлены', ok: f.openWork === 0 && !f.assemblyPending,
    hint: f.openWork ? `Ещё в работе: ${left(f.openWork, 'задание', 'заданий')}`
      : f.assemblyPending ? `Завершите сборку изделий по позициям: ${f.assemblyPending}` : '',
    href: `#work?q=${encodeURIComponent(key)}`,
  });
  return { ready: checks.every((c) => c.ok), checks };
}

/** Предупреждения для «Готов к отгрузке», если не всё готово: подписи невыполненных пунктов с подсказкой. */
export const readinessWarnings = (r: Readiness): string[] => r.checks.filter((c) => !c.ok).map((c) => (c.hint ? `${c.label}: ${c.hint}` : c.label));

type Row = Record<string, unknown>;

/** Для перенесённой или неизвестной позиции блокер сохраняется. */
export function suppressedOrderDesign(lines: Row[], products: Row[]) {
  const byLine = new Map(lines.map(line => [String(line._id), line]));
  const byProduct = new Map(products.filter(product => product.deletedAt == null).map(product => [String(product._id), product.kind]));
  return (task: Row) => {
    const line = byLine.get(String(task.incomeId));
    return isSuppressedDesignTask(task, line, byProduct.get(String(line?.productId)));
  };
}

export async function loadOrderDesignTasks(db: Db, filter: Row): Promise<Row[]> {
  const tasks = await db.collection('designtasks').find(
    filter,
    { projection: { _id: 0, orderId: 1, incomeId: 1, status: 1, assigneeId: 1, deletedAt: 1 } },
  ).toArray();
  const candidateIds = [...new Map(tasks.filter(task => task.status === UNASSIGNED_DESIGN_QUEUE.status && task.assigneeId == null && task.incomeId != null)
    .map(task => [String(task.incomeId), task.incomeId])).values()];
  if (!candidateIds.length) return tasks;
  const lines = await db.collection('incomes').find(
    { _id: { $in: candidateIds }, deletedAt: null, cancelledAt: null }, { projection: DESIGN_LINE_PROJECTION },
  ).toArray();
  const productIds = [...new Map(lines.filter(line => line.productId).map(line => [String(line.productId), line.productId])).values()];
  const products = productIds.length ? await db.collection('products').find(
    { _id: { $in: productIds }, deletedAt: null }, { projection: { kind: 1 } },
  ).toArray() : [];
  const suppressed = suppressedOrderDesign(lines, products);
  return tasks.filter(task => !suppressed(task));
}

/**
 * Факты по группам договоров пакетными запросами без N+1.
 * `groups`: ключ заказа → id его действующих (не отменённых) договоров.
 */
export async function loadReadinessFacts(db: Db, groups: Map<string, ObjectId[]>): Promise<Map<string, ReadinessFacts>> {
  const owner = new Map<string, string>();
  for (const [k, ids] of groups) for (const id of ids) owner.set(String(id), k);
  const all = [...groups.values()].flat();
  const out = new Map<string, ReadinessFacts>([...groups.keys()].map((k) => [k, { ...EMPTY_FACTS }]));
  if (!all.length) return out;
  const count = async (coll: string, field: string, extra: Record<string, unknown>, into: keyof ReadinessFacts) => {
    const rows = await db.collection(coll).aggregate([{ $match: { [field]: { $in: all }, deletedAt: null, ...extra } }, { $group: { _id: `$${field}`, n: { $sum: 1 } } }]).toArray();
    for (const r of rows) { const f = out.get(owner.get(String(r._id)) ?? ''); if (f) f[into] += r.n as number; }
  };
  const countAssembly = async () => {
    const rows = await db.collection('worktasks').aggregate([
      { $match: { orderId: { $in: all }, deletedAt: null, status: { $ne: 'cancelled' } } },
      { $group: {
        _id: { order: '$orderId', line: '$incomeId' },
        hasModule: { $max: { $cond: [{ $ne: [{ $ifNull: ['$moduleWork', null] }, null] }, 1, 0] } },
        wholeDone: { $max: { $cond: [{ $and: [{ $eq: [{ $ifNull: ['$moduleWork', null] }, null] }, { $eq: ['$status', 'done'] }] }, 1, 0] } },
      } },
      { $match: { hasModule: 1, wholeDone: 0 } },
      { $group: { _id: '$_id.order', n: { $sum: 1 } } },
    ]).toArray();
    for (const row of rows) {
      const f = out.get(owner.get(String(row._id)) ?? '');
      if (f) f.assemblyPending = (f.assemblyPending ?? 0) + Number(row.n);
    }
  };
  await Promise.all([
    countAssembly(),
    count('incomes', 'orderId', { cancelledAt: null }, 'lines'),
    loadOrderDesignTasks(db, { orderId: { $in: all }, deletedAt: null, status: { $in: ['queue', 'work', 'paused'] } }).then(tasks => {
      for (const task of tasks) {
        const f = out.get(owner.get(String(task.orderId)) ?? '');
        if (f) f.openDesign++;
      }
    }),
    count('worktasks', 'orderId', { status: { $ne: 'cancelled' } }, 'workTotal'),
    count('worktasks', 'orderId', { status: { $in: ['waiting', 'work'] } }, 'openWork'),
    count('supplyrequests', 'salesOrderId', { maxHistory: { $ne: true }, status: { $nin: ['received', 'cancelled'] } }, 'openRequests'),
    count('reservations', 'salesOrderId', { status: 'active' }, 'activeReservations'),
    // «выдано»: исполненные брони и расход со склада под заказ (C068-1)
    count('reservations', 'salesOrderId', { status: 'fulfilled' }, 'issued'),
    count('stockmovements', 'salesOrderId', { type: 'out' }, 'issued'),
  ]);
  return out;
}
