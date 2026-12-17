import type { mongo } from 'mongoose';
import { DICTS, type DictDef, type Doc } from '../../dicts/dicts.defs';
import { dictionaryDuplicateKey } from '../../dicts/dicts-merge-policy';
import { ymd } from '../control.rollup';
import { hashOf, normName, plural } from './question.rules';
import type { Candidate, DictCheckCache } from './question.types';

type Db = mongo.Db;
const SYSTEM = (name: string) => ({ kind: 'system' as const, name });
/** Не больше стольких вопросов одного вида за один сбор: остальные подтянутся, когда эти закроют. */
export const SOURCE_BATCH = 30;

/** CC-16: итог «Требуют заполнения» — один сводный вопрос, а не по вопросу на каждую запись. */
export function fillCandidate(s: { total: number; groups: Array<{ key: string; title: string; count: number }> }): Candidate | null {
  if (s.total <= 0) return null;
  const top = [...s.groups].sort((a, b) => b.count - a.count)[0];
  return {
    type: 'fill_audit', source: SYSTEM('Проверка заполнения'), subject: { kind: 'fill-audit', ids: ['all'] },
    what: `${plural(s.total, ['замечание', 'замечания', 'замечаний'])} в ${plural(s.groups.length, ['группе', 'группах', 'группах'])}.`,
    need: 'Откройте «Требуют заполнения». Одна запись может попасть в несколько групп. Сверьте сведения с документами перед заполнением.',
    advice: top ? `Начните с самой большой группы: «${top.title}» — ${top.count}.` : 'Начните с самой большой группы.',
    evidence: hashOf(s.groups.map((g) => g.key).sort()),
  };
}

/** Коллекция дневных снимков «Состояния» (то же, что COL_DAILY в control.service; импорт дал бы цикл). */
export const DAILY_COLLECTION = 'app_control_daily';

/**
 * Пропуск снимка дня: за вчера записи в «Состоянии» нет, хотя раньше они были. Сбой в 23:30 иначе виден только в журнале сервера.
 * Запись делается раз в сутки, пропущенный день задним числом не появится: вопрос сам закроется через 3 дня.
 */
export async function snapshotGapCandidate(db: Db, now: Date): Promise<Candidate | null> {
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const date = ymd(y);
  const col = db.collection<{ _id: string }>(DAILY_COLLECTION);
  if (await col.countDocuments({ _id: date }, { limit: 1 })) return null;
  if (!(await col.countDocuments({ _id: { $lt: date } }, { limit: 1 }))) return null; // снимков ещё не было вовсе: пропуска нет
  return {
    type: 'snapshot_missing', source: SYSTEM('Проверка снимка дня'), subject: { kind: 'snapshot-day', ids: [date] },
    what: `В «Состоянии» нет записи за ${date}: сервер не записал показатели этого дня.`,
    need: 'Откройте «Состояние» и посмотрите, есть ли пропуск на графиках. Если сервер работал, но записи нет — передайте это разработчику: смотрят журнал сервера около 23:30.',
    advice: 'Один пропуск не страшен: дальше снимки идут как обычно. Если пропуски повторяются, вопрос появится снова.',
    evidence: date,
  };
}

export interface ErrorTop { sig: string; count: number; users: number; message: string; section?: string }

/** CC-16: новые ошибки сайта. Новая = такой сигнатуры не было раньше суток. */
export async function errorCandidates(db: Db, top: ErrorTop[], now: Date): Promise<Candidate[]> {
  const since = new Date(now.getTime() - 86_400_000);
  const out: Candidate[] = [];
  for (const e of top) {
    if (out.length >= SOURCE_BATCH) break;
    if (await db.collection('clienterrors').countDocuments({ sig: e.sig, createdAt: { $lt: since } }, { limit: 1 })) continue;
    const msg = String(e.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    out.push({
      type: 'client_error', source: SYSTEM('Ошибки сайта'), subject: { kind: 'client-error', ids: [e.sig] },
      what: `В приложении появилась новая ошибка: «${msg || 'без текста'}»${e.section ? ` (раздел «${e.section}»)` : ''}. Её увидели: ${plural(e.users, ['человек', 'человека', 'человек'])}, ${plural(e.count, ['раз', 'раза', 'раз'])}.`,
      need: 'Повторите действие в этом разделе и посмотрите, мешает ли ошибка работе. Если мешает — передайте разработчику, что делали перед ошибкой.',
      advice: 'Если ошибка не мешает работе, выберите «Не проблема»: вопрос вернётся, только если появится другая ошибка.',
      evidence: e.sig,
    });
  }
  return out;
}

function groupDups<T extends { _id: unknown }>(rows: T[], key: (row: T) => string): string[][] {
  const by = new Map<string, string[]>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    by.set(k, [...(by.get(k) ?? []), String(r._id)]);
  }
  return [...by.values()].filter((g) => g.length >= 2).map((g) => g.sort());
}

/** CC-16: дубли контрагентов — полное совпадение названия без учёта регистра и пробелов, без нечёткого поиска. */
export async function dupPartnerCandidates(db: Db): Promise<Candidate[]> {
  const rows = await db.collection('organizations').find({ deletedAt: null, isOurCompany: { $ne: true } }, { projection: { name: 1 } }).toArray();
  return groupDups(rows, (r) => normName(r.name)).slice(0, SOURCE_BATCH).map((ids) => {
    const name = String(rows.find((r) => String(r._id) === ids[0])?.name ?? '');
    return {
      type: 'dup_partners', source: SYSTEM('Поиск дублей'), subject: { kind: 'partner', ids },
      what: `В контрагентах ${plural(ids.length, ['карточка', 'карточки', 'карточек'])} с названием «${name}» — похоже на дубль.`,
      need: 'Откройте контрагентов и решите, одна это компания или разные. Если одна — объедините карточки.',
      advice: 'Объединять лучше в карточке: там видно, какие заявки и счета перейдут.',
      evidence: hashOf(ids),
    };
  });
}

/** Сравниваем только в пределах одного назначения. Два старых представления
 * финансового дерева ссылаются на те же ID, что и financialArticles. */
export function questionDictKey(def: DictDef, row: Doc): string {
  const name = normName(def.name(row));
  if (!name || row.deletedAt || row.mergedInto || row.isActive === false) return '';
  if (def.key === 'financialArticles') {
    if (row.archivedAt) return '';
    return JSON.stringify([row.type || 'expense', String(row.parentId || ''), name]);
  }
  const key = dictionaryDuplicateKey(def, row);
  if (def.key === 'passportPhrases') {
    const ids = (v: unknown) => Array.isArray(v) ? v.map(String).sort() : [];
    return JSON.stringify([key, name, normName(row.text), String(row.installTypeId || ''), row.slot || '',
      !!row.allCategories, String(row.categories || '').split(/[,;\n]/).map(normName).filter(Boolean).sort(),
      ids(row.facetValueIds), ids(row.groupIds), ids(row.partIds), ids(row.kindIds)]);
  }
  return def.key === 'passportSortament' ? key : JSON.stringify([key, name]);
}

export const canonicalDict = (key: string) => ['expenseArticles', 'incomeArticles'].includes(key) ? 'financialArticles' : key;

export function dictGroups(def: DictDef, docs: Doc[]): Candidate[] {
  const names = new Map(docs.map(x => [String(x._id), def.name(x)]));
  return groupDups(docs, (x) => questionDictKey(def, x)).map(ids => ({
    type: 'dup_dicts', source: SYSTEM('Поиск дублей'), subject: { kind: `dict:${def.key}`, ids },
    what: `В справочнике «${def.title}» совпадают ${plural(ids.length, ['значение', 'значения', 'значений'])} «${names.get(ids[0])}».`,
    need: 'Откройте справочник и проверьте назначение и связи каждой записи.',
    advice: 'Если у записей разное назначение, сохраните их и выберите «Не проблема».',
    evidence: hashOf(ids),
  }));
}

/** Период жизни кэша ограничен одним проходом проверки. */
export function readDictGroups(db: Db, def: DictDef, cache: DictCheckCache = new Map()) {
  const found = cache.get(def.key);
  if (found) return found;
  const groups = db.collection(def.coll).find(def.match as never).toArray().then(docs => dictGroups(def, docs));
  cache.set(def.key, groups);
  return groups;
}

export async function dupDictCandidates(db: Db, cache?: DictCheckCache): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const def of DICTS) {
    if (out.length >= SOURCE_BATCH) break;
    if (canonicalDict(def.key) !== def.key) continue;
    out.push(...(await readDictGroups(db, def, cache)).slice(0, SOURCE_BATCH - out.length));
  }
  return out;
}
