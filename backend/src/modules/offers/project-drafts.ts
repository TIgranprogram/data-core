import { createHash } from 'crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Types, type ClientSession, type Connection } from 'mongoose';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { keyScopeViolation } from '../../common/guards/key-scope';
import { oid } from '../../common/list-query';
import { commitBulkProductRow, insertShowcaseProduct } from '../../common/product-owner-port';
import { skuKey } from '../../common/text/search-norm';
import { showcaseDraft } from '../showcase/showcase-draft';
import { canOpenProjects } from './project-card-access';
import { planDrafts, type DraftProduct } from './project-draft-match';
import type { ProjectDraftSelection } from './project.dto';
import { readProjectFiles } from './project-files';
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
  // Корзина, архив и старые карточки без артикула тоже могут блокировать создание.
  const products = await db.collection<DraftProduct>('products').find({}, {
    session, projection: { name: 1, description: 1, sku: 1, unit: 1, status: 1, deletedAt: 1, draftIdentity: 1 },
  }).toArray();
  const codes = new Set(products.map(p => skuKey(p.sku)));
  const plan = planDrafts(lines, products).map(item => {
    if (item.action !== 'create' || !item.identity) return item;
    const sku = 'КП-' + item.identity.slice(0, 16).toUpperCase();
    if (codes.has(skuKey(sku))) return { ...item, action: 'review' as const, reason: 'Внутренний код уже занят' };
    return { ...item, sku };
  });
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
      targets.some(({ item }) => item.action !== 'create' && item.action !== 'link')) throw changed();

  // Проверяем все части снимков до первой вставки. Само фото остаётся в закрытом хранилище проекта.
  await readProjectFiles(db, targets.flatMap(({ item, line }) => item.action === 'create' && line.image ? [line.image] : []), session);
  const ids = new Map<string, string>();
  for (const { item, line } of targets) {
    if (item.action === 'create' && item.identity && item.sku && line.image) {
      // Уникальный индекс _id действует и при одновременном запуске в разных проектах.
      const id = new Types.ObjectId(item.identity.slice(0, 24));
      await insertShowcaseProduct(db, showcaseDraft(item.sku, {
        _id: id, name: line.name, description: line.description, unit: line.unit, draftIdentity: item.identity,
        draftOrigin: { projectId, sourceKey: line.sourceKey },
      }), session);
      ids.set(line.sourceKey, String(id));
    } else if (item.action === 'link' && item.productId && item.sku) {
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
