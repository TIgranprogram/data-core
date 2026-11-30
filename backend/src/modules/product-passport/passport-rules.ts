import { PASSPORT_IMAGE_KINDS } from './product-passport.schema';
import { gameEquipment, type GameEquipment } from './passport-game-equipment';
import { foundationPlan, imageKindAllowed, planOfContext, variantOf, OPTIONAL_FIELDS, type InstallKind, type PassportVariant, type VariantCtx } from './passport-variants';

/**
 * Правила паспортов без БД (TASKS ПС.2–ПС.5; тесты — passport-rules.spec.ts): номера и талон, чистка текста
 * при переносе, разнос «Объекта», сборка описания, полнота перед выдачей. Используются сервисом и
 * скриптом переноса scripts/import-passports.js (через dist).
 */

/** Гарантийный талон: ГГГГМ-№, месяц без ведущего нуля (как в таблице: 20258-224, 202610-549). Дата — UTC-полночь дня. */
export function warrantyCodeFor(date: Date, passportNo: number | string): string {
  return `${date.getUTCFullYear()}${date.getUTCMonth() + 1}-${passportNo}`;
}

/** «Сегодня» как UTC-полночь (даты паспортов — без времени). */
export function dayUtc(d = new Date()): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/** Минимальный интерфейс коллекции счётчиков — чтобы проверить атомарность без Mongo. */
export interface CounterColl {
  findOneAndUpdate(filter: object, update: object[], opts: object): Promise<unknown>;
}

/**
 * Следующее значение счётчика `counters{entity:'passport', prefix:key}`: max(текущий, floor) + 1 — одним атомарным
 * обновлением (pipeline, Mongo 4.2+). floor — максимум, уже лежащий в паспортах (перенос из таблицы, ручной ввод),
 * так счётчик никогда не выдаст занятый номер. Два создателя одновременно получают разные значения.
 */
export async function nextSeq(coll: CounterColl, key: string, floor: number, session?: unknown): Promise<number> {
  const r = await coll.findOneAndUpdate(
    { entity: 'passport', prefix: key, year: 0 },
    [{ $set: { seq: { $add: [{ $max: [{ $ifNull: ['$seq', 0] }, floor] }, 1] } } }],
    { upsert: true, returnDocument: 'after', ...(session ? { session } : {}) }, // НМ: в транзакции выпуска — откатится вместе с ней
  );
  const doc = (r && typeof r === 'object' && 'value' in (r as object) ? (r as { value: unknown }).value : r) as { seq?: number } | null;
  return Number(doc?.seq);
}

// ─── Чистка текста при переносе (аудит §3: 5, 6, 8, 11) ─────────────────────────────────────────────

/** Пробелы, кавычки, знаки препинания. Опечатки здесь НЕ правятся — только по утверждённому словарю (applyDict). */
export function cleanText(raw: unknown): string {
  let s = String(raw ?? '').replace(/ /g, ' ').replace(/\r/g, '');
  s = s.replace(/\\"/g, '"');
  s = s.replace(/"([^"\n]*)"/g, '«$1»'); // парные прямые кавычки → ёлочки
  s = s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  s = s.replace(/ +([,.;:!?)])/g, '$1'); // пробел перед знаком: «комплект , без» → «комплект, без»
  s = s.replace(/\( +/g, '(');
  s = s.replace(/, *\(/g, ' ('); // «волейбольные, (комплект» → «волейбольные (комплект»
  s = s.replace(/([а-яё)»])\.([А-ЯЁ])/g, '$1. $2'); // «условиях.Изделие» → «условиях. Изделие»
  s = s.replace(/,(?=[А-Яа-яЁё])/g, ', ');
  s = s.replace(/([А-Яа-яЁёA-Za-z0-9.,])«/g, '$1 «'); // «воркаут«STREET» → «воркаут «STREET»
  s = s.replace(/([а-яё])\(/g, '$1 ('); // «ступней(д» → «ступней (д»
  return s;
}

/** Утверждённый пользователем словарь опечаток: { «Скамяь»: «Скамья» } — только целые слова. */
export function applyDict(s: string, dict: Record<string, string>): string {
  let out = s;
  for (const [from, to] of Object.entries(dict)) out = out.replace(new RegExp(`(^|[^А-Яа-яЁёA-Za-z])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^А-Яа-яЁёA-Za-z])`, 'g'), `$1${to}`);
  return out;
}

/** Опечатки, замеченные в аудите, — ПРЕДЛОЖЕНИЕ (в словарь попадают только после «да» пользователя). */
export const SUGGESTED_TYPOS: Record<string, string> = {
  Скамяь: 'Скамья', Качли: 'Качели', двайная: 'двойная', колиткой: 'калиткой', деского: 'детского', усиленнным: 'усиленным',
};

/** «176,7» → 176.7; пусто → undefined; мусор → NaN (в отчёт). */
export function parseDecimal(raw: unknown): number | undefined {
  const s = String(raw ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return undefined;
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

/** «15.08.2025» → UTC-полночь; иначе undefined. */
export function parseRuDate(raw: unknown): Date | undefined {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!m) return undefined;
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return d.getUTCDate() === +m[1] ? d : undefined;
}

// ─── «Объект» → заказчик / № заказа / адрес (аудит §3.9) ────────────────────────────────────────────

//  в JS не знает кириллицу — границы слов явно
const ORG_RE = /^(ИП|ООО|ОАО|ЗАО|АО|ПАО|МБОУ|МАОУ|МБДОУ|МАДОУ|МКОУ|МОУ|ГБОУ|МБУ|МАУ|МКУ|ГБУ|ГКУ|ФГБУ|ДЮСШ|ТСЖ|УК)(?=$|[\s.,«"])/i;
const ADDR_RE = /(?:^|[\s,(])(ул\.|улица|п\.|пос\.|посёлок|поселок|ст\.|ст-ца|станица|х\.|хутор|г\.|город|с\.|село|р-н|район|пр\.|пер\.|мкр|д\.\s*\d)|,\s*\d+\s*$/i;

export interface ObjectParts { customerName?: string; orderNo?: string; objectName?: string; note?: string; kind: 'address' | 'customer' | 'order' | 'unknown' | 'empty' }

/** Разнос свободного «Объекта». Результат — ПРЕДЛОЖЕНИЕ: в отчёт на утверждение, сопоставление с контрагентами — отдельно. */
export function splitObject(raw: unknown): ObjectParts {
  let s = cleanText(raw).replace(/\n/g, ' ');
  if (!s) return { kind: 'empty' };
  const out: ObjectParts = { kind: 'unknown' };
  const ord = s.match(/Заказ\s*№?\s*(\d[\d/-]*)/i);
  if (ord) { out.orderNo = ord[1]; s = s.replace(ord[0], '').trim(); out.kind = 'order'; }
  else if (/Заказ\s*№/i.test(s)) { s = s.replace(/Заказ\s*№\s*/i, '').trim(); out.kind = 'order'; } // «ЗАКАЗ № Гулькевичи» — номера нет
  const paren = s.match(/\(([^)]*)\)\s*$/);
  if (paren) { out.note = paren[1].trim(); s = s.replace(paren[0], '').trim(); }
  s = s.replace(/^[,;\s]+|[,;\s]+$/g, '');
  if (!s) return out;
  if (ORG_RE.test(s) && !ADDR_RE.test(s)) { out.customerName = s; if (out.kind === 'unknown') out.kind = 'customer'; }
  else if (ADDR_RE.test(s)) { out.objectName = s; if (out.kind === 'unknown') out.kind = 'address'; }
  else out.objectName = s; // «СОШ2», «Мездах2» — как объект, на утверждение
  return out;
}

// ─── Описание и полнота ─────────────────────────────────────────────────────────────────────────────

const sentence = (s?: string) => { const t = cleanText(s); return !t ? '' : /[.!?]$/.test(t) ? t : `${t}.`; };

/** Материалы идут отдельным предложением: согласование не зависит от рода названия. */
export function buildDescription(p: { name?: string; materials?: string; installationMethod?: string; purpose?: string }): string {
  const name = cleanText(p.name).replace(/[.\s]+$/, '');
  if (!name) return '';
  const mat = cleanText(p.materials).replace(/^изготовлен\S*\s+из\s+/i, '');
  return [`${name} (далее — изделие).`, mat && `Изделие изготовлено из ${sentence(mat)}`,
    sentence(p.installationMethod), sentence(p.purpose)].filter(Boolean).join(' ');
}

export interface PassportLike {
  passportNumber?: string; date?: Date | string | null; warrantyCode?: string; productCode?: string; name?: string;
  height?: number | null; length?: number | null; width?: number | null; weight?: number | null;
  materials?: string; installationMethod?: string; purpose?: string; description?: string; category?: string;
  supplierOrgId?: unknown; customerName?: string; objectName?: string; images?: Array<{ kind: string }>;
  bom?: Array<{ size?: string }>;
}

/** Паспорт партии: в комплектности ≥ 2 строк с размером — длина и ширина каждого изделия в таблице, в габаритах только толщина (высота). */
export function isBatch(p: { bom?: Array<{ size?: string }> }): boolean {
  return (p.bom || []).filter((b) => b.size && String(b.size).trim()).length >= 2;
}

/** Чего не хватает до выдачи (подписи полей — для «Требуют заполнения» и проверки перед PDF). */
/** Обязательное для выпуска. «После печати» (заказчик, объект, № заказа, дата продажи, монтаж, заметки) сюда не входит — ПП. */
export function missingFields(p: PassportLike): string[] {
  const m: string[] = [];
  const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (typeof v === 'number' && !Number.isFinite(v));
  if (empty(p.name)) m.push('Наименование');
  if (empty(p.category)) m.push('Категория');
  if (empty(p.date)) m.push('Дата');
  if (empty(p.supplierOrgId)) m.push('Фирма');
  if (empty(p.height) || (!isBatch(p) && (empty(p.length) || empty(p.width)))) m.push('Габариты');
  if (empty(p.weight)) m.push('Вес');
  if (empty(p.materials)) m.push('Материалы');
  if (empty(p.installationMethod)) m.push('Установка');
  if (empty(p.purpose)) m.push('Назначение');
  if (empty(p.description)) m.push('Описание');
  if (!(p.images || []).some((i) => i.kind === 'overview')) m.push('Фото изделия');
  return m;
}

/**
 * Паспорт v2 (БЗ-6 Э4a2): что обязательно по категории — сверх общего списка `missingFields()`.
 * Поля — по категории (решение «по умолчанию», TASKS БЗ-6); рисунки — из справочника категорий (`requiredImages`,
 * по строке вид картинки; «(если разборное)» — только при isKit). Без категории — как v1.
 */
export const V2_REQUIRED_FIELDS: Record<string, Array<[string, string]>> = {
  DIO: [['ageFrom', 'Возраст от'], ['ageTo', 'Возраст до'], ['maxUsers', 'Пользователей одновременно'], ['fallHeight', 'Высота свободного падения'], ['siteLength', 'Площадка (длина)'], ['siteWidth', 'Площадка (ширина)'], ['serviceLifeYears', 'Срок службы']],
  DSP: [['ageFrom', 'Возраст от'], ['maxUsers', 'Пользователей одновременно'], ['siteLength', 'Площадка (длина)'], ['siteWidth', 'Площадка (ширина)'], ['serviceLifeYears', 'Срок службы']],
  TRN: [['heightMin', 'Рост пользователя от'], ['weightMax', 'Вес пользователя до'], ['maxUsers', 'Пользователей одновременно'], ['siteLength', 'Площадка (длина)'], ['siteWidth', 'Площадка (ширина)'], ['serviceLifeYears', 'Срок службы']],
  WRK: [['maxUsers', 'Пользователей одновременно'], ['siteLength', 'Площадка (длина)'], ['siteWidth', 'Площадка (ширина)'], ['serviceLifeYears', 'Срок службы']],
  BLG: [['serviceLifeYears', 'Срок службы']],
};
export const IMAGE_KIND_LABELS: Record<string, string> = {
  overview: 'Фото изделия', dimensions: 'Чертёж с размерами', safety: 'Зона безопасности', mounting: 'Схема монтажа', overview_callouts: 'Фото с подписями частей',
  nameplate: 'Где табличка с номером', safety_zone: 'Зона безопасности', foundation: 'Схема фундамента', embedded_layout: 'Схема закладных деталей', holes: 'Разметка ям под опоры', assembly: 'Сборка по шагам', bom_item: 'Деталь комплектности',
};

/** Вариант паспорта и способ установки (из справочника) — для правил «что обязательно». */
export interface VariantOpts { variant?: PassportVariant; install?: InstallKind; installationPlan?: VariantCtx['installationPlan'] }

export interface PassportV2Like extends PassportLike {
  passportCategory?: string; isKit?: boolean; elements?: unknown[]; installationTypeId?: unknown;
  [k: string]: unknown;
}

/** Подписи полей v2 для «не хватает» — по ключу поля паспорта (справочник категорий хранит ключи). */
export const V2_FIELD_LABELS: Record<string, string> = Object.fromEntries(Object.values(V2_REQUIRED_FIELDS).flat().map(([k, l]) => [k, l]).concat([
  ['heightMax', 'Рост пользователя до'], ['ageTo', 'Возраст до'],
]));

/**
 * Обязательные поля категории (Э9): из справочника «Типы паспортов» (`requiredFields` — по строке ключ поля,
 * можно «ключ — подпись»); поле пустое — запасной путь, `V2_REQUIRED_FIELDS` в коде.
 */
export function requiredFieldsOf(code: string, cat?: { requiredFields?: string } | null): Array<[string, string]> {
  const lines = String(cat?.requiredFields ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return V2_REQUIRED_FIELDS[code] ?? [];
  return lines.map((l) => { const [k, ...rest] = l.split(/\s+[—-]\s+/); const key = k.trim(); return [key, rest.join(' - ').trim() || V2_FIELD_LABELS[key] || key]; });
}

/** Обязательные виды картинок паспорта по категории (справочник, по строке вид; «(если разборное)» — только у разборных). */
export function requiredImageKinds(p: { isKit?: boolean; foundationSupportCount?: unknown }, cat?: { requiredImages?: string } | null, ctx?: VariantCtx): string[] {
  const out: string[] = [];
  // по строке, через пробел или запятую; «(если разборное)» — относится к видам этой строки
  for (const line of String(cat?.requiredImages ?? '').split(/\r?\n/)) {
    if (/если разборн/i.test(line) && !p.isKit) continue;
    for (const kind of line.replace(/\([^)]*\)/g, ' ').split(/[\s,;]+/).filter((x) => /^[a-z_]+$/.test(x))) if (!out.includes(kind)) out.push(kind);
  }
  if (!ctx) return out;
  ctx = { ...ctx, installationPlan: foundationPlan(planOfContext(ctx), p.foundationSupportCount) };
  // правила категории/способа установки/варианта; схема фундамента — обязательна при бетонировании
  const res = out.filter((k) => imageKindAllowed(k, ctx));
  for (const kind of planOfContext(ctx).requiredKinds) if (!res.includes(kind)) res.push(kind);
  return res;
}

/**
 * Правила рисунков по категории — ОДНА функция для экрана, /passports/check, «не хватает» и печати:
 * required — обязательные виды (справочник категории + фундамент при бетонировании), slots — виды, которые вообще
 * нужны этому изделию (зона безопасности — только DIO, фундамент — не при анкере, дополнительные виды — только в полном).
 */
export function imageRules(p: { isKit?: boolean; foundationSupportCount?: unknown }, cat: { requiredImages?: string } | null | undefined, ctx: VariantCtx): { required: string[]; slots: string[] } {
  // Фото изделия обязательно уже в общих missingFields; тот же состав нужен check, выпуску и PDF.
  const required = [...new Set(['overview', ...requiredImageKinds(p, cat, ctx)])];
  ctx = { ...ctx, installationPlan: foundationPlan(planOfContext(ctx), p.foundationSupportCount) };
  const slots = PASSPORT_IMAGE_KINDS.filter((k) => k !== 'safety' && k !== 'module' && (imageKindAllowed(k, ctx) || required.includes(k)));
  return { required, slots: [...slots] };
}

export function missingFieldsV2(p: PassportV2Like, cat?: { requiredImages?: string; requiredFields?: string } | null, opts?: VariantOpts): string[] {
  const code = String(p.passportCategory || '');
  const ctx: VariantCtx = { category: code, installationPlan: opts?.installationPlan, install: opts?.install ?? 'unknown', variant: variantOf(opts?.variant) };
  if (!code) return missingFields(p);
  // v2: текстовые поля v1 заменяет справочник — материалы, установка, назначение (из элементов), описание (снимок), категория каталога
  const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : !!v);
  const replaced = new Set(['Категория', 'Описание', ...(filled(p.materialIds) || filled(p.materials) || filled((p as { materialsSpec?: unknown }).materialsSpec) || filled((p as { materialsText?: unknown }).materialsText) ? ['Материалы'] : []), 'Установка' /* v2: вместо текста — «Способ установки» (справочник), не дублировать */, ...(filled(p.elements) ? ['Назначение'] : [])]);
  const m = missingFields(p).filter((x) => !replaced.has(x));
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'number' && !Number.isFinite(v));
  if (empty(p.elements) && code !== 'BLG') m.push('Элементы');
  if (empty(p.installationTypeId) || opts?.install === 'unknown') m.push('Способ установки');
  const snap = p.textSnapshot as { gameEquipment?: GameEquipment | null } | undefined;
  const game = snap?.gameEquipment === undefined ? gameEquipment(code, p.name) : snap.gameEquipment;
  for (const [k, label] of requiredFieldsOf(code, cat)) {
    if (k === 'maxUsers' && game) continue;
    if (empty(p[k]) && !(ctx.variant === 'short' && OPTIONAL_FIELDS.includes(k))) m.push(label);
  }
  // «safety» (v1) и «safety_zone» (v2) — одно и то же требование
  const has = new Set((p.images || []).map((i) => (i.kind === 'safety' ? 'safety_zone' : i.kind)));
  for (const kind of requiredImageKinds(p, cat, ctx)) {
    const k = kind === 'safety' ? 'safety_zone' : kind;
    if (!has.has(k)) { const label = `Рисунок: ${IMAGE_KIND_LABELS[k] ?? k}`; if (!m.includes(label) && !(k === 'overview' && m.includes('Фото изделия'))) m.push(label); }
  }
  return m;
}

/** Подпись «не хватает» v1 → поле формы (для ссылки «перейти к полю»). */
const V1_FIELD_KEYS: Record<string, string> = {
  'Наименование': 'name', 'Категория': 'category', 'Дата': 'date', 'Фирма': 'supplierOrgId', 'Габариты': 'height', 'Вес': 'weight',
  'Материалы': 'materials', 'Установка': 'installationMethod', 'Назначение': 'purpose', 'Описание': 'description',
  'Фото изделия': 'img_overview', 'Элементы': 'elements', 'Способ установки': 'installationTypeId',
};
/**
 * То же, что `missingFieldsV2`, но с ключом поля формы паспорта (ФП: список «не хватает для выпуска» со ссылкой на поле).
 * Рисунок → `img_<вид>` (safety_zone в форме — safety).
 */
export function missingKeyed(p: PassportV2Like, cat?: { requiredImages?: string; requiredFields?: string } | null, opts?: VariantOpts): Array<{ label: string; key: string }> {
  const byLabel = new Map<string, string>(Object.entries(V1_FIELD_KEYS));
  for (const [k, l] of requiredFieldsOf(String(p.passportCategory || ''), cat)) byLabel.set(l, k);
  for (const [k, l] of Object.entries(IMAGE_KIND_LABELS)) byLabel.set(`Рисунок: ${l}`, 'img_' + (k === 'safety_zone' ? 'safety' : k));
  return missingFieldsV2(p, cat, opts).map((label) => { const key = byLabel.get(label) ?? ''; return { label, key, hint: missingHint(key, label) }; });
}

/** Поля ЭКЗЕМПЛЯРА паспорта (задаются при выпуске на заказ): в шаблоне изделия («template») не требуются. */
export const INSTANCE_FIELD_KEYS: readonly string[] = ['date', 'supplierOrgId', 'passportNumber', 'customerName', 'objectName', 'orderNo', 'saleDate', 'mountDate'];

/** Подсказка к пункту «не хватает»: что ввести и где (по-русски, путь по экранам). */
export function missingHint(key: string, label: string): string {
  const card = 'Карточка изделия';
  if (key.startsWith('choice:')) return 'Тексты паспорта → выберите вариант раздела (или впишите свой текст)';
  if (key.startsWith('img_')) return `${card} → Фото и файлы → Для паспорта → «${label.replace(/^Рисунок: /, '')}»`;
  const byKey: Record<string, string> = {
    name: `${card} → Название`, category: `${card} → Паспорт → Категория (или у группы изделий)`,
    date: 'Укажите при выпуске паспорта на заказ (дата паспорта)', supplierOrgId: 'Укажите при выпуске паспорта на заказ (организация-поставщик)',
    height: `${card} → Характеристики → Габариты (длина, ширина, высота)`, weight: `${card} → Характеристики → Вес`,
    materials: `${card} → Состав → Материалы изделия`, installationMethod: `${card} → Паспорт → Способ установки`,
    installationTypeId: `${card} → Паспорт → Способ установки`, purpose: `${card} → Паспорт → Элементы (назначение собирается из них)`,
    elements: `${card} → Паспорт → Элементы`, description: 'Собирается из названия, материалов и назначения — заполните их',
  };
  return byKey[key] ?? (key ? `${card} → Паспорт → «${label}»` : `Заполните «${label}»`);
}

/** Комплектность по умолчанию (Приложение 3). */
export const DEFAULT_BOM = [{ pos: 1, code: 'И-1', name: 'Изделие в сборе', qty: 1, unit: 'шт.' }];
