import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { exportInvoiceForSupplier, liveSupplierLines } from './request-cart-output.js';
import { stack, button, actions, toast, toastError, buildForm } from '../ui/kit/index.js';
import { adminAction } from './admin-override.js';

export const CORRECT_SUPPLIER_LABEL = 'Исправить поставщика';

export async function buildSupplierCorrection(invoice, { suppliers, refresh }) {
  const { items = [] } = await suppliers();
  const options = items.filter(s => s.id && String(s.id) !== String(invoice.supplierId)).map(s => ({ value: String(s.id), label: s.name }));
  const preview = h('span', { role: 'status' });
  const form = buildForm([
    { section: CORRECT_SUPPLIER_LABEL, fixed: true },
    { note: h('span', null, 'Текущий поставщик: ', h('b', null, invoice.supplierName || 'Не указан')) },
    { note: 'Поставщик изменится в счёте и его позициях. Прежний договор будет снят. Оплаты и приёмка не изменятся.' },
    { key: 'supplierId', label: 'Новый поставщик', type: 'select', choose: true, required: true, wide: true, options, hint: preview },
    { key: 'reason', label: 'Причина исправления', type: 'textarea', required: true, max: 500, wide: true },
    options.length ? null : { note: 'Нет другого поставщика для выбора. Сначала добавьте его в «Контрагентах».' },
  ].filter(Boolean));
  const supplier = form.el.querySelector('select[name=supplierId]');
  supplier.addEventListener('change', () => { preview.textContent = supplier.value ? supplier.selectedOptions[0].textContent : ''; });
  const recovery = h('div', { hidden: true });
  let conflicted = false;
  return {
    ...form,
    el: h('div', { 'data-invoice-operation': 'correctSupplier' }, form.el, recovery),
    bindSave: fn => fn(options.length > 0, CORRECT_SUPPLIER_LABEL),
    get conflicted() { return conflicted; },
    read: () => {
      const result = form.read();
      if (result.errors) return result;
      const { supplierId, reason } = result.values;
      const error = !options.some(s => s.value === supplierId) ? { key: 'supplierId', message: 'Выберите нового поставщика из списка' }
        : reason.length < 3 ? { key: 'reason', message: 'Укажите причину — не меньше 3 символов' } : null;
      if (error) {
        form.markErrors([error]);
        return { errors: { [error.key]: error.message } };
      }
      const version = Number(invoice.version ?? 0);
      if (!Number.isInteger(version) || version < 0) throw new Error('Обновите счёт перед сохранением — версия неизвестна');
      return { values: { invoice, operation: 'correctSupplier', body: { supplierId, reason, version, confirmed: true } } };
    },
    onError: error => {
      // Конфликт номера можно исправить выбором поставщика. При неизвестном исходе запись не повторяем.
      if (error.status === 409 && error.data?.code === 'INVOICE_NUMBER_EXISTS') return;
      if (!(error.status === 409 || error.status === 0 || error.status >= 500)) return;
      conflicted = true;
      recovery.hidden = false;
      recovery.replaceChildren(h('p', { class: 'hint' }, 'Ввод остался в форме. Обновите счёт и проверьте поставщика перед повторным исправлением.'),
        actions(button({ label: 'Обновить счёт', onClick: refresh })));
    },
  };
}

const supplierExports = new WeakMap();

export function downloadSupplierExcel(invoice) {
  if (!supplierExports.has(invoice)) {
    const lines = liveSupplierLines(invoice);
    if (!lines.length) return;
    const needsCatalog = lines.some(line => line.materialId && (!String(line.article ?? '').trim() || !line.grade && !line.materialGrade));
    const catalog = needsCatalog ? api('/stock/lookup', { query: { catalog: '1' }, fresh: true }).catch(error => {
      if (error.status !== 403) throw error;
      return { items: [] }; // Недоступные складские реквизиты остаются пустыми.
    }) : Promise.resolve({ items: [] });
    const pending = catalog.then(({ items }) => {
      if (!Array.isArray(items)) throw new Error('Не удалось прочитать справочник номенклатуры');
      exportInvoiceForSupplier(invoice, items);
      toast('Файл для поставщика скачан');
    }).catch(error => toastError(error, 'скачать Excel для поставщика')).finally(() => supplierExports.delete(invoice));
    supplierExports.set(invoice, pending);
  }
  return supplierExports.get(invoice);
}

export const invoiceCardTitle = (invoice) => invoice.no
  ? `Счёт № ${invoice.no}`
  : (invoice.status === 'draft' ? 'Запрос поставщику' : 'Счёт без номера');

export const invoiceCardSub = (invoice, date) => [
  invoice.supplierName || 'Поставщик не указан',
  invoice.date ? date(invoice.date) : (invoice.status === 'draft' ? 'номер и дата появятся после ответа поставщика' : ''),
].filter(Boolean).join(' · ');

/** Главный шаг для черновика без номера: скачать запрос поставщику. */
export function draftSupplierNext(invoice) {
  if (!(invoice.status === 'draft' && !invoice.no)) return null;
  return {
    text: 'Скачайте Excel для поставщика, затем внесите номер и дату полученного счёта.',
  };
}

/** Кнопка Excel под позициями + приёмка; подсказка, если строк нет. */
export function supplierExcelBar(invoice, receiveButtons = []) {
  const hasLines = liveSupplierLines(invoice).length > 0;
  return stack(
    actions(
      button({
        label: 'Скачать Excel для поставщика',
        kind: 'ghost',
        disabled: !hasLines,
        title: hasLines ? 'Скачать состав счёта для поставщика' : 'Добавьте позицию — тогда можно скачать файл для поставщика',
        onClick: () => downloadSupplierExcel(invoice),
      }),
      ...receiveButtons,
    ),
    !hasLines ? h('p', { class: 'hint' }, 'Пока нет позиций — файл для поставщика скачать нельзя.') : null,
  );
}

/** Администратор: снять оплату или откатить приёмку позиции. */
export async function overrideInvoice(invoice, ctx, kind, line, lineTitle) {
  try {
    const path = kind === 'unpay' ? `/supply/invoices/${invoice.id}/unpay` : `/supply/requests/${line.id}/rollback-receipt`;
    const done = await adminAction(path, kind === 'unpay'
      ? { title: 'Снять оплату со счёта?', okText: 'Снять оплату', lead: 'Счёт вернётся в «Получен счёт», деньги уйдут из календаря оплат. Запись о снятии сохранится.' }
      : { title: 'Отменить приёмку?', okText: 'Отменить приёмку', lead: line.receivedTo === 'direct'
        ? `Приёмка позиции «${lineTitle(line)}» будет отменена, позиция вернётся на прежний этап.`
        : `Позиция «${lineTitle(line)}» уйдёт со склада и вернётся на прежний этап.` });
    if (!done) return;
    toast(kind === 'unpay' ? 'Оплата снята' : 'Приёмка отменена');
    ctx.changed();
    await ctx.reload();
  } catch (error) { toastError(error); }
}
