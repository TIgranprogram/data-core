import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ClientSession, mongo, Types } from 'mongoose';
import { oid } from '../../common/list-query';

type Db = mongo.Db;
type Snapshot = { start: string; end: string; assigneeId: string | null; automatic: boolean };
const selection = (planId: Types.ObjectId, stepId: string) => ({
  entityType: 'OrderLinePlan', entityId: planId, action: 'orderlineplan.step',
  $or: [{ 'details.meta.stepId': stepId }, { 'details.after.bar.stepId': stepId }],
});

export const stepSnapshot = (bar: Omit<Snapshot, 'automatic'>, automatic: boolean): Snapshot =>
  ({ start: bar.start, end: bar.end, assigneeId: bar.assigneeId, automatic });

export function moveFields(before: Snapshot, after: Snapshot) {
  const dates = before.start !== after.start || before.end !== after.end || before.automatic !== after.automatic;
  return [...(dates ? ['dates'] : []), ...(before.assigneeId !== after.assigneeId ? ['assigneeId'] : [])];
}

export async function stepHistory(db: Db, plan: string, step: string, before?: string) {
  const id = oid(plan, 'плана'), stepId = oid(step, 'шага');
  if (!await db.collection('orderlineplans').findOne({ _id:id, deletedAt:null, 'steps._id':stepId }, { projection:{_id:1} })) {
    throw new NotFoundException('Шаг не найден');
  }
  const filter = { ...selection(id, String(stepId)), 'details.meta.fields': { $ne: [] },
    ...(before ? { _id: { $lt: oid(before, 'записи истории') } } : {}) };
  const rows = await db.collection('auditlogs').find(filter, { projection:{
    createdAt:1, userName:1, 'details.before':1, 'details.meta.fields':1, 'details.after.bar':1, 'details.after.automatic':1,
  } }).sort({_id:-1}).limit(31).toArray();
  const items = rows.slice(0,30).map(row => {
    const b = row.details?.after?.bar, prior = row.details?.before;
    return { id:String(row._id), at:row.createdAt, author:row.userName || null,
      before:prior && typeof prior.automatic === 'boolean' ? stepSnapshot(prior, prior.automatic) : null,
      after:b ? { start:b.start, end:b.end, assigneeId:b.assigneeId ?? null,
        automatic:row.details?.after?.automatic ?? null } : null, fields:row.details?.meta?.fields ?? [] };
  });
  return { items, next:rows.length > 30 ? items[items.length-1].id : null };
}

export async function restoreStepInput(db: Db, planId: Types.ObjectId, stepId: string, eventId: string, session: ClientSession) {
  const row = await db.collection('auditlogs').findOne({ ...selection(planId, stepId), _id:oid(eventId, 'записи истории') }, { session });
  if (!row) throw new NotFoundException('Запись истории этого шага не найдена');
  const previous = row.details?.before as Snapshot | undefined;
  const fields: string[] = row.details?.meta?.fields ?? [];
  if (!previous || !fields.length) throw new BadRequestException('Прежние значения этой записи неизвестны');
  return {
    ...(fields.includes('assigneeId') ? { assigneeId:previous.assigneeId } : {}),
    ...(fields.includes('dates') && !previous.automatic ? { start:previous.start, end:previous.end } : {}),
    autoPlan:fields.includes('dates') && previous.automatic,
  };
}
