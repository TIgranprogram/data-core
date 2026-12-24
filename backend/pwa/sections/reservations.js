import { api, session, captureRequestSession } from '../core/api.js';
import { loadZones, zoneNow, zoneQuery } from '../core/zone.js';
import { ordersLookup } from '../core/orders-lookup.js';
import { row, button } from '../ui/kit/index.js';
import { h } from '../core/dom.js';
import { date, plural, qty } from '../core/format.js';
import { patch } from '../core/router.js';
import { busyBlock, failBlock } from '../ui/kit/busy.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { issueDialog } from './issue.js';

/*
 * «Активные брони» в «Операциях → Бронь по списку» (TASKS МВ.4, Б.2, Б.3).
 * Строка брони раскрывается — путь целиком: кто поставил, под какой заказ, что забронировано и сколько уже выдано,
 * кому выдавали, заявки на недостающее. «Выдать всё» / «выдать» — списание по брони (кому выдано), «Отменить» — вернуть.
 */
const REQ = { in_progress: 'ожидает', requested: 'заказать', ordered: 'в работе', received: 'получено', cancelled: 'отменено' };

/** Правка брони — в правой панели (sections/reservation-edit.js). */
export const editReservation = (id) => patch({ of: 'resedit', new: '1', rid: id, open: undefined }, { replace: false });

// Зона здесь — выбранный отбор. Сервер не назначает отдельный склад строке брони.
export async function activeReservations() {
  const request = captureRequestSession();
  const zones = await loadZones();
  request.check();
  const zone = zoneNow();
  const label = (zones.length === 1 ? zones[0] : zones.find(z => z.id === zone))?.name;
  const check = () => {
    request.check();
    if (zoneNow() !== zone) throw new Error('Склад изменился. Откройте брони заново.');
  };
  const res = await api('/stock/reservations', { query: zoneQuery() });
  check();
  return { items: res.items || [], zone: label ? 'Склад: ' + label : '', check };
}

// У двух строк одного материала могут различаться и заказ, и позиция заказа.
export async function reservationTargets(groups) {
  const lookup = groups.some(g => g.lines.some(l => l.salesOrderLineId || (l.salesOrderId && l.salesOrderId !== g.salesOrderId)));
  const orders = lookup ? await ordersLookup({ filter: 'all', lines: true }).catch(() => []) : [];
  const byId = new Map(orders.map(o => [o.id, o]));
  const labels = new Map();
  for (const g of groups) for (const l of g.lines) {
    const order = byId.get(l.salesOrderId);
    const orderName = (l.salesOrderId === g.salesOrderId && g.salesOrder) || order?.orderNo || order?.title;
    const line = order?.lines?.find(p => p.id === l.salesOrderLineId);
    const position = line ? ['поз.', line.lineNo, line.title].filter(Boolean).join(' ') : 'позиция недоступна';
    labels.set(l.id, [orderName ? 'заказ ' + orderName : l.salesOrderId ? 'заказ недоступен' : '', l.salesOrderLineId && position].filter(Boolean).join(' · '));
  }
  return labels;
}

export function reservationsPanel({ onChange }) {
  const el = h('section', { class: 'panel ops-arrivals', hidden: true });
  const changed = async () => { await onChange(); await load(); window.dispatchEvent(new CustomEvent('data-changed')); };

  async function issue(check, title, lines) {
    try {
      check();
      const r = await issueDialog(title, lines, { beforeIssue: check });
      if (!r) return;
      toast(`Выдано со склада: ${r.issued} ${plural(r.issued, 'позиция', 'позиции', 'позиций')}`, {
        undo: async () => { await api(`/stock/batch/${r.batchId}/cancel`, { method: 'POST' }); toast('Выдача отменена, бронь возвращена'); await changed(); },
      });
      await changed();
    } catch (e) { toastError(e); }
  }

  /** Раскрытая бронь: подробности грузятся по требованию. */
  function detail(g, box, check) {
    const key = g.batchId || g.lines[0]?.id;
    const retry = () => detail(g, box, check);
    box.replaceChildren(busyBlock('детали брони', { retry, cls: 'res-detail-state' }));
    Promise.all([api(`/stock/reservations/group/${key}`), reservationTargets([g])]).then(([d, labels]) => {
      check();
      const so = d.salesOrder?.id === g.salesOrderId ? d.salesOrder : null;
      box.replaceChildren(...[
        h('div', { class: 'res-meta muted' }, [d.createdBy && `поставил: ${d.createdBy}`, d.createdAt && date(d.createdAt)].filter(Boolean).join(' · '),
          so ? [' · под заказ ', h('a', { href: '#salesorders?open=' + so.id }, so.label || 'заказ'), so.customer ? ` (${so.customer})` : ''] : ''),
        d.hanging ? h('div', { class: 'res-hang', role: 'note' }, `Висящая бронь: ${d.hanging.toLowerCase()}, а материал всё ещё отложен. Снимите бронь, если он не нужен.`) : null,
        ...d.lines.filter(l => (l.status !== 'active' && !l.canIssue) || labels.has(l.id)).map((l) => row({ title: l.name, meta: labels.get(l.id),
          side: [h('span', { class: 'num' }, l.left ? `${qty(l.left)} ${l.unit}` : 'выдано'), h('span', { class: 'muted num small' }, l.issued ? `выдано ${qty(l.issued)}` : '')],
          action: session.canEdit && l.canIssue ? [
            button({ label: 'Изменить', kind: 'ghost', size: 'S', onClick: () => editReservation(l.id) }),
            button({ label: 'Выдать', kind: 'ghost', size: 'S', onClick: () => issue(check, [`Выдать: ${l.name}`, labels.get(l.id)].filter(Boolean).join(' · '), [{ id: l.id, name: l.name, unit: l.unit, qty: l.left }]) }),
            button({ label: 'Снять', kind: 'ghost', size: 'S', onClick: async () => {
              try {
                check();
                await api('/stock/reservations/' + l.id + '/release', { method: 'POST' });
                toast('Бронь снята');
                await changed();
              } catch (e) { toastError(e); }
            } })] : null })),
        d.issues.length ? h('div', null, h('div', { class: 'section-title' }, 'Выдано'),
          h('ul', { class: 'timeline' }, ...d.issues.map((x) => h('li', null, h('span', { class: 'when' }, date(x.date)), `${x.name} — ${qty(x.qty)} ${x.unit}`, h('span', { class: 'muted' }, x.to ? ` · ${x.to}` : ' · кому — не указано'))))) : null,
        d.requests.length ? h('div', null, h('div', { class: 'section-title' }, 'Заказано недостающее'),
          h('ul', { class: 'timeline' }, ...d.requests.map((x) => h('li', null, h('a', { href: '#requests?open=' + x.id }, `№${x.num ?? ''} ${x.title}`), h('span', { class: 'muted' }, ` · ${qty(x.qty)} ${x.unit} · ${REQ[x.status] || x.status}`))))) : null].filter(Boolean));
    }).catch((e) => box.replaceChildren(failBlock(e, retry, { text: 'Детали брони не загрузились', cls: 'res-detail-state' })));
  }

  /** Снять всю бронь: списком (batchId) или построчно, если бронь одиночная. */
  async function releaseGroup(g, check) {
    check();
    if (g.batchId) {
      // Общая команда затрагивает весь пакет, в том числе за пределами отбора.
      const d = await api('/stock/reservations/group/' + g.batchId, { fresh: true });
      check();
      const active = d.lines.filter(l => l.status === 'active' || l.canIssue);
      const visible = new Map(g.lines.map(l => [l.id, l]));
      if (active.length !== visible.size || active.some(l => {
        const line = visible.get(l.id);
        return !line || line.materialId !== l.materialId || line.qty !== l.left || line.salesOrderLineId !== l.salesOrderLineId;
      })) {
        throw new Error('Состав брони отличается от показанного. Откройте бронь и снимите нужные позиции построчно.');
      }
      await api('/stock/reservations/group/' + g.batchId + '/release', { method: 'POST' });
      return;
    }
    for (const l of g.lines) await api(`/stock/reservations/${l.id}/release`, { method: 'POST' });
  }

  async function load() {
    let res;
    try { res = await activeReservations(); }
    catch (e) {
      if (e?.status === 403) { el.hidden = true; return; }
      el.hidden = false;
      el.replaceChildren(failBlock(e, load, { text: 'Активные брони не загрузились' }));
      return;
    }
    el.hidden = !res.items.length;
    el.replaceChildren(
      h('div', { class: 'panel-head' }, h('h3', null, `Активные брони: ${res.items.length}${res.zone ? ' · ' + res.zone : ''}`), h('span', { class: 'muted small' }, 'Откройте бронь — кто поставил, что выдано и кому. «Выдать» — списание по брони; «Снять» — товар снова свободен')),
      h('div', { class: 'ops-arr-list' }, ...res.items.map((g) => {
        const box = h('div', { class: 'res-detail' }, h('span', { class: 'skel', style: { width: '40%' } }));
        const det = h('details', { class: 'ops-res', ontoggle: (e) => { if (e.target.open && !box.dataset.loaded) { box.dataset.loaded = '1'; detail(g, box, res.check); } } },
          h('summary', null, h('b', null, g.name), g.hanging ? h('span', { class: 'badge warn', title: 'Заказ закрыт или отгружен, а материал всё ещё в брони' }, 'Висит · ' + g.hanging.toLowerCase()) : null, h('span', { class: 'muted' }, ` · ${g.lines.length} ${plural(g.lines.length, 'позиция', 'позиции', 'позиций')}${g.salesOrder ? ' · ' + g.salesOrder : ''}${g.createdBy ? ' · ' + g.createdBy : ''}${g.createdAt ? ' · ' + date(g.createdAt) : ''}`),
            session.canEdit ? h('span', { class: 'res-acts' },
              button({ label: 'Выдать всё', size: 'S', onClick: (e) => { e.preventDefault(); issue(res.check, `Выдать всю бронь «${g.name}»`, g.lines.map((l) => ({ id: l.id, name: l.name, unit: l.unit, qty: l.qty }))); } }),
              button({ label: g.hanging ? 'Снять' : 'Снять всю', kind: g.hanging ? 'secondary' : 'ghost', size: 'S', onClick: async (e) => { e.preventDefault(); try { await releaseGroup(g, res.check); toast(`Бронь «${g.name}» снята`); await changed(); } catch (er) { toastError(er); } } })) : null),
          box);
        return det;
      })));
  }
  return { el, load };
}
