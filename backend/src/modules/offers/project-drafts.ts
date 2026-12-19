import { createHash } from 'crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Types, type ClientSession, type Connection } from 'mongoose';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { keyScopeViolation } from '../../common/guards/key-scope';
import { oid } from '../../common/list-query';
import { commitBulkProductRow } from '../../common/product-owner-port';
import { canOpenProjects } from './project-card-access';
import { planDrafts, type DraftProduct } from './project-draft-match';
import type { ProjectDraftSelection } from './project.dto';
import { projectCatalog, type SavedLine } from './project-match';

type Db = NonNullable<Connection['db']>;
const changed = () => new ConflictException('План изменился. Проверьте позиции и каталог заново');

export function requireDraftAccess(user: AuthenticatedUser) {
  const sections = openSectionsFor(user);
  if (!canOpenProjects(user) || user.organizationId || !sectionOpen(sections, 'offers') || !sectionOpen(sections, 'products') ||
      keyScopeViolation(user.keyScope, 'POST', '/api/showcase')) {
    throw new ForbiddenException('Нужны права изменения КП и общего каталога без ограничения по фирме');
  }
}

export async function draftPlan(db: Db, projectId: Types.ObjectId, version: number, lines: SavedLine[], session?: ClientSession) {
  // Корзина, архив и старые карточки без артикула тоже могут блокировать привязку.
  const products = await db.collection<DraftProduct>('products').find({}, {
    session, projection: { name: 1, description: 1, sku: 1, unit: 1, status: 1, deletedAt: 1, draftIdentity: 1 },
  }).toArray();
  const plan = planDrafts(lines, products);
  const planHash = createHash('sha256').update(JSON.stringify([projectId, version, plan])).digest('hex');
  return { plan, planHash };
}

export async function bindDrafts(db: Db, session: ClientSession, projectId: Types.ObjectId, lines: SavedLine[], dto: ProjectDraftSelection) {
  const { plan, planHash } = await draftPlan(db, projectId, dto.version, lines, session);
  if (planHash !== dto.planHash) throw changed();
  const keys = dto.sourceKeys;
  const selected = new Set(keys);
  const targets = plan.flatMap((item, index) => selected.has(item.sourceKey) ? [{ item, line: lines[index] }] : []);
  if (!keys.length || selected.size !== keys.length || targets.length !== keys.length ||
      targets.some(({ item }) => item.action !== 'link')) throw changed();

  const ids = new Map<string, string>();
  for (const { item, line } of targets) {
    if (item.action === 'link' && item.productId && item.sku) {
      // Берём блокировку на прочитанную живую карточку до фиксации привязки.
      await commitBulkProductRow(db, oid(item.productId, 'изделия'), { status: { $ne: 'archived' }, sku: item.sku },
        { $set: { sku: item.sku } }, session);
      ids.set(line.sourceKey, item.productId);
    } else throw changed();
  }
  const catalog = await projectCatalog(db, session);
  const updated = lines.map(l => {
    const productId = ids.get(l.sourceKey);
    return productId ? catalog.save({ ...l, productId }) : l;
  });
  return { lines: updated, catalog };
}
