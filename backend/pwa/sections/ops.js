import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { parseNum, plural } from '../core/format.js';
import { modal } from '../ui/kit/dialog.js';
import { toast } from '../ui/kit/toast.js';
import { row, failBlock, button } from '../ui/kit/index.js';
import { applyRequestRows } from './request-bulk-result.js';
import { receiptReviewLink } from './request-receipt-stock.js';

/* Приёмка машины по счёту — блок «Ждём поставку» в правой панели «Принять» (sections/stock-ops.js). Раздел «Операции» упразднён (SK-4b). */
export function arrivalsBlock(onDone) {
  const box = h('section', { class: 'panel ops-arrivals' });
  async function load() {
    let res;
    try { res = await api('/supply/requests', { query: { status: 'ordered,paid', limit: 500 } }); }
    catch (e) {
      if (e?.status === 403) { box.hidden = true; return; }
      box.hidden = false;
      box.replaceChildren(failBlock(e, load, { text: 'Счета к приёмке не загрузились' }));
      return;
    }
    const groups = new Map();
    for (const r of res.items) {
      const inv = String(r.invoiceNo || '').replace(/^\s*сч[её]т\s*№?\s*/i, '').trim();
      const key = (inv ? 'Счёт № ' + inv : 'Без номера счёта') + ' · ' + (r.supplierName || 'поставщик не указан');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    box.hidden = !groups.size;
    box.replaceChildren(
      h('div', { class: 'panel-head' }, h('h3', null, `Ждём поставку: ${groups.size} ${plural(groups.size, 'счёт', 'счёта', 'счетов')}`),
        h('span', { class: 'muted small' }, 'Приехала машина — найдите счёт и примите всё разом')),
      h('div', { class: 'ops-arr-list' }, ...[...groups].map(([key, rs]) => row({ title: key, meta: rs.slice(0, 3).map((r) => r.title).join(' · ') + (rs.length > 3 ? ` · ещё ${rs.length - 3}` : ''),
        side: h('span', { class: 'muted small nowrap' }, `${rs.length} ${plural(rs.length, 'позиция', 'позиции', 'позиций')}`),
        action: button({ label: 'Принять…', size: 'S', onClick: () => acceptGroup(key, rs) }) }))));
  }
  async function acceptGroup(key, rs) {
    if ((await acceptRequestSelection('Приёмка: ' + key, rs))?.succeededIds.length) { await load(); onDone(); }
  }
  box.hidden = true;
  return { el: box, load };
}

/** Принять несколько заявок разом: галочка — приехало, количество правится. Возвращает ID принятых заявок. */
export async function acceptRequestSelection(title, rs) {
    const rows = rs.map((r) => ({ r, on: h('input', { type: 'checkbox', checked: !!r.materialId, disabled: !r.materialId }), q: h('input', { inputmode: 'decimal', value: String(r.qty ?? ''), disabled: !r.materialId }) }));
    const done = await modal({
      title,
      okText: 'Принять отмеченное',
      body: h('div', null,
        h('p', { class: 'hint' }, 'Снимите галочку с того, что не приехало; поправьте количество, если пришло меньше. Отмеченное поступит на склад, заявки станут «Получено».'),
        h('div', { class: 'ops-arr-dlg' }, ...rows.map(({ r, on, q }) => row({ tag: 'label', lead: on, title: r.title, meta: [r.paid ? 'оплачено' : 'не оплачено', r.orderLabel].filter(Boolean).join(' · '),
          side: [q, h('span', { class: 'muted small' }, r.unit || '')], below: !r.materialId && receiptReviewLink(r) })))),
      onOk: async () => {
        const pickd = rows.filter((x) => x.on.checked).map((x) => ({ r: x.r, n: parseNum(x.q.value) }));
        if (!pickd.length) throw new Error('Ничего не отмечено');
        const bad = pickd.find((x) => !(x.n > 0));
        if (bad) throw new Error(`Укажите количество для «${bad.r.title}»`);
        return pickd;
      },
    });
    if (!done) return;
    const result = await applyRequestRows(done.map(({ r, n }) => ({ ...r, receivedQty: n })), (r) =>
      api(`/supply/requests/${r.id}/receive`, { method: 'POST', body: { qty: r.receivedQty, clientUid: 'arr-' + r.id + '-' + r.receivedQty } }));
    const count = result.succeededIds.length;
    toast(`Принято на склад: ${count} ${plural(count, 'позиция', 'позиции', 'позиций')}`, {
      error: !!result.failures.length, sub: result.failures[0],
    });
    return result;
}
/** Для внешних вызовов, которым нужно только количество принятых позиций. */
export async function acceptRequests(title, rows) {
  const result = await acceptRequestSelection(title, rows);
  return result?.succeededIds.length || 0;
}
