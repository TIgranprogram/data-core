import type { Connection, Types } from 'mongoose';
import { sharedFind } from '../shared-collections';

/** Коллекции действующего каталога, в чьих `composition[]` может стоять ссылка на запись справочника. C127: + materials (состав детали). */
export const COMPOSITION_OWNER_COLLECTIONS = ['products', 'productmodules', 'materials'] as const;

/** Ссылки конструктора защищают карточку от удаления, но не увеличивают потребность. */
export function productCompositionRefs(lineType: 'module' | 'material' | 'product', refId: Types.ObjectId) {
  return [
    { composition: { $elemMatch: { lineType, 'placements.alternativeIds': refId } } },
    ...(lineType === 'product' ? [{ baseProductId: refId }] : []),
  ];
}

/**
 * Защита удаления (T1): используется ли запись в составе изделий/модулей.
 * Смотрит только действующие коллекции каталога; legacy-коллекции удалённого CRM-домена
 * (orders, quotations, costcalculations, purchaseorders, boms, workers) намеренно не проверяются.
 * `extra` — дополнительные условия по старым полям связи (напр. `productModuleIds`) для конкретной коллекции.
 */
export async function isUsedInComposition(
  db: Connection,
  lineType: 'module' | 'material' | 'product',
  refId: Types.ObjectId,
  extra: Partial<Record<(typeof COMPOSITION_OWNER_COLLECTIONS)[number], Record<string, unknown>[]>> = {},
): Promise<boolean> {
  const hits = await Promise.all(
    COMPOSITION_OWNER_COLLECTIONS.map((name) => {
      const filter = { $or: [{ composition: { $elemMatch: { lineType, refId } } }, ...(name === 'products' ? productCompositionRefs(lineType, refId) : []), ...(extra[name] ?? [])] };
      // Раньше без deletedAt: ссылка в составе снятой позиции всё ещё занята.
      if (name === 'materials') return sharedFind(db.collection('materials'), 'materials', filter, { projection: { _id: 1 }, includeDeleted: true }).limit(1).toArray().then((rows) => rows[0] ?? null);
      return db.collection(name).findOne(filter, { projection: { _id: 1 } });
    }),
  );
  return hits.some(Boolean);
}

/**
 * Единая база (2026-10-18): CRM kppdf пишет в ту же БД, поэтому ссылки из его таблиц
 * (заказы, КП, калькуляции, BOM, закупки, работники) снова блокируют удаление справочника.
 * Фильтры — те же, что были в kppdf до чистки T1.
 */
export type CrmRefKind = 'material' | 'product' | 'module' | 'workType';

export const CRM_REFERENCES: Record<CrmRefKind, Array<[string, (id: Types.ObjectId) => Record<string, unknown>]>> = {
  material: [
    ['costcalculations', (id) => ({ 'materials.materialId': id })],
    ['purchaseorders', (id) => ({ 'items.materialId': id })],
  ],
  product: [
    ['orders', (id) => ({ 'items.productId': id })],
    ['quotations', (id) => ({ 'items.productId': id })],
    ['costcalculations', (id) => ({ productId: id })],
    ['boms', (id) => ({ productId: id })],
  ],
  module: [['boms', (id) => ({ 'components.productComponentId': id })]],
  workType: [
    ['costcalculations', (id) => ({ 'labor.workTypeId': id })],
    ['workers', (id) => ({ workTypeIds: id })],
  ],
};

export async function isUsedByCrm(db: Connection, kind: CrmRefKind, refId: Types.ObjectId): Promise<boolean> {
  const hits = await Promise.all(
    CRM_REFERENCES[kind].map(([name, filter]) => db.collection(name).findOne(filter(refId), { projection: { _id: 1 } })),
  );
  return hits.some(Boolean);
}
