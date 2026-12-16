import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { attachCombo, modal, stack, textInput, toastError } from '../ui/kit/index.js';
import { partnerAction } from './lookups.js';
import { supplyKey } from '../ui/kit/badges.js';

export function needsRequestSupplier(r) {
  return supplyKey(r) === 'ordered' && !r.supplierId && !String(r.supplierName || '').trim()
    && !r.invoiceId && !r.invoiceNo && !r.invoiceDate && !r.paid && !r.paidAt && !r.receivedAt && !r.receivedTo && !(r.receivedQty > 0);
}

async function supplierChoices() {
  const list = [];
  for (let page = 1; ; page++) {
    const result = await api('/partners', { query: { type: 'supplier', limit: 500, page } });
    const batch = result.items || [];
    list.push(...batch.map(s => ({ value: String(s.id), label: s.name, sub: [s.shortName !== s.name ? s.shortName : '', s.inn ? 'ИНН ' + s.inn : ''].filter(Boolean).join(' · ') })));
    if (!batch.length || list.length >= (result.total ?? list.length)) return list;
  }
}

export async function pickRequestSupplier(r, { formation = false } = {}) {
  const available = formation ? supplyKey(r) === 'requested' && !r.invoiceId && !r.invoiceNo && !r.paid
    : needsRequestSupplier(r);
  if (!session.canEdit || !session.sees('requests') || !available) return null;
  return supplierDialog({
    title: formation && (r.supplierId || r.supplierName) ? 'Сменить поставщика' : 'Выбрать поставщика',
    submit: picked => api('/supply/requests/' + encodeURIComponent(r.id), { method: 'PATCH', body: { supplierId: picked.value } }),
  });
}

export function supplierDialog({ title, note, submit, okText = 'Назначить', exclude }) {
  let choices = [], picked, loaded = false;
  const field = textInput({ label: 'Поставщик', placeholder: 'Название или ИНН' });
  const control = field.input;
  const status = h('div', { class: 'hint', role: 'status' }, 'Загружаем поставщиков…');
  const reload = async () => {
    choices = (await supplierChoices()).filter(s => s.value !== exclude); loaded = true;
    status.hidden = true;
    combo.refresh();
  };
  const created = async name => {
    try {
      await reload();
      if (!control.isConnected) return;
      const matches = choices.filter(s => s.label.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'));
      picked = matches.length === 1 ? matches[0] : null;
      control.value = name;
      if (picked) combo.close();
      else control.focus();
    } catch (e) { toastError(e, 'обновить список поставщиков'); }
  };
  const combo = attachCombo(control, { options: () => choices, onPick: s => { picked = s; control.value = s.label; },
    extra: text => !exclude && loaded && session.canEdit ? partnerAction('supplier', text, choices.map(s => s.label), created) : [] });
  control.addEventListener('input', () => { if (control.value !== picked?.label) picked = null; });
  const result = modal({ title, body: stack(note ? h('p', { class: 'hint' }, note) : null, field.el, status), okText,
    onOk: async () => {
      if (!picked || picked.label !== control.value) throw new Error('Выберите поставщика из справочника');
      return submit(picked);
    } });
  control.focus();
  reload().catch(e => { status.hidden = false; status.textContent = e.message || 'Не удалось загрузить список поставщиков'; });
  return result.finally(() => combo.close());
}
