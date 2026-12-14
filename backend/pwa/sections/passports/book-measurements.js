import { api, session } from '../../core/api.js';
import { numberOf, statusOf } from './common.js';

const axes = ['length', 'width', 'height'];
export const hasBookMeasurement = (key) => axes.includes(key) || key === 'weight';
export const routesToBookMeasurement = (key) => hasBookMeasurement(key) || ['dimensions', 'weightKg'].includes(key);
export const bookMeasurementKeys = (key) => key === 'dimensions' ? axes : [key === 'weightKg' ? 'weight' : key];

const format = (value) => value == null ? '' : String(value).replace('.', ',');
const present = (value) => Number(value) > 0 ? Number(value) : null;

export function measurementValue(input) {
  const text = String(input).trim();
  if (!/^\d+(?:[,.]\d+)?$/.test(text)) throw new Error('Введите положительное число. Дробную часть можно отделить запятой.');
  const value = Number(text.replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) throw new Error('Значение должно быть больше нуля.');
  return value;
}

export function productMeasurementPatch(key, product, value, shown) {
  const dimensions = product.dimensions ?? null;
  const weight = product.weightKg ?? null;
  if (key !== 'weight' && dimensions?.unit && dimensions.unit !== 'мм') {
    throw new Error('У изделия другая единица габаритов. Откройте карточку изделия для проверки и правки.');
  }
  const current = key === 'weight' ? weight : dimensions?.[key];
  if (present(current) !== present(shown)) {
    throw new Error('Значение в изделии изменилось. Скопируйте свой ввод и заново откройте книжку.');
  }
  if (key === 'weight') return { weightKg: value, expectedMeasurements: { weightKg: weight } };
  return {
    dimensions: { length: null, width: null, height: null, unit: 'мм', ...dimensions, [key]: value },
    expectedMeasurements: { dimensions },
  };
}

export function bookOrderContext(row, position) {
  const orderId = row.salesOrderId || position?.salesOrderId || null;
  const incomeId = row.incomeId || position?.incomeId || null;
  const conflict = ['salesOrderId', 'incomeId'].some((key) => row[key] && position?.[key] && String(row[key]) !== String(position[key]));
  return { orderId, incomeId, ...(row.productId ? { productId: row.productId } : {}), ...(conflict ? { conflict } : {}) };
}

export async function bookOrderMeasurementBlock({ orderId, incomeId, productId, conflict }, { signal } = {}) {
  if (conflict) return 'Связи паспорта и позиции не совпадают. Откройте книжку заново.';
  if (!orderId) return incomeId ? 'Не удалось подтвердить состояние договора для этой позиции.' : '';
  try {
    const [order, source] = await Promise.all([
      api('/salesorders/' + orderId, { signal }),
      incomeId ? api(`/passports/order/${orderId}/lines/${incomeId}/source`, { signal }) : null,
    ]);
    if (order.activeArchiveVersion != null || ['closed', 'cancelled'].includes(order.stage)) return 'Договор закрыт. Данные в книжке доступны для просмотра.';
    if (source?.selection?.mode === 'attachment') return 'Для позиции выбран вложенный паспорт.';
    if (productId && source && String(productId) !== String(source.productId ?? '')) {
      return 'Изделие позиции изменилось. Откройте книжку заново.';
    }
    return '';
  } catch {
    return 'Не удалось подтвердить возможность записи для этой позиции.';
  }
}

export async function assertBookMeasurementWritable(ctx) {
  const request = ctx.measurementSession;
  request.check();
  if (!ctx.isCurrent()) throw new Error('Книжка уже закрыта. Откройте её заново.');
  const block = await bookOrderMeasurementBlock(ctx.S.measurementOrder, request);
  request.check();
  if (block) throw new Error(block);
  if (!ctx.isCurrent()) throw new Error('Книжка уже закрыта. Откройте её заново.');
  return request;
}

export function bookMeasurement(ctx, key, label) {
  const { r, template } = ctx.S;
  const product = !!template || statusOf(r) === 'draft' && r.fromProduct === true;
  const number = numberOf(r);
  const scope = product ? 'В изделии' : number ? 'Только в паспорте № ' + number : 'Только в черновике';
  const missingBinding = !template && statusOf(r) === 'draft' &&
    r.readiness?.missing?.some(({ key: missing }) => ['productId', 'incomeId'].includes(missing));
  const unavailable = ctx.S.measurementBlock || (missingBinding ? 'Сначала проверьте связь черновика с изделием и позицией договора.' : '') || (product
    ? !session.sees('products') ? 'Для записи размеров изделия нужен доступ к разделу «Продукция».' : ''
    : statusOf(r) === 'draft' && !r.productId ? 'Для редактирования этого черновика требуется связанное изделие.' : '');
  const row = format(r[key]);
  return {
    measurement: key, label, scope, text: row, hint: unavailable,
    saveLabel: product ? 'Сохранить в изделие' : 'Сохранить',
    readonly: !!unavailable || (product ? !r.productId : !r.updatedAt),
    save: async (raw) => {
      const value = measurementValue(raw);
      if (value === Number(r[key])) return;
      const request = await assertBookMeasurementWritable(ctx);
      if (!product) {
        return api('/passports/' + r.id, { method: 'PATCH',
          signal: request.signal, query: statusOf(r) === 'issued' ? { newRevision: 1 } : undefined,
          body: { [key]: value, expectedUpdatedAt: r.updatedAt } });
      }
      const path = '/showcase/' + r.productId;
      const source = await api(path, { signal: request.signal });
      request.check();
      if (!ctx.isCurrent()) throw new Error('Книжка уже закрыта. Откройте её заново.');
      return api(path, { method: 'PATCH', signal: request.signal, body: productMeasurementPatch(key, source, value, r[key]) });
    },
  };
}
