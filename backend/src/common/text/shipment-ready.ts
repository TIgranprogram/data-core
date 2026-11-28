import { Types, type ClientSession, type Connection } from 'mongoose';

/**
 * Готовность к отгрузке. Незавершённое изготовление требует причины при записи.
 * Позиции без производственного задания и складские предупреждения ведутся по прежним правилам.
 */
export interface ShipTask { id: string; seq: number; status: string; currentStep: string | null }
export interface ShipPassport { id: string; status: string }
export interface ShipLineIn { id: string; productId?: string | null }
interface ShipWork { task?: ShipTask | null; assemblyPending?: boolean }
export interface ShipFacts extends ShipWork { reservations?: { active: number; total: number }; passport?: ShipPassport | null }
export interface ShipReady {
  canShip: boolean; kind: 'make' | 'stock' | 'other'; missing: string[]; links: Array<{ label: string; href: string }>;
  requiresProductionReason: boolean;
  passport: ShipPassport | null; work: { id: string; code: string; status: string; currentStep: string | null } | null;
}

export function needsProductionReason(f: ShipWork): boolean {
  return f.assemblyPending === true || !!(f.task && f.task.status !== 'done');
}

/** Готовность одной позиции (чистая функция). */
export function shipReadiness(line: ShipLineIn, orderId: string, f: ShipFacts): ShipReady {
  const missing: string[] = [];
  const links: Array<{ label: string; href: string }> = [];
  const task = f.task ?? null;
  const work = task ? { id: task.id, code: `W-${task.seq}`, status: task.status, currentStep: task.currentStep } : null;
  const res = f.reservations ?? { active: 0, total: 0 };
  let kind: ShipReady['kind'] = 'other';
  if (task) {
    kind = 'make';
    if (task.status !== 'done') {
      missing.push(`Ещё в работе: ${task.currentStep || (task.status === 'waiting' ? 'ждёт запуска' : 'изготовление')}`);
      links.push({ label: `Открыть ${work!.code}`, href: `#work?open=${task.id}` });
    } else if (f.assemblyPending) {
      missing.push('Изготовление всей позиции ещё не завершено');
      links.push({ label: 'Открыть заказ', href: `#salesorders?open=${orderId}` });
    }
  } else if (res.total > 0) {
    kind = 'stock';
    if (res.active > 0) {
      missing.push('Бронь не выдана со склада');
      links.push({ label: 'Открыть заказ', href: `#salesorders?open=${orderId}` });
    }
  } else if (line.productId) kind = 'make'; // изделие без задания — старый заказ, ведётся без «В работе»
  return { canShip: missing.length === 0, kind, missing, links, requiresProductionReason: needsProductionReason(f), passport: f.passport ?? null, work };
}

type Db = NonNullable<Connection['db']>;
const oids = (ids: string[]) => ids.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x));

/** Незавершённый модуль виден даже после более свежего готового. Модуль не заменяет сборку позиции. */
export async function loadShipWork(db: Db, ids: Types.ObjectId[], session?: ClientSession): Promise<Map<string, ShipWork>> {
  const grouped = new Map<string, Array<ShipTask & { module: boolean }>>();
  const rows = await db.collection('worktasks').find(
    { incomeId: { $in: ids }, deletedAt: null, status: { $ne: 'cancelled' } },
    { session, projection: { incomeId: 1, seq: 1, status: 1, route: 1, stepIndex: 1, createdAt: 1, moduleWork: 1 } },
  ).sort({ createdAt: -1, _id: -1 }).toArray();
  for (const row of rows) {
    const id = String(row.incomeId);
    const tasks = grouped.get(id) ?? [];
    const route = (row.route as Array<{ name: string }> | undefined) ?? [];
    tasks.push({
      id: String(row._id), seq: row.seq as number, status: row.status as string, module: row.moduleWork != null,
      currentStep: typeof row.stepIndex === 'number' ? route[row.stepIndex]?.name ?? null : null,
    });
    grouped.set(id, tasks);
  }
  return new Map([...grouped].map(([id, tasks]) => [id, {
    task: tasks.find(task => task.status !== 'done') ?? tasks[0],
    assemblyPending: tasks.some(task => task.module) && !tasks.some(task => !task.module && task.status === 'done'),
  }]));
}

/** Факты по позициям заказа тремя запросами (без N+1). */
export async function loadShipFacts(db: Db, orderId: Types.ObjectId, lines: ShipLineIn[]): Promise<Map<string, ShipFacts>> {
  const out = new Map<string, ShipFacts>(lines.map((l) => [l.id, {}]));
  const ids = oids(lines.map((l) => l.id));
  if (!ids.length) return out;
  const [tasks, resv, pass] = await Promise.all([
    loadShipWork(db, ids),
    db.collection('reservations').aggregate([
      { $match: { salesOrderId: orderId, deletedAt: null, productId: { $ne: null }, status: { $in: ['active', 'fulfilled'] } } },
      { $group: { _id: '$productId', total: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } } } },
    ]).toArray(),
    db.collection('productpassports').find({ incomeId: { $in: ids }, deletedAt: null, status: { $ne: 'annulled' } }, { projection: { incomeId: 1, status: 1 } }).toArray(),
  ]);
  for (const [id, work] of tasks) out.set(id, work);
  const byProduct = new Map(resv.map((r) => [String(r._id), { active: r.active as number, total: r.total as number }]));
  for (const l of lines) if (l.productId) { const r = byProduct.get(l.productId); if (r) out.get(l.id)!.reservations = r; }
  for (const p of pass) { const f = out.get(String(p.incomeId)); if (f) f.passport = { id: String(p._id), status: (p.status as string) ?? 'draft' }; }
  return out;
}
