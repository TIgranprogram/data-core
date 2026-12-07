import { h } from '../core/dom.js';
import { exportInvoiceForSupplier } from './request-cart-output.js';
import { stack, button, actions, toast, toastError } from '../ui/kit/index.js';
import { adminAction } from './admin-override.js';

const hasLiveLines = (invoice) => (invoice.requests || []).some((line) => !line.deletedAt && line.status !== 'cancelled');

export const downloadSupplierExcel = (invoice) => {
  exportInvoiceForSupplier(invoice);
  toast('Файл для поставщика скачан');
};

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
    primary: { label: 'Скачать Excel для поставщика', run: () => downloadSupplierExcel(invoice) },
  };
}

/** Кнопка Excel под позициями + приёмка; подсказка, если строк нет. */
export function supplierExcelBar(invoice, receiveButtons = []) {
  const hasLines = hasLiveLines(invoice);
  return stack(
    actions(
      button({
        label: 'Скачать Excel для поставщика',
        kind: 'ghost',
        disabled: !hasLines,
        title: hasLines ? 'Скачать наименование, количество и единицу для поставщика' : 'Добавьте позицию — тогда можно скачать файл для поставщика',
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
