import { NotFoundException } from '@nestjs/common';
import type { ClientSession, Connection, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { baseRoleOf, canSeeMoney } from '../../common/roles-hierarchy';

type Db = NonNullable<Connection['db']>;
type Row = {
  offerProjectId?: Types.ObjectId;
  sourceOfferProjectId?: Types.ObjectId;
  items?: { projectPhoto?: unknown }[];
};
export const scopeOf = (user: AuthenticatedUser) => user.organizationId || '';

export function canOpenProjects(user?: AuthenticatedUser): user is AuthenticatedUser {
  return !!user && canSeeMoney(user) && (!!user.isOwner || ['admin', 'manager'].includes(baseRoleOf(user.role) || ''));
}

export function checkCopyCompany(user: AuthenticatedUser, row: Row, companyId: string) {
  if ((row.offerProjectId || row.sourceOfferProjectId) && user.organizationId && user.organizationId !== companyId) {
    throw new NotFoundException('Компания КП не найдена');
  }
}

const ordinary = { offerProjectId: null, sourceOfferProjectId: null, 'items.projectPhoto': { $exists: false } };

// До сортировки, пагинации и подсчётов. Для списка читаем только идентификаторы выпущенных проектов.
export async function visibleOffers(db: Db, user?: AuthenticatedUser) {
  if (!canOpenProjects(user)) return ordinary;
  const ids = await db.collection('offerprojects').distinct('_id', { scope: scopeOf(user), issued: { $exists: true } });
  return { $or: [ordinary, { offerProjectId: { $in: ids }, sourceOfferProjectId: null },
    { offerProjectId: null, sourceOfferProjectId: { $in: ids } }] };
}

// Пакет проверяется целиком до чтения фотографий и любой записи, без частичной отправки.
export async function checkOfferAccess(db: Db, user: AuthenticatedUser | undefined, rows: Row[], session?: ClientSession) {
  const ids = new Map<string, Types.ObjectId>();
  for (const row of rows) {
    const id = row.offerProjectId ?? row.sourceOfferProjectId;
    if ((row.offerProjectId && row.sourceOfferProjectId) || (!id && row.items?.some(i => i.projectPhoto !== undefined))) {
      throw new NotFoundException('КП не найдено');
    }
    if (id) ids.set(String(id), id);
  }
  if (!ids.size) return;
  if (!canOpenProjects(user) || await db.collection('offerprojects').countDocuments({
    _id: { $in: [...ids.values()] }, scope: scopeOf(user), issued: { $exists: true },
  }, { session }) !== ids.size) throw new NotFoundException('КП не найдено');
}

// Старые выпуски без фирменных шаблонов остаются в обычном редакторе.
// Самостоятельная копия наследует доступ, но редактируется отдельно.
export async function issuedSource(db: Db, user: AuthenticatedUser | undefined, row: Row) {
  if (!row.offerProjectId) return null;
  if (!canOpenProjects(user)) throw new NotFoundException('КП не найдено');
  const source = await db.collection('offerprojects').findOne({
    _id: row.offerProjectId, scope: scopeOf(user), issued: { $exists: true },
  }, { projection: { 'companies.template.layout': 1, 'issueSnapshots.companyId': 1 } });
  if (!source) throw new NotFoundException('КП не найдено');
  return source.issueSnapshots || source.companies?.some((c: { template?: unknown }) => c.template)
    ? String(row.offerProjectId) : null;
}
