import { BadRequestException } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import { MAX_DEPTH } from '../../common/catalog/catalog-graph.service';
import { previewModuleMaterialLines, previewProductModuleLines } from '../../common/catalog/composition-line.service';
import { sharedFind } from '../../common/shared-collections';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { scopeMatch, stockScopeFor } from '../../common/stock-scope';
import { array, check, known, refKey, type Fields, type Kind, type Reference, type Row } from './builder-model';
import { clean, type Db } from './showcase-common';

export const active = { deletedAt: null, isActive: { $ne: false }, status: { $ne: 'archived' } };
export function organization(user?: AuthenticatedUser) {
  return user?.organizationId ? { organizationId: { $in: [null, new Types.ObjectId(user.organizationId)] } } : {};
}

const kinds = ['product', 'module', 'material'] as const;
type Edge = Pick<Row,'lineType'|'refId'>;
const idsOf = (edges: Edge[], kind: Kind) => [...new Set(edges.filter(e => e.lineType === kind && Types.ObjectId.isValid(e.refId))
  .map(e => e.refId))].map(id => new Types.ObjectId(id));

function children(doc: Fields, type: Kind): Edge[] {
  const lines = array(doc.composition);
  const links = lines.length ? lines.filter(known) : type === 'product'
    ? previewProductModuleLines(doc.productModuleIds as unknown[] | undefined) : previewModuleMaterialLines(array(doc.materials));
  return links.map(l => ({ lineType: l.lineType as Kind, refId: String(l.refId) }));
}

/** Запросы пакетами по уровням. Внутри транзакции все чтения последовательно по одному снимку. */
export async function references(db: Db, rows: Row[], user?: AuthenticatedUser, session?: ClientSession, productId?: Types.ObjectId) {
  const refs = new Map<string, Reference>();
  const entries = rows.flatMap(row => [row.refId, ...row.alternatives].map(refId => ({ lineType: row.lineType, refId })));
  const graph = new Map<string, Edge[]>();
  let next = entries;
  const scope = stockScopeFor(user);
  for (let depth = 1; next.length; depth++) {
    check(depth <= MAX_DEPTH, 'Цикл или превышена глубина состава (' + MAX_DEPTH + ')');
    const pending: Edge[] = [];
    for (const kind of kinds) {
      if (depth > 1 && kind === 'material') continue;
      const ids = idsOf(next, kind);
      if (!ids.length) continue;
      const filter = { ...active, ...organization(user), _id: { $in: ids } };
      const docs = kind === 'material'
        ? await sharedFind(db.collection('materials'), 'materials', { $and: [filter, scopeMatch(scope)] },
          { projection: { name: 1, unit: 1, article: 1, materialKind: 1, isProfile: 1 }, findOptions: { session } }).toArray()
        : await db.collection(kind === 'module' ? 'productmodules' : 'products').find(filter, {
          projection: { name: 1, sku: 1, article: 1, unit: 1, ...(session ? { composition: 1, productModuleIds: 1, materials: 1 } : {}) }, session,
        }).toArray();
      for (const d of docs) {
        const key = kind + ':' + d._id;
        if (depth === 1) refs.set(key, { refId: String(d._id), name: clean(d.name), article: clean(d.article ?? d.sku),
          materialKind: clean(d.materialKind), unit: clean(d.unit) || 'шт', raw: kind === 'material' && (!!d.isProfile || d.materialKind === 'raw') });
        if (session && kind !== 'material' && !graph.has(key)) {
          const edges = children(d, kind);
          graph.set(key, edges);
          pending.push(...edges);
        }
      }
    }
    next = pending.filter(e => e.lineType !== 'material' && !graph.has(e.lineType + ':' + e.refId));
  }
  if (session && productId && entries.length) {
    const path = new Set(['product:' + productId]);
    const heights = new Map<string, number>();
    function height(edge: Edge): number {
      const key = edge.lineType + ':' + edge.refId;
      if (path.has(key)) throw new BadRequestException('Цикл в составе. Изделие не может входить само в себя');
      if (heights.has(key)) return heights.get(key)!;
      path.add(key);
      const n = 1 + (graph.get(key) ?? []).reduce((max, child) => Math.max(max, height(child)), 0);
      path.delete(key);
      heights.set(key, n);
      return n;
    }
    let depth = entries.reduce((max, edge) => Math.max(max, height(edge)), 0);
    let ancestors = [productId];
    do {
      check(depth <= MAX_DEPTH, 'Превышена глубина состава (' + MAX_DEPTH + ')');
      const parents = await db.collection('products').find({ deletedAt: null,
        composition: { $elemMatch: { lineType: 'product', refId: { $in: ancestors } } } }, { projection: { _id: 1 }, session }).toArray();
      ancestors = parents.map(p => p._id);
      depth++;
    } while (ancestors.length);
  }
  return refs;
}

export function displayRow(row: Row, refs: Map<string, Reference>) {
  const info = (id: string) => {
    const d = refs.get(refKey(row, id));
    return { refId: id, name: d?.name || '(позиция недоступна)', article: d?.article ?? '', unit: d?.unit || '',
      ...(row.lineType === 'material' && d ? { materialKind: d.raw ? 'raw' : d.materialKind } : {}) };
  };
  return { key: row.key, partId: row.partId, lineType: row.lineType, ...info(row.refId),
    unit: clean(row.original?.unit) || info(row.refId).unit, quantity: row.quantity, alternatives: row.alternatives.map(info) };
}
