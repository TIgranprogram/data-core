import { Types } from 'mongoose';
import { DesignNoteService } from './design-note.service';

type Row = Record<string, unknown>;

describe('DesignNoteService · открытые вопросы', () => {
  it('пагинация и число вопросов используют живую родительскую задачу и её текущий заказ', async () => {
    const taskId = new Types.ObjectId(), orderId = new Types.ObjectId();
    const question = { _id: new Types.ObjectId(), taskId, kind: 'question', needsAnswer: true, text: 'Цвет?', orderId: null };
    const task = { _id: taskId, orderId, seq: 17, deletedAt: null as Date | null };
    const count = jest.fn(async () => 2);
    const model = {
      find: () => {
        const chain = { sort: () => chain, skip: () => chain, limit: () => chain, lean: () => chain, exec: async () => [question] };
        return chain;
      },
      countDocuments: () => ({ exec: count }),
    };
    const aggregate = jest.fn((pipeline: Row[]) => ({ toArray: async () => {
      expect(pipeline).toEqual([
        { $match: { needsAnswer: true, deletedAt: null } },
        { $lookup: { from: 'designtasks', localField: 'taskId', foreignField: '_id', as: 'task' } },
        { $unwind: '$task' },
        { $match: { 'task.deletedAt': null } },
        { $match: { 'task.orderId': orderId } },
        { $facet: { items: [{ $sort: { createdAt: 1, _id: 1 } }, { $skip: 0 }, { $limit: 1 }], total: [{ $count: 'n' }] } },
      ]);
      return task.deletedAt ? [{ items: [], total: [] }] : [{ items: [{ ...question, task }], total: [{ n: 1 }] }];
    } }));
    const connection = { db: { collection: () => ({ find: () => ({ toArray: async () => [task] }), aggregate }) } };
    const svc = new DesignNoteService(connection as never, model as never, {} as never);
    const query = { orderId: String(orderId), limit: 1 };
    expect(await svc.openQuestions(query)).toMatchObject({ total: 1, items: [{ taskId: String(taskId), taskCode: 'D-17' }] });
    task.deletedAt = new Date();
    expect(await svc.openQuestions(query)).toMatchObject({ total: 0, items: [] });
    task.deletedAt = null;
    expect(await svc.openQuestions(query)).toMatchObject({ total: 1, items: [{ id: String(question._id) }] });
    expect(count).not.toHaveBeenCalled();
  });
});
