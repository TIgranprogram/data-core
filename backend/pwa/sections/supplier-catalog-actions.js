import { api } from '../core/api.js';
import { go, patch } from '../core/router.js';
import { toast } from '../ui/kit/toast.js';
import { confirmDlg } from '../ui/kit/dialog.js';
import { openPopMenu } from '../ui/kit/pop-menu.js';
import { button } from '../ui/kit/index.js';

/**
 * Действия каталога номенклатуры (C036 Ш6): позиция (материал) и предложение поставщика.
 * Позицию правим и удаляем теми же формой и путём, что в «Остатках» (stock.js): форма — панель раздела stock, удаление — stock.remove.
 */
const isMaterial = (r) => r.kind === 'material';
const manual = (a) => !a || String(a).startsWith('manual:');
const cut = (s, n) => (s.length > n ? s.slice(0, n) : s);

/** Копия предложения: новая строка того же поставщика, артикул + « (копия)». */
export async function copyOffer(r, ctx) {
  const article = cut(manual(r.article) ? `${r.name} (копия)` : `${r.article} (копия)`, 100);
  const body = { supplierId: r.supplierId, article, name: r.name, color: r.color || '', unit: r.unit || '', note: r.note || '' };
  if (r.priceHint != null) body.price = r.priceHint;
  if (r.materialId) body.materialId = r.materialId;
  const res = await api('/supply/catalog/items', { method: 'POST', body });
  if (res.errors?.length) throw new Error(res.errors.join('; '));
  toast(`Создана копия предложения: ${article}`);
  ctx.changed();
  patch({ open: undefined, q: article, page: undefined });
}

/** Удаление предложения поставщика (позиция склада остаётся). */
export async function removeOffer(r, ctx) {
  if (!(await confirmDlg('Удалить предложение?', `Убрать «${r.name}» у поставщика «${r.supplierName}»? Позиция склада останется.`, { okText: 'Удалить', danger: true }))) return;
  await api(`/supply/catalog/items/${r.id}`, { method: 'DELETE' });
  toast('Предложение удалено');
  ctx.close(); ctx.changed();
}

/** Операции материала находятся в его карточке. */
export function cardActions(r) {
  return isMaterial(r) ? [] : [
    { label: 'Создать копию предложения', more: true, run: (row, ctx) => copyOffer(row, ctx) },
    { label: 'Удалить предложение…', more: true, danger: true, run: (row, ctx) => removeOffer(row, ctx) },
  ];
}

/** «+ Создать» в шапке: позиция номенклатуры (форма «Остатков») или предложение поставщика. */
export function createButton() {
  const b = button({ label: '+ Создать', kind: 'primary', onClick: () => openPopMenu({ anchor: b, side: 'down', groups: [{ items: [
    { label: 'Позиция номенклатуры', onSelect: () => go('stock', { new: '1', open: undefined, fill: undefined }) },
    { label: 'Предложение поставщика', onSelect: () => patch({ new: '1', open: undefined }) },
  ] }] }) });
  return b;
}
