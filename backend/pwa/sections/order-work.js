import { api, session } from '../core/api.js';
import { qty } from '../core/format.js';
import { h } from '../core/dom.js';
import { failBlock } from '../ui/kit/busy.js';
import { link, openSide, button, stack } from '../ui/kit/index.js';
import { openLaunch } from './work-launch.js';
import { planLink } from './work-composition.js';

/*
 * «В работе» в карточке заказа: по каждой позиции — карточка «W-12 · Сварка» (ссылка) или галочка «запустить».
 * «Запустить выбранные» / «Запустить все позиции» → POST /work-tasks/launch (повтор безопасен: у запущенной позиции новой карточки нет).
 * Отказы (`refused`) и предупреждения (`warnings`) показываются словами под кнопками и тостом.
 * Блок виден тем, у кого открыт раздел «В работе»; кнопки — тем, кто может править.
 */
function shipmentText(l) {
  if (!Number.isFinite(l.qty) || l.qty <= 0) return '';
  const parts = ['заказано ' + qty(l.qty)];
  if (Number.isFinite(l.shipped) && l.shipped >= 0) {
    parts.push('отгружено ' + qty(l.shipped));
    if (l.shipped <= l.qty) parts.push('осталось ' + qty(l.qty - l.shipped));
  }
  return ' · ' + parts.join(', ') + (l.unit ? ' ' + l.unit : '');
}
const lineName = (l, i) => `${l.seqNo ?? l.lineNo ?? i + 1}. ${l.title || 'Без названия'}`;

/** Итог запуска словами: что запущено, что не запущено и почему, на что обратить внимание. */
export function launchResult(res, titleOf) {
  const nameOf = (x) => titleOf(x.incomeId) || (x.lineNo != null ? 'Позиция ' + x.lineNo : 'Позиция');
  const refused = res.refused || [], warnings = res.warnings || [];
  return h('div', { class: 'wk-launch' },
    h('p', { class: 'wk-launch-head' }, res.created ? `Запущено в работу: ${res.created}.` : 'Ничего не запущено.'),
    refused.length ? h('ul', { class: 'wk-launch-list wk-bad' }, ...refused.map((x) => h('li', null, h('b', null, nameOf(x) + ': '), x.reason))) : null,
    warnings.length ? h('ul', { class: 'wk-launch-list wk-warn' }, ...warnings.map((x) => h('li', null, h('b', null, nameOf(x) + ': '), x.text))) : null);
}

/** orders — договоры заказа: [{ id, orderNo, lines:[{ id, title, seqNo, lineNo }] }]. */
export function orderWork(orders) {
  if (!session.sees('work')) return null;
  const all = (orders || []).filter((o) => o.stage !== 'cancelled').flatMap((o) => (o.lines || []).filter(l => !l.cancelledAt && l.productId && l.lineType !== 'service'
    && !['service', 'work'].includes(l.product?.kind)).map((l) => ({ ...l, _order: o })));
  if (!all.length) return null;
  const many = (orders || []).length > 1;
  const box = h('div', { class: 'so-sec wk-order' });
  const picked = new Set();
  const titleOf = (id) => { const i = all.findIndex((l) => String(l.id) === String(id)); return i < 0 ? '' : lineName(all[i], i); };

  async function load(result) {
    let tasks;
    try {
      const ids = [...new Set(all.map((l) => l._order.id))].join(',');
      tasks = (await api('/work-tasks', { query: { orderId: ids, status: 'waiting,work,done', limit: 500, sort: '-seq' } })).items || [];
    } catch (e) { box.replaceChildren(failBlock(e, () => load())); return; }
    const positions = new Map(all.map(l => [String(l.id), l]));
    const conflicts = new Map();
    const byLine = new Map();
    const modules = new Map();
    for (const t of tasks) {
      if (!t.incomeId || t.status === 'cancelled') continue;
      const id = String(t.incomeId);
      const line = positions.get(id);
      if (!line) continue;
      const wrongOrder = t.orderId && String(t.orderId) !== String(line._order.id);
      const wrongProduct = t.productId && String(t.productId) !== String(line.productId);
      if (wrongOrder || wrongProduct) {
        if (!conflicts.has(id)) conflicts.set(id, { task: t, reason: wrongOrder ? 'другого договора' : 'другого изделия' });
        continue;
      }
      if (t.moduleWork) {
        if (!modules.has(id)) modules.set(id, []);
        modules.get(id).push(t);
      } else if (!byLine.has(id)) byLine.set(id, t);
    }
    const blocked = (id) => conflicts.has(String(id)) || (modules.get(String(id)) || []).some((job) => job.status !== 'done');
    const free = all.filter((l) => !byLine.has(String(l.id)) && !blocked(l.id));
    for (const id of [...picked]) if (!free.some((l) => String(l.id) === id)) picked.delete(id);
    const can = session.canEditOrders && free.length > 0 && orders.every(o => !o.activeArchiveVersion && o.stage === 'production');
    // запуск — через панель «Запуск в работу»: там видно и выбирается, как делается каждая позиция
    const send = (lineIds) => openLaunch(all.filter((l) => lineIds.includes(String(l.id))).map((l) => ({ id: String(l.id), name: titleOf(l.id), productId: l.productId || l.product?.id || null, qty: l.qty })),
      (res) => { picked.clear(); if (box.isConnected) load({ created: res.created || 0, refused: res.refused || [], warnings: res.warnings || [] }); }, openSide);
    const rows = all.map((l, i) => {
      const t = byLine.get(String(l.id));
      const conflict = conflicts.get(String(l.id));
      const cb = can && !t && !blocked(l.id) ? h('input', { type: 'checkbox', 'aria-label': 'Запустить позицию в работу', checked: picked.has(String(l.id)),
        onchange: (e) => { if (e.target.checked) picked.add(String(l.id)); else picked.delete(String(l.id)); paint(); } }) : h('span');
      const st = t ? (t.status === 'done' ? 'готово' : t.status === 'waiting' ? 'ждёт запуска' : t.currentStep || 'в работе') : '';
      return h('li', { class: 'spec-row' }, cb,
        h('div', { class: 'spec-main' }, h('div', { class: 'clip', title: l.title }, (many ? `Договор ${l._order.orderNo || '—'} · ` : '') + lineName(l, i) + shipmentText(l))),
        t ? h('a', { href: '#work?open=' + t.id, title: 'Открыть карточку в работе' }, `${t.code} · ${st}`)
          : conflict ? h('a', { href: '#work?open=' + encodeURIComponent(conflict.task.id) },
            `Запуск заблокирован · ${conflict.task.code} для ${conflict.reason}`)
          : h('span', { class: 'muted' }, blocked(l.id) ? 'Модули в работе' : modules.has(String(l.id)) ? 'Изделие ждёт сборки' : 'не запущена'),
        modules.has(String(l.id)) ? h('div', null, ...modules.get(String(l.id)).map((job) => h('div', null,
          h('a', { href: '#work?open=' + encodeURIComponent(job.id) }, job.code + ' · ' + job.moduleWork.name + (job.status === 'done' ? ' · готово' : ''))))) : null,
        planLink(String(l.id), { title: lineName(l, i), orderNo: l._order.orderNo, qty: l.qty }, 'Состав'));
    });
    const sendSel = button({ label: 'Запустить выбранные', kind: 'primary', size: 'S', onClick: (e) => send([...picked], e.currentTarget) });
    const sendAll = button({ label: free.length === all.length ? 'Запустить в работу все позиции' : `Запустить все не запущенные (${free.length})`, size: 'S', disabled: !free.length, onClick: (e) => send(free.map((l) => String(l.id)), e.currentTarget) });
    const pickHint = h('span', { class: 'muted' }, 'Отметьте позиции галочками');
    const paint = () => { sendSel.disabled = !picked.size; pickHint.hidden = !!picked.size || !free.length; sendSel.textContent = picked.size ? `Запустить выбранные (${picked.size})` : 'Запустить выбранные'; };
    paint();
    box.replaceChildren(stack(
      h('ul', { class: 'spec-list' }, ...rows),
      result ? launchResult(result, titleOf) : null,
      ...[...new Set(all.map(l => l._order))].map(o => link({ href: '#work?orderId=' + encodeURIComponent(o.id), title: 'Доска «В работе» с этим заказом', label: 'Открыть в «В работе»' + (many ? ' · договор ' + (o.orderNo || '—') : '') })),
      can ? h('div', { class: 'spec-acts' }, sendSel, pickHint, sendAll)
        : session.canEditOrders && free.some(l => l._order.stage === 'new') ? h('p', { class: 'muted' }, 'Для запуска переведите договор в производство.') : null));
  }
  box.replaceChildren(h('p', { class: 'muted small' }, 'Загружаю…'));
  load();
  return box;
}
