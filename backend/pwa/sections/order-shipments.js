import { api, apiFile, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { isoDay, newUid, parseNum, qty } from '../core/format.js';
import { current, patch } from '../core/router.js';
import { confirmDlg } from '../ui/kit/dialog.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { failBlock } from '../ui/kit/busy.js';
import { emptyState } from '../ui/kit/empty.js';
import { posPic } from '../ui/pos-pic.js';

import { table, button, clamp, openPopMenu, section, stack } from '../ui/kit/index.js';
/**
 * Отгрузки заказа и история (ТЗ ОТГ/ИСТ). Блоки в карточке заказа + правая панель «Отгрузить» (`of=shipdo&open=<orderId>`).
 * Сервер: GET/POST /salesorders/:id/shipments, DELETE /shipments/:id, GET /shipments/:id/pdf, GET /salesorders/:id/history.
 */
export const canShip = () => ['admin', 'manager'].includes(session.role) || session.user?.isOwner === true;
const changed = () => window.dispatchEvent(new CustomEvent('data-changed'));
const pdf = (s) => apiFile(`/shipments/${s.id}/pdf`, { fallback: `${s.number || 'otgruzka'}.pdf` }).catch((e) => toastError(e, 'открыть накладную'));

// В API дата отгрузки — календарный день, записанный как полночь UTC.
const shipmentMonth = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const shipmentDay = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC' });

function shipmentRow(s, onChange) {
  const lines = s.lines || [];
  const totals = new Map();
  for (const { unit = '', qty: value } of lines) totals.set(unit, (totals.get(unit) || 0) + Number(value));
  const amount = [...totals].map(([unit, n]) => [qty(n), unit].filter(Boolean).join(' ')).join(' · ');
  const side = amount.length <= 18 ? amount || qty(s.qtyTotal) : null;
  const info = [s.who?.name, s.reason && 'Причина: ' + s.reason, s.note].filter(Boolean).join(' · ');
  const cancel = async () => {
    if (!(await confirmDlg(`Отменить ${s.number || 'отгрузку'}?`, 'Остаток по позициям вернётся, этап заказа пересчитается.', { okText: 'Да, отменить', danger: true }))) return;
    more.classList.add('is-busy'); more.disabled = true;
    try { await api(`/shipments/${s.id}`, { method: 'DELETE' }); toast('Отгрузка отменена'); changed(); onChange?.(); }
    catch (er) { toastError(er, 'отменить отгрузку'); more.classList.remove('is-busy'); more.disabled = false; }
  };
  const more = canShip() ? button({ label: 'Ещё', size: 'S', onClick: () => openPopMenu({ anchor: more,
    groups: [{ items: [{ label: 'Отменить', danger: true, onSelect: cancel }] }] }) }) : null;
  const day = Number.isFinite(Date.parse(s.date)) ? shipmentDay.format(new Date(s.date)) : 'Без даты';
  return section({ plain: true, title: [day, s.number].filter(Boolean).join(' · '),
    sub: [s.docNo && '№ ' + s.docNo, s.receiver && 'Получатель: ' + s.receiver, !side && amount].filter(Boolean).join(' · '),
    side,
    body: [
      table({ label: 'Состав ' + (s.number || 'отгрузки'), columns: [{ label: '', pic: true }, { label: 'Позиция', wrap: true }, { label: 'Количество', num: true }],
        rows: lines.map(l => ({ cells: [posPic(l.photo, 'sm'),
          h('div', null, clamp(l.title), l.unfinishedWork ? clamp('До завершения изготовления', { cls: 'muted' }) : null),
          [qty(l.qty), l.unit].filter(Boolean).join(' ')] })) }),
      info ? h('div', { class: 'muted' }, info) : null,
      h('div', { class: 'actions' }, button({ label: 'Накладная', size: 'S', onClick: () => pdf(s) }), more),
    ] });
}

function shipmentGroups(items, onChange) {
  const months = new Map();
  for (const s of items) {
    const month = Number.isFinite(Date.parse(s.date)) ? shipmentMonth.format(new Date(s.date)) : 'Без даты';
    if (!months.has(month)) months.set(month, new Map());
    const groups = months.get(month);
    // Вся отгрузка относится к одной группе, даже если работа не завершена лишь по одной позиции.
    const group = s.lines?.some(l => l.unfinishedWork) ? 'Есть незавершённые работы' : 'Без незавершённых работ';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(shipmentRow(s, onChange));
  }
  return stack(...[...months].map(([title, groups]) => section({ title, open: true, tone: 'neutral',
    body: [...groups].map(([name, rows]) => section({ title: name, plain: true, open: true, count: rows.length, body: rows })) })));
}

/** Блок «Отгрузки» в карточке заказа. */
export function shipmentsBlock(order, onChange, { bare = false } = {}) {
  const body = h('div', null, h('div', { class: 'muted' }, 'Загрузка…'));
  const load = () => api(`/salesorders/${order.id}/shipments`).then((d) => {
    const items = d.items || [];
    // C136: этап «Отгружен» без записей (до учёта) — кнопку не показывать, иначе POST даёт 400
    const open = canShip() && !d.legacyShipped && ![order.stage, d.stage].some(stage => ['closed', 'cancelled', 'shipped'].includes(stage));
    body.replaceChildren(...[
      d.legacyShipped ? h('p', { class: 'hint' }, 'Отгружено до учёта отгрузок — новая отгрузка недоступна. Чтобы оформить снова, смените этап вручную (⋯ → Вернуть на прежний этап).') : null,
      items.length ? shipmentGroups(items, onChange)
        : (d.legacyShipped ? null : emptyState({ title: 'Отгрузок пока нет', hint: open ? 'Нажмите «Отгрузить» — выберите позиции и количество.' : '' })),
      open ? h('div', { class: 'actions' }, button({ label: typeof d.shippable === 'number' ? `Отгрузить (${d.shippable} готово)` : 'Отгрузить', kind: 'primary', onClick: () => patch({ of: 'shipdo', open: order.id, pick: undefined }, { replace: false }) })) : null,
    ].filter(Boolean));
  }).catch((e) => body.replaceChildren(failBlock(e)));
  load();
  if (bare) return h('div', null, ...[].concat(body)); // внутри раскрывашки «Отгрузки» — без второго такого же заголовка
  return section({ title: 'Отгрузки', tone: 'gold', open: true, body });
}

export { historyBlock } from './order-history.js';

/** Правая панель «Отгрузить». */
function form(order, ctx) {
  const root = h('div', null, h('div', { class: 'muted' }, 'Загрузка…'));
  api(`/salesorders/${order.id}/shipments`).then((d) => {
    // C136: прямая ссылка of=shipdo на уже «Отгружен» до учёта — объяснение вместо формы и 400
    if (d.legacyShipped || (d.stage === 'shipped' && !(d.items || []).length)) {
      root.replaceChildren(emptyState({
        title: 'Отгрузка уже отмечена',
        hint: 'Заказ отмечен «Отгружен» до учёта отгрузок. Чтобы оформить новую — смените этап вручную (⋯ → Вернуть на прежний этап).',
      }));
      return;
    }
    if (['closed', 'cancelled'].includes(d.stage)) {
      root.replaceChildren(emptyState({ title: 'Отгрузка недоступна', hint: 'Заказ закрыт или отменён.' }));
      return;
    }
    const rem = new Map((d.remaining || []).map((x) => [String(x.incomeId), x]));
    const left = (l) => rem.get(String(l.id))?.left ?? l.left ?? 0;
    const lines = (order.lines || []).filter((l) => left(l) > 0);
    const why = (l) => rem.get(String(l.id)) || {};
    const canChoose = (l) => why(l).canShip !== false || why(l).requiresProductionReason === true;
    const blocked = lines.filter((l) => !canChoose(l));
    if (!lines.length) { root.replaceChildren(emptyState({ title: 'Отгружать нечего', hint: 'Остаток по всем позициям нулевой или у позиций не указано количество — укажите его в позиции.' })); return; }
    // C124: из подвала заказа — pick=<incomeId,…>: отмечены только эти позиции
    const only = current().params.pick ? new Set(String(current().params.pick).split(',')) : null;
    const rows = lines.filter(canChoose).map((l) => {
      const needsProductionReason = why(l).requiresProductionReason === true;
      const inp = h('input', { type: 'text', inputmode: 'decimal', size: 6, value: String(left(l)), 'aria-label': 'Сколько: ' + l.title });
      const on = h('input', { type: 'checkbox', checked: !needsProductionReason && (!only || only.has(String(l.id))), 'aria-label': 'Отгрузить: ' + l.title });
      return { l, left: left(l), inp, on, needsProductionReason };
    });
    const date0 = h('input', { type: 'date', value: isoDay() });
    const recv = h('input', { maxlength: 200, placeholder: 'Кто принял' });
    const docNo = h('input', { maxlength: 100, placeholder: 'УПД, ТН…' });
    const reason = h('textarea', { rows: 2, maxlength: 500 });
    const reasonTitle = h('span');
    const reasonBox = h('label', { class: 'field wide' }, reasonTitle, reason);
    const note = h('input', { maxlength: 500, placeholder: 'Примечание' });
    const picked = () => rows.filter(r => r.on.checked).map(r => ({
      incomeId: r.l.id, qty: parseNum(r.inp.value) || 0, left: r.left, needsProductionReason: r.needsProductionReason,
    })).filter(r => r.qty > 0);
    let serverNeedsReason = false;
    function reasonLabel(selected) {
      if (!selected.length) return '';
      const sent = new Map(selected.map(r => [String(r.incomeId), r.qty]));
      const partial = lines.some(l => left(l) - (sent.get(String(l.id)) ?? 0) > 1e-9);
      if (serverNeedsReason || selected.some(r => r.needsProductionReason)) {
        return partial ? 'Причина неполной отгрузки до завершения изготовления' : 'Причина отгрузки до завершения изготовления';
      }
      return partial ? 'Причина неполной отгрузки' : '';
    }
    function sync() {
      const label = reasonLabel(picked());
      reasonBox.hidden = !label;
      reason.required = !!label;
      reasonTitle.textContent = label;
    }
    rows.forEach((r) => {
      r.inp.addEventListener('input', sync);
      r.on.addEventListener('change', () => { serverNeedsReason = false; sync(); });
    });
    sync();
    const blockedBox = blocked.length ? h('div', { class: 'shp-blocked' }, h('div', { class: 'section-title' }, 'Пока нельзя'),
      ...blocked.map((l) => { const w = why(l); return h('div', { class: 'shp-row shp-dim' }, posPic(w.photo, 'sm'), h('b', null, l.title), h('span', { class: 'muted' }, (w.missing || []).join('; ') || 'Не готово'),
        ...(w.links || []).map((k) => h('a', { href: k.href }, k.label))); })) : null;
    if (!rows.length) {
      const w = why(blocked[0]);
      const lk = (w.links || [])[0];
      root.replaceChildren(emptyState({ title: 'Отгружать пока нечего', hint: (w.missing || [])[0] || 'Позиции ещё не готовы.' }), lk ? h('p', null, h('a', { href: lk.href }, lk.label + ' →')) : null, blockedBox);
      return;
    }
    const send = button({ label: 'Отгрузить', kind: 'primary', onClick: async (e) => {
      const ls = picked();
      if (!ls.length) { toastError(new Error('Выберите позиции и впишите «Сколько».')); return; }
      if (ls.some((x) => x.qty > x.left)) { toastError(new Error('Больше остатка отгрузить нельзя.')); return; }
      if (reasonLabel(ls) && !reason.value.trim()) { toastError(new Error('Укажите причину отгрузки.')); reason.focus(); return; }
      const b = e.currentTarget; b.classList.add('is-busy'); b.disabled = true;
      try {
        const s = await api(`/salesorders/${order.id}/shipments`, { method: 'POST', body: { clientUid: newUid(), date: date0.value || isoDay(), lines: ls.map(({ incomeId, qty: q }) => ({ incomeId, qty: q })),
          ...(reason.value.trim() ? { reason: reason.value.trim() } : {}), ...(note.value.trim() ? { note: note.value.trim() } : {}), ...(docNo.value.trim() ? { docNo: docNo.value.trim() } : {}), ...(recv.value.trim() ? { receiver: recv.value.trim() } : {}) } });
        toast('Отгрузка записана'); changed();
        if (s?.id) pdf(s);
        ctx.close();
      } catch (er) {
        if (er.data?.code === 'REASON_REQUIRED') { serverNeedsReason = true; sync(); reason.focus(); }
        toastError(er, 'отгрузить'); b.classList.remove('is-busy'); b.disabled = false;
      }
    } });
    root.replaceChildren(
      h('div', { class: 'section-title' }, 'Позиции к отгрузке'),
      rows.some(r => r.needsProductionReason) ? h('p', { class: 'hint warn' }, 'Для отгрузки до завершения изготовления отметьте позицию и укажите причину.') : null,
      table({ columns: [{ label: '' }, { label: '' }, { label: 'Позиция', wrap: true }, { label: 'Осталось', num: true }, { label: 'Сколько' }],
        rows: rows.map((r) => ({ cells: [
          r.on, { v: posPic(why(r.l).photo, 'sm'), cls: 'pic-cell' },
          h('div', null, clamp(r.l.title, { lines: 2 }), r.needsProductionReason ? h('div', { class: 'muted' },
            clamp((why(r.l).missing || []).join(' · '), { lines: 2 }),
            ...(why(r.l).links || []).map(link => h('a', { href: link.href }, link.label))) : null),
          `${qty(r.left)} ${r.l.unit || ''}`, r.inp,
        ] })) }),
      h('div', { class: 'form-grid' },
        h('label', { class: 'field' }, h('span', null, 'Дата'), date0), h('label', { class: 'field' }, h('span', null, 'Получатель'), recv),
        h('label', { class: 'field' }, h('span', null, '№ документа'), docNo), h('label', { class: 'field' }, h('span', null, 'Примечание'), note), reasonBox),
      blockedBox,
      h('div', { class: 'actions' }, send, button({ label: 'Отмена', onClick: () => ctx.close() })));
  }).catch((e) => root.replaceChildren(failBlock(e)));
  return root;
}

export const shipdo = {
  id: 'shipdo',
  title: 'Отгрузка',
  get: async (id) => {
    if (!canShip()) throw new Error('Отгрузку записывают администратор и менеджер.');
    return api(`/salesorders/${id}`);
  },
  card: {
    heading: (r) => `Отгрузка · заказ № ${r.orderNo || '—'}`,
    subheading: (r) => r.customer || '',
    noHistory: true,
    view: () => [],
    extra: (r, ctx) => form(r, ctx),
  },
};
