import { AI_EXPIRE_DAYS, DAY, hashOf } from './question.rules';
import { dupDictCandidates, dupPartnerCandidates, errorCandidates, fillCandidate, snapshotGapCandidate, type ErrorTop, SOURCE_BATCH } from './question.sources';
import type { QuestionStore } from './question.store';
import type { Candidate, DictCheckCache, QuestionDoc, RecheckResult } from './question.types';

export interface DailyDeps {
  fill: () => Promise<{ total: number; groups: Array<{ key: string; title: string; count: number }> }>;
  errorsTop: () => Promise<ErrorTop[]>;
}

export const LEASE_NOTE = 'Действие не завершилось: сервер перезапускался или связь прервалась. Проверьте данные и повторите вручную.';

/**
 * Часто и дёшево (раз в минуту): отложенные просыпаются, «ждёт помощника» возвращается человеку,
 * зависшее «выполняется» проверяется заново — проблема ушла значит сделано, иначе сбой.
 */
export async function runHousekeeping(st: QuestionStore, now: Date) {
  const col = st.questions();
  const out = { woke: 0, returned: 0, leases: 0 };
  for (const q of await col.find({ status: 'snoozed', snoozeUntil: { $lte: now } }).toArray()) {
    if ((await col.updateOne({ _id: q._id, status: 'snoozed' }, { $set: { status: 'open', snoozeUntil: null } })).matchedCount) { out.woke++; await st.log(q, 'woke', 'system', 'snoozed', 'open', 'Срок откладывания вышел', undefined, now); }
  }
  for (const q of await col.find({ status: 'waiting_agent', waitUntil: { $lte: now } }).toArray()) {
    if ((await col.updateOne({ _id: q._id, status: 'waiting_agent' }, { $set: { status: 'open', waitUntil: null } })).matchedCount) { out.returned++; await st.log(q, 'returned', 'system', 'waiting_agent', 'open', 'Помощник не ответил за неделю: вопрос вернулся человеку', undefined, now); }
  }
  for (const q of await col.find({ status: 'executing', 'exec.leaseUntil': { $lt: now } }).toArray()) {
    const re = await st.recheck(q);
    out.leases++;
    if (re && !re.still) await st.close(q, 'done', 'executed', 'system', 'Действие было выполнено (проверка после зависания)', { 'exec.state': 'done', 'exec.leaseUntil': null }, now).catch(() => undefined);
    else await st.close(q, 'failed', 'lease', 'system', LEASE_NOTE, { 'exec.state': 'failed', 'exec.leaseUntil': null, 'exec.error': LEASE_NOTE }, now).catch(() => undefined);
  }
  return out;
}

async function safely<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn(); } catch { return fallback; }
}

async function resolveGone(st: QuestionStore, q: QuestionDoc, re: RecheckResult, now: Date) {
  // Старая группа могла разделиться. Не теряем настоящие совпадения даже при лимите суточного сбора.
  for (const candidate of re.replacements ?? []) await st.upsert(candidate, now, { sameDayOnce: true });
  const reason = re.replacements?.length ? 'Состав группы изменился. Оставшиеся совпадения проверяются отдельно.'
    : q.type === 'dup_dicts' ? 'Повтор в одной области справочника не подтвердился. Записи сохранены.' : 'Проверка больше не выявляет эту проблему';
  await st.close(q, 'resolved_auto', 'gone', 'system', reason, {}, now);
}

/** Уже открытые замечания на пишущем узле. Обновление сводки не меняет счётчик встреч.
 * Недоступный источник не доказывает, что проблема устранена. */
export async function refreshDataQuestions(st: QuestionStore, fill: DailyDeps['fill'], now: Date) {
  const col = st.questions();
  const rows = await col.find({ active: true, 'source.kind': 'system', status: 'open', type: { $in: ['dup_dicts', 'fill_audit'] } }).toArray();
  const cache: DictCheckCache = new Map();
  const refresh = async (q: QuestionDoc) => {
    let c: Candidate | null;
    if (q.type === 'dup_dicts') {
      const re = await st.recheck(q, cache);
      if (!re) throw new Error('Проверка справочника недоступна');
      if (!re.still) return resolveGone(st, q, re, now);
      if (!re.current) return;
      c = re.current;
    } else c = fillCandidate(await fill());
    if (!c) {
      await st.close(q, 'resolved_auto', 'gone', 'system', 'Все группы заполнены', {}, now);
    } else {
      const evidenceHash = hashOf(c.evidence);
      if (q.what !== c.what || q.need !== c.need || q.advice !== c.advice || q.evidenceHash !== evidenceHash) {
        await col.updateOne({ _id: q._id, status: q.status, evidenceHash: q.evidenceHash },
          { $set: { what: c.what, need: c.need, advice: c.advice, evidenceHash } });
      }
    }
  };
  const errors: string[] = [];
  for (const q of rows) {
    try { await refresh(q); } catch { errors.push(String(q._id)); }
  }
  if (errors.length) throw new Error(`Не удалось сверить вопросы: ${errors.join(', ')}`);
}

/** Раз в сутки (вместе со снимком дня): сбор → проверка → срок → истечение. Повтор в тот же день ничего не накручивает. */
export async function runDaily(st: QuestionStore, deps: DailyDeps, now: Date) {
  const res = { housekeeping: await runHousekeeping(st, now), collected: 0, created: 0, resolved: 0, expired: 0, escalated: 0 };
  const cands: Candidate[] = [];
  const fill = await safely(() => deps.fill(), null);
  const fc = fill && fillCandidate(fill);
  if (fc) cands.push(fc);
  cands.push(...(await safely(async () => errorCandidates(st.db, await deps.errorsTop(), now), [] as Candidate[])));
  const gap = await safely(() => snapshotGapCandidate(st.db, now), null);
  if (gap) cands.push(gap);
  cands.push(...(await safely(() => dupPartnerCandidates(st.db), [] as Candidate[])));
  const cache: DictCheckCache = new Map();
  cands.push(...(await safely(() => dupDictCandidates(st.db, cache), [] as Candidate[])));
  for (const c of cands.slice(0, SOURCE_BATCH * 4)) {
    const r = await safely(() => st.upsert(c, now, { sameDayOnce: true }), null);
    if (r) { res.collected++; if (r.created) res.created++; }
  }

  const col = st.questions();
  for (const q of await col.find({ status: { $in: ['open', 'failed', 'waiting_agent', 'snoozed'] } }).toArray()) {
    const re = await st.recheck(q, cache);
    if (re && !re.still) {
      if (await safely(async () => { await resolveGone(st, q, re, now); return true; }, false)) res.resolved++;
      continue;
    }
    // ИИ-вопрос без ответа дольше месяца истекает сам; вопросы из данных сайта — никогда
    if (q.source.kind === 'ai' && q.status === 'open' && !q.decision && now.getTime() - q.seen.first.getTime() > AI_EXPIRE_DAYS * DAY) {
      await safely(() => st.close(q, 'expired', 'expired', 'system', `Без ответа больше ${AI_EXPIRE_DAYS} дней`, {}, now), undefined);
      res.expired++;
    }
  }
  res.escalated = await safely(() => st.escalateOverdue(now), 0);
  return res;
}
