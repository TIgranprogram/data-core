import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession, type Connection } from 'mongoose';
import { COMPOSITION_DEPTH, moduleLines, type CompLine } from '../../common/catalog/composition-expand';
import { sharedFind } from '../../common/shared-collections';
import type { SavedLine } from './project-match';

type Line = Pick<SavedLine, 'productId' | 'sourceNo'>;
type Edge = { key: string; quantity: number; unit: string; dimensions: string };
type Kind = 'product' | 'module' | 'material';
const collections = { product: 'products', module: 'productmodules', material: 'materials' };
// Состав общий для всех фирм. Сохраняем один узел на карточку, даже если она встречается в нескольких ветках.
export type ProjectComposition = Record<string, Edge[] | null>;

function children(kind: Kind, doc: Record<string, unknown>): CompLine[] {
  const composition = Array.isArray(doc.composition) ? doc.composition : [];
  if (composition.length) return composition;
  if (kind === 'product' && Array.isArray(doc.productModuleIds)) {
    return doc.productModuleIds.map(refId => ({ lineType: 'module', refId, quantity: 1 }));
  }
  if (kind === 'module' && Array.isArray(doc.materials)) return moduleLines({ id: String(doc._id), materials: doc.materials });
  return [];
}

function edge(line: CompLine): Edge {
  const kind = String(line.lineType || 'material');
  const id = String(line.refId).toLowerCase();
  const quantity = Number(line.quantity);
  if (!Object.prototype.hasOwnProperty.call(collections, kind) || !Types.ObjectId.isValid(id) || !Number.isFinite(quantity) || quantity <= 0) {
    throw new ConflictException('Проверьте ссылку и количество элемента состава КП');
  }
  const dims = (line as { overrideDimensions?: Record<string, unknown> }).overrideDimensions;
  return { key: kind + ':' + id, quantity, unit: String(line.unit ?? '').trim(),
    dimensions: JSON.stringify([dims?.length, dims?.width, dims?.height, dims?.unit]) };
}

export async function projectComposition(db: NonNullable<Connection['db']>, lines: Line[], session?: ClientSession) {
  const graph: ProjectComposition = {};
  const pending = new Set(lines.flatMap(l => l.productId ? ['product:' + l.productId] : []));
  for (let depth = 0; pending.size; depth++) {
    if (depth > COMPOSITION_DEPTH) throw new ConflictException('Слишком много уровней вложенности для сверки состава КП');
    const level = [...pending];
    pending.clear();
    for (const key of level) graph[key] = null;
    // Внутри транзакции запросы последовательны. На уровень нужен один запрос каждого типа.
    for (const kind of Object.keys(collections) as Kind[]) {
      const ids = level.filter(k => k.startsWith(kind + ':')).map(k => new Types.ObjectId(k.split(':')[1]));
      if (!ids.length) continue;
      const filter = { _id: { $in: ids }, deletedAt: null };
      // Поле composition материалов за пределами контракта проекций C254.
      const docs = kind === 'material'
        ? await sharedFind(db.collection('materials'), 'materials', filter, { findOptions: { session } }).toArray()
        : await db.collection(collections[kind]).find(kind === 'product' ? { ...filter, status: { $ne: 'archived' } } : filter,
          { session, projection: { composition: 1, productModuleIds: 1, materials: 1 } }).toArray();
      for (const doc of docs) {
        // Идентификаторы строк и порядок при перезаписи меняются без изменения состава.
        const edges = children(kind, doc).map(edge).sort((a, b) => a.key.localeCompare(b.key)
          || a.quantity - b.quantity || a.unit.localeCompare(b.unit) || a.dimensions.localeCompare(b.dimensions));
        graph[kind + ':' + String(doc._id)] = edges;
        for (const e of edges) if (!(e.key in graph)) pending.add(e.key);
      }
    }
  }
  return graph;
}

// Номер в исходной ведомости может повторяться. В ответ не включаем внутренние коды, имена и ссылки узлов.
export function compositionChanges(lines: Line[], saved: ProjectComposition | undefined, current: ProjectComposition, showQuantity: boolean) {
  function difference(root: string) {
    if (!saved) return 'состав ранее не зафиксирован';
    const visited = new Set([root]);
    for (const key of visited) {
      const before = saved[key], after = current[key];
      if (!before || !after) {
        if (before !== after) return 'изменилась доступность элемента';
        continue;
      }
      if (before.length !== after.length) return after.length > before.length ? 'добавлен элемент' : 'удалён элемент';
      for (const [i, old] of before.entries()) {
        const next = after[i];
        if (old.key !== next.key) return 'заменён элемент';
        if (old.quantity !== next.quantity) return 'изменилось количество элемента' + (showQuantity ? ` (${old.quantity} → ${next.quantity})` : '');
        if (old.unit !== next.unit) return 'изменилась единица измерения';
        if (old.dimensions !== next.dimensions) return 'изменились размеры элемента';
        visited.add(old.key);
      }
    }
  }
  return lines.flatMap(({ productId, sourceNo }, index) => {
    const reason = productId && difference('product:' + productId);
    return reason ? [`Строка ${sourceNo} (позиция ${index + 1}) — ${reason}. Согласуйте состав КП заново`] : [];
  });
}
