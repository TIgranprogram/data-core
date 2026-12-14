import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, money, qty } from '../core/format.js';
import { go, patch } from '../core/router.js';
import { matchBadge, openMatching } from './salesorders-matching.js';
import { session } from '../core/api.js';
import { toast } from '../ui/kit/toast.js';
import { modal } from '../ui/kit/dialog.js';
import { attachCombo, button, select, section, clamp, field, searchBox } from '../ui/kit/index.js';
import { filterPanel } from '../ui/kit/filter-panel.js';
import { errText } from '../ui/kit/errors.js';

/** В3: «Договоры без заказа» — выбор галочками и перенос в новый или существующий заказ (POST /production-orders/assign). */

const LIMIT = 50;
const EMPTY = 'Все договоры уже в заказах';

/** Список договоров без заказа с поиском и галочками. onChange(ids) — при каждом изменении выбора. */
export function unassignedPicker({ onChange, inline } = {}) {
  const picked = new Set();
  let rows = [];
  let total = 0;
  let elsewhere = []; // договоры, которые нашлись по поиску, но уже стоят в заказах (сервер отдаёт, когда свободных нет)
  let q = '';
  let loadId = 0;
  let loading = false;
  let who = ''; // фильтр по заказчику — среди уже загруженных строк
  const search = searchBox({ placeholder: 'Поиск: № договора, заказчик…', label: 'Поиск договоров', onSearch: (value) => { q = value; load(false); } });
  const whoIn = h('input', { placeholder: 'Заказчик: все', autocomplete: 'off', 'aria-label': 'Заказчик' });
  const whoAll = button({ label: 'Выбрать всех этого заказчика', kind: 'ghost', size: 'S' }); whoAll.hidden = true;
  const shown = () => (who ? rows.filter((r) => (r.customer || '') === who) : rows);
  const allCb = h('input', { type: 'checkbox', class: 'ua-cb', 'aria-label': 'Выбрать все' });
  const body = h('div', { class: 'ua-list' });
  const info = h('span', { class: 'muted small' });
  const more = button({ label: 'Показать ещё', kind: 'ghost', size: 'S' }); more.hidden = true;
  const sync = () => { const v = shown(); allCb.checked = v.length > 0 && v.every((r) => picked.has(r.id)); onChange?.([...picked]); };
  const paint = () => {
    const view = shown();
    info.textContent = total ? `Показано ${qty(view.length)} из ${qty(total)}` : '';
    more.hidden = rows.length >= total;
    whoAll.hidden = !who;
    filters?.setCount(Number(!!who));
    reset.hidden = !who && !q;
    if (!view.length) {
      body.replaceChildren(h('p', { class: 'muted' }, q || who ? 'Среди договоров без заказа ничего не найдено.' : EMPTY),
        ...elsewhere.map((x) => h('p', null, `Договор № ${x.orderNo || '—'}${x.customer ? ' (' + x.customer + ')' : ''} уже в заказе № ${x.productionNo}. Позиции добавляют в карточке этого заказа: «⋯» → «+ Позиция».`)));
      sync(); return;
    }
    body.replaceChildren(...view.map((r) => {
      const cb = h('input', { type: 'checkbox', class: 'ua-cb', checked: picked.has(r.id), onchange: (e) => { if (e.target.checked) picked.add(r.id); else picked.delete(r.id); sync(); } });
      return h('label', { class: 'ua-row' }, cb,
        h('span', { class: 'ua-main' }, clamp(h('span', null, h('b', null, 'Договор ' + (r.orderNo || '—')), h('span', { class: 'muted' }, r.customer ? ' · ' + r.customer : '')), { lines: 2 })),
        h('span', { class: 'ua-match' }, matchBadge(r), r.canAssign === false ? button({ label: 'Сопоставить', size: 'S', title: 'Сопоставить позиции договора с изделиями', onClick: (e) => { e.preventDefault(); openMatching(patch, r.id); } }) : null),
        h('span', { class: 'muted small nowrap' }, [r.date && date(r.date), `${qty(r.lineCount || 0)} поз.`, session.canMoney && r.amount ? money(r.amount) : ''].filter(Boolean).join(' · ')));
    }));
    sync();
  };
  const load = async (append) => {
    if (append && loading) return;
    const own = ++loadId;
    loading = more.disabled = true;
    try {
      const d = await api('/production-orders/unassigned', { query: { q: q || undefined, page: append ? Math.floor(rows.length / LIMIT) + 1 : 1, limit: LIMIT } });
      if (own !== loadId) return;
      rows = append ? rows.concat(d.items || []) : (d.items || []);
      total = d.total ?? rows.length;
      elsewhere = d.elsewhere || [];
      if (!append) for (const id of [...picked]) if (!rows.some((r) => r.id === id)) picked.delete(id);
      paint();
    } catch (e) {
      if (own === loadId) body.replaceChildren(h('p', { class: 'neg' }, errText(e)));
    } finally {
      if (own === loadId) loading = more.disabled = false;
    }
  };
  allCb.addEventListener('change', () => { for (const r of shown()) { if (allCb.checked) picked.add(r.id); else picked.delete(r.id); } paint(); });
  attachCombo(whoIn, { options: () => [...new Set(rows.map((r) => r.customer).filter(Boolean))].sort().map((c) => ({ value: c, label: c })), free: false, empty: 'Заказчиков нет в загруженных' });
  const setWho = () => {
    const value = whoIn.value.trim();
    if (value !== who) who = rows.some((r) => r.customer === value) ? value : '';
    whoIn.value = who;
    paint();
  };
  whoIn.addEventListener('change', setWho);
  whoIn.addEventListener('input', () => { if (!whoIn.value.trim() && who) setWho(); });
  whoAll.addEventListener('click', () => { for (const r of shown()) picked.add(r.id); paint(); });
  more.addEventListener('click', () => load(true));
  const reset = button({ label: 'Сбросить фильтры', kind: 'ghost', cls: 'ls-reset', onClick: () => {
    const hadSearch = !!q;
    q = who = whoIn.value = '';
    search.set('', true);
    if (hadSearch) load(false);
    else paint();
  } });
  reset.hidden = true;
  const selection = h('div', { class: 'ua-head' }, h('label', { class: 'ua-all' }, allCb, ' Выбрать все'), whoAll, info);
  const filters = inline ? null : filterPanel({
    key: 'orders-unassigned',
    search: search.el,
    fields: [field('Заказчик', whoIn), reset],
    content: [selection, body, more],
  });
  const el = h('div', { class: 'ua' }, filters?.el || [search.el, h('div', { class: 'ua-head' }, whoIn), selection, body, more]);
  load(false);
  return { el, rows: () => rows, ids: () => [...picked], reload: () => load(false), count: () => total };
}

/** Блок в окне переноса: ответ 400 «не все позиции сопоставлены» → понятный текст и «Перейти к сопоставлению». */
export function blockedBox() {
  const el = h('div', { class: 'ua-blocked', hidden: true });
  const show = (e) => {
    const list = e?.data?.unmatched;
    if (!list?.length) return false;
    const first = list[0];
    el.hidden = false;
    el.replaceChildren(h('p', null, 'Нельзя перенести: в договорах есть позиции без изделия. Сопоставьте их, потом повторите.'),
      h('ul', null, list.map((x) => h('li', null, `Договор ${x.orderNo || '—'}: не сопоставлено ${qty(x.unmatched)} из ${qty(x.lines)}`))),
      button({ label: 'Перейти к сопоставлению', kind: 'primary', size: 'S', onClick: () => { el.closest('form')?.querySelector('.modal-foot button[type=button]')?.click(); openMatching(patch, first.orderId); } }));
    return true;
  };
  return { el, show };
}

/** Перенос: productionNo не задан — новый заказ; задан — в него. Тост и переход к заказу. */
export async function assignContracts(ids, productionNo) {
  const res = await api('/production-orders/assign', { method: 'POST', body: { contractIds: ids, ...(productionNo ? { productionNo } : {}) } });
  const no = res?.productionNo || productionNo || '';
  toast(`Договоры перенесены в заказ № ${no}`);
  window.dispatchEvent(new CustomEvent('data-changed'));
  if (no) go('salesorders', { open: no });
  return res;
}

/** «Куда перенести N договоров»: новый заказ или существующий (список с поиском). */
export async function chooseTarget(ids) {
  let nums = [];
  try { const d = await api('/production-orders', { query: { filter: 'active', limit: 200, sort: '-createdAt' } }); nums = [...new Set((d.items || []).map((x) => x.productionNo).filter(Boolean))]; } catch { /* список необязателен */ }
  const mode = select({ label: 'Куда', options: [['new', 'В новый заказ (номер выдаст система)'], ['old', 'В существующий заказ']] });
  const no = h('input', { placeholder: '№ заказа: начните вводить', autocomplete: 'off', 'aria-label': '№ заказа' });
  const noField = h('label', { class: 'field', hidden: true }, h('span', null, '№ заказа'), no);
  mode.addEventListener('change', () => { noField.hidden = mode.value !== 'old'; if (!noField.hidden) no.focus(); });
  attachCombo(no, { options: () => nums.map((n) => ({ value: n, label: '№ ' + n })), free: false, empty: 'Нет заказов в работе' });
  const blocked = blockedBox();
  return modal({
    title: `Перенести договоров: ${ids.length}`, okText: 'Перенести',
    body: h('div', null, h('label', { class: 'field' }, h('span', null, 'Куда'), mode), noField, blocked.el),
    onOk: async () => {
      if (mode.value === 'old' && !no.value.trim()) throw new Error('Укажите № заказа');
      try { return await assignContracts(ids, mode.value === 'old' ? no.value.trim() : ''); } catch (e) { blocked.show(e); throw e; }
    },
  });
}

/** Полоса действий над выбором договоров: «В заказ…»; договор с несопоставленными позициями переносить нельзя. */
export function unassignedBar(getPicker, afterMove) {
  const bar = h('div', { class: 'ua-bar', hidden: true });
  const onChange = (ids) => {
    bar.hidden = !ids.length;
    const bad = (getPicker()?.rows() || []).filter((r) => ids.includes(r.id) && r.canAssign === false);
    bar.replaceChildren(h('b', null, `Выбрано ${ids.length}`),
      button({ label: 'В заказ…', kind: 'primary', size: 'S', title: bad.length ? 'Сначала сопоставьте позиции договора с изделиями' : undefined, disabled: bad.length > 0, onClick: async () => { if (await chooseTarget(ids)) { afterMove?.(); getPicker()?.reload(); } } }),
      bad.length ? h('span', { class: 'muted small' }, `Не сопоставлены позиции в договорах: ${bad.length}.`) : null,
      bad.length ? button({ label: 'Сопоставить', size: 'S', onClick: () => openMatching(patch, bad[0].id) }) : null);
  };
  return { bar, onChange };
}

/** Блок над списком «Заказов»: плашка «Договоры без заказа (N)» → раскрывается выбор с полосой действий. */
export function unassignedTop(reload) {
  const box = h('div', { class: 'ua-box' });
  const sec = section({ title: 'Договоры без заказа', count: '', plain: true, tone: 'neutral', body: [box] }); // строка над таблицей, без воздуха карточки (C266)
  const nEl = sec.querySelector('.k-sec-n'); nEl.hidden = true;
  const el = h('div', { class: 'ua-top' }, sec);
  let picker = null;
  const setCount = (n) => { nEl.hidden = n == null; if (n != null) nEl.textContent = qty(n); };
  api('/production-orders/unassigned', { query: { limit: 1 } }).then((d) => setCount(d.total ?? 0)).catch(() => {});
  const { bar, onChange } = unassignedBar(() => picker, reload);
  sec.addEventListener('toggle', () => {
    if (sec.open && !picker) { picker = unassignedPicker({ onChange }); box.append(bar, picker.el); }
    if (sec.open) picker?.reload().then?.(() => setCount(picker.count()));
  });
  window.addEventListener('data-changed', () => { if (sec.open) picker?.reload(); });
  return el;
}

/** Карточка заказа: «+ Добавить договор» — несколько договоров без заказа в этот заказ. */
export function addContractsDialog(productionNo, after) {
  let picker;
  const blocked = blockedBox();
  return modal({
    title: `Добавить договоры в заказ № ${productionNo}`, okText: 'Добавить выбранные', wide: true,
    body: h('div', null, (picker = unassignedPicker({ inline: true })).el, blocked.el),
    onOk: async () => {
      const ids = picker.ids();
      if (!ids.length) throw new Error('Отметьте хотя бы один договор');
      let res;
      try { res = await api('/production-orders/assign', { method: 'POST', body: { contractIds: ids, productionNo } }); } catch (e) { blocked.show(e); throw e; }
      toast(`Договоры перенесены в заказ № ${res?.productionNo || productionNo}`);
      window.dispatchEvent(new CustomEvent('data-changed'));
      after?.(res);
      return res || true;
    },
  });
}
