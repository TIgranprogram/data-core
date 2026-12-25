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

function hasSupplierName(name: string) {
  const value = nameKey(name).replace(/^(?:ооо|ао|пао|ип)(?:\s+|$)/u, '').trim();
  return /\p{L}{2}/u.test(value) && !['поставщик', 'продавец', 'не указан', 'неизвестно'].includes(value);
}

/** Вызывается внутри транзакции под lockInvoiceIdentity. Имя не заменяет ИНН.
 * При расхождении оставляем оригинал на сверку без бизнес-ключа и без права провести его. */
export async function resolveImportSupplier(
  db: Connection, session: ClientSession, input: SupplyImportRegisterDto, canCreate: boolean,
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
  if (!canCreate || supplierId || !inn || !name || !hasSupplierName(name)
    || !input.companyId || input.issue) return unresolved;
  const id = new Types.ObjectId();
  const resolved = { ...input, supplierId: String(id) };
  if (inputIssue(resolved)) return unresolved;
  // Тот же оригинал уже привязан к другой организации. До разбора не создаём вторую.
  if (await db.collection('supplyimports').findOne({
    'input.sha256': input.sha256, 'input.supplierId': { $type: 'string' },
  }, { session, projection: { _id: 1 } })) return unresolved;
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
