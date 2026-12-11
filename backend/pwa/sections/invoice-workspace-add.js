import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { actions, button, SUPPLY_STATUS, textInput, toast, toastError } from '../ui/kit/index.js';
import { addBody, assertOperation, permissions } from './invoice-workspace-state.js';
import { writeInvoice } from './invoice-workspace-api.js';

export async function invoiceCommandError(invoice, ctx, error) {
  if (invoice._draftLines && error.status === 409) await ctx.setRow({ id: invoice.id, _refreshError: error, _draftConflict: true });
  else toastError(error);
}

/** Компактная форма новой заявки внизу экрана счёта — без перехода в раздел «Заявки». */
export function newRequestBar(invoice, ctx, refreshInvoice) {
  const p = permissions(invoice, session);
  if (!p.add || invoice._draftLines) return null;
  const panel = h('div', { class: 'iw-new', hidden: true });
  const title = textInput({ label: 'Название новой позиции', placeholder: 'Название позиции', cls: 'wide' });
  const qtyInp = textInput({ label: 'Количество', type: 'number', value: '1' });
  qtyInp.input.min = '0';
  qtyInp.input.step = 'any';
  const unit = textInput({ label: 'Единица', max: 40, value: 'шт' });
  title.input.name = 'title';
  qtyInp.input.name = 'qty';
  unit.input.name = 'unit';
  const toggle = button({ label: '+ Новая позиция', kind: 'ghost', onClick: () => { panel.hidden = !panel.hidden; if (!panel.hidden) title.focus(); } });
  const create = button({ label: 'Создать и добавить', kind: 'primary', onClick: async () => {
    const name = title.value.trim();
    if (!name) { toast('Впишите название', { error: true }); title.focus(); return; }
    const q = Number(qtyInp.value);
    if (!Number.isFinite(q) || q <= 0) { toast('Количество должно быть больше нуля', { error: true }); return; }
    try {
      const created = await api('/supply/requests', { method: 'POST', body: {
        title: name, qty: q, unit: unit.value.trim() || 'шт',
        statusLabel: SUPPLY_STATUS.requested.label, requestedBy: session.name,
        ...(invoice.supplierId ? { supplierId: invoice.supplierId, supplierName: invoice.supplierName } : {}),
      } });
      assertOperation(invoice, session, 'add');
      const body = addBody(invoice, [created.id]);
      const ok = await ctx.run(async () => {
        await writeInvoice(invoice, session, 'add', body);
        toast('Заявка создана и добавлена в счёт');
        ctx.changed();
        await refreshInvoice(invoice, ctx);
      });
      if (!ok) return;
    } catch (e) { toastError(e); }
  } });
  panel.replaceChildren(
    h('div', { class: 'iw-new-grid' }, title.el, qtyInp.el, unit.el),
    actions(create, button({ label: 'Отмена', kind: 'ghost', onClick: () => { panel.hidden = true; } })));
  return h('div', { class: 'iw-new-wrap' }, toggle, panel);
}
