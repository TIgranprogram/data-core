import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { HA_BACKGROUND_GATE, localBackgroundGate, type HaBackgroundGate } from '../../common/ha-background-gate';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import { Types } from 'mongoose';
import { withLineWrite } from '../../common/order-archive/write';
import { withPlanWrite } from './plan-write';
import { oid } from '../../common/list-query';
import type { WorkStep } from '../../common/work-step';
import {
  diffRows, normalizeRows, productFields, rowsFromProduct, setChecked, WHOLE_PRODUCT,
  type PartIn, type PartRow, type PlanDiff, type StepRow,
} from '../../common/work-route-rows';
import type { ApplyToProductDto, CheckDto, SavePlanDto } from './dto/order-line-plan.dto';
import { r2 } from '../../common/work-facts';
import { applyPlanToProduct } from '../product';
import { WorkFactsService } from './work-facts.service';

type Doc = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Income { _id: Types.ObjectId; productId?: Types.ObjectId | null; qty?: number }

export const PARTS_DICT = 'productParts';
/** Части по умолчанию, пока справочник пуст. */
const DEFAULT_PARTS = ['Стойки', 'Навес', 'Наполнение', 'Основание'];
const idOf = (v: unknown) => (v ? String(v) : null);
const ms = (d: unknown) => (d instanceof Date ? d.getTime() : d ? new Date(d as string).getTime() : null);

/**
 * План позиции заказа (C041 Э1): части и виды работ позиции, скопированные из изделия, с отметкой «Проверено».
 * Создаётся лениво при первом чтении (upsert по уникальному `incomeId` — гонка безопасна), правится с `rev`,
 * переносится в изделие одним вызовом (с проверкой, что изделие не менялось). Запуск «В работе» берёт шаги отсюда.
 */
@Injectable()
export class OrderLinePlanService implements OnModuleInit {
  private readonly log = new Logger(OrderLinePlanService.name);
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly facts: WorkFactsService,
    @Inject(HA_BACKGROUND_GATE) private readonly ha: HaBackgroundGate = localBackgroundGate,
  ) {}

  private db() { return this.connection.db!; }
  private plans() { return this.db().collection('orderlineplans'); }
  private by(userId?: string) { return userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined; }

  /** Справочник «Части изделия (для работ)»: пока пуст — заводим стойки, навес, наполнение, основание. */
  async onModuleInit() {
    await this.ha.runStartup('OrderLinePlanService', async () => {
      try {
        const dict = this.db().collection('dict_values');
        if (await dict.countDocuments({ dict: PARTS_DICT }, { limit: 1 })) return;
        const now = new Date();
        if (this.ha.isReadOnly()) return;
        await dict.insertMany(DEFAULT_PARTS.map((name, i) => ({ dict: PARTS_DICT, name, sortOrder: String(i + 1), deletedAt: null, createdAt: now, updatedAt: now })));
      } catch (e) {
        this.log.warn(`Части изделия по умолчанию не заведены: ${(e as Error).message}`);
      }
    });
  }

  private async income(incomeId: string): Promise<Income> {
    const inc = await this.db().collection('incomes').findOne({ _id: oid(incomeId, 'позиции'), deletedAt: null }, { projection: { productId: 1, qty: 1 } });
    if (!inc) throw new NotFoundException('Позиция заказа не найдена');
    return inc as unknown as Income;
  }

  private async product(productId: Types.ObjectId | null | undefined): Promise<Doc | null> {
    if (!productId) return null;
    return (await this.db().collection('products').findOne({ _id: productId, deletedAt: null }, { projection: { name: 1, sku: 1, updatedAt: 1, parts: 1, workTypes: 1, 'composition.placements': 1 } })) as Doc | null;
  }

  /** Названия видов работ (только живые) по списку id. */
  private async typeNames(ids: unknown[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids.filter(Boolean).map(String))].filter((x) => /^[0-9a-f]{24}$/i.test(x)).map((x) => new Types.ObjectId(x));
    if (!uniq.length) return new Map();
    const rows = await this.db().collection('worktypes').find({ _id: { $in: uniq }, deletedAt: null }, { projection: { name: 1 } }).toArray();
    return new Map(rows.map((t) => [String(t._id), String(t.name ?? '')]));
  }

  private async rowsOf(prod: Doc | null) {
    return prod ? rowsFromProduct(prod, await this.typeNames(((prod.workTypes as Doc[] | undefined) ?? []).map((w) => w.workTypeId))) : { parts: [], steps: [] };
  }

  /** План позиции: есть — отдаём, нет — копия из изделия (нет изделия — пустой ручной). */
  async ensure(inc: Income, fromRead = false): Promise<Doc> {
    const found = await this.plans().findOne({ incomeId: inc._id });
    if (found) return found as Doc;
    if (fromRead && this.ha.isReadOnly()) {
      throw new ConflictException({
        code: 'ORDER_LINE_PLAN_REQUIRED',
        message: 'План позиции ещё не создан. Откройте позицию на работающем основном сервере.',
      });
    }
    return withLineWrite(this.connection, inc._id, async session => {
      const again = await this.plans().findOne({ incomeId: inc._id }, { session });
      if (again) return again as Doc;
      const line = await this.db().collection('incomes').findOne({ _id: inc._id, deletedAt: null }, { session, projection: { productId: 1 } });
      if (!line) throw new NotFoundException('Позиция заказа не найдена');
      const prod = await this.product(line.productId);
      const rows = await this.rowsOf(prod);
      const now = new Date();
      await this.plans().updateOne({ incomeId: inc._id }, {
        $setOnInsert: { incomeId: inc._id, productId: prod ? prod._id : null, origin: prod ? 'product' : 'manual', rev: 1, ...rows, productRevAtCopy: prod?.updatedAt ?? null, deletedAt: null, createdAt: now, updatedAt: now },
      }, { session, upsert: true });
      return (await this.plans().findOne({ incomeId: inc._id }, { session }))! as Doc;
    });
  }

  private async findPlan(id: string): Promise<Doc> {
    const plan = await this.plans().findOne({ _id: oid(id, 'плана'), deletedAt: null });
    if (!plan) throw new NotFoundException('План не найден');
    return plan as Doc;
  }

  /** Ответ по контракту: названия, «Изделие целиком», сравнение с изделием, задание «В работе». */
  private async present(plan: Doc, inc: Income) {
    const parts = (plan.parts as PartRow[]) ?? [], steps = (plan.steps as StepRow[]) ?? [];
    const prod = await this.product(inc.productId);
    const [names, base, users, task] = await Promise.all([
      this.typeNames(steps.map((s) => s.workTypeId)),
      this.rowsOf(prod),
      this.userNames([...parts, ...steps].map((r) => r.checkedBy)),
      this.db().collection('worktasks').find({ incomeId: inc._id, deletedAt: null }, { projection: { status: 1 } }).sort({ createdAt: -1 }).limit(1).toArray(),
    ]);
    const partName = new Map(parts.map((p) => [String(p._id), p.name]));
    const who = (r: { checkedBy?: Types.ObjectId }) => (r.checkedBy ? users.get(String(r.checkedBy)) ?? null : null);
    const sameProduct = idOf(plan.productId) === idOf(inc.productId);
    const copyAt = ms(plan.productRevAtCopy), nowAt = ms(prod?.updatedAt);
    const diff: PlanDiff = prod && sameProduct ? diffRows({ parts, steps }, base) : { changed: false, added: 0, removed: 0, edited: 0 };
    // Э3: факт по шагам (workhours / отметки) и срок позиции по нормам
    const qty = Math.max(1, Number(inc.qty) || 1);
    const [factMap, planLead] = await Promise.all([this.facts.factBySteps(steps), this.facts.planLead(plan, qty)]);
    const shown = steps.filter((s) => names.has(String(s.workTypeId)));
    const factHours = r2(shown.reduce((a, s) => a + (factMap.get(String(s._id)) ?? 0), 0));
    return {
      id: String(plan._id), incomeId: String(plan.incomeId), productId: idOf(inc.productId), productName: prod ? String(prod.name ?? '') : null,
      rev: plan.rev as number, origin: plan.origin as string, launchedAt: plan.launchedAt ?? null,
      parts: parts.map((p) => ({ id: String(p._id), partId: idOf(p.partId), name: p.name, qty: p.qty, checked: !!p.checked, checkedByName: who(p), checkedAt: p.checkedAt ?? null })),
      steps: shown.map((s) => ({
        id: String(s._id), workTypeId: String(s.workTypeId), workTypeName: names.get(String(s.workTypeId))!,
        partRowId: idOf(s.partRowId), partName: s.partRowId ? partName.get(String(s.partRowId)) ?? WHOLE_PRODUCT : WHOLE_PRODUCT,
        hours: s.hours ?? null, note: s.note ?? null, checked: !!s.checked, checkedByName: who(s), checkedAt: s.checkedAt ?? null,
        assigneeId: idOf(s.assigneeId), plan: s.plan ?? null,
        startedAt: s.startedAt ?? null, finishedAt: s.finishedAt ?? null, factHours: factMap.has(String(s._id)) ? factMap.get(String(s._id))! : null,
      })),
      diff,
      fact: { hours: factHours, perUnit: r2(factHours / qty) }, leadDays: planLead,
      // изделие сменили у позиции или изменили после копии — предложить «Взять заново»
      productChangedSinceCopy: !sameProduct || (!!prod && nowAt !== null && (copyAt === null || nowAt > copyAt)),
      productUpdatedAt: prod?.updatedAt ?? null,
      changedAfterLaunch: !!plan.launchedAt && ms(plan.updatedAt)! > ms(plan.launchedAt)!,
      ...(task[0] ? { task: { id: String(task[0]._id), status: task[0].status as string } } : {}),
    };
  }

  private async userNames(ids: unknown[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids.filter(Boolean).map(String))].map((x) => new Types.ObjectId(x));
    if (!uniq.length) return new Map();
    const rows = await this.db().collection('users').find({ _id: { $in: uniq } }, { projection: { displayName: 1, fullName: 1, username: 1 } }).toArray();
    return new Map(rows.map((u) => [String(u._id), String(u.displayName || u.fullName || u.username || '')]));
  }

  /** План позиции (создаётся из изделия при первом открытии). */
  async byIncome(incomeId: string) {
    const inc = await this.income(incomeId);
    return this.present(await this.ensure(inc, true), inc);
  }

  /** Названия частей из справочника: partId без имени → имя из справочника. */
  private async withDictNames(parts: SavePlanDto['parts']): Promise<PartIn[]> {
    const need = parts.filter((p) => p.partId && !p.name?.trim());
    if (!need.length) return parts;
    const rows = await this.db().collection('dict_values').find({ dict: PARTS_DICT, _id: { $in: need.map((p) => new Types.ObjectId(p.partId)) }, deletedAt: null }, { projection: { name: 1 } }).toArray();
    const name = new Map(rows.map((r) => [String(r._id), String(r.name ?? '')]));
    return parts.map((p) => {
      if (!p.partId || p.name?.trim()) return p;
      const n = name.get(p.partId);
      if (!n) throw new BadRequestException('Часть не найдена в справочнике — выберите из списка');
      return { ...p, name: n };
    });
  }

  /** Часть без записи в справочнике: найти по названию или завести (новое имя из позиции попадает в справочник). */
  private async linkDict(parts: PartRow[], session: ClientSession): Promise<PartRow[]> {
    const dict = this.db().collection('dict_values');
    const out: PartRow[] = [];
    for (const p of parts) {
      if (p.partId || p.categoryId) { out.push(p); continue; }
      const esc = p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const hit = await dict.findOne({ dict: PARTS_DICT, deletedAt: null, name: new RegExp(`^\\s*${esc}\\s*$`, 'i') }, { session, projection: { _id: 1 } });
      if (hit) { out.push({ ...p, partId: hit._id as Types.ObjectId }); continue; }
      const now = new Date();
      const ins = await dict.insertOne({ dict: PARTS_DICT, name: p.name, deletedAt: null, createdAt: now, updatedAt: now }, { session });
      out.push({ ...p, partId: ins.insertedId });
    }
    return out;
  }

  /** Записать части и шаги целиком. Версия не совпала — 409. */
  async save(id: string, dto: SavePlanDto, userId?: string) {
    const saved = await withPlanWrite(this.connection, id, async (plan, line, session) => {
      const inc = line as unknown as Income;
      if (plan.rev !== dto.rev) throw new ConflictException('План изменил другой человек — обновите');
      const now = new Date();
      const parts = await this.withDictNames(dto.parts);
      const rows = normalizeRows({ parts, steps: dto.steps }, { parts: plan.parts ?? [], steps: plan.steps ?? [] }, { typeNames: await this.typeNames(dto.steps.map((s) => s.workTypeId)), by: this.by(userId), now, keepLinks: true });
      rows.parts = await this.linkDict(rows.parts, session);
      const res = await this.plans().updateOne({ _id: plan._id, rev: dto.rev }, { $set: { parts: rows.parts, steps: rows.steps, rev: dto.rev + 1, updatedAt: now } }, { session });
      if (!res.matchedCount) throw new ConflictException('План изменил другой человек — обновите');
      return { inc };
    });
    return this.present(await this.findPlan(id), saved.inc);
  }

  /** «Проверено» у части или шага — одним касанием. */
  async check(id: string, dto: CheckDto, userId?: string) {
    const saved = await withPlanWrite(this.connection, id, async (plan, line, session) => {
      const inc = line as unknown as Income;
      const key = dto.kind === 'part' ? 'parts' : 'steps';
      const next = setChecked((plan[key] as Array<PartRow | StepRow>) ?? [], dto.rowId, dto.checked, { by: this.by(userId), now: new Date() });
      if (!next) throw new NotFoundException(dto.kind === 'part' ? 'Части нет в плане' : 'Работы нет в плане');
      await this.plans().updateOne({ _id: plan._id }, { $set: { [key]: next, updatedAt: new Date() }, $inc: { rev: 1 } }, { session });
      return { inc };
    });
    return this.present(await this.findPlan(id), saved.inc);
  }

  /** Перенос плана в изделие (части и маршрут). Изделие менялось после того, как человек его видел, — 409. */
  async applyToProduct(id: string, dto: ApplyToProductDto) {
    const saved = await withPlanWrite(this.connection, id, async (plan, line, session) => {
      const inc = line as unknown as Income;
      if (!inc.productId || idOf(plan.productId) !== idOf(inc.productId)) throw new ConflictException('У позиции нет изделия или оно сменилось — нажмите «Взять заново из изделия»');
      const prod = await this.product(inc.productId);
      if (!prod) throw new NotFoundException('Изделие не найдено');
      const current = (prod.updatedAt as Date | undefined) ?? null;
      if (ms(dto.productUpdatedAt ?? null) !== ms(current)) throw new ConflictException('Изделие изменили после копии — обновите план');
      const { set, unset } = productFields(plan.parts ?? [], plan.steps ?? []);
      const stamp = new Date();
      await applyPlanToProduct(this.db(), prod._id, current, set, unset, stamp, session, prod);
      await this.plans().updateOne({ _id: plan._id }, { $set: { productRevAtCopy: stamp, origin: 'product', updatedAt: stamp }, $inc: { rev: 1 } }, { session });
      return { inc, product: { id: String(prod._id), updatedAt: stamp } };
    });
    return { product: saved.product, plan: await this.present(await this.findPlan(id), saved.inc) };
  }

  /** «Взять заново из изделия»: план пересобирается, отметки «Проверено» берутся из изделия. */
  async resetFromProduct(id: string) {
    const saved = await withPlanWrite(this.connection, id, async (plan, line, session) => {
      const inc = line as unknown as Income;
      const prod = await this.product(inc.productId);
      const rows = await this.rowsOf(prod);
      const now = new Date();
      await this.plans().updateOne({ _id: plan._id }, {
        $set: { ...rows, productId: prod ? prod._id : null, origin: prod ? 'product' : 'manual', productRevAtCopy: prod?.updatedAt ?? null, updatedAt: now },
        $inc: { rev: 1 },
      }, { session });
      return { inc };
    });
    return this.present(await this.findPlan(id), saved.inc);
  }

  /**
   * Маршруты для запуска: по каждой позиции — шаги плана как снимок (`stepId`, `partName`, `hours`) и сколько работ ещё не проверено.
   * Нет плана — создаётся из изделия той же функцией. Пустые планы не попадают в ответ (запуск возьмёт общую работу).
   */
  async forLaunch(incomes: Income[]): Promise<Map<string, { steps: WorkStep[]; unchecked: number; total: number }>> {
    const out = new Map<string, { steps: WorkStep[]; unchecked: number; total: number }>();
    for (const inc of incomes) {
      const plan = await this.ensure(inc);
      const rows = (plan.steps as StepRow[]) ?? [];
      const names = await this.typeNames(rows.map((s) => s.workTypeId));
      const parts = new Map(((plan.parts as PartRow[]) ?? []).map((p) => [String(p._id), p]));
      const live = rows.filter((s) => names.has(String(s.workTypeId)));
      if (!live.length) continue;
      out.set(String(inc._id), {
        total: live.length, unchecked: live.filter((s) => !s.checked).length,
        steps: live.map((s): WorkStep => ({
          workTypeId: s.workTypeId, name: names.get(String(s.workTypeId))!, stepId: s._id,
          partName: parts.get(String(s.partRowId))?.name ?? WHOLE_PRODUCT,
          ...(s.hours !== undefined ? { hours: s.hours } : {}), ...(s.assigneeId ? { assigneeId: s.assigneeId } : {}),
          ...(s.plan ? { plan: { start: s.plan.start, days: Math.max(1, Math.round((s.plan.end.getTime() - s.plan.start.getTime()) / 86_400_000) + 1) } } : {}), ...((s.lineId ?? parts.get(String(s.partRowId))?.lineId) ? { lineId: s.lineId ?? parts.get(String(s.partRowId))?.lineId } : {}), ...(s.note ? { note: s.note } : {}),
        })),
      });
    }
    return out;
  }

  /** Пометить, что по планам позиций создано задание (дальше правки плана задание не меняют). */
  async markLaunched(incomeIds: Types.ObjectId[], session?: ClientSession) {
    if (!incomeIds.length) return;
    const now = new Date();
    await this.plans().updateMany({ incomeId: { $in: incomeIds } }, { $set: { launchedAt: now, updatedAt: now } }, { session });
  }
}
