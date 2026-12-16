import { basketArticleKey, basketLineFacts, basketLineIdentity, basketMaterialIndex } from './basket-line-facts.js';
import { basketGroups, basketSupplierLabel, supplierGroup } from './request-supplier-groups.js';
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

const columns = ['Наименование', 'Артикул', 'Единица', 'Количество', 'Марка', 'Длина хлыста, м', 'Штуки', 'Метры', 'Поставщик'];

function spreadsheetLine(row, qty, supplier, material) {
  const { name } = basketLineIdentity(row, row.linked ? undefined : material);
  const { article } = basketLineFacts(row, material);
  const ownArticle = basketArticleKey(row.article), sourceArticle = basketArticleKey(material?.article);
  const matches = !ownArticle || !sourceArticle || ownArticle === sourceArticle;
  const source = matches ? material : null;
  const grade = row.grade || row.materialGrade || source?.materialGrade || '';
  // Длина в заказе приоритетна. Несколько длин в сохранённом раскрое к одной величине не приводятся.
  const mixed = row.linked && /^Хлысты:/i.test(row.note || row.notes || '');
  const sourceLength = source?.metal === 'pipe' && Number(source.dims?.length) > 0 && !mixed ? Number(source.dims.length) / 1000 : '';
  const length = orderLength(row) || sourceLength;
  const unit = row.unit || '';
  const mode = row.pipe?.unitMode || (unit === 'шт' ? 'pieces' : unit === 'м' ? 'metres' : null);
  const order = pipeOrder({ orderLengthM: length, pipe: { unitMode: mode } }, qty);
  const pieces = mode === 'pieces' ? qty : order?.metres === qty ? order.pieces : '';
  const metres = mode === 'metres' ? qty : order?.metres ?? '';
  return [name, article, unit, qty, grade, length, pieces, metres, supplier];
}

export function cartSpreadsheet(rows, numberOf, suppliers, items = [], withPhotos = false) {
  const byMaterial = basketMaterialIndex(items);
  const lines = basketGroups(rows).flatMap(group => {
    const supplier = basketSupplierLabel(group, suppliers);
    return group.rows.map(row => {
      const source = byMaterial.get(String(row.materialId || ''));
      const ownPhotos = withPhotos ? basketLineFacts(row).photos : [];
      return {
        cells: spreadsheetLine(row, numberOf(row.qty), supplier, source),
        photos: withPhotos && !ownPhotos.length ? basketLineFacts(row, source).photos : ownPhotos,
      };
    });
  });
  return { columns, lines };
}

export function exportCart(rows, numberOf, suppliers, items = []) {
  const { columns, lines } = cartSpreadsheet(rows, numberOf, suppliers, items);
  downloadCartSpreadsheet(columns, lines);
}

export function downloadCartSpreadsheet(columns, lines) {
  downloadXlsx('Корзина.xlsx', [columns, ...lines.map(line => line.cells)], 'Заявки');
}

export function liveSupplierLines(invoice) {
  return (invoice.requests || []).filter(line => !line.deletedAt && line.status !== 'cancelled'
    && (!invoice.id || !line.invoiceId || String(invoice.id) === String(line.invoiceId)));
}

function orderedQuantity(line) {
  const ordered = 'orderedQty' in line ? line.orderedQty : line.qty;
  return ordered == null || ordered === '' ? '' : Number.isFinite(Number(ordered)) ? Number(ordered) : String(ordered);
}

/** Сохраняем исходную величину заказа и используем те же графы, что у корзины. */
export function supplierRequestRows(requests = [], { id, supplierId, supplierName, items } = {}) {
  const byMaterial = basketMaterialIndex(items);
  const invoice = { id, requests };
  return [columns, ...liveSupplierLines(invoice).map(line => {
    const supplier = supplierGroup(supplierId || supplierName ? { supplierId, supplierName } : line).label;
    return spreadsheetLine({ ...line, linked: true }, orderedQuantity(line), supplier, byMaterial.get(String(line.materialId || '')));
  })];
}

export function exportInvoiceForSupplier(invoice, items) {
  const safe = value => String(value).replace(/[\\/:*?"<>|]+/g, ' ').trim();
  const supplier = safe(invoice.supplierName || 'поставщик');
  const label = invoice.no ? 'Счёт ' + safe(invoice.no) : 'Запрос поставщику';
  downloadXlsx(label + ' · ' + supplier + '.xlsx', supplierRequestRows(invoice.requests, { ...invoice, items }), 'Заявки');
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
