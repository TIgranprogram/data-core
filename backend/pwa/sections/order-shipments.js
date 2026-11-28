import { api, apiFile, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, isoDay, newUid, parseNum, qty } from '../core/format.js';
import { current, patch } from '../core/router.js';
import { confirmDlg } from '../ui/kit/dialog.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { failBlock } from '../ui/kit/busy.js';
import { emptyState } from '../ui/kit/empty.js';
import { posPic } from '../ui/pos-pic.js';

import { table, button, clamp, segmented, section } from '../ui/kit/index.js';
/**
 * Отгрузки заказа и история (ТЗ ОТГ/ИСТ). Блоки в карточке заказа + правая панель «Отгрузить» (`of=shipdo&open=<orderId>`).
 * Сервер: GET/POST /salesorders/:id/shipments, DELETE /shipments/:id, GET /shipments/:id/pdf, GET /salesorders/:id/history.
 */
export const canShip = () => ['admin', 'manager'].includes(session.role) || session.user?.isOwner === true;
const changed = () => window.dispatchEvent(new CustomEvent('data-changed'));
const pdf = (s) => apiFile(`/shipments/${s.id}/pdf`, { fallback: `${s.number || 'otgruzka'}.pdf` }).catch((e) => toastError(e, 'открыть накладную'));

/** Блок «Отгрузки» в карточке заказа. */
export function shipmentsBlock(order, onChange, { bare = false } = {}) {
  const body = h('div', null, h('div', { class: 'muted' }, 'Загрузка…'));
  const load = () => api(`/salesorders/${order.id}/shipments`).then((d) => {
    const items = d.items || [];
    // C136: этап «Отгружен» без записей (до учёта) — кнопку не показывать, иначе POST даёт 400
    const open = canShip() && !d.legacyShipped && !['closed', 'cancelled', 'shipped'].includes(order.stage);
    body.replaceChildren(
      d.legacyShipped ? h('p', { class: 'hint' }, 'Отгружено до учёта отгрузок — новая отгрузка недоступна. Чтобы оформить снова, смените этап вручную (⋯ → Вернуть на прежний этап).') : null,
      items.length ? h('ul', { class: 'timeline' }, ...items.map((s) => h('li', null,
        h('span', { class: 'when' }, date(s.date)), h('b', null, s.number || ''),
        h('span', { class: 'shp-pics' }, ...(s.lines || []).slice(0, 3).map((l) => posPic(l.photo, 'sm'))),
        h('span', null, `${qty(s.qtyTotal)} шт. · ${(s.lines || []).map((l) => `${l.title} ×${qty(l.qty)}${l.unfinishedWork ? ' (до завершения изготовления)' : ''}`).join(', ')}`),
        h('span', { class: 'muted' }, [s.who?.name, s.receiver && 'принял: ' + s.receiver, s.docNo && '№ ' + s.docNo, s.reason && 'причина: ' + s.reason, s.note].filter(Boolean).join(' · ')),
        button({ label: 'Накладная', size: 'S', onClick: () => pdf(s) }),
        canShip() ? button({ label: 'Отменить', kind: 'danger', size: 'S', onClick: async (e) => {
          if (!(await confirmDlg(`Отменить ${s.number || 'отгрузку'}?`, 'Остаток по позициям вернётся, этап заказа пересчитается.', { okText: 'Да, отменить', danger: true }))) return;
          const b = e.currentTarget; b.classList.add('is-busy'); b.disabled = true;
          try { await api(`/shipments/${s.id}`, { method: 'DELETE' }); toast('Отгрузка отменена'); changed(); onChange?.(); } catch (er) { toastError(er, 'отменить отгрузку'); b.classList.remove('is-busy'); b.disabled = false; }
        } }) : null)))
        : (d.legacyShipped ? null : emptyState({ title: 'Отгрузок пока нет', hint: open ? 'Нажмите «Отгрузить» — выберите позиции и количество.' : '' })),
      open ? h('div', { class: 'actions' }, button({ label: typeof d.shippable === 'number' ? `Отгрузить (${d.shippable} готово)` : 'Отгрузить', kind: 'primary', onClick: () => patch({ of: 'shipdo', open: order.id, pick: undefined }, { replace: false }) })) : null);
  }).catch((e) => body.replaceChildren(failBlock(e)));
  load();
  if (bare) return h('div', null, ...[].concat(body)); // внутри раскрывашки «Отгрузки» — без второго такого же заголовка
  return section({ title: 'Отгрузки', tone: 'gold', open: true, body });
}

const TYPES = [['', 'Все'], ['change', 'Изменения'], ['line', 'Позиции'], ['design', 'Проектирование'], ['passport', 'Паспорта'], ['shipment', 'Отгрузки'], ['stock', 'Склад'], ['payment', 'Оплаты']];

/** Блок «История» заказа: лента с фильтром по типу и поиском. Грузится по раскрытию. */
export function historyBlock(order) {
  let type = '', search = '', t = null, loaded = false;
  const list = h('div', null);
  const chips = segmented({ items: TYPES.map(([key, label]) => ({ key, label })), value: type, label: 'Тип событий', onChange: (k) => { type = k; load(); } }).el;
  const q = h('input', { type: 'search', placeholder: 'Поиск по истории…', 'aria-label': 'Поиск по истории', oninput: (e) => { search = e.target.value.trim(); clearTimeout(t); t = setTimeout(load, 300); } });
  function load() {
    list.replaceChildren(h('div', { class: 'muted' }, 'Загрузка…'));
    api(`/salesorders/${order.id}/history`, { query: { type, search } }).then((d) => {
      const items = d.items || [];
      list.replaceChildren(items.length ? h('ul', { class: 'timeline' }, ...items.map((x) => h('li', null,
        h('span', { class: 'when' }, date(x.at)), h('b', null, x.title || ''), x.text ? h('span', null, x.text) : null, h('span', { class: 'muted' }, x.who || '')))) :
        emptyState({ title: 'Событий нет', hint: type || search ? 'Смените тип или очистите поиск.' : 'Здесь появятся изменения, отгрузки, паспорта и выдачи со склада.' }));
    }).catch((e) => list.replaceChildren(failBlock(e)));
  }
  const det = section({ title: 'История заказа', tone: 'neutral', body: [chips, h('div', { class: 'field' }, q), list] });
  det.addEventListener('toggle', () => { if (det.open && !loaded) { loaded = true; load(); } });
  return det;
}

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
