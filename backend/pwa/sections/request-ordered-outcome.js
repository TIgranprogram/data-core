const positiveQty = qty => Number.isFinite(qty) && qty > 0;
const identity = ['materialId', 'article', 'num', 'unit', 'title', 'notes', 'status', 'invoiceId', 'salesOrderId',
  'salesOrderLineId', 'supplierId', 'color'];
const neighbor = ['orderedQty', 'receivedQty', 'receiptOrderedQty', 'priceHint', 'unitPrice', 'lineAmount', 'paid', 'paidAt'];
const equalFields = (left, right, fields) => left && right && fields.every(key => left[key] === right[key]);
const sameOrigin = (left, right) => left.basketOrder?.id === right.basketOrder?.id &&
  left.basketOrder?.operationId === right.basketOrder?.operationId;
export const validRevision = version => Number.isSafeInteger(version) && version >= 0;

export function orderedRows(rows) {
  if (!Array.isArray(rows)) return null;
  const ids = new Set(), active = new Map();
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !row.id || ids.has(row.id)) return null;
    ids.add(row.id);
    if (row.deletedAt || row.status === 'cancelled') continue;
    if (!positiveQty(row.qty)) return null;
    active.set(row.id, row);
  }
  return active;
}

/** Ответ PATCH подтверждает точный состав, количества и новую версию. */
export function confirmsOrderedWrite(base, original, saved, body) {
  const before = orderedRows(original);
  const after = orderedRows(saved.requests);
  if (!before || !after?.size || !validRevision(saved.version) || saved.version <= base.revision ||
    saved.id !== base.invoiceId || saved.supplierId !== base.supplierId || saved.status !== 'draft' || saved.partial) return false;
  if ([...after.values()].some(row => row.status !== 'ordered' || row.invoiceId !== base.invoiceId || row.supplierId !== saved.supplierId)) return false;
  const edits = new Map((body.edits || []).map(edit => [edit.requestId, edit]));
  const removed = new Set(body.removeIds || []);
  for (const [id, row] of before) {
    const next = after.get(id);
    if (removed.has(id)) { if (next) return false; continue; }
    const edit = edits.get(id);
    if (!next || next.qty !== (edit?.qty ?? row.qty) || !equalFields(row, next, identity)) return false;
    if (base.fullDraft && !sameOrigin(row, next)) return false;
  }
  const tuple = ({ materialId, qty, notes }) => JSON.stringify([materialId, qty, notes?.trim() || '']);
  const added = [...after].filter(([id]) => !before.has(id)).map(([, row]) => row);
  return JSON.stringify(added.map(tuple).sort()) === JSON.stringify((body.items || []).map(tuple).sort());
}

export function orderedOutcome(base, sent) {
  const snapshot = JSON.stringify(sent);
  const issued = JSON.parse(snapshot);
  const original = orderedRows(base.linkedRequests);
  const edits = Array.isArray(issued.edits) ? issued.edits : [];
  const byId = new Map(edits.map(edit => [edit.requestId, edit]));
  const qtyOnly = original?.size && validRevision(base.revision) && issued.version === base.revision &&
    Array.isArray(issued.removeIds) && !issued.removeIds.length && Array.isArray(issued.items) && !issued.items.length &&
    Object.keys(issued).every(key => ['version', 'edits', 'removeIds', 'items'].includes(key)) &&
    edits.length > 0 && byId.size === edits.length && edits.every(edit => {
      const row = original.get(edit.requestId);
      return Object.keys(edit).length === 3 && positiveQty(edit.qty) && row?.qty === edit.expectedQty && row.qty !== edit.qty;
    });

  function compare(fresh) {
    const current = orderedRows(fresh.linkedRequests);
    const facts = edits.map(edit => {
      const previous = original?.get(edit.requestId);
      const row = current?.get(edit.requestId);
      const label = previous?.article ? 'Артикул ' + previous.article : previous?.num ? 'Заявка №' + previous.num : previous?.title || 'Позиция';
      return { label: label + ' · Количество', current: row ? String(row.qty) : 'Нет в корзине', asked: String(edit.qty) };
    });
    const consistent = qtyOnly && fresh.orderProof && fresh.id === base.id && fresh.supplierId === base.supplierId &&
      current?.size === original.size && [...original].every(([id, previous]) => {
        const row = current.get(id);
        return equalFields(previous, row, identity) && row.cuttingLocked === previous.cuttingLocked &&
          (!base.fullDraft || sameOrigin(previous, row)) &&
          (byId.has(id) || (row.qty === previous.qty && equalFields(previous, row, neighbor)));
      });
    if (!consistent) return { facts };
    const mayRetry = fresh.orderedEditable && fresh.revision === base.revision &&
      edits.every(edit => {
        const previous = original.get(edit.requestId), row = current.get(edit.requestId);
        return row.qty === edit.expectedQty && equalFields(previous, row, neighbor);
      });
    const savedValues = fresh.revision > base.revision && edits.every(edit => current.get(edit.requestId).qty === edit.qty);
    return { facts, mayRetry, savedValues };
  }

  return { compare, matches: candidate => JSON.stringify(candidate) === snapshot };
}
