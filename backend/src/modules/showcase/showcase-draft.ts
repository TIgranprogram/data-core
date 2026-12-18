import type { Types } from 'mongoose';
import { skuKey } from '../../common/text/search-norm';

export function internalCode(identity: unknown, sku: string) {
  return typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity) &&
    skuKey(sku) === skuKey('КП-' + identity.slice(0, 16));
}

/** Одинаковые умолчания ручной карточки и черновика из проекта КП. */
export function showcaseDraft(sku: string, fields: Record<string, unknown>) {
  const now = new Date();
  return {
    sku, kind: 'good', unit: 'шт', status: 'draft', listPrice: 0, basePrice: 0, costPrice: 0, defaultMarkupPercent: 30, stockQty: 0,
    photoIds: [], mainPhotoId: null, productModuleIds: [], composition: [], isActive: true, deletedAt: null,
    hasPassport: false, hasDrawing: false, ...fields,
    ...(fields.photoIds ? { mainPhotoId: (fields.photoIds as Types.ObjectId[])[0] ?? null } : {}),
    source: 'showcase', createdAt: now, updatedAt: now,
  };
}
