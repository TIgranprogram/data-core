import { basketGroups, basketSupplierLabel } from './request-supplier-groups.js';
import { downloadXlsx } from '../core/xlsx-write.js';
import { pipeOrderFromMetres, pipeOrderFromPieces } from './request-cart-pipes.js';

// Те же правила, что в request-cart-pipe-input.js, без импорта kit: строки для поставщика
// должны открываться в node:test, не поднимая DOM.
const orderLength = (row) => row.orderLengthM || row.pipe?.lengthM;
function pipeOrder(row, quantity) {
  const length = orderLength(row);
  if (!['pieces', 'metres'].includes(row.pipe?.unitMode) || !(length > 0)) return null;
  return row.pipe.unitMode === 'pieces' ? pipeOrderFromPieces(quantity, length) : pipeOrderFromMetres(quantity, length);
}

function articleOf(row, byMaterial) {
  if (row.linked && String(row.article ?? '').trim()) return String(row.article);
  const id = String(row.materialId || '');
  const source = id ? byMaterial.get(id) : null;
  if (source) return String(source.article ?? '');
  if (!row.pipe) return String(row.article ?? '');
  const variant = id ? row.pipe.sourceMaterials?.find(item => String(item.materialId) === id) : null;
  return String(variant?.article ?? '');
}

export function exportCart(rows, numberOf, suppliers, items = []) {
  const byMaterial = new Map(items.filter(item => item.materialId || item.id).map(item => [String(item.materialId || item.id), item]));
  const lines = basketGroups(rows).flatMap(group => {
    const supplier = basketSupplierLabel(group, suppliers);
    return group.rows.map(row => {
      const qty = numberOf(row.qty);
      const order = pipeOrder(row, row.qty);
      return [row.name, articleOf(row, byMaterial), row.unit || '', qty, row.grade || '',
        orderLength(row) || '', order?.pieces ?? (row.unit === 'шт' || row.pipe?.unitMode === 'pieces' ? qty : ''),
        order?.metres ?? (row.unit === 'м' || row.pipe?.unitMode === 'metres' ? qty : ''), supplier];
    });
  });
  downloadXlsx('Заявки из каталога.xlsx', [
    ['Наименование', 'Артикул', 'Единица', 'Количество', 'Марка', 'Длина хлыста, м', 'Штуки', 'Метры', 'Поставщик'],
    ...lines,
  ], 'Заявки');
}

/** Строки запроса поставщику из сохранённого счёта: только имя, количество и единица. */
export function supplierRequestRows(requests = []) {
  return [
    ['Наименование', 'Единица', 'Количество'],
    ...requests
      .filter((line) => !line.deletedAt && line.status !== 'cancelled')
      .map((line) => {
        const ordered = 'orderedQty' in line ? line.orderedQty : line.qty;
        const qty = ordered == null || ordered === '' ? NaN : Number(ordered);
        return [
          String(line.title || line.materialName || 'Позиция'),
          String(line.unit || ''),
          Number.isFinite(qty) ? qty : String(ordered ?? ''),
        ];
      }),
  ];
}

/** Excel для поставщика из карточки закупки; статусы и цены не попадают в файл. */
export function exportInvoiceForSupplier(invoice) {
  const supplier = String(invoice.supplierName || 'поставщик').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  const label = invoice.no ? `Счёт ${invoice.no}` : 'Запрос поставщику';
  downloadXlsx(`${label} · ${supplier}.xlsx`, supplierRequestRows(invoice.requests), 'Запрос');
}

const russian = value => value.toLocaleString('ru-RU', { maximumFractionDigits: 6 });
/** API создаёт одну заявку на materialId в его основной единице. Сохраняем
 * раскрой заказа с ручными длинами в штатном примечании этой заявки. */
export function bulkLines(rows, numberOf) {
  const byMaterial = new Map();
  for (const row of rows) {
    if (!byMaterial.has(row.materialId)) byMaterial.set(row.materialId, []);
    byMaterial.get(row.materialId).push(row);
  }
  return [...byMaterial].map(([materialId, variants]) => {
    const qty = Number(variants.reduce((sum, row) => sum + numberOf(row.qty), 0).toPrecision(15));
    if (!variants.some(row => row.orderLengthM)) return { materialId, qty };
    const details = variants.map(row => {
      const order = pipeOrder(row, row.qty);
      return order ? russian(order.pieces) + ' шт × ' + russian(orderLength(row)) + ' м'
        : russian(numberOf(row.qty)) + ' ' + row.unit + ' без указания длины';
    });
    return { materialId, qty, note: 'Хлысты: ' + details.join('; ') };
  });
}
