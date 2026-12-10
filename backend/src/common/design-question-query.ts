import type { mongo } from 'mongoose';

export type OpenDesignQuestion = mongo.Document & { task: { seq: number; title?: string; assigneeId?: unknown } };

/** Родитель должен существовать и быть доступен до подсчёта и ограничения списка. */
export function openDesignQuestionStages(): mongo.Document[] {
  return [
    { $match: { needsAnswer: true, deletedAt: null } },
    { $lookup: { from: 'designtasks', localField: 'taskId', foreignField: '_id', as: 'task' } },
    { $unwind: '$task' },
    { $match: { 'task.deletedAt': null } },
  ];
}
