import { validateSync } from 'class-validator';
import { Types, type ClientSession, type Connection } from 'mongoose';
import { IsINN } from '../../common/validators/inn.validator';
import type { SupplyImportRegisterDto } from './dto-supply-imports';
import { inputIssue } from './supply-imports-match';

class SellerInn {
  @IsINN() inn!: string;
}

function validInn(inn: unknown): inn is string {
  return typeof inn === 'string' && !/^0+$/.test(inn)
    && !validateSync(Object.assign(new SellerInn(), { inn })).length;
}

function nameKey(value: unknown) {
  return String(value || '').toLowerCase().replace(/["«»„“”‟]/gu, '').replace(/\s+/gu, ' ').trim();
}

const supplierPlaceholders = new Set([
  '', 'поставщик', 'продавец', 'контрагент', 'нет', 'нетданных', 'нетсведений', 'нетинформации',
  'неуказан', 'неуказано', 'неуказана', 'неизвестен', 'неизвестно', 'неизвестный', 'неопределен',
  'неопределено', 'отсутствует', 'безназвания', 'безнаименования', 'неизвестныйпоставщик',
  'неизвестныйпродавец', 'поставщикнеуказан', 'продавецнеуказан', 'поставщикнеизвестен',
  'наименованиенеуказано', 'названиенеуказано', 'нд', 'na', 'null', 'undefined', 'unknown',
]);

function hasSupplierName(name: string) {
  // Сравниваем целую заглушку, сохраняя значимые слова в названиях вроде «Поставщик стали».
  const value = name.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
    .replace(/^(?:о ?о ?о|[пзо]? ?а ?о|и ?п|индивидуальный предприниматель|общество с ограниченной ответственностью)(?: |$)/u, '');
  const key = value.replace(/ /g, '').replace(/ё/g, 'е');
  const marker = /^(?:поставщик|продавец|контрагент|наименование|название|организация)?(?:нераспознан[ао]?|неизвест(?:ен|на|но)|отсутствует|неуказан[ао]?|неопредел[её]н[ао]?|нетданных|нетсведений|ненайден[ао]?)$/u;
  return /\p{L}{2}/u.test(value) && !supplierPlaceholders.has(key) && !marker.test(key);
}

/** Вызывается внутри транзакции под lockInvoiceIdentity. Имя не заменяет ИНН.
 * При расхождении оставляем оригинал на сверку без бизнес-ключа и без права провести его. */
export async function resolveImportSupplier(
  db: Connection, session: ClientSession, input: SupplyImportRegisterDto, policy: 'match' | 'admin' | 'max',
): Promise<SupplyImportRegisterDto> {
  const { supplierId, ...unresolved } = input;
  const inn = input.supplierInn?.trim();
  const name = input.supplierName?.trim().replace(/\s+/gu, ' ');
  if ((inn !== undefined && !validInn(inn)) || (!inn && !supplierId)) return unresolved;
  const organizations = db.collection('organizations');
  const matches = await organizations.find(inn ? { inn } : { _id: new Types.ObjectId(supplierId) }, {
    session, projection: { name: 1, shortName: 1, fullName: 1, isOurCompany: 1, type: 1, deletedAt: 1, isActive: 1 },
  }).limit(2).toArray();
  const sameName = (org: Record<string, unknown>) =>
    [org.name, org.shortName, org.fullName].some(n => nameKey(n) === nameKey(name));
  if (matches.length) {
    const org = matches[0];
    if (matches.length !== 1 || org.deletedAt || org.isOurCompany || org.isActive === false
      || ![org.type].flat().includes('supplier') || (supplierId && !org._id.equals(supplierId))
      || org._id.equals(input.companyId) || (name && !sameName(org))) return unresolved;
    return { ...input, supplierId: String(org._id) };
  }
  if (policy === 'match' || supplierId || !inn || !name || !hasSupplierName(name)
    || !input.companyId || !input.sha256 || input.issue) return unresolved;
  const id = new Types.ObjectId();
  const resolved = { ...input, supplierId: String(id) };
  if (inputIssue(resolved)) return unresolved;
  // Загрузчику доступен только новый оригинал. Старый источник без привязки уточняет администратор.
  const options = { session, projection: { _id: 1 } };
  if (await db.collection('supplyimports').findOne({
    'input.sha256': input.sha256, ...(policy === 'admin' && { 'input.supplierId': { $type: 'string' } }),
  }, options)) return unresolved;
  if (policy === 'max') {
    // У старых счетов SHA может быть только у прикреплённого оригинала. Учитываем и архив.
    const invoices = db.collection('supplyinvoices');
    if (await invoices.findOne({ intakeSourceSha256: input.sha256 }, options)) return unresolved;
    const files = await db.collection('photos').find({ sha256: input.sha256 }, options).toArray();
    if (files.length && await invoices.findOne({ fileIds: { $in: files.map(f => f._id) } }, options)) return unresolved;
  }
  // Не размножаем старые карточки без ИНН и не присваиваем роль поставщика чужой записи.
  const cards = organizations.find({ deletedAt: null }, {
    session, projection: { name: 1, shortName: 1, fullName: 1, inn: 1, isOurCompany: 1 },
  });
  for await (const org of cards) {
    if (sameName(org) && (org.isOurCompany || !validInn(org.inn))) return unresolved;
  }
  await db.model('Organization').create([{
    _id: id, name, inn, type: ['supplier'], isOurCompany: false, deletedAt: null,
  }], { session });
  return resolved;
}
