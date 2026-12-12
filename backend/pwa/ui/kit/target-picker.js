import { api, PREFIX } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { qty } from '../../core/format.js';
import { normSearch, searchTokens } from '../../core/facets.js';
import { activeOrders, orderLabel } from '../../sections/order-options.js';
import { peopleByWork, recentIssues, withOrders, lastTo, saveTo } from '../../sections/issue.js';
import { attachCombo, enhanceSelect } from './pick.js';
import { errText } from './errors.js';
import { button, funnel, segmented } from './index.js';
import { mark } from './mark.js';

/*
 * «Кому / под что» при выдаче и возврате (SK-5b). Заказы и позиции не грузятся при открытии панели:
 * список заказов — по первому нажатию в поле «Заказ», позиции — при выборе заказа (GET /salesorders/:id/lines-lookup).
 *   const tp = targetPicker({ mode: 'out' | 'return' })
 *   tp.el, tp.value() → { salesOrderId?, salesOrderLineId?, personId?, issuedTo? }, tp.check() → текст ошибки или '',
 *   tp.orderId() → id выбранного заказа или '', tp.dirty() → что-то выбрано/вписано, tp.reset()
 * mode 'out': «Под заказ» (заказ → позиция с картинкой / весь заказ, плюс необязательно сотрудник) · «Сотруднику» · «Без заказа» (текст по желанию).
 * mode 'return': только заказ → позиция (возврат со сборки).
 * mode 'reserve': заказ → позиция или «Весь заказ», заказ необязателен (бронь под позицию, SK-6b); tp.preset(order, lineId) — подставить уже выбранное (правка брони).
 */

// ---------- позиции заказа и картинки (общий кэш; запросы по очереди — лимит сервера 10/с) ----------
let queue = Promise.resolve();
const inQueue = (fn) => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };
const linesCache = new Map();
/** Позиции заказа: [{ id, orderNo, lineNo, title, photoId, qty }]. Один запрос на заказ. */
export function orderLines(orderId) {
  if (!linesCache.has(orderId)) linesCache.set(orderId, inQueue(() => api(`/salesorders/${orderId}/lines-lookup`)).catch((e) => { linesCache.delete(orderId); throw e; }));
  return linesCache.get(orderId);
}
const photoCache = new Map();
const photoUrl = (l) => {
  if (l.photoThumb || l.photoUrl) return Promise.resolve(l.photoThumb || l.photoUrl);
  if (!l.photoId) return Promise.resolve('');
  if (!photoCache.has(l.photoId)) photoCache.set(l.photoId, inQueue(() => api('/photos/' + l.photoId)).then((p) => p.storageUrl || '').catch(() => ''));
  return photoCache.get(l.photoId);
};
/** «21-26-2» — № заказа и сквозной № позиции; нет № заказа — «№ договора-№ в договоре». */
export const lineCode = (l) => (l.productionNo ? [l.productionNo, l.seqNo ?? l.lineNo] : [l.orderNo, l.lineNo]).filter((x) => x !== null && x !== undefined && x !== '').join('-');

function picBox(l) {
  const box = h('div', { class: 'sg-pic sg-pic-none' });
  if (l.photoId || l.photoThumb || l.photoUrl) photoUrl(l).then((u) => { if (u) box.replaceWith(h('img', { class: 'sg-pic', src: PREFIX + u, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(h('div', { class: 'sg-pic sg-pic-none' })) })); });
  return box;
}

/**
 * Подпись движения для журнала и истории: «Выдано под 552-2 · название», «Возврат с 552-2», «Списано: причина».
 * Название позиции заказа подгружается по заказу (один запрос на заказ); без позиции — только то, что есть в записи.
 * Возвращает элемент или null (подписывать нечего — старые записи как раньше).
 */
export function targetNote(m) {
  if (m.reason && !m.isReturn) return h('span', { class: 'tn tn-reason' }, `Списано: ${m.reason}`);
  if (!m.salesOrderLineId || !m.salesOrderId) return m.isReturn ? h('span', { class: 'tn' }, 'Возврат со сборки') : null;
  const verb = m.isReturn ? 'Возврат с' : 'Выдано под';
  const el = h('span', { class: 'tn' }, m.isReturn ? 'Возврат со сборки…' : 'Выдано под позицию заказа…');
  orderLines(m.salesOrderId).then((ls) => {
    const l = ls.find((x) => x.id === m.salesOrderLineId);
    if (!l) { el.textContent = m.isReturn ? 'Возврат со сборки' : 'Выдано под позицию заказа'; return; }
    el.textContent = m.isReturn ? `${verb} ${lineCode(l)}` : `${verb} ${[lineCode(l), l.title].filter(Boolean).join(' · ')}`;
    el.title = `${verb} ${[lineCode(l), l.title].filter(Boolean).join(' · ')}`;
  }).catch(() => { el.textContent = m.isReturn ? 'Возврат со сборки' : 'Выдано под позицию заказа'; });
  return el;
}
/** Короткая подпись без запросов (карточки на телефоне, строки поиска). */
export const targetShort = (m) => (m.reason && !m.isReturn ? `Списано: ${m.reason}` : m.isReturn ? 'Возврат со сборки' : m.salesOrderLineId ? 'Выдано под позицию заказа' : '');

export function targetPicker({ mode = 'out', onChange, loadOrders = activeOrders, loadLines = orderLines } = {}) {
  const ret = mode === 'return';
  const res = mode === 'reserve';
  const noSeg = ret || res;
  let kind = noSeg ? 'order' : 'free';
  let orders = null; let loadingOrders = false;
  let order = null; // { id, label, orderNo }
  let lines = null; let linesErr = ''; // позиции выбранного заказа
  let line = null; // выбранная позиция; whole — весь заказ
  let whole = false;
  let q = '';

  const el = mark(h('div', { class: 'tp wide' }), 'targetPicker');

  // ---------- переключатель ----------
  const KINDS = [['order', 'Под заказ'], ['person', 'Сотруднику'], ['free', 'Без заказа']];
  const segCtl = noSeg ? null : segmented({ items: KINDS.map(([k, label]) => ({ key: k, label })), label: 'Кому / под что выдаём', onChange: (k) => setKind(k) });
  const seg = segCtl?.el || null;
  function setKind(k) {
    kind = k;
    segCtl?.set(k);
    orderPanel.hidden = k !== 'order'; personPanel.hidden = k !== 'person'; freePanel.hidden = k !== 'free';
  }

  // ---------- заказ → позиция ----------
  const orderBox = h('div', { class: 'tp-order' });
  const orderPanel = h('div', { class: 'tp-panel' }, orderBox);
  const orderIn = h('input', { placeholder: 'Номер заказа или заказчик, например 552 · 552-2', 'aria-label': 'Заказ', autocomplete: 'off' });
  // поле стоит в своей подписи с самого начала: attachCombo вешает список рядом с полем и требует родителя
  const orderTitle = h('span', null, 'Заказ');
  const orderField = h('label', { class: 'field wide' }, orderTitle, orderIn);
  const orderOpts = () => (orders || []).map((o) => ({ value: o.id, label: orderLabel(o), sub: o.title || '' }));
  const dash = (text) => { const m = /^\s*(\S+?)\s*[-–]\s*(\d+)\s*$/.exec(text); return m ? { no: normSearch(m[1]), line: m[2] } : null; };
  const orderCombo = attachCombo(orderIn, {
    options: orderOpts,
    empty: () => (loadingOrders ? 'Загружаю заказы…' : ''),
    onPick: (o) => { const x = orders.find((r) => r.id === o.value); orderIn.value = ''; if (x) chooseOrder(x); },
    // «552-2» — заказ и позиция сразу
    extra: (text) => {
      const d = orders && dash(text); if (!d) return [];
      const o = orders.find((r) => normSearch(r.orderNo) === d.no); if (!o) return [];
      return [{ label: `№ ${o.orderNo} → позиция ${d.line}`, run: () => { orderIn.value = ''; chooseOrder(o, d.line); } }];
    },
  });
  orderIn.addEventListener('focus', async () => {
    if (orders || loadingOrders) return;
    loadingOrders = true;
    try { orders = await loadOrders(); } catch { orders = []; } finally { loadingOrders = false; }
    if (document.activeElement === orderIn) orderCombo.refresh();
  });

  async function chooseOrder(o, lineNo, lineId) {
    const selected = { id: o.id, label: o.label || orderLabel(o), orderNo: o.orderNo, lineNo, lineId };
    order = selected; lines = null; linesErr = ''; line = null; whole = false; q = '';
    renderOrder();
    onChange?.(null); // заказ выбран — слушатель (бронь) прячет дубль «Для чего»
    try {
      const loaded = await loadLines(o.id);
      if (order !== selected) return;
      lines = loaded;
      if (lineId) { const l = lines.find((x) => String(x.id) === String(lineId)); if (l) line = l; }
      else if (lineId === null) whole = true;
      else if (lineNo) { const l = lines.find((x) => String(x.lineNo) === String(lineNo)); if (l) line = l; }
    } catch (e) {
      if (order !== selected) return;
      linesErr = errText(e);
    }
    renderOrder(); if (line || whole) onChange?.(line);
  }

  function clearOrder() {
    order = null; lines = null; line = null; whole = false; renderOrder(); onChange?.(null);
    requestAnimationFrame(() => orderIn.focus());
  }

  function renderOrder() {
    if (!order) {
      orderTitle.textContent = ret ? 'Заказ, из которого вернули' : res ? 'Заказ (если уже есть)' : 'Заказ';
      if (res) orderIn.placeholder = 'Номер или заказчик — или оставьте пусто и впишите конструкцию ниже';
      orderBox.replaceChildren(orderField);
      return;
    }
    const head = h('div', { class: 'tp-sel' }, h('b', { class: 'clip' }, order.label),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => clearOrder() }, 'Сменить заказ'));
    if (linesErr) {
      orderBox.replaceChildren(head, h('p', { class: 'muted' }, 'Позиции не загрузились: ' + linesErr),
        button({ label: 'Повторить', size: 'S', onClick: () => chooseOrder(order, order.lineNo, order.lineId) }));
      return;
    }
    if (!lines) { orderBox.replaceChildren(head, h('div', { class: 'skel', style: { width: '60%', margin: 'var(--s2) 0' } })); return; }
    if (line || whole) {
      orderBox.replaceChildren(head, h('div', { class: 'pp-prod-sel tp-line-sel' },
        line ? picBox(line) : null,
        h('div', { style: { flex: '1', minWidth: 0 } }, h('b', null, line ? [lineCode(line), line.title].filter(Boolean).join(' · ') : 'Весь заказ'), line?.qty ? h('div', { class: 'muted' }, `в заказе ${qty(line.qty)}`) : h('div', { class: 'muted' }, 'без конкретной позиции')),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { line = null; whole = false; renderOrder(); onChange?.(null); } }, 'Сменить')));
      return;
    }
    const input = h('input', { value: q, placeholder: 'Найти позицию: 552-2 или название', 'aria-label': 'Найти позицию заказа', autocomplete: 'off' });
    const list = h('ul', { class: 'pp-prod-list', role: 'listbox', 'aria-label': 'Позиции заказа' });
    const pick = (l) => { line = l; whole = !l; renderOrder(); onChange?.(line); };
    const fill = () => {
      const tk = searchTokens(q);
      const rows = lines.filter((l) => !tk.length || tk.every((t) => normSearch(`${lineCode(l)} ${l.title}`).includes(t)));
      const items = rows.map((l) => h('li', { class: 'sg-row sg-pic-row', role: 'option', tabindex: '0', onclick: () => pick(l), onkeydown: (e) => { if (e.key === 'Enter') pick(l); } },
        picBox(l), h('div', null, h('div', { class: 'opt-l' }, `${[lineCode(l), l.title].filter(Boolean).join(' · ')}`), l.qty ? h('small', null, `в заказе ${qty(l.qty)}`) : null)));
      if (!ret && !tk.length) items.push(h('li', { class: 'sg-row', role: 'option', tabindex: '0', onclick: () => pick(null), onkeydown: (e) => { if (e.key === 'Enter') pick(null); } }, h('div', { class: 'opt-l' }, 'Весь заказ'), h('small', null, 'без конкретной позиции')));
      list.replaceChildren(...(items.length ? items : [h('li', { class: 'sg-row static' }, h('span', { class: 'muted' }, lines.length ? `По «${q}» позиций нет` : 'В заказе нет позиций — выберите «Весь заказ» или добавьте позицию в заказе'))]));
    };
    let t; input.addEventListener('input', () => { q = input.value; clearTimeout(t); t = setTimeout(fill, 120); });
    fill();
    orderBox.replaceChildren(head, h('div', { class: 'pp-prod-tools' }, input), list);
  }
  renderOrder();

  // ---------- сотрудник (C033-1б: воронка «Вид работ → Сотрудник» + «Недавно выдавал») ----------
  let pGroups = []; let pWt = ''; let pPerson = ''; // pPerson — id выбранного сотрудника
  const singlePerson = h('div', { class: 'field wide', hidden: true });
  const pPaint = () => {
    const people = pGroups.find((g) => g.group === pWt)?.people || pGroups.flatMap((g) => g.people);
    pFn.update({ steps: [
      { key: 'wt', label: 'Вид работ', ask: 'выберите вид работ', value: pWt, values: pGroups.map((g) => ({ id: g.group, label: g.group, count: g.people.length })) },
      { key: 'person', label: 'Сотрудник', ask: 'выберите сотрудника', value: pPerson, values: people.map((p) => ({ id: p.id, label: p.name })) },
    ], next: pPerson ? null : undefined });
    // Воронка пропускает шаг с одним вариантом. Получателя выдачи человек подтверждает сам.
    singlePerson.hidden = !!pPerson || people.length !== 1;
    singlePerson.replaceChildren();
    if (!singlePerson.hidden) {
      const person = people[0];
      singlePerson.append(h('span', null, 'Сотрудник'), button({ label: person.name, onClick: () => { pPerson = person.id; pPaint(); } }));
    }
  };
  const pFn = funnel({ steps: [], onChange: (k, v) => { if (k === 'wt') { pWt = v; pPerson = ''; } else pPerson = v; pPaint(); }, recent: [] });
  /** Клик по «Недавно» — сотрудника в шаги, объект/имя — в «Без заказа». */
  const pApply = (x) => {
    const byId = pGroups.flatMap((g) => g.people).find((p) => p.id === x?.personId);
    const byName = !byId && x?.personName ? pGroups.flatMap((g) => g.people).find((p) => p.name === x.personName) : null;
    const found = byId || byName;
    if (found) { pPerson = found.id; pWt = pGroups.find((g) => g.people.some((p) => p.id === found.id))?.group || pWt; if (kind !== 'person') setKind('person'); freeIn.value = ''; }
    else if (x?.issuedTo) { setKind('free'); freeIn.value = x.issuedTo; }
    pPaint();
  };
  let peopleLoaded = false;
  const loadPeople = () => {
    if (peopleLoaded) return; peopleLoaded = true;
    peopleByWork().then((groups) => { pGroups = groups; pPaint(); }).catch(() => { peopleLoaded = false; });
    recentIssues(pApply).then((items) => pFn.setRecent(items));
  };
  const personPanel = h('div', { class: 'tp-panel' }, h('div', { class: 'field wide' }, pFn.el), singlePerson);

  // ---------- просто выдано ----------
  const freeIn = h('input', { maxlength: 200, placeholder: 'Объект, бригада, заказ — из списка или своё (необязательно)', 'aria-label': 'Куда / кому выдано' });
  const freePanel = h('div', { class: 'tp-panel' }, h('label', { class: 'field wide' }, h('span', null, 'Куда выдано'), freeIn));
  if (seg) withOrders(freeIn); // Поле свободного получателя монтируется вместе с переключателем.

  const init = { p: '', f: '' }; // подставленное само — не «несохранённое»
  if (seg) {
    el.append(h('div', { class: 'field wide' }, h('span', { class: 'tp-label' }, 'Кому / под что'), seg), orderPanel, personPanel, freePanel);
    seg.addEventListener('click', () => { if (kind === 'person') loadPeople(); });
    setKind('free');
    // ВЫД.3: выдают пачкой одному — подставить последнего получателя (сотрудник или текст), на 2 часа
    const last = mode === 'out' ? lastTo() : null;
    if (last?.personId) { setKind('person'); loadPeople(); peopleByWork().then((gs) => { const f = gs.flatMap((g) => g.people).find((p) => p.id === last.personId); if (f) { pPerson = f.id; init.p = f.id; pPaint(); } }).catch(() => {}); }
    else if (last?.issuedTo) { freeIn.value = last.issuedTo; init.f = last.issuedTo; }
  } else {
    el.append(orderPanel);
  }
  // сотрудник «под заказ» не прячем: человек получил материал под позицию — это два разных сведения
  const personWithOrder = noSeg ? null : h('label', { class: 'field wide tp-who' }, h('span', null, 'Получил сотрудник (необязательно)'));
  let personSel2 = null;
  if (personWithOrder) {
    personSel2 = h('select', { 'aria-label': 'Получил сотрудник' }, h('option', { value: '' }, '— не указан —'));
    personWithOrder.append(personSel2);
    orderPanel.append(personWithOrder);
    let loaded = false;
    const fillPeople = () => {
      if (loaded) return; loaded = true;
      peopleByWork().then((groups) => { for (const g of groups) personSel2.append(h('optgroup', { label: g.group }, ...g.people.map((p) => h('option', { value: p.id }, p.name)))); enhanceSelect(personSel2, { force: true }); }).catch(() => { loaded = false; });
    };
    seg.addEventListener('click', () => { if (kind === 'order') fillPeople(); });
  }

  return {
    el,
    kind: () => kind,
    orderId: () => (kind === 'order' && order ? order.id : ''),
    orderLabel: () => (kind === 'order' && order ? order.label : ''),
    /** Выбранная позиция заказа (для подтверждений). */
    line: () => (kind === 'order' ? line : null),
    check: () => {
      if (kind !== 'order') return kind === 'person' && !pPerson ? 'Выберите сотрудника или переключите на «Без заказа»' : '';
      if (!order) return res ? '' : ret ? 'Выберите заказ, из которого вернули' : 'Выберите заказ или переключите на «Без заказа»';
      if (linesErr) return 'Не удалось загрузить позиции заказа. Нажмите «Повторить».';
      if (!lines) return 'Позиции заказа ещё загружаются — подождите секунду';
      if (ret && !line) return 'Выберите позицию заказа, с которой вернули';
      if (!line && !whole && lines?.length) return 'Выберите позицию заказа или «Весь заказ»';
      return '';
    },
    value: () => {
      if (kind === 'order' && order) return { salesOrderId: order.id, ...(line ? { salesOrderLineId: line.id } : {}), ...(personSel2?.value ? { personId: personSel2.value } : {}) };
      if (kind === 'person' && pPerson) { const v = { personId: pPerson }; if (mode === 'out') saveTo(v); return v; }
      if (kind === 'free' && freeIn.value.trim()) { const v = { issuedTo: freeIn.value.trim() }; if (mode === 'out') saveTo(v); return v; }
      return {};
    },
    dirty: () => !!(order || pPerson !== init.p || freeIn.value.trim() !== init.f),
    /** Подставить заказ и позицию (правка брони): позиции берутся с сервера. */
    preset: (o, lineId) => { if (!o?.id) return; chooseOrder({ id: o.id, label: o.label, orderNo: o.orderNo, customer: o.customer }, null, lineId || null); },
    reset: () => { order = null; lines = null; line = null; whole = false; pWt = ''; pPerson = ''; if (personSel2) personSel2.value = ''; freeIn.value = ''; renderOrder(); pPaint(); },
  };
}
