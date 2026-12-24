import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { parseNum, qty } from '../core/format.js';
import { confirmDlg } from '../ui/kit/dialog.js';
import { errText } from '../ui/kit/errors.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { button } from '../ui/kit/index.js';
import { issueToFields } from './issue.js';
import { activeReservations, editReservation, reservationTargets } from './reservations.js';

/*
 * «Выдать из брони» и «Снять бронь» по одной позиции склада — в правой панели (SK-9, вместо окон карточки позиции).
 * Адрес: ?of=stockop&new=1&op=fromres|unreserve&materialId=<id>. Брони позиции берутся с сервера при открытии панели.
 */
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
const stub = (text) => ({ el: h('p', { class: 'muted' }, text), dirty: () => false, focus: () => {}, readonly: true, read: () => ({ values: {} }) });

/** Идентификатор материала отбирает строки, идентификатор брони определяет действие. */
async function reservesOf(materialId, unitFallback) {
  const { items, zone, check } = await activeReservations();
  const groups = items.map(g => ({ ...g, lines: g.lines.filter(l => l.materialId === materialId && l.qty > 0) }));
  const labels = await reservationTargets(groups);
  check();
  const rows = groups.flatMap(g => g.lines.map(l => ({
    id: l.id, qty: l.qty, unit: l.unit || unitFallback || '', group: g.name,
    target: labels.get(l.id), hanging: l.hanging ?? g.hanging,
  })));
  return { rows, zone, check };
}
const where = r => [r.group || 'Бронь', r.target].filter(Boolean).join(' · ');

/** «Выдать из брони»: количество и объект — из брони, можно поменять; несколько броней — отметить, какие. */
export async function buildFromReserve(materialId) {
  if (!materialId) return stub('Откройте «Выдать из брони» из карточки позиции склада.');
  let it, rows, zone, check;
  try { it = await api('/stock/items/' + materialId); ({ rows, zone, check } = await reservesOf(materialId, it.unit)); } catch (e) { return stub('Не удалось открыть: ' + errText(e)); }
  if (!rows.length) return stub('Активной брони у позиции нет — выдавать нечего.');
  const clientUid = uid(); // повторное нажатие после сбоя связи не задвоит выдачу
  let touched = false;
  const chosen = new Set(rows.length === 1 ? [rows[0].id] : []);
  const inputs = new Map();
  const to = issueToFields(rows.length === 1 && rows[0].group && rows[0].group !== 'Бронь' ? rows[0].group : '');
  const list = h('ul', { class: 'spec-list' }, ...rows.map((r) => {
    const q = h('input', { inputmode: 'decimal', value: String(r.qty), class: 'rs-qty', 'aria-label': 'Сколько выдать' });
    inputs.set(r.id, q);
    q.addEventListener('input', () => { touched = true; });
    const cb = h('input', { type: 'checkbox', checked: chosen.has(r.id), 'aria-label': 'Выдать из этой брони', onchange: () => { touched = true; if (cb.checked) chosen.add(r.id); else chosen.delete(r.id); } });
    return h('li', { class: 'spec-row' }, cb,
      h('div', { class: 'spec-main' }, h('div', { class: 'clip', title: where(r) }, where(r)), h('small', { class: r.hanging ? 'neg' : 'muted' }, r.hanging ? `висящая: ${r.hanging.toLowerCase()}` : `в брони ${qty(r.qty)} ${r.unit}`)),
      q, h('span', { class: 'muted' }, r.unit));
  }));
  const el = h('div', null,
    zone ? h('p', { class: 'hint' }, zone) : null,
    h('p', { class: 'hint' }, `${it.name}: на складе ${qty(it.quantity)} ${it.unit || ''}, в брони ${qty(it.reservedQty)}. Количество и «кому» взяты из брони; меньше — остаток брони останется.`),
    rows.length > 1 ? h('div', { class: 'section-title' }, 'Из каких броней выдать') : null,
    list,
    h('div', { class: 'form-grid sop-foot' }, to.el));

  async function save() {
    check();
    const lines = [];
    for (const r of rows) {
      if (!chosen.has(r.id)) continue;
      const n = parseNum(inputs.get(r.id).value);
      if (n === undefined || Number.isNaN(n) || !(n > 0)) throw new Error('Впишите, сколько выдать, — число больше нуля');
      if (n > r.qty) throw new Error(`В брони «${where(r)}» только ${qty(r.qty)} ${r.unit}`);
      lines.push({ reservationId: r.id, qty: n });
    }
    if (!lines.length) throw new Error('Отметьте, из какой брони выдавать');
    const r = await api('/stock/reservations/issue', { method: 'POST', body: { lines, ...to.value(), clientUid } });
    const changed = () => window.dispatchEvent(new CustomEvent('data-changed'));
    toast(`Выдано из брони: ${it.name}`, { undo: async () => { await api(`/stock/batch/${r.batchId}/cancel`, { method: 'POST' }); changed(); toast('Выдача отменена, бронь вернулась'); } });
    return r;
  }
  return { el, dirty: () => touched, focus: () => inputs.values().next().value?.focus(), read: () => ({ values: { save } }) };
}

/** «Снять бронь»: сколько вернуть в свободный остаток; ниже — брони позиции, каждую можно снять целиком или изменить. */
export async function buildUnreserve(materialId) {
  if (!materialId) return stub('Откройте «Снять бронь» из карточки позиции склада.');
  let it, rows, zone, check;
  try { it = await api('/stock/items/' + materialId); ({ rows, zone, check } = await reservesOf(materialId, it.unit)); } catch (e) { return stub('Не удалось открыть: ' + errText(e)); }
  if (!(it.reservedQty > 0)) return stub('В брони у позиции ничего нет.');
  let touched = false;
  const unit = it.unit || '';
  let reserved = it.reservedQty, qtyEdited = false;
  const qIn = h('input', { inputmode: 'decimal', value: String(reserved), 'aria-label': 'Сколько снять с брони' });
  qIn.addEventListener('focus', () => qIn.select());
  qIn.addEventListener('input', () => { qtyEdited = true; });
  const note = h('input', { maxlength: 300, placeholder: 'основание, необязательно' });
  for (const i of [qIn, note]) i.addEventListener('input', () => { touched = true; });
  const box = h('div');
  const hint = h('p', { class: 'hint' });
  // Снятие количеством применяется к старейшим броням материала без отбора по зоне.
  const complete = () => rows.length > 0 && Math.abs(rows.reduce((sum, r) => sum + r.qty, 0) - reserved) < 1e-9;
  const partial = 'Видны не все брони. Общее снятие недоступно. Снимайте нужные брони построчно.';
  const draw = () => {
    qIn.disabled = note.disabled = !complete();
    hint.textContent = it.name + ': в брони ' + qty(reserved) + ' ' + unit + '. ' + (reserved <= 0 ? 'Брони сняты.'
      : complete() ? 'Общее снятие идёт с самых ранних броней. Для конкретного заказа нажмите «Снять» в его строке.' : partial);
    box.replaceChildren(...(rows.length ? [h('div', { class: 'section-title' }, `Брони позиции (${rows.length})`),
    h('ul', { class: 'spec-list' }, ...rows.map((r) => h('li', { class: 'spec-row' }, h('span'),
      h('div', { class: 'spec-main' }, h('div', { class: 'clip', title: where(r) }, where(r)), r.hanging ? h('small', { class: 'neg' }, `висящая: ${r.hanging.toLowerCase()}`) : null),
      h('span', { class: 'num nowrap' }, `${qty(r.qty)} ${r.unit}`),
      h('span', { class: 'res-acts' },
        button({ label: 'Изменить', kind: 'ghost', size: 'S', onClick: () => editReservation(r.id) }),
        button({ label: 'Снять', kind: 'ghost', size: 'S', onClick: async (e) => {
          const btn = e.currentTarget; // после await в событии currentTarget уже null
          if (!(await confirmDlg('Снять бронь?', `«${where(r)}» — ${qty(r.qty)} ${r.unit} снова станет свободным.`, { okText: 'Снять бронь', danger: true }))) return;
          btn.disabled = true;
          try {
            check();
            await api('/stock/reservations/' + r.id + '/release', { method: 'POST' });
            toast('Бронь снята');
            window.dispatchEvent(new CustomEvent('data-changed'));
            rows = rows.filter(x => x !== r);
            reserved = Math.max(0, reserved - r.qty);
            if (!qtyEdited) qIn.value = String(reserved);
            draw();
          } catch (er) { toastError(er); btn.disabled = false; }
        } })))))] : []));
  };
  draw();
  const el = h('div', null,
    zone ? h('p', { class: 'hint' }, zone) : null, hint,
    h('div', { class: 'form-grid' },
      h('label', { class: 'field' }, h('span', null, `Сколько снять с брони${unit ? ', ' + unit : ''}`), qIn),
      h('label', { class: 'field wide' }, h('span', null, 'Основание'), note)),
    box);

  async function save() {
    check();
    if (!complete()) throw new Error(reserved > 0 ? partial : 'Брони сняты.');
    const n = parseNum(qIn.value);
    if (n === undefined || Number.isNaN(n) || !(n > 0)) throw new Error('Впишите, сколько снять, — число больше нуля');
    if (n > reserved) throw new Error(`В брони только ${qty(reserved)} ${unit}`);
    const r = await api(`/stock/items/${it.id}/move`, { method: 'POST', body: { type: 'unreserve', qty: n, note: note.value.trim() || undefined } });
    toast(`Снято с брони: ${qty(n)} ${unit}`);
    return r;
  }
  return { el, dirty: () => touched, focus: () => qIn.focus(), read: () => ({ values: { save } }) };
}

