import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { ClientSession, Model, Types } from 'mongoose';
import { ClientError, ClientErrorDocument, CLIENT_ERROR_TTL_DAYS, RECEIPT_INDEX } from './client-error.schema';
import { CreateClientErrorDto, CreateClientErrorEventDto } from './dto/create-client-error.dto';
import { ExceptionJournalService, type PendingCase, prepareCase } from './exception-journal.service';
import { REASONS } from './dto/exception.dto';

/** Не больше стольких записей в минуту от одного пользователя; сверх — молча мимо. */
export const CLIENT_ERROR_LIMIT_PER_MIN = 20;
const WINDOW_MS = 60_000;
const receiptTransaction = { readConcern: { level: 'snapshot' as const }, writeConcern: { w: 'majority' as const, j: true, wtimeoutMS: 5000 } };
/** Сколько групп отдаёт top. */
const TOP_LIMIT = 100;

/** Числа, ObjectId, uuid и длинные hex → «#», чтобы одна ошибка с разными id попадала в одну группу. */
export function normalizeForSig(s: string | undefined): string {
  return (s ?? '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#')
    .replace(/\b[0-9a-f]{12,}\b/gi, '#')
    .replace(/\d+/g, '#')
    .trim();
}

/**
 * Вырезать query/hash-параметры из каждого адреса в строке: «/api/x?search=…», «#stock?search=…»,
 * «api.js?v=3:10:5» → «api.js:10:5» (номер строки стека сохраняется). «?» без продолжения (конец фразы) не трогаем.
 */
export function stripQuery(s: string): string {
  // параметры (есть «=») — до конца строки/кавычки, иначе незакодированный пробел оставил бы хвост поиска («?search=мой секрет»);
  // номер строки стека в конце сохраняем
  s = s.replace(/\?[^\s'"?]*=[^\n'"]*?((?::\d+){1,2}\)?)?(?=['"\n]|$)/g, '$1');
  return s.replace(/\?(?=[^\s)'"])[^\s)'"]*?((?::\d+){1,2})?(?=[\s)'"]|$)/g, '$1');
}

/** Похожее на секрет → «***»: Bearer …, kppd_…, JWT (a.b.c), длинные hex/base64 (от 32 символов, буквы и цифры). */
export function maskSecrets(s: string): string {
  return s
    .replace(/Bearer\s+[^\s'",;)]+/gi, 'Bearer ***')
    .replace(/kppd_[A-Za-z0-9_-]+/g, '***')
    .replace(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '***')
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) && !m.includes('//') ? '***' : m));
}

/**
 * Сервер сам чистит отчёт (клиенту не доверяем): без параметров адресов и токенов —
 * ни в `clienterrors`, ни в журнал сервера.
 */
export function sanitizeClientError(dto: CreateClientErrorDto): CreateClientErrorDto {
  const clean = (v?: string) => (typeof v === 'string' ? maskSecrets(stripQuery(v)) : v);
  return {
    ...dto,
    message: clean(dto.message) ?? '',
    name: clean(dto.name),
    stack: clean(dto.stack),
    section: clean(dto.section),
    action: clean(dto.action),
    url: clean(dto.url),
    version: clean(dto.version),
    ua: typeof dto.ua === 'string' ? maskSecrets(dto.ua) : dto.ua,
  };
}

/** sig = хэш name + message (без чисел/id) + section + url. */
export function clientErrorSig(e: Pick<CreateClientErrorDto, 'name' | 'message' | 'section' | 'url'>): string {
  const src = [e.name ?? '', normalizeForSig(e.message), e.section ?? '', normalizeForSig(e.url)].join('|');
  return createHash('sha1').update(src).digest('hex').slice(0, 16);
}

export interface ClientErrorTopItem {
  sig: string;
  count: number;
  users: number;
  lastAt: Date;
  message: string;
  name?: string;
  section?: string;
  action?: string;
  url?: string;
  status?: number;
  version?: string;
  sampleStack?: string;
  /** action|background|…|integration — integration = лог ИИ/скрипта */
  kind?: string;
}

@Injectable()
export class ClientErrorsService {
  private readonly logger = new Logger('ClientErrors');
  /** Окно лимита по пользователю: начало минуты и счёт. В памяти процесса (один экземпляр backend). */
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly pending = new Map<string, { fingerprint?: string; result: Promise<boolean> }>();

  constructor(@InjectModel(ClientError.name) private readonly model: Model<ClientErrorDocument>, private readonly journal: ExceptionJournalService) {}

  /** true — можно записать; false — лимит минуты исчерпан. */
  allow(userId: string, now = Date.now()): boolean {
    if (this.windows.size > 5000) {
      for (const [k, w] of this.windows) if (now - w.start >= WINDOW_MS) this.windows.delete(k);
    }
    const w = this.windows.get(userId);
    if (!w || now - w.start >= WINDOW_MS) {
      this.windows.set(userId, { start: now, count: 1 });
      return true;
    }
    if (w.count >= CLIENT_ERROR_LIMIT_PER_MIN) return false;
    w.count += 1;
    return true;
  }

  /** true — событие сохранено, в том числе при повторной доставке с UUID. */
  async record(raw: CreateClientErrorDto & Partial<CreateClientErrorEventDto>, user: { id: string; role?: string }, host?: string): Promise<boolean> {
    if (raw.eventId === undefined) {
      if (!this.allow(user.id)) return false;
      await this.insert(raw, user);
      return true;
    }
    const eventId = raw.eventId.toLowerCase();
    const entry = raw.exception && prepareCase(eventId, user.id, raw.exception, host);
    const key = user.id + '/' + eventId;
    const pending = this.pending.get(key);
    if (pending) {
      if (entry && !pending.fingerprint) {
        if (!await pending.result) return false;
        return this.record(raw, user, host);
      }
      if (entry && pending.fingerprint !== entry.fingerprint) throw new ConflictException('Этот UUID уже используется другим событием.');
      return pending.result;
    }
    const result = this.recordEvent({ ...raw, eventId }, user, entry);
    this.pending.set(key, { result, fingerprint: entry?.fingerprint });
    try {
      return await result;
    } finally {
      this.pending.delete(key);
    }
  }

  private async verifyReceiptIndex(): Promise<void> {
    const indexes = await this.model.collection.indexes().catch(() => []);
    const index = indexes.find(i => i.name === RECEIPT_INDEX.options.name);
    if (index?.unique !== true || index.hidden || index.sparse || index.expireAfterSeconds !== undefined ||
        (index.collation && index.collation.locale !== 'simple') || !isDeepStrictEqual(index.key, RECEIPT_INDEX.keys) ||
        !isDeepStrictEqual(index.partialFilterExpression, RECEIPT_INDEX.options.partialFilterExpression)) {
      throw new ServiceUnavailableException('Индекс событий ещё не подготовлен');
    }
  }

  private async recordEvent(raw: CreateClientErrorDto & { eventId: string }, user: { id: string; role?: string }, entry?: PendingCase): Promise<boolean> {
    await this.verifyReceiptIndex();
    const ownerEvent = { userId: new Types.ObjectId(user.id), eventId: raw.eventId };
    const exists = () => this.model.exists(ownerEvent).hint(RECEIPT_INDEX.options.name).readConcern('linearizable').maxTimeMS(5000).exec();
    // Незакрытая карточка может пережить 30-дневную запись телеметрии.
    if (entry && await this.journal.replay(entry)) return true;
    const replay = async () => {
      if (!await exists()) return false;
      if (entry && !await this.journal.replay(entry)) await this.attachExisting(entry, raw);
      return true;
    };
    if (await replay()) return true;
    if (!this.allow(user.id)) return false;
    const window = this.windows.get(user.id)!;
    try {
      if (entry) {
        // Для явного исключения статистика и карточка используют только закрытый словарь.
        const stage = entry.context.stage;
        const intake = ['pult', 'model'].includes(entry.context.source) && Boolean(entry.context.arrivalId);
        const action = intake ? ({ extract: 'extracting', validate: 'validating', model: 'proposing' } as Record<string, string>)[stage] ?? stage : stage;
        const report = { eventId: raw.eventId, kind: raw.kind, message: REASONS[entry.context.code], action,
          name: entry.context.code, section: intake ? 'document-intake' : entry.context.source, version: entry.context.programVersion };
        await this.model.db.transaction(async session => {
          await this.insert(report, user, session, entry.fingerprint);
          await this.journal.record(entry, session);
        }, receiptTransaction);
      } else {
        await this.insert(raw, user);
      }
    } catch (error) {
      window.count--;
      const e = error as { code?: number; keyPattern?: Record<string, number> };
      if (e.code === 11000 && (isDeepStrictEqual(e.keyPattern, RECEIPT_INDEX.keys) ||
          (entry && isDeepStrictEqual(e.keyPattern, { _id: 1 }))) && await replay()) return true;
      throw error;
    }
    return true;
  }

  /** Предыдущая версия /events могла подтвердить только телеметрию. Сверяем исходный отчёт до привязки. */
  private async attachExisting(entry: PendingCase, raw: CreateClientErrorDto) {
    const incoming = sanitizeClientError(raw);
    await this.model.db.transaction(async session => {
      if (await this.journal.replay(entry, session)) return;
      const previous = await this.model.findOne({ userId: entry.owner, eventId: entry.eventId }).session(session).lean().exec();
      if (!previous) throw new ServiceUnavailableException('Перечитайте квитанцию события после истечения срока хранения.');
      if (previous.caseFingerprint) throw new ConflictException('Ранее созданная карточка больше не доступна для подтверждения.');
      const matches = previous.kind === incoming.kind && previous.message === incoming.message && previous.sig === clientErrorSig(incoming);
      if (!matches) throw new ConflictException('Этот UUID принят для другого события.');
      await this.model.updateOne({ _id: previous._id }, { $set: { caseFingerprint: entry.fingerprint } }, { session }).exec();
      await this.journal.record(entry, session, previous.createdAt);
    }, receiptTransaction);
  }

  private async insert(raw: CreateClientErrorDto & { eventId?: string }, user: { id: string; role?: string }, session?: ClientSession, caseFingerprint?: string): Promise<void> {
    const dto = sanitizeClientError(raw);
    const sig = clientErrorSig(dto);
    const oneLine = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim();
    const doc = {
      ...dto,
      sig,
      userId: new Types.ObjectId(user.id),
      role: user.role,
      ...(caseFingerprint ? { caseFingerprint } : {}),
    };
    if (session) {
      await this.model.create([doc], { session });
    } else if (raw.eventId) {
      await this.model.create([doc], { writeConcern: receiptTransaction.writeConcern });
    } else {
      await this.model.create(doc);
    }
    if (!session) this.logger.warn(`[client-error] ${sig} ${oneLine(dto.section) || '-'} ${oneLine(dto.message)}`);
  }

  /** Группы ошибок за последние `hours` часов, при необходимости по одной версии. */
  async top(hoursRaw?: string, version?: string): Promise<{ items: ClientErrorTopItem[]; version?: string }> {
    const h = parseInt(String(hoursRaw ?? ''), 10);
    const hours = Number.isFinite(h) && h > 0 ? Math.min(h, CLIENT_ERROR_TTL_DAYS * 24) : 24;
    const since = new Date(Date.now() - hours * 3600_000);
    const items = await this.model
      .aggregate<ClientErrorTopItem>([
        { $match: { createdAt: { $gte: since }, ...(version === undefined ? {} : { version }) } },
        { $sort: { createdAt: -1 } },
        {
          $group: {
            _id: '$sig',
            count: { $sum: 1 },
            users: { $addToSet: '$userId' },
            lastAt: { $first: '$createdAt' },
            message: { $first: '$message' },
            name: { $first: '$name' },
            section: { $first: '$section' },
            action: { $first: '$action' },
            url: { $first: '$url' },
            status: { $first: '$status' },
            version: { $first: '$version' },
            sampleStack: { $first: '$stack' },
            kind: { $first: '$kind' },
          },
        },
        { $sort: { count: -1, lastAt: -1 } },
        { $limit: TOP_LIMIT },
        {
          $project: {
            _id: 0,
            sig: '$_id',
            count: 1,
            users: { $size: '$users' },
            lastAt: 1,
            message: 1,
            name: 1,
            section: 1,
            action: 1,
            url: 1,
            status: 1,
            version: 1,
            sampleStack: 1,
            kind: 1,
          },
        },
      ])
      .exec();
    return version === undefined ? { items } : { items, version };
  }
}
