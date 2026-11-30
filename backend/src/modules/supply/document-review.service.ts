import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { FilterQuery, Model, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { escapeRe } from '../../common/list-query';
import { CreateReviewCase, ReviewCaseQuery, ReviewCaseView, ReviewHistoryList, ReviewPageQuery, ReviewRouteReceipt, RouteReviewCases } from './document-review.dto';
import { DocumentReviewCase, DocumentReviewDecision } from './document-review.schema';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const durable = { w: 'majority' as const, j: true, wtimeoutMS: 5000 };
const duplicateKey = (error: unknown) => (error as {code?:number} | null)?.code === 11000;
const changed = () => new ConflictException('Состав или версия карточек изменились. Обновите список и повторите выбор.');
const scope = (actor: AuthenticatedUser) => actor.role === 'admin' || actor.isOwner ? {} : { owner: actor.id };

function present(row: DocumentReviewCase): ReviewCaseView {
  const { revision, source, sourceKey, kind, reason, supplier, order, number, date, note } = row;
  return { id: String(row._id), revision, source, sourceKey, sourceGroups:row.sourceGroups, kind, reason, supplier, order, number, date, note };
}

@Injectable()
export class DocumentReviewService {
  constructor(
    @InjectModel(DocumentReviewCase.name) private readonly cases: Model<DocumentReviewCase>,
    @InjectModel(DocumentReviewDecision.name) private readonly decisions: Model<DocumentReviewDecision>,
  ) {}

  async receive(input: CreateReviewCase, actor: AuthenticatedUser) {
    const { source, sourceKey, kind, reason, supplier, order, number, date } = input;
    if (input.sourceGroups && source !== 'max') throw new BadRequestException('Группы MAX можно указать только для поступления из MAX.');
    const fields = { source, sourceKey, kind, reason, supplier, order, number, date };
    const initialHash = hash(fields);
    const _id = new Types.ObjectId(hash([actor.id, source, sourceKey]).slice(0, 24));
    try {
      const [row] = await this.cases.create([{ ...fields, _id, owner: actor.id, revision: 1, initialHash, sourceGroups:input.sourceGroups }], { writeConcern: durable });
      return present(row);
    } catch (error) {
      if (!duplicateKey(error)) throw error;
      const prior = await this.cases.findOne({ _id, owner: actor.id, source, sourceKey }).readConcern('linearizable').maxTimeMS(5000).lean();
      if (!prior || prior.initialHash !== initialHash) throw new ConflictException('Под этим ключом уже зарегистрированы другие данные документа.');
      if (input.sourceGroups?.some(group => !prior.sourceGroups?.includes(group))) {
        const updated = await this.cases.findOneAndUpdate({ _id, owner: actor.id, initialHash }, {
          $addToSet: { sourceGroups: { $each:input.sourceGroups } },
        }, { new:true, writeConcern:durable }).lean().orFail();
        return present(updated);
      }
      return present(prior);
    }
  }

  async list(query: ReviewCaseQuery, actor: AuthenticatedUser) {
    const { reason, source, supplier, order, page = 1, limit = 50 } = query;
    const filter: FilterQuery<DocumentReviewCase> = { ...scope(actor) };
    if (reason) filter.reason = reason;
    if (source) filter.source = source;
    if (query.sourceGroup) filter.sourceGroups = query.sourceGroup;
    if (supplier) filter.supplier = new RegExp(escapeRe(supplier), 'i');
    if (order) filter.order = new RegExp(escapeRe(order), 'i');
    const [rows, total] = await Promise.all([
      this.cases.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.cases.countDocuments(filter),
    ]);
    return { items: rows.map(present), total, page, limit };
  }

  async route(input: RouteReviewCases, actor: AuthenticatedUser): Promise<ReviewRouteReceipt> {
    const { reason, note } = input;
    const requestId = input.requestId.toLowerCase();
    // Один порядок захвата при пересечении пачек. Повтор того же выбора допускает другой порядок строк.
    const selection = input.items.map(({ id, revision }) => ({ id: id.toLowerCase(), revision })).sort((a, b) => a.id.localeCompare(b.id));
    const requestHash = hash({ selection, reason, note });
    const receiptId = hash([actor.id, requestId]);
    const replay = (row: DocumentReviewDecision) => {
      if (row.requestHash !== requestHash) throw new ConflictException('Ключ решения уже использован для другой команды.');
      return { requestId, items: row.items.map(({ id, revision, reason }) => ({ id, revision, reason })) };
    };
    try {
      return await this.cases.db.transaction(async session => {
        const prior = await this.decisions.findById(receiptId).session(session).lean();
        if (prior) return replay(prior);
        const items: DocumentReviewDecision['items'] = [];
        for (const { id, revision } of selection) {
          const before = await this.cases.findOneAndUpdate({ _id: id, ...scope(actor), revision }, {
            $set: { reason, note }, $inc: { revision: 1 },
          }, { session, new: false }).select('reason').lean();
          if (!before) throw changed();
          items.push({ id, revision: revision + 1, reason, previousReason: before.reason });
        }
        const [decision] = await this.decisions.create([{ _id: receiptId, actor: actor.id, actorName: actor.username, requestId, requestHash, note, items }], { session });
        return replay(decision);
      }, { readConcern: { level: 'snapshot' }, writeConcern: durable });
    } catch (error) {
      if (!duplicateKey(error)) throw error;
      const winner = await this.decisions.findById(receiptId).readConcern('linearizable').maxTimeMS(5000).lean();
      if (!winner) throw error;
      return replay(winner);
    }
  }

  async history(id: string, { page = 1, limit = 50 }: ReviewPageQuery, actor: AuthenticatedUser): Promise<ReviewHistoryList> {
    if (!Types.ObjectId.isValid(id) || !await this.cases.exists({ _id: id, ...scope(actor) })) throw new NotFoundException('Карточка разбора недоступна.');
    const filter = { 'items.id': id.toLowerCase() };
    const [rows, total] = await Promise.all([
      this.decisions.find(filter).select('createdAt actor actorName note items.$').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.decisions.countDocuments(filter),
    ]);
    return { items: rows.map(row => {
      const [{ previousReason, reason, revision }] = row.items;
      return { changedAt: row.createdAt, by: row.actorName ?? row.actor, previousReason, reason, revision, note: row.note };
    }), total, page, limit };
  }
}
