import { arrivalGroups, selectedArrival } from './stock-arrivals.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { parseNum, plural, qty } from '../core/format.js';
import { modal } from '../ui/kit/dialog.js';
import { toast } from '../ui/kit/toast.js';
import { row, failBlock, button } from '../ui/kit/index.js';
import { applyRequestRows } from './request-bulk-result.js';
import { receiptReviewLink } from './request-receipt-stock.js';

/* Приёмка машины по счёту — блок «Ждём поставку» в правой панели «Принять» (sections/stock-ops.js). Раздел «Операции» упразднён (SK-4b). */
export function arrivalsBlock(onDone, arrival) {
  const box = h('section', { class: 'panel ops-arrivals' });
  async function load() {
    let res;
    try { res = await api('/supply/requests', { fresh: arrival != null, query: { status: 'ordered,paid', limit: 500 } }); }
    catch (e) {
      if (e?.status === 403) { box.hidden = true; return; }
      box.hidden = false;
      box.replaceChildren(failBlock(e, load, { text: 'Счета к приёмке не загрузились' }));
      return;
    }
    const groups = selectedArrival(arrivalGroups(res.items), arrival);
    box.hidden = !groups.length && arrival == null;
    if (arrival != null && !groups.length) {
      box.replaceChildren(h('p', { class: 'hint' }, 'Состав поставки изменился или счёт недоступен. Вернитесь на склад и выберите поставку заново.'));
      return;
    }
    box.replaceChildren(
      h('div', { class: 'panel-head' }, h('h3', null, `Ждём поставку: ${groups.length} ${plural(groups.length, 'счёт', 'счёта', 'счетов')}`),
        h('span', { class: 'muted small' }, 'Приехала машина — найдите счёт и примите всё разом')),
      h('div', { class: 'ops-arr-list' }, ...groups.map(({ title: key, items: rs }) => row({ title: key, meta: rs.slice(0, 3).map((r) => r.title).join(' · ') + (rs.length > 3 ? ` · ещё ${rs.length - 3}` : ''),
        side: h('span', { class: 'muted small nowrap' }, `${rs.length} ${plural(rs.length, 'позиция', 'позиции', 'позиций')}`),
        action: button({ label: 'Принять…', size: 'S', onClick: () => acceptGroup(key, rs) }) }))));
  }
  async function acceptGroup(key, rs) {
    const result = await acceptRequestSelection('Приёмка: ' + key, rs);
    if (!result?.succeededIds.length) return;
    if (arrival == null) await load();
    else box.replaceChildren(h('p', { class: 'hint' }, 'Приёмка записана. Для следующей поставки или оставшихся позиций вернитесь к списку на складе.'));
    onDone();
  }
  box.hidden = true;
  return { el: box, load };
}

// У открытой строки после частичного прихода qty уже содержит остаток.
// Ввод в корзине не меняет ни исходный документ, ни подтверждённый приход.
function receiptLine({ r, on, q }) {
  const received = Number(r.receivedQty ?? 0);
  const ordered = r.receiptOrderedQty ?? (received === 0 ? r.qty : undefined);
  const amount = n => Number.isFinite(n) && n >= 0 ? [qty(n), r.unit].filter(Boolean).join(' ') : '—';
  const summary = h('span');
  const refresh = () => {
    const current = on.checked ? parseNum(q.value) : 0;
    summary.textContent = [
      r.paid ? 'оплачено' : 'не оплачено', r.orderLabel,
      'По документам ' + amount(Number(ordered)), 'В корзине ' + amount(current),
      'Оприходовано ' + amount(received),
    ].filter(Boolean).join(' · ');
  };
  on.addEventListener('change', refresh);
  q.addEventListener('input', refresh);
  refresh();
  return row({ tag: 'label', lead: on, title: r.title, meta: summary,
    side: [q, h('span', { class: 'muted small' }, r.unit || '')], below: !r.materialId && receiptReviewLink(r) });
}

/** Принять несколько заявок разом: галочка — приехало, количество правится. Возвращает ID принятых заявок. */
export async function acceptRequestSelection(title, rs) {
    const rows = rs.map((r) => ({ r, on: h('input', { type: 'checkbox', checked: !!r.materialId, disabled: !r.materialId }), q: h('input', { inputmode: 'decimal', value: String(r.qty ?? ''), disabled: !r.materialId }) }));
    const done = await modal({
      title,
      okText: 'Принять отмеченное',
      body: h('div', null,
        h('p', { class: 'hint' }, 'Снимите галочку с того, что не приехало; поправьте количество, если пришло меньше. Отмеченное поступит на склад, заявки станут «Получено».'),
        h('div', { class: 'ops-arr-dlg' }, ...rows.map(receiptLine))),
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
