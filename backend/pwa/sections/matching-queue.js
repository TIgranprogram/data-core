import { unmatchedCount } from './matching-count.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { qty } from '../core/format.js';
import { current, go, onChange, patch } from '../core/router.js';
import { enhanceSelect, table, tabs as kitTabs, button, section, clamp, field, searchBox, busyBlock, failBlock } from '../ui/kit/index.js';
import { filterPanel } from '../ui/kit/filter-panel.js';
import { busyBtn } from '../ui/kit/busy.js';
import { toastError } from '../ui/kit/toast.js';
import { STAGE } from './order-stage.js';
import { openMatching } from './salesorders-matching.js';
import { posPic } from '../ui/pos-pic.js';

// УПР-1/Д9: re-export matching panel section (used as ?of=matching right panel)
export { matching } from './salesorders-matching.js';

/**
 * Очередь «Несопоставленные позиции» (над списком «Заказов»): все позиции договоров без связи с продукцией.
 * Сервер: GET /matching/unmatched | /matching/unmatched/count, POST /matching/confirm | none | bulk.
 * «Выбрать…» открывает правую панель сопоставления договора (ввод — только там).
 */
const canWrite = () => ['admin', 'manager'].includes(session.role) || session.user?.isOwner === true;
const changed = () => window.dispatchEvent(new CustomEvent('data-changed'));
const LIMIT = 50;

/** Количество несопоставленных позиций: {total, inProduction}. */
// роль без «Сопоставления» (кладовщик) не спрашивает: сервер ответил бы 403, лишняя строка в журнале ошибок

/** Жёлтая плашка «N позиций не связаны с продукцией — Сопоставить» (заказ не блокируется). */
export function unmatchedPlate(n, orderId) {
  if (!n) return null;
  return h('div', { class: 'mt-plate', role: 'status' },
    h('span', null, `${qty(n)} ${n % 10 === 1 && n % 100 !== 11 ? 'позиция не связана' : 'позиций не связаны'} с продукцией. Заказ можно вести дальше.`),
    button({ label: 'Сопоставить', size: 'S', onClick: () => openMatching(patch, orderId) }));
}

/** Метка «не сопоставлено» на карточке; клик открывает сопоставление договора. */
export function unmatchedFlag(orderId) {
  return h('a', { class: 'badge warn mt-flag', href: '#', title: 'Сопоставить позиции договора с изделиями', onclick: (e) => { e.preventDefault(); e.stopPropagation(); openMatching(patch, orderId); } }, 'не сопоставлено');
}

/** Договоры заказа с несопоставленными позициями: [{id, n}]. */
export function unmatchedOrders(r) {
  return (r.orders || []).map((o) => ({ id: o.id, n: (o.lines || []).filter((l) => l.matched === false).length })).filter((x) => x.n);
}

/** Блок над списком: кнопка «Несопоставленные · N» (скрыта при 0) и раскрывающаяся таблица; open — сразу таблица, без кнопки (экран «Сопоставление»). */
export function unmatchedTop({ open = false } = {}) {
  const box = h('div', { class: 'ua-box', 'data-matching-content': open ? null : '' });
  const sec = open ? null : section({ title: 'Несопоставленные', count: '', plain: true, tone: 'neutral', body: [box] }); // строка, не карточка: над таблицей не раздувает шапку (C266)
  if (sec) { sec.hidden = true; sec.dataset.inlineMatching = ''; }
  const el = h('div', { class: 'ua-top' }, sec || box);
  let items = [], total = 0, q = '', onlyProd = false, loaded = false, loadId = 0;
  const filter = { productionNo: '', orderNo: '', stage: '' };
  const search = searchBox({ placeholder: open ? 'Поиск: № заказа, № договора, заказчик, позиция…' : '№ заказа, договор, позиция…', label: 'Поиск несопоставленных позиций', onSearch: (value) => { q = value; load(false); } });
  const select = (key, label) => { const s = h('select', { class: 'mq-f', 'aria-label': label, onchange: () => { filter[key] = s.value; load(false); } }, h('option', { value: '' }, label + ': все')); return s; };
  const orderSel = select('productionNo', 'Заказ'), contractSel = select('orderNo', 'Договор'), stageSel = select('stage', 'Этап заказа');
  const fill = (s, key, label, list, name) => {
    const cur = filter[key];
    // поиск убрал выбранное значение из вариантов — оставляем пункт, иначе фильтр работает невидимо и его не сбросить
    const all = list || [];
    const opts = cur && !all.some((o) => o.value === cur) ? [{ value: cur, n: 0 }, ...all] : all;
    s.replaceChildren(h('option', { value: '' }, label + ': все'), ...opts.map((o) => h('option', { value: o.value }, `${name(o.value)} · ${qty(o.n)}`)));
    s.value = cur;
    enhanceSelect(s);
  };
  const prod = h('input', { type: 'checkbox' });
  const bulkBtn = button({ label: '', kind: 'primary', cls: 'mq-bulk' }); bulkBtn.hidden = true;
  const body = h('div', { class: 'mq-body', hidden: true });
  const loadState = h('div', { hidden: true, 'data-matching-load': '' });
  const more = button({ label: 'Показать ещё', kind: 'ghost', size: 'S' }); more.hidden = true;
  const write = canWrite();

  const setCount = async () => {
    const c = await unmatchedCount();
    if (sec) { sec.hidden = !c.total && !sec.open; sec.querySelector('.k-sec-n').textContent = qty(c.total || 0); }
  };
  const best = (it) => (it.suggestions || [])[0];
  const sure = () => items.filter((x) => x.confident && best(x));
  const pending = new Set();
  const isPending = (id) => pending.has(String(id));
  const syncPending = () => {
    bulkBtn.disabled = sure().some((x) => isPending(x.lineId));
    for (const choice of body.querySelectorAll('[data-matching-choice]')) choice.disabled = isPending(choice.dataset.matchingChoice);
  };
  const run = async (trigger, ids, fn) => {
    if (!ids.length || ids.some(isPending)) return;
    ids.forEach((id) => pending.add(String(id)));
    const focused = document.activeElement === trigger;
    const done = busyBtn(trigger, null);
    syncPending();
    try { await fn(); changed(); }
    catch (e) { toastError(e, 'сохранить сопоставление'); }
    finally {
      ids.forEach((id) => pending.delete(String(id)));
      done();
      syncPending();
      if (focused && trigger.isConnected && !trigger.disabled && document.activeElement === document.body) trigger.focus({ preventScroll: true });
    }
  };

  let stopReturn;
  const choose = (trigger, it) => {
    if (isPending(it.lineId)) return;
    stopReturn?.();
    const { section: source } = current();
    stopReturn = onChange(({ section, params }) => {
      if (section === source && params.of === 'matching' && params.open) return;
      stopReturn();
      stopReturn = undefined;
      if (section === source && !params.open && !params.new && trigger.isConnected) trigger.focus({ preventScroll: true });
    });
    openMatching(patch, it.orderId, it.lineId);
  };

  const picture = (photo) => (open || photo?.url || photo?.thumb) ? posPic(photo, 'sm') : null;
  const rowEl = (it) => {
    const s = best(it);
    const choice = write ? button({ label: 'Выбрать…', size: 'S', onClick: (e) => choose(e.currentTarget, it) }) : null;
    if (choice) choice.dataset.matchingChoice = it.lineId;
    const acts = write ? h('div', { class: 'mq-acts' },
      s ? button({ label: 'Подтвердить', kind: 'primary', size: 'S', onClick: (e) => run(e.currentTarget, [it.lineId], () => api('/matching/confirm', { method: 'POST', body: { lineId: it.lineId, productId: s.productId } })) }) : null,
      choice,
      button({ label: 'Не изделие', kind: 'ghost', size: 'S', onClick: (e) => run(e.currentTarget, [it.lineId], () => api('/matching/none', { method: 'POST', body: { lineId: it.lineId } })) })) : null;
    return h('tr', null,
      h('td', { class: 'nowrap' }, it.productionNo ? h('b', null, it.productionNo) : h('span', { class: 'muted' }, 'нет №'), h('div', { class: 't-sub' }, STAGE[it.stage]?.label || '')),
      h('td', null, h('b', null, it.orderNo || '—'), h('div', { class: 't-sub' }, clamp(it.customer || '', { lines: 2 }))),
      h('td', null, h('div', { class: 'mq-item' }, picture(it.photo), h('div', { class: 'mq-item-main' }, clamp(it.title, { lines: 3 })))),
      h('td', { class: 'num nowrap' }, `${qty(it.qty)} ${it.unit || ''}`.trim()),
      h('td', null, s ? h('div', { class: 'mq-item' }, picture(s.photo), h('div', { class: 'mq-item-main' }, clamp(h('b', null, s.name, s.sku ? h('span', { class: 'muted' }, ' · ' + s.sku) : null), { lines: 2 }), h('div', { class: 't-sub' }, `совпадение ${qty(s.percent)}%${it.confident ? ' · уверенно' : ''}`))) : h('span', { class: 'muted' }, !open ? 'Нет совпадений' : write ? 'Похожих изделий нет. Нажмите «Выбрать…»' : 'Похожих изделий нет')),
      h('td', { class: 'mq-act-cell' }, acts));
  };
  const paint = (append) => {
    const n = sure().length;
    bulkBtn.hidden = !write || !n;
    bulkBtn.textContent = `Подтвердить все уверенные (${n})`;
    const previous = append ? body.querySelector('tbody') : null;
    if (previous) {
      // Не заменяем прежние строки: кнопка, фокус и прокрутка остаются на месте.
      previous.append(...items.slice(previous.rows.length).map(rowEl));
    } else if (items.length) {
      const grid = table({ columns: [{ label: 'Заказ' }, { label: 'Договор' }, { label: 'Что в договоре', wrap: true }, { label: 'Кол-во', num: true }, { label: 'Похожее изделие', wrap: true }, { label: '' }],
        rows: items.map(rowEl), label: 'Несопоставленные позиции', maxHeight: open ? undefined : 'S' });
      if (!open) {
        grid.tabIndex = 0;
        grid.setAttribute('role', 'region');
        grid.setAttribute('aria-label', 'Прокрутка несопоставленных позиций');
      }
      body.replaceChildren(grid);
    } else {
      body.replaceChildren(h('p', { class: 'muted' }, q || filter.productionNo || filter.orderNo || filter.stage || onlyProd ? 'По этим условиям позиций нет. Сбросьте фильтр или поиск.' : 'Всё сопоставлено — несопоставленных позиций нет.'));
    }
    syncPending();
    body.hidden = false;
    more.hidden = items.length >= total;
  };
  const showLoad = (status) => {
    loadState.replaceChildren(...(status ? [status] : []));
    loadState.hidden = !status;
  };
  const load = async (append) => {
    if (append && more.disabled) return;
    const own = ++loadId;
    const count = Object.values(filter).filter(Boolean).length + Number(onlyProd);
    filters.setCount(count);
    reset.hidden = !count && !q;
    if (!append) {
      loaded = false;
      body.hidden = true;
      body.replaceChildren();
      bulkBtn.hidden = more.hidden = true;
    }
    more.disabled = true;
    showLoad(busyBlock('несопоставленные позиции', open ? undefined : { cls: 'hint' }));
    try {
      const page = append ? Math.floor(items.length / LIMIT) + 1 : 1;
      const d = await api('/matching/unmatched', { query: { page, limit: LIMIT, q: q || undefined, inProduction: onlyProd ? 1 : undefined, productionNo: filter.productionNo || undefined, orderNo: filter.orderNo || undefined, stage: filter.stage || undefined } });
      if (own !== loadId) return;
      items = append ? items.concat(d.items || []) : (d.items || []);
      total = d.total ?? items.length;
      loaded = true;
      fill(orderSel, 'productionNo', 'Заказ', d.facets?.orders, (v) => (v === '-' ? 'Без № заказа' : v));
      fill(contractSel, 'orderNo', 'Договор', d.facets?.contracts, (v) => v);
      fill(stageSel, 'stage', 'Этап заказа', d.facets?.stages, (v) => STAGE[v]?.label || 'Другой этап');
      showLoad(null);
      paint(append);
    } catch (e) {
      if (own !== loadId) return;
      more.hidden = true;
      showLoad(failBlock(e, () => load(append), { text: 'Не загрузились несопоставленные позиции', cls: open ? 'state' : '' }));
    } finally { if (own === loadId) more.disabled = false; }
  };
  const reset = button({ label: 'Сбросить фильтры', kind: 'ghost', cls: 'ls-reset', onClick: () => {
    for (const key of Object.keys(filter)) filter[key] = '';
    for (const control of [orderSel, contractSel, stageSel]) {
      control.value = '';
      enhanceSelect(control);
    }
    prod.checked = onlyProd = false;
    q = '';
    search.set('', true);
    load(false);
  } });
  reset.hidden = true;
  const filters = filterPanel({
    key: 'orders-unmatched',
    search: search.el,
    fields: [field('Заказ', orderSel), field('Договор', contractSel), field('Этап заказа', stageSel),
      h('label', { class: 'check' }, prod, 'Только в производстве'), reset],
    quickApplied: open ? null : more,
    content: [bulkBtn, body, loadState, open ? more : null],
  });
  prod.addEventListener('change', () => { onlyProd = prod.checked; load(false); });
  more.addEventListener('click', () => load(true));
  bulkBtn.addEventListener('click', (e) => {
    const rows = sure().map((x) => ({ lineId: x.lineId, productId: best(x).productId }));
    run(e.currentTarget, rows.map((x) => x.lineId), () => api('/matching/bulk', { method: 'POST', body: { items: rows } }));
  });
  const hint = write
    ? (open ? 'Здесь строки договоров, которые ещё не связаны с изделием из «Продукции». Сравните картинки слева и справа. Совпало — подтвердите. Нет — выберите другое изделие.' : '')
    : 'Только просмотр: сопоставлять могут администратор и менеджер.';
  if (hint) box.append(h('p', { class: 'hint' }, hint));
  box.append(filters.el);
  sec?.addEventListener('toggle', () => { if (sec.open && !loaded) load(false); });
  window.addEventListener('data-changed', () => {
    if (!el.isConnected) return;
    setCount();
    if (open || sec.open) load(false);
    else loaded = false;
  });
  setCount();
  if (open) load(false);
  return el;
}

/**
 * УПР-1/Д9: Самостоятельный экран «Сопоставление» (#matching) с двумя вкладками:
 * «Позиции» — очередь несопоставленных позиций заказов; «Договоры без заказа» — выбор договоров для переноса в заказ.
 */
const TABS = [['positions', 'Позиции'], ['unassigned', 'Договоры без заказа']];
const tabOf = (p) => (p?.tab === 'unassigned' ? 'unassigned' : 'positions');

export function mountMatchingQueue(params) {
  let tab = tabOf(params);
  const counts = { positions: null, unassigned: null };
  const tabs = h('div');
  const body = h('div', { class: 'panel mq-screen-body' });
  const el = h('div', { class: 'matching-screen' }, h('div', { class: 'page-head' }, h('h1', null, 'Сопоставление')), tabs, body);

  const drawTabs = () => tabs.replaceChildren(kitTabs({ label: 'Сопоставление', items: TABS.map(([key, label]) => ({ key, label, count: counts[key] == null ? undefined : qty(counts[key]) })), value: tab,
    onChange: (k) => { if (tab !== k) go('matching', k === 'unassigned' ? { tab: k } : {}, { replace: true }); } }).el);  const loadCounts = async () => {
    const [c, u] = await Promise.all([unmatchedCount(), api('/production-orders/unassigned', { query: { limit: 1 } }).catch(() => null)]);
    counts.positions = c.total ?? 0;
    counts.unassigned = u?.total ?? counts.unassigned;
    drawTabs();
  };

  let seq = 0; // быстрая смена вкладок: модуль вкладки мог приехать, когда она уже закрыта
  const mountTab = () => {
    const my = ++seq;
    drawTabs();
    if (tab === 'positions') { body.replaceChildren(unmatchedTop({ open: true })); return; }
    body.replaceChildren(h('p', { class: 'muted' }, 'Загрузка…'));
    import('./salesorders-unassigned.js').then(({ unassignedPicker, unassignedBar }) => {
      if (my !== seq) return;
      let picker = null;
      const { bar, onChange } = unassignedBar(() => picker);
      picker = unassignedPicker({ onChange });
      body.replaceChildren(h('p', { class: 'hint' }, 'Здесь договоры, которые ещё не вошли в заказ. Отметьте договоры и нажмите «В заказ…». Договор с несопоставленными позициями сначала сопоставьте.'), bar, picker.el);
    }).catch((e) => { if (my === seq) body.replaceChildren(h('p', { class: 'neg' }, 'Не загрузилось: ' + (e?.message || e))); });
  };
  window.addEventListener('data-changed', loadCounts);
  mountTab();
  loadCounts();
  return {
    el,
    update: (p) => { if (tabOf(p) !== tab) { tab = tabOf(p); mountTab(); } },
    destroy: () => window.removeEventListener('data-changed', loadCounts),
  };
}
