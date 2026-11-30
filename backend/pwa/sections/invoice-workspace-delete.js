import { session } from '../core/api.js';
import { confirmDlg, toast, toastError } from '../ui/kit/index.js';
import { permissions } from './invoice-workspace-state.js';
import { deleteInvoice } from './invoice-workspace-api.js';

const deletingInvoices = new Set();
export async function removeWholeInvoice(invoice, ctx) {
  if (!permissions(invoice, session).deleteInvoice || deletingInvoices.has(invoice.id)) return;
  deletingInvoices.add(invoice.id);
  try {
    const title = invoice.no ? `Удалить счёт № ${invoice.no}?` : 'Удалить счёт без номера?';
    const details = [invoice.supplierName, `Позиций: ${(invoice.requests || []).length}`].filter(Boolean).join(' · ');
    if (!await confirmDlg(title, `${details}. Счёт будет удалён. Заявки сохранятся, заказанные позиции вернутся в «Заказать».`, { okText: 'Удалить счёт', danger: true })) return;
    await deleteInvoice(invoice.id);
    ctx.close();
    ctx.changed();
    toast('Счёт удалён');
  } catch (error) { toastError(error, 'удалить счёт'); }
  finally { deletingInvoices.delete(invoice.id); }
}
