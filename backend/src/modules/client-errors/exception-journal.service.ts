import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { ClientSession, FilterQuery, Model, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { ClientException } from './client-exception.schema';
import { CLIENT_ERROR_TTL_DAYS } from './client-error.schema';
import { ExceptionContextDto, ExceptionQuery, REASONS, ResolveExceptionDto } from './dto/exception.dto';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const conflict = () => new ConflictException('Состояние изменилось. Обновите журнал и сверьте случай.');
const durable = { w: 'majority' as const, j: true, wtimeoutMS: 5000 };
const PAGE = 50;

/** Имя входящего Host само по себе не устанавливает контур. Без серверной настройки ссылка скрыта. */
function materialContour(host?: string): string | undefined {
  const configured = process.env.KPPDF_PUBLIC_ORIGIN ?? process.env.PUBLIC_BASE_URL;
  if (!configured || !host) return;
  try {
    const url = new URL(configured);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        url.host.toLowerCase() !== host.toLowerCase()) return;
    return digest(url.origin + url.pathname.replace(/\/$/, ''));
  } catch { return; }
}

export function prepareCase(eventId: string, owner: string, input: ExceptionContextDto, host?: string) {
  if (Boolean(input.batchId) !== Boolean(input.arrivalId) ||
      (input.source === 'web' && (input.batchId || input.arrivalId)) ||
      (input.source === 'web' && (input.stage !== 'ui' || input.code !== 'WEB_ACTION_FAILED')) ||
      (input.source !== 'web' && (input.stage === 'ui' || input.code === 'WEB_ACTION_FAILED'))) {
    throw new BadRequestException('Сверьте источник, этап и идентификаторы документа.');
  }
  const context = {
    source: input.source, stage: input.stage, code: input.code, attempts: input.attempts,
    operationId: input.operationId?.toLowerCase(), batchId: input.batchId?.toLowerCase(), arrivalId: input.arrivalId?.toLowerCase(),
    programVersion: input.programVersion, rulesVersion: input.rulesVersion, modelVersion: input.modelVersion,
  };
  return { _id: digest(owner + '/' + eventId), owner: new Types.ObjectId(owner), eventId, context,
    fingerprint: digest(JSON.stringify(context)), contour: input.arrivalId ? materialContour(host) : undefined };
}
export type PendingCase = ReturnType<typeof prepareCase>;

@Injectable()
export class ExceptionJournalService {
  constructor(@InjectModel(ClientException.name) private readonly cases: Model<ClientException>) {}

  async replay(entry: PendingCase, session?: ClientSession) {
    const query = this.cases.findById(entry._id).select('fingerprint');
    if (session) query.session(session);
    else query.readConcern('linearizable').maxTimeMS(5000);
    const prior = await query.lean().exec();
    if (!prior) return false;
    if (prior.fingerprint !== entry.fingerprint) throw conflict();
    return true;
  }

  private async assertRetention() {
    const indexes = await this.cases.collection.indexes().catch(() => []);
    if (!indexes.some(i => i.key.expiresAt === 1 && Object.keys(i.key).length === 1 &&
      i.expireAfterSeconds === 0 && !i.partialFilterExpression)) {
      throw new ServiceUnavailableException('Индекс срока хранения журнала ещё не подготовлен.');
    }
  }

  async record(entry: PendingCase, session: ClientSession, createdAt = new Date()) {
    await this.assertRetention();
    // Обычный save подставляет текущее время через auditPlugin. При восстановлении оставляем время исходного события.
    await this.cases.insertMany([{ ...entry, status: 'open', revision: 1, createdAt }], { session });
  }

  private present(row: ClientException, actor: AuthenticatedUser, host?: string) {
    const c = row.context;
    const material = c.arrivalId && row.contour && row.contour === materialContour(host) && String(row.owner) === actor.id
      ? { kind: 'pult-arrival', batchId: c.batchId, arrivalId: c.arrivalId } : undefined;
    return { id: row._id, eventId: row.eventId, ...c, reason: REASONS[c.code], status: row.status, revision: row.revision,
      createdAt: row.createdAt, material, decision: row.decision };
  }

  async list(query: ExceptionQuery, actor: AuthenticatedUser, host?: string) {
    if (actor.keyScope) throw new ForbiddenException('Журнал доступен сотруднику после входа.');
    const filter: FilterQuery<ClientException> = {};
    if (actor.role !== 'admin' && !actor.isOwner) filter.owner = new Types.ObjectId(actor.id);
    if (query.source) filter['context.source'] = query.source;
    if (query.status) filter.status = query.status;
    if (query.before) {
      const [ms, id] = query.before.split(':');
      const at = new Date(Number(ms));
      filter.$or = [{ createdAt: { $lt: at } }, { createdAt: at, _id: { $lt: id } }];
    }
    const rows = await this.cases.find(filter).sort({ createdAt: -1, _id: -1 }).limit(PAGE + 1).lean().exec();
    const items = rows.slice(0, PAGE).map(row => this.present(row, actor, host));
    const last = items.at(-1);
    return { items, nextCursor: rows.length > PAGE && last ? last.createdAt.getTime() + ':' + last.id : null };
  }

  async resolve(id: string, input: ResolveExceptionDto, actor: AuthenticatedUser, host?: string) {
    if (actor.keyScope || (actor.role !== 'admin' && !actor.isOwner)) throw new ForbiddenException('Решение принимает администратор после входа.');
    if (!/^[a-f0-9]{64}$/.test(id)) throw new BadRequestException('Некорректный идентификатор случая.');
    await this.assertRetention();
    const now = new Date();
    const decision = { ...input, requestId: input.requestId.toLowerCase(), actor: actor.id, at: now };
    const result = await this.cases.findOneAndUpdate({ _id: id, status: 'open', revision: input.expectedRevision }, {
      $set: { status: 'resolved', decision, expiresAt: new Date(now.getTime() + CLIENT_ERROR_TTL_DAYS * 86400000) }, $inc: { revision: 1 },
    }, { new: true, writeConcern: durable }).lean().exec();
    if (result) return this.present(result, actor, host);
    const prior = await this.cases.findById(id).readConcern('linearizable').maxTimeMS(5000).lean().exec();
    if (!prior) throw new NotFoundException('Случай не найден.');
    const d = prior.decision;
    if (!d || d.actor !== actor.id || d.requestId !== decision.requestId || d.expectedRevision !== input.expectedRevision ||
        d.reasonCode !== input.reasonCode || d.expectedResult !== input.expectedResult) throw conflict();
    return this.present(prior, actor, host);
  }
}
