// Сверка PATCH общей корзины. Подтверждение записи и свежий снимок — разные вещи.
const EDIT_KEYS = ['requestId', 'expectedQty', 'expectedSupplierId', 'qty'];
const ROW_IDENTITY = ['supplierId', 'materialId', 'article', 'unit', 'title', 'notes', 'cuttingLocked'];
const hasQty = row => row && Object.hasOwn(row, 'qty') && (row.qty === null || Number.isFinite(row.qty));
const hasSupplier = row => Object.hasOwn(row, 'supplierId') && (row.supplierId === null || typeof row.supplierId === 'string');

function linkedById(basket) {
  if (!Array.isArray(basket.linkedRequests)) return null;
  const found = new Map();
  for (const row of basket.linkedRequests) {
    if (typeof row?.id !== 'string' || !row.id || found.has(row.id)) return null;
    found.set(row.id, row);
  }
  return found;
}

function labelFor(row) {
  const label = row?.article ? 'Артикул ' + row.article : row?.num ? 'Заявка №' + row.num : row?.title;
  return label ? label + ' · Количество' : 'Количество';
}

export function reviewBasketWrite(basket, sent) {
  if (basket?.state !== 'draft' || basket.orderedEditor || typeof basket.id !== 'string' || !basket.id) return;
  const snapshot = JSON.stringify(sent);
  const issued = JSON.parse(snapshot ?? '{}') || {};
  const original = linkedById(basket);
  const edits = Array.isArray(issued.linkedEdits) ? issued.linkedEdits : [];
  const byRequest = new Map(edits.filter(edit => edit?.requestId).map(edit => [edit.requestId, edit]));
  const qtyOnly = original && Number.isSafeInteger(basket.revision) && basket.revision > 0 &&
    issued.revision === basket.revision && Object.keys(issued).every(key => key === 'revision' || key === 'linkedEdits') &&
    edits.length > 0 && byRequest.size === edits.length && edits.every(edit => {
      const row = original.get(edit.requestId);
      return EDIT_KEYS.length === Object.keys(edit).length && EDIT_KEYS.every(key => Object.hasOwn(edit, key)) &&
        Number.isFinite(edit.qty) && edit.qty > 0 && hasQty(row) && hasSupplier(row) &&
        edit.qty !== row.qty && edit.expectedQty === row.qty && edit.expectedSupplierId === row.supplierId;
    });

  function compare(fresh) {
    const current = linkedById(fresh);
    const facts = [...byRequest].flatMap(([id, edit]) => {
      if (!Number.isFinite(edit.qty)) return [];
      const previous = original?.get(id);
      const row = current?.get(id);
      const currentQty = hasQty(row) ? String(row.qty ?? '') : current && !row ? 'Нет в корзине' : 'Количество недоступно';
      return [{ label: labelFor(previous || row), current: currentQty, asked: String(edit.qty) }];
    });
    const sameLinks = qtyOnly && current && current.size === original.size && [...original].every(([id, previous]) => {
      const row = current.get(id);
      return hasQty(row) && hasQty(previous) && hasSupplier(row) && hasSupplier(previous) &&
        ROW_IDENTITY.every(key => row[key] === previous[key]) &&
        (byRequest.has(id) || row.qty === previous.qty);
    });
    if (!sameLinks || fresh.state !== 'draft' || fresh.id !== basket.id) return { facts };
    const mayRetry = fresh.revision === basket.revision && edits.every(edit => current.get(edit.requestId).qty === edit.expectedQty);
    const savedValues = edits.every(edit => current.get(edit.requestId).qty === edit.qty);
    return { facts, mayRetry, savedValues };
  }

  return { compare, matches: candidate => JSON.stringify(candidate) === snapshot };
}
