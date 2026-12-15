import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { actions, attachCombo, button, INVOICE_STATUS, SUPPLY_STATUS, textInput, toast, toastError } from '../ui/kit/index.js';
import { addBody, assertOperation, permissions } from './invoice-workspace-state.js';
import { getBusyRequests, getCandidates, getInvoice, writeInvoice } from './invoice-workspace-api.js';
import { qty } from '../core/format.js';
import { attachFreeDraft, mergeDraftLines } from './request-invoice-merge.js';
import { basketDropNotice } from './request-basket-moves.js';

const currentLines = item => (item.requests || []).filter(row => !row.deletedAt && row.status !== 'cancelled');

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

/** Поле «+» → выпадающий список заявок; выбор сразу добавляет в счёт. */
export function wireInvoiceAddPicker(invoice, ctx, refreshInvoice, lineTitle, input, wrap) {
  const p = permissions(invoice, session);
  if (!p.add || (invoice._draftLines && !invoice.supplierId)) return null;
  const invoiceLines = currentLines(invoice);
  const freeDraft = p.basketEditable && !!invoice.supplierId && invoiceLines.length > 0 &&
    invoiceLines.every(row => row.status === 'ordered' && row.supplierId === invoice.supplierId &&
      (row.freeDraftOrigin === true || (row.basketOrder?.id && row.basketOrder.operationId))) &&
    !invoice.date && !invoice.fileIds?.length;
  let cache = [];
  let searchSequence = 0;
  const fromName = (f) => `счёт ${f.no ? '№' + f.no : 'без номера'}${f.status && INVOICE_STATUS[f.status] ? ' · ' + INVOICE_STATUS[f.status].label.toLowerCase() : ''}`;
  const load = async (q, sequence) => {
    try {
      const [r, busy] = await Promise.all([getCandidates(invoice, { page: 1, q, limit: 80, freeDraft }), (invoice._draftLines ? Promise.resolve([]) : getBusyRequests(invoice, { q })).catch((e) => { toastError(e, 'заявки из других счетов'); return []; })]);
      if (sequence !== searchSequence || !input.isConnected || document.activeElement !== input) return false;
      cache = [
        ...(r.items || []).filter(x => !freeDraft || x.status === 'requested').map((x) => ({
          value: x.id,
          label: lineTitle(x),
          sub: [`${qty(x.qty)} ${x.unit || ''}`.trim(), SUPPLY_STATUS[x.status === 'ordered' && x.paid ? 'paid' : x.status]?.label].filter(Boolean).join(' · '),
          ...(busy.length ? { group: 'Свободные заявки' } : {}),
        })),
        // заявки в другом счёте: выбор — перенос сюда (из оплаченного — нельзя, деньги уже ушли)
        ...busy.map((x) => ({
          value: x.id,
          label: lineTitle(x),
          sub: [`${qty(x.qty)} ${x.unit || ''}`.trim(), `сейчас в: ${fromName(x.from)}`, x.from.status === 'paid' ? 'оплачен — перенести нельзя' : 'выбрать — перенести сюда'].join(' · '),
          group: 'В других счетах',
          from: x.from,
        })),
      ];
      return true;
    } catch (e) {
      if (sequence !== searchSequence || !input.isConnected) return false;
      toastError(e, 'загрузить заявки'); cache = [];
      return false;
    }
  };
  attachCombo(input, {
    options: () => cache,
    empty: () => invoice._draftLines ? 'У поставщика нет свободных заявок' : 'Нет свободных заявок и заявок в других счетах — создайте новую ниже',
    onPick: async (o) => {
      input.value = '';
      try {
        assertOperation(invoice, session, 'add');
        if (o.from) {
          if (invoice.status !== 'draft' || invoice.partial || !invoice.supplierId || (o.from.status && o.from.status !== 'draft')) {
            throw new Error('Перенос доступен только между совместимыми черновиками одного поставщика.');
          }
          const source = await getInvoice(o.from.id, { fresh: true });
          const sourceRows = currentLines(source), origin = sourceRows.find(row => row.id === o.value)?.basketOrder;
          if (source.status !== 'draft' || source.supplierId !== invoice.supplierId || source.partial || !origin?.id || !origin.operationId) {
            throw new Error('Перенос доступен только между совместимыми черновиками одного поставщика.');
          }
          await ctx.run(async () => {
            await mergeDraftLines({ sourceId: o.from.id, targetId: invoice.id, origin, moveRequestIds: [o.value],
              expectedSource: sourceRows.map(row => row.id), expectedTarget: currentLines(invoice).map(row => row.id) });
            basketDropNotice('Заявка перенесена в счёт');
            await refreshInvoice(invoice, ctx);
          });
          return;
        }
        const ok = await ctx.run(async () => {
          if (freeDraft) await attachFreeDraft({ targetId: invoice.id, supplierId: invoice.supplierId, requestIds: [o.value],
            expectedTarget: invoiceLines.map(row => row.id) });
          else {
            await writeInvoice(invoice, session, 'add', addBody(invoice, [o.value]));
            ctx.changed();
          }
          if (freeDraft) basketDropNotice('Заявка добавлена в счёт');
          else toast('Заявка добавлена в счёт');
          await refreshInvoice(invoice, ctx);
        });
        if (!ok) return;
      } catch (error) {
        if ((o.from || freeDraft) && !error.sessionCancelled && (error.status === 409 || !error.status || error.status >= 500)) {
          await refreshInvoice(invoice, ctx);
        }
        await invoiceCommandError(invoice, ctx, error);
      }
    },
  });
  // список открывается щелчком (или вводом) раньше, чем пришли заявки, — после загрузки перерисовать его
  let redraw = false;
  const loadAndShow = async (q, sequence) => {
    if (!(await load(q, sequence))) return;
    redraw = true; input.dispatchEvent(new Event('input')); redraw = false;
  };
  input.addEventListener('focus', () => loadAndShow(input.value.trim(), ++searchSequence));
  input.addEventListener('input', () => {
    if (redraw) return;
    const sequence = ++searchSequence;
    clearTimeout(input._t);
    input._t = setTimeout(() => loadAndShow(input.value.trim(), sequence), 220);
  });
  return h('div', { class: 'iw-add-row' }, wrap, h('p', { class: 'hint' }, invoice._draftLines ? 'Выберите свободную заявку этого поставщика.' : 'Позиция счёта — это заявка. Клик по полю — список заявок к заказу; выбор сразу добавляет позицию в счёт. Позицию из другого счёта — переносит сюда. Нет в списке (доставка, услуга) — «+ Новая позиция».'));
}
