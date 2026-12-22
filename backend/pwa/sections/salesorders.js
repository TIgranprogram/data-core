import { orderRegistry } from './registry-sales.js';
import { heading } from './order-options.js';
export { prodNo, activeOrders, orderLabel, orderOptions, joinRef, splitRef } from './order-options.js';
import { hasProductionNumber } from './order-attachments-zip.js';
import { STAGE, crumbTrail } from './order-stage.js';
import { full, NEXT, NEXT_LABEL, nextAction, pendingDesign, setContractStage, setStage, shape, stageAction, uniq } from './salesorders-stage.js';
import { distribution, isService, liveLines, needsChoice, nextStep, orderCounts, waitingDesign } from './salesorders-next.js';
import { sideForm, openSide, sideNote } from '../ui/kit/side-form.js';
import { api, session, writeHooks } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, isoDay, money, qty } from '../core/format.js';
import { current, go, patch } from '../core/router.js';
import { canFollow } from '../core/route-access.js';
import { badge, ORDER_PRIORITY } from '../ui/kit/badges.js';
import { actions, badge as kbadge, button, link, row as kitRow, readonlyGroup, section, select, stack, toolbar } from '../ui/kit/index.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { confirmDlg, modal } from '../ui/kit/dialog.js';
import { withConfirm } from '../ui/confirm-password.js';
import { incomeLookups } from './orders.js';
import { lineMore } from './order-line-more.js';
import { attachLinePassports } from './order-line-passports.js';
import { customerLink, companyLink } from '../ui/links.js';
import { responsibleField, handoffLine } from '../ui/responsible.js';
import { errText } from '../ui/kit/errors.js';
import { busyBlock, failBlock } from '../ui/kit/busy.js';
import { orderReservations } from './order-reservations.js';
import { orderDesign } from './order-design.js';
import { orderWork } from './order-work.js';
import { unassignedTop, addContractsDialog, chooseTarget } from './salesorders-unassigned.js'; import { memoryFields } from './salesorders-memory.js';
import { unmatchedTop, unmatchedFlag, unmatchedOrders } from './matching-queue.js';
import { posPic } from '../ui/pos-pic.js';
import { photoStrip } from '../ui/kit/blocks.js';
import { moveContract, stageBack, canChangeLines } from './order-line-actions.js';
import { focusDistribution, distributionRow, countBadge } from './order-lines.js';
import { archivedOrder, canEditOrder as editableOrder, orderArchiveActions, orderArchiveBlock } from './order-archive.js';
import { shipmentsBlock, historyBlock, canShip } from './order-shipments.js';
import { importOrderExcel, downloadOrderTemplate } from './salesorders-import.js';
import { suggestLink } from '../ui/composition-suggest.js';
import { HINT, shipLine, ourLine, issuedBlock, sec, seq, produceBlock } from './order-blocks.js';
import { screenCard } from '../ui/kit/screens/card.js';
import { positionsTable, boardCard } from '../ui/kit/screens/blocks.js';
import { orderFooter } from './order-footer.js';
import { contractLinesBlock } from './salesorders-lines.js';
import { editLegal, legalBlocks } from './sales-legal.js';
import { manualLegalDraft } from './sales-legal-state.js';
/** Заказы производства группируют договоры по productionNo; карточка договора сохраняет исходный комплект отдельно. */
export { STAGE };
/** Приоритет заказа: «обычный» не показываем. */
const prio = (r) => (r.priority && r.priority !== 'normal' ? badge(ORDER_PRIORITY, r.priority) : null);
/** № заказа = № на производство (productionNo); № договора (orderNo) — справка. Несколько договоров с одним № — один заказ производства. */
const documentKind = (r) => hasProductionNumber(r) ? 'Заказ' : 'Договор';
const deadline = (r) => r.deadline || r.shipDate || r.productionDeadline || r.deliveryDeadline;
function due(r) {
  const d = deadline(r);
  if (!d) return h('span', { class: 'muted' }, '—');
  const late = !['shipped', 'closed', 'cancelled'].includes(r.stage) && new Date(d) < new Date(isoDay());
  return h('span', { class: late ? 'neg' : '', title: late ? 'Срок прошёл' : '' }, date(d));
}
/** Следующий свободный № заказа; сбой — пусто (впишут руками). */
const freeNo = () => api('/salesorders/next-production-no').then((r) => r?.value || '', () => '');
/** «Есть позиции» в готовности: перейти к добавлению или показать договоры на выбор. */
function linesLink(r) {
  const orders = (r.orders || []).filter(canAdd);
  if (!orders.length) return null;
  const open = (e) => { e.preventDefault(); if (orders.length === 1) addLine(orders[0]); else goTab('pos'); };
  return h('a', { href: '#', class: 'small', onclick: open }, orders.length === 1 ? ' Добавить позицию' : ' Выбрать договор для позиции');
}
/** Блок «Готовность к отгрузке» в карточке заказа: проверки сервера + кнопка «Отметить: готов к отгрузке». */
function readinessBlock(r, after) {
  const box = h('div', null);
  const paint = (d) => {
    const checks = d?.checks || [];
    const bad = checks.filter((c) => !c.ok);
    const can = editableOrder(r) && distribution(r).ready && ['new', 'production'].includes(r.stage);
    const mark = async (btn) => {
      if (bad.length && !(await confirmDlg('Не выполнено: ' + bad.map((c) => c.label).join('; ') + '. Всё равно отметить?', 'Заказ перейдёт в «Готово к отгрузке».', { okText: 'Да, отметить' }))) return;
      btn.disabled = true; btn.classList.add('is-busy');
      try { await setStage(r, 'ready'); window.dispatchEvent(new CustomEvent('data-changed')); after?.(); } catch (e) { toastError(e); } finally { btn.disabled = false; btn.classList.remove('is-busy'); }
    };
    const btn = can ? button({ label: 'Отметить: готов к отгрузке', kind: bad.length ? 'ghost' : 'primary', cls: bad.length ? '' : 'btn-warm', onClick: (e) => mark(e.currentTarget) }) : null;
    box.replaceChildren(section({ title: 'Готовность к отгрузке', tone: 'main', open: true, cls: 'rdy', body: [
      ...checks.map((c) => kitRow({ tone: c.ok && c.state !== 'unknown' ? 'ok' : 'neutral',
        title: (c.state === 'unknown' ? '? ' : c.ok ? '✓ ' : '○ ') + c.label,
        below: [(!c.ok || c.state === 'unknown') && c.hint ? h('span', { class: 'muted small' }, ' — ' + c.hint) : null,
          !c.ok && c.key === 'lines' ? linesLink(r) : null,
          !c.ok && c.key !== 'lines' && c.href ? h('a', { href: c.href.startsWith('#') ? c.href : '#' + c.href.replace(/^\//, ''), class: 'small' }, ' Открыть') : null] })), btn] }));
  };
  const load = () => api(`/production-orders/${encodeURIComponent(r.key)}/readiness`).then(paint)
    .catch((e) => box.replaceChildren(failBlock(e, load, { cls: 'so-state', text: 'Готовность к отгрузке не загрузилась' })));
  box.append(busyBlock('готовность к отгрузке', { retry: load, cls: 'so-state' }));
  load();
  return box;
}
/** «Связать с каталогом»: предложения сервера по всем позициям без изделия → выбор → apply. Возвращает обновлённый заказ или null. */
async function matchProducts(r) {
  const res = await api(`/salesorders/${r.id}/match-products`, { method: 'POST', body: {} });
  const items = res?.items || [];
  if (!items.length) { toast('Все позиции уже с изделием'); return null; }
  const rows = items.map((it) => {
    const sel = select({ label: it.title || 'Изделие', options: [...(it.suggestions || []).map((s) => [s.productId, `${s.sku ? s.sku + ' ' : ''}${s.name}`]), ['', 'Без изделия']] });
    return { it, sel, el: h('label', { class: 'field' }, h('span', null, `${it.lineNo ? it.lineNo + '. ' : ''}${it.title || ''}`), sel) };
  });
  const saved = await modal({
    title: 'Связать с каталогом', okText: 'Сохранить', wide: true,
    body: h('div', null, h('p', { class: 'hint' }, 'Первое предложение отмечено. Выберите «Без изделия», если подходящего нет.'), ...rows.map((x) => x.el)),
    onOk: async () => {
      const picks = rows.filter((x) => x.sel.value).map((x) => ({ lineId: x.it.lineId, productId: x.sel.value }));
      if (!picks.length) return {};
      const a = await api(`/salesorders/${r.id}/match-products`, { method: 'POST', body: { apply: true, picks } });
      toast(`Изделий привязано: ${a?.count ?? picks.length}`);
      return api(`/salesorders/${r.id}`);
    },
  });
  return saved && saved.id ? saved : null;
}
const closedStage = (o) => ['closed', 'cancelled'].includes(o.stage);
/** Шаг воронки → вкладка договора (прежние ключи: шаг этап не меняет, а открывает нужный блок). */
const STEP_TAB = { new: 'design', production: 'work', ready: 'stock', shipped: 'ship', closed: 'pass' };
const TAB_NAME = { pos: 'Позиции', design: 'Проектирование', work: 'Работа', stock: 'Склад', ship: 'Отгрузки', pass: 'Паспорта' };
/** Вкладки заказа (C118 W2): Позиции · Выполнение · Деньги · Документы. Прежние ключи (so-open-tab, ?tab=ship, pendingTab) переадресуются сюда. */
const LEGACY_TAB = { pos: 'pos', design: 'design', work: 'run', stock: 'run', ship: 'run', pass: 'docs' };
const RUN_SUBS = ['work', 'stock', 'ship'];
const DEFAULT_SUB = { production: 'work', ready: 'stock', partly: 'ship', shipped: 'ship' };
let pendingTab = null; // из карточки договора: открыть вкладку у этого договора после перехода к заказу
let liveCtx = null; // контекст открытой панели заказа (openTab)
let pendingSub = ''; // какой блок «Выполнения» раскрыть при открытии вкладки
/** Старый ключ вкладки → новая вкладка (+ блок внутри «Выполнения»). */
function goTab(legacy) {
  const key = LEGACY_TAB[legacy];
  if (!key || !liveCtx) return false;
  if (RUN_SUBS.includes(legacy)) pendingSub = legacy;
  liveCtx.openTab(key);
  return true;
}
function goReady() {
  if (!liveCtx) return false;
  pendingSub = '';
  liveCtx.openTab('run');
  setTimeout(() => document.querySelector('.rdy')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
  return true;
}
window.addEventListener('so-open-tab', (ev) => {
  const t = ev.detail?.tab;
  if (t === 'ready' ? goReady() : goTab(t)) ev.detail.handled = true;
});
/** Шаг воронки в карточке договора: перейти к заказу и открыть вкладку этого договора. */
function openStepFromContract(o, key) {
  if (key === 'ready') { pendingTab = null; } else pendingTab = { id: o.id, tab: STEP_TAB[key] };
  patch({ of: undefined, open: o.productionNo || o.id }, { replace: false });
}
/** Перерисовать карточку заказа после правки, не теряя прокрутку. */
const reloadKeep = (anchor, ctx) => async () => {
  const b = anchor.closest?.('.drawer-body'); const y = b?.scrollTop;
  await ctx.reload();
  if (b && y) b.scrollTop = y;
};
/** Отменённая позиция: серая строка с причиной и «Вернуть»; в суммы не входит. */
const cancelledRow = (l, i, span, open) => h('tr', { class: 'muted', onclick: open, title: 'Позиция отменена: ' + (l.cancelReason || '') + ' — открыть, чтобы вернуть' },
  h('td', { class: 'muted' }, seq(l, i)), h('td', null, ''),
  h('td', { class: 'muted', colspan: span }, h('s', null, l.title), h('div', { class: 'small' }, 'Отменена' + (l.cancelReason ? ': ' + l.cancelReason : ''))));

/** Новая позиция в договоре: все поля — в правой панели. */
const addLine = (o) => patch({ of: 'orders', new: '1', open: undefined, tab: undefined, orderNo: o.orderNo || '', customer: o.customer || '', companyName: o.companyName || '', orderId: o.id }, { kind: 'card' });
const canAdd = (o) => session.canMoney && editableOrder(o) && !closedStage(o) && canChangeLines(o);
const hasActiveLines = (o) => (o.lines || []).some((l) => !l.cancelledAt);
const addLineBtn = (o, label = '+ Позиция', kind = 'primary') => button({ label, kind, size: 'S', title: `Новая позиция в договоре ${o.orderNo || ''}: все поля — в правой панели`, onClick: () => addLine(o) });

/** Действия по договору — в «⋯» шапки заказа (владелец 15.11: правка заказа — только там, в таблице только смотреть). */
function contractMenu(o, reload, prefix = '', position = '') {
  const seeStock = session.sees('stock');
  const can = editableOrder(o);
  const remove = async () => {
    const context = position ? `Договор ${position}. ` : '';
    if (!(await confirmDlg('Удалить?', context + salesorder.remove.text(o) + ' Можно восстановить из корзины.', { okText: 'Удалить', danger: true }))) return;
    try {
      if ((await withConfirm(async () => { await salesorder.remove.run(o); return true; }, { text: 'Удаление требует вашего пароля.' })) === null) return;
      toast('Договор с заказчиком удалён'); window.dispatchEvent(new CustomEvent('data-changed')); reload?.();
    } catch (e) { toastError(e); }
  };
  const menu = [
    { label: 'Договор', title: 'Договор с заказчиком: реквизиты, деньги и правка позиций', onSelect: () => patch({ of: 'salesorder', open: o.id }, { replace: false }) }, // владелец 15.11: «Договор», всё по договору — внутри
    // C136: у «Отгружен» (в т.ч. до учёта) кнопку не предлагать — иначе панель ведёт к 400
    !['closed', 'cancelled', 'new', 'shipped'].includes(o.stage) && canShip() && { label: 'Отгрузить', onSelect: () => patch({ of: 'shipdo', open: o.id, pick: undefined }, { replace: false }) },
    can && !closedStage(o) && seeStock && { label: 'Загрузить спецификацию из Excel', onSelect: () => patch({ of: 'specimport', new: '1', orderId: o.id, open: undefined }, { replace: false }) },
    can && o.productionNo && !closedStage(o) && { label: 'Перенести в другой заказ', onSelect: () => moveContract(o).then((r) => r && reload?.()).catch((e) => toastError(e)) },
    ...orderArchiveActions(o, reload).map((action) => ({ label: action.label, onSelect: () => action.run().catch(toastError) })),
    !archivedOrder(o) && session.role === 'admin' && o.stage !== 'new' && { label: 'Вернуть на прежний этап…', onSelect: () => stageBack(o).then((r) => r && reload?.()).catch((e) => toastError(e)) },
    can && { label: 'Удалить договор', danger: true, onSelect: remove },
  ].filter(Boolean).map((m) => ({ ...m, label: prefix + m.label }));
  return menu;
}
/** Заголовок-группа «Договор 9» в таблице позиций: только что это и (если договоров несколько) этап и срок. */
function contractHead(o, many = true) {
  return kitRow({ title: ['Договор ' + (o.orderNo || '—'), o.customer].filter(Boolean).join(' · '), side: many ? [badge(STAGE, o.stage), due(o)].filter(Boolean) : [] });
}
/** Подпись под таблицей договора: пусто / «менять позиции может администратор». */
function contractFoot(o, many) {
  const label = many ? `+ Позиция в договор ${o.orderNo || 'без номера'}` : '+ Позиция';
  if (!hasActiveLines(o)) {
    const empty = (o.lines || []).length ? 'В этом договоре нет действующих позиций.' : 'В этом договоре позиций пока нет.';
    return h('div', null, h('p', { class: 'muted' }, empty), canAdd(o) ? addLineBtn(o, label) : null);
  }
  if (canAdd(o)) return addLineBtn(o, label, 'secondary');
  if (editableOrder(o) && !closedStage(o) && !canChangeLines(o)) return h('p', { class: 'hint' }, 'Договор уже в работе — менять позиции может администратор.');
  return null;
}
/** Одно действие по клику на позицию — везде: панель позиции (фото, сумма, отгрузка, оплата; «назад» — к заказу). */
const openLine = (l) => () => patch({ of: 'orders', open: l.id }, { replace: false });

/** Вкладка «Позиции»: одна таблица по всем договорам заказа (договор — группа строк), «К производству» — свёрнутый режим «одинаковые вместе». */
function positionsPane(d, ctx, pick = null) {
  const box = stack(); const reload = reloadKeep(box, ctx);
  box.dataset.orderPositions = '';
  const orders = d.orders || [];
  const allLines = orders.flatMap((o) => o.lines || []).filter((l) => !l.cancelledAt);
  const showShip = allLines.some((l) => l.shipped), showColor = false; // цвет/описание — под названием; пустые колонки скрыты
  const columns = [{ label: '№' }, { label: '', phoneHide: true }, { label: 'Название', wrap: true }, { label: '' }, { label: 'Кол-во', num: true }, ...(showShip ? [{ label: 'Отгружено', num: true }] : []), ...(showColor ? [{ label: 'Цвет' }] : [])];
  const span = 3 + (showShip ? 1 : 0) + (showColor ? 1 : 0), hasPic = (l) => !!(l.photo && (l.photo.url || l.photo.thumb)), many = orders.length > 1;
  const { passports, markOf, whenReady } = attachLinePassports(orders); // C138: номер справа перед «Кол-во»
  const groups = orders.map((o) => {
    const order = (o.lines || []).map((l, i) => [l, i]).sort((a, b) => !!a[0].cancelledAt - !!b[0].cancelledAt);
    const rows = order.map(([l, i]) => (l.cancelledAt ? cancelledRow(l, i, span, openLine(l)) : { key: l.id, line: l, expand: () => lineMore(l, o, d, { reload, editable: editableOrder(o), closed: closedStage(o), passports }), cells: [
      { v: seq(l, i), cls: 'muted' }, posPic(hasPic(l) ? l.photo : null, hasPic(l) ? 'lg' : 'sm'),
      h('div', null, l.title, ourLine(l), l.color || l.notes ? h('div', { class: 'muted small' }, [l.color && 'Цвет: ' + l.color, l.notes].filter(Boolean).join(' · ')) : null,
        distributionRow(l, canAdd(o), reload)),
      { v: markOf(l.id), cls: 'num nowrap' },
      { v: `${qty(l.qty)} ${l.unit || ''}`, cls: 'num nowrap' }, ...(showShip ? [{ v: l.shipped ? `${qty(l.shipped)} из ${qty(l.qty)}` : '', cls: 'num nowrap muted' }] : []), ...(showColor ? [{ v: l.color || '', cls: 'muted' }] : []),
] }));
    return { head: many ? contractHead(o, many) : null, rows, foot: contractFoot(o, many) }; // один договор — без строки-заголовка: чистая таблица (владелец 15.11)
  });
  box.append(positionsTable({ columns, groups, label: 'Позиции заказа', empty: { title: 'Договоров нет.', ...(editableOrder(d) && !closedStage(d) ? { hint: 'Добавьте договор: «⋯» вверху.' } : {}) }, pick }),
    produceBlock(d, openLine)); // таблица первой (C131)
  whenReady();
  return box;
}

/** Вкладка «Деньги»: по каждому договору — сумма, оплачено, долг и «Принять оплату» (панель incpay). */
function moneyPane(d) {
  const orders = (d.orders || []).filter((o) => (o.lines || []).some((l) => !l.cancelledAt));
  const paidOf = (l) => (Number(l.paidAmount) || (l.paidDate ? Number(l.amount) || 0 : 0));
  const payOn = session.canEditOrders;
  const columns = [{ label: '№' }, { label: 'Название' }, { label: 'Сумма', num: true }, { label: 'Оплачено', num: true }, { label: 'Долг', num: true }, ...(payOn ? [{ label: '' }] : [])];
  const groups = orders.map((o) => {
    const live = (o.lines || []).filter((l) => !l.cancelledAt);
    const amount = live.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    const paid = live.reduce((s, l) => s + paidOf(l), 0);
    const debtAll = Math.max(0, amount - paid);
    const head = kitRow({ title: 'Договор ' + (o.orderNo || '—'), meta: o.customer || '', side: [h('span', { class: 'muted small' }, `сумма ${money(amount)} · оплачено ${money(paid)}`), h('b', { class: debtAll > 0 ? 'neg' : 'muted' }, 'долг ' + money(debtAll))] });
    const rows = (o.lines || []).map((l, i) => {
      if (l.cancelledAt) return null;
      const debt = Math.max(0, (Number(l.amount) || 0) - paidOf(l));
      return { onOpen: openLine(l), cells: [{ v: seq(l, i), cls: 'muted' }, l.title, { v: l.amount ? money(l.amount) : '', cls: 'num' }, { v: paidOf(l) ? money(paidOf(l)) : '', cls: 'num nowrap muted' }, { v: l.amount ? (debt > 0 ? money(debt) : h('span', { class: 'muted' }, '—')) : '', cls: 'num nowrap' },
        ...(payOn ? [!archivedOrder(o) && l.amount && debt > 0 ? button({ label: 'Принять оплату', kind: 'ghost', size: 'S', title: 'Принять оплату по этой позиции', onClick: (e) => { e.stopPropagation(); patch({ of: 'incpay', open: String(l.id), new: undefined }, { replace: false }); } }) : ''] : [])] };
    }).filter(Boolean);
    return { head, rows };
  });
  return stack(positionsTable({ columns, groups, label: 'Оплаты по позициям заказа', empty: { title: 'Позиций пока нет.' } }));
}

/** Раскрывающийся блок «Выполнения»: содержимое строится при первом открытии. */
function lazySec(title, sub, make, open) {
  const body = h('div', null);
  const s = section({ title, tone: 'main', open, body: [body] });
  s.dataset.sub = sub;
  let built = false;
  const build = () => { if (built) return; built = true; body.replaceChildren(make() || h('p', { class: 'muted' }, 'Здесь пока ничего нет.')); };
  if (open) build(); else s.addEventListener('toggle', () => { if (s.open) build(); });
  return s;
}
/** Вкладка «Выполнение»: готовность → по каждому договору проектирование, работа, склад, отгрузки (раскрыт блок текущего этапа). */
function runPane(d, ctx) {
  const box = stack(); const reload = reloadKeep(box, ctx);
  const seeReq = session.sees('requests'), seeStock = session.sees('stock');
  const want = pendingSub; pendingSub = '';
  const orders = d.orders || [];
  const perContract = orders.map((o) => {
    const lines = liveLines(o);
    const products = lines.filter(l => l.productId && !isService(l) && !waitingDesign(l) && !needsChoice(l));
    const can = editableOrder(o) && !closedStage(o);
    const seqBy = new Map(lines.map((l, i) => [String(l.id), seq(l, i)]));
    const hasShip = o.stage !== 'new' || lines.some((l) => l.shipped);
    const defs = [
      ['work', 'Работа', session.sees('work') && products.length > 0 && !closedStage(o), () => orderWork([{ ...o, lines: products }])],
      ['stock', 'Склад', seeReq || seeStock, () => stack(
        seeReq ? sec('Заказано под заказ', 'who', (o.supplyRequests || []).length,
          (o.supplyRequests || []).length ? stack(...o.supplyRequests.map((s) => kitRow({ title: h('a', { href: '#requests?open=' + (s.id || s._id) }, `№${s.num ?? ''} ${s.title}`), meta: `${s.orderedQty == null ? 'Количество не указано' : [qty(s.orderedQty), s.unit].filter(Boolean).join(' ')} · ${s.statusLabel || s.status || ''}` }))) : h('p', { class: 'muted' }, 'Заявок под этот заказ пока нет.'),
          can ? button({ label: '+ Заявка под этот заказ', size: 'S', title: 'Новая заявка: заказ и заказчик подставятся сами', onClick: () => patch({ of: 'requests', new: '1', open: undefined, salesOrderRef: o.id, orderLabel: o.customer || undefined }) }) : null) : null,
        seeStock ? orderReservations({ id: o.id, orderNo: o.orderNo, productionNo: o.productionNo, seqBy }, reload) : null,
        seeStock ? issuedBlock(o, suggestLink) : null,
        seeStock && (o.stockMovements || []).length ? sec('Отпущено со склада', 'gold', o.stockMovements.length,
          stack(...o.stockMovements.map((m) => kitRow({ lead: date(m.date), title: m.materialName || 'позиция',
            side: [h('span', { class: 'num neg' }, '−' + qty(m.qty))],
            below: [m.issuedToLabel && 'кому: ' + m.issuedToLabel, m.notes].filter(Boolean).join(' · ') || null })))) : null)],
      ['ship', 'Отгрузки', hasShip, () => stack(shipmentsBlock({ id: o.id, stage: o.stage }, reload, { bare: true }), historyBlock({ id: o.id }))],
    ].filter((x) => x[2]);
    const open = want && defs.some((x) => x[0] === want) ? want : DEFAULT_SUB[o.stage];
    const secs = defs.map(([key, title, , make]) => lazySec(title, key, make, key === open));
    if (!secs.length) return null;
    return orders.length > 1 ? sec('Договор ' + (o.orderNo || '—') + (o.customer ? ' · ' + o.customer : ''), 'neutral', null, ...secs) : stack(...secs);
  });
  box.append(...[!['closed', 'cancelled', 'shipped', 'ready', 'partly'].includes(d.stage) && readinessBlock(d, reload), ...perContract].filter(Boolean));
  if (!box.children.length) box.append(h('p', { class: 'muted' }, 'Здесь пока ничего нет.'));
  if (want) setTimeout(() => box.querySelector(`[data-sub="${want}"]`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 150);
  return box;
}

/** Вкладка «Документы»: PDF и ZIP заказа, паспорта по договорам. */
const inWork = (d) => !['new', 'closed', 'cancelled'].includes(d.stage);

/** «+ Договор» — пункты «⋯» заказа: выбрать из договоров без заказа / создать новый. */
const addContractItems = (d) => (!editableOrder(d) || closedStage(d) ? [] : [
  d.productionNo && { label: '+ Договор из договоров без заказа', run: async (row, ctx) => { if (await addContractsDialog(d.productionNo, null)) { const s = await salesorders.get(row.key || row.id); if (s) ctx.setRow(s); } } },
  { label: '+ Новый договор', run: () => patch({ of: 'salesorder', new: '1', assignment: undefined, productionNo: d.productionNo || '', customer: (d.customers || [])[0] || (d.orders || [])[0]?.customer || '', open: undefined }, { kind: 'card' }) },
]);

/** Номера активных заказов для поля «№ заказа»: кэш 90 с (SPEED-2), сбрасывается любой записью в заказы. */
let nosP = null; let nosAt = 0;
const activeOrderNos = () => {
  if (!nosP || Date.now() - nosAt > 90000) { nosAt = Date.now(); const p = api('/production-orders', { query: { filter: 'active', limit: 200, sort: '-createdAt' } }).then((r) => uniq((r.items || []).map((x) => x.productionNo))); nosP = p; p.catch(() => { if (nosP === p) nosP = null; }); }
  return nosP;
};
writeHooks.push((path) => { if (/^\/(salesorders|production-orders)(\/|$)/.test(path)) nosP = null; });
const readyBadge = () => { const b = kbadge('Можно отгружать', 'ok'); b.title = 'Все проверки пройдены, изготовленное готово — можно отметить «Готово к отгрузке»'; return b; }; // SPEC: tag → badge
const stageCell = (r) => h('span', null, badge(STAGE, r.stage), r.readiness?.ready && ['new', 'production'].includes(r.stage) ? readyBadge() : null, r.stagesDiffer ? h('span', { class: 'muted small', title: 'У договоров заказа разные этапы — показан самый отстающий' }, ' · разные') : null);
const names = (a) => (a || []).join(', ');

const COL_HINT = { new: 'позиции и проектирование', production: 'изготовление', ready: 'ждёт отгрузки', partly: 'досдать остаток', shipped: 'закрыть заказ' };

/** Открытие с доски и из таблицы сохраняет выбранный вид, фильтры и возврат назад. */
function listAction(r) {
  const { btn, text } = nextStep(r);
  if (!btn || r.archived) return null;
  if (btn.stage) return editableOrder(r) ? { label: btn.label, title: text, run: () => setStage(r, btn.stage) } : null;
  const target = new URL(btn.href, location.href);
  const [section, search] = target.hash.slice(1).split('?');
  const tab = new URLSearchParams(search).get('tab');
  const permitted = canFollow(session, btn.href) && (!['add', 'distribute'].includes(tab) || (session.canMoney && editableOrder(r)));
  if (!permitted && section === 'salesorders') return null;
  return {
    label: permitted ? btn.label : 'Открыть заказ', title: permitted ? text : '',
    run: () => {
      if (permitted && section !== 'salesorders') location.hash = btn.href;
      else if (current().params.open === r.key && !current().params.of && liveCtx?.focusStep) liveCtx.focusStep(tab);
      else patch({ of: undefined, open: r.key, tab: permitted ? tab : undefined }, { kind: 'card' });
      return false;
    },
  };
}
/** Карточка доски (как «В работе»): заголовок, подстрока, одна короткая метка-предупреждение, срок/приоритет и одна кнопка шага (kit.card actions). */
function boardBody(r) {
  const n = orderCounts(r);
  const warn = r.stage === 'new' && (!r.lineCount || r.emptyContractCount > 0)
    ? (r.lineCount ? 'Есть договор без позиций' : 'Нет позиций') : '';
  const un = unmatchedOrders(r)[0];
  const sub = [names(r.customers), (r.orderNos || []).length ? 'договоры ' + names(r.orderNos) : '', `${r.lineCount} поз.`, r.stagesDiffer ? 'разные этапы' : '', r.amount && session.canMoney ? money(r.amount) : ''].filter(Boolean).join(' · ');
  const action = listAction(r);
  const flags = [warn ? kbadge(warn, 'warn') : null, n.waiting ? kbadge(`Ждут проектировщика: ${n.waiting}`, 'warn') : null,
    !n.unassigned && !n.waiting && un ? unmatchedFlag(un.id) : null].filter(Boolean);
  return {
    body: [...boardCard({ title: heading(r), sub, flags, meta: [deadline(r) ? due(r) : null, prio(r)] }),
      photoStrip((r.positionThumbs || []).map(thumb => ({ thumb })), { preview: true })],
    foot: action ? actions(button({ label: action.label, size: 'S', title: action.title, onClick: async e => {
      e.stopPropagation();
      const btn = e.currentTarget;
      btn.disabled = true;
      try { await action.run(); } catch (error) { toastError(error); } finally { btn.disabled = false; }
    } })) : null,
  };
}

/** Заказ производства: единая карточка, позиции первыми; сведения и выполнение свёрнуты. */
const orderCard = screenCard({
  title: heading,
  // шапка — один блок (владелец 15.11): слева № и «заказчик · компания» (заказчик — ссылкой), по центру этап, справа срок
  sub: (r) => [...(r.customers || []).flatMap((c, i) => [i ? ', ' : '', customerLink(c)]), ...(r.companyNames || []).filter(Boolean).flatMap((c, i) => [i ? ', ' : ' · ', companyLink(c)])],
  // справа в шапке: срок, под ним — отгрузка «N из M позиций» (с отгрузки) или этап (до неё) — владелец 15.11
  side: (r) => [r.deadline ? h('span', null, h('span', { class: 'muted' }, 'Срок '), due(r)) : null, shipLine(r, stageCell)],
  noHistory: true,
  bodyFirst: true, // эталон 11-26: таблица позиций всегда первой, «Что дальше» и предупреждения — под ней (C131)
  before: (r, ctx) => {
    liveCtx = ctx;
    crumbTrail([orderCrumb(r)]);
    // прежние ключи вкладок: pendingTab (из договора), ?tab=ship с доски «Отгрузка» → новые вкладки
    let legacy = '';
    if (pendingTab && (r.orders || []).some((o) => String(o.id) === String(pendingTab.id))) { legacy = pendingTab.tab; pendingTab = null; }
    const tab = current().params.tab;
    if (tab && TAB_NAME[tab]) { legacy = tab; patch({ tab: undefined }, { replace: true }); }
    if (legacy) setTimeout(() => goTab(legacy), 80);
  },
  facts: () => [], // всё нужное — в шапке; «Подробнее» убрано: дублировало вкладку «Позиции» (владелец 15.11)
  // «⋯» — всё, что меняет заказ (владелец 15.11): сам заказ, договоры, позиции; карточка — только смотреть
  menu: (r, ctx) => {
    const orders = r.orders || [];
    const numbers = orders.map((o) => String(o.orderNo ?? '').trim());
    const reload = () => salesorders.get(r.key || r.id).then((s) => s && ctx.setRow(s));
    return [
      r.stage === 'new' && editableOrder(r) && distribution(r).ready && pendingDesign(r) && stageAction(r, ctx),
      editableOrder(r) && !orders.some(archivedOrder) && { label: 'Изменить заказ', title: '№ заказа, срок и приоритет — сразу у всех договоров заказа', run: (row) => openSide('orderedit', row.key || row.id) },
      ...addContractItems(r),
      ...orders.flatMap((o, index) => {
        const number = numbers[index];
        const repeated = !number || numbers.indexOf(number) !== numbers.lastIndexOf(number);
        const position = orders.length > 1 && repeated ? `№ ${index + 1} в списке договоров` : '';
        const name = `Договор ${number || 'без номера'}${position ? ` (${position})` : ''}`;
        return contractMenu(o, reload, orders.length > 1 ? name + ': ' : '', position)
          .map((m) => ({ label: m.label, danger: m.danger, run: () => m.onSelect() }));
      }),
    ];
  },
  // без вкладок (владелец 15.11): сразу таблица позиций; подробности позиции — под её строкой; общее по заказу — свёрнутыми блоками
  body: (r, ctx, notes = []) => {
    const box = stack(h('p', { class: 'muted' }, 'Загружаю позиции…'));
    box.dataset.orderCard = '';
    const parts = {};
    // старые переходы «на вкладку» (доска «Отгрузка», договор, «Проверить готовность») раскрывают нужный блок
    liveCtx = { ...ctx, openTab: function go(key, n = 0) { const s = parts[key === 'pos' || key === 'money' ? 'pos' : key]; if (!s) { if (n < 20) setTimeout(() => go(key, n + 1), 150); return; } if (s.tagName === 'DETAILS') s.open = true; s.scrollIntoView({ block: 'start', behavior: 'smooth' }); } };
    full(r).then((d) => {
      // C124: галочки позиций + подвал «Весь заказ» (вместо блока «Документы заказа»): действия над всем заказом или отмеченными
      const sel = new Map();
      let foot = null;
      const update = () => {
        foot?.update();
        for (const node of designs) node.dispatchEvent(new Event('selectionchange'));
      };
      const pick = { isOn: (row) => sel.has(row.key), set: (row, on) => { if (on) sel.set(row.key, row.line); else sel.delete(row.key); update(); } };
      parts.pos = positionsPane(d, ctx, pick);
      const contracts = d.orders || [];
      const designs = contracts.map(o => orderDesign(o, liveLines(o), reloadKeep(box, ctx), contracts.length > 1, sel)).filter(Boolean);
      parts.design = designs[0] || parts.pos;
      parts.run = lazySec(hasProductionNumber(r) ? 'Выполнение заказа' : 'Выполнение договора', 'run', () => runPane(d, ctx), false);
      foot = orderFooter(r, d, sel, {
        reload: () => salesorders.get(r.key || r.id).then((s) => s && ctx.setRow?.(s)),
        onClear: () => { sel.clear(); parts.pos.querySelectorAll('.k-pick input:checked').forEach((cb) => { cb.checked = false; cb.closest('tr')?.classList.remove('is-picked'); }); update(); },
      });
      parts.docs = foot.el;
      if ((d.orders || []).length > 2) parts.docs.dataset.orderManyContracts = '';
      box.replaceChildren(...[parts.pos, ...notes, ...designs, nextAction(d, ctx, goReady), parts.run, parts.docs].filter(Boolean));
      if (!box.isConnected) return;
      liveCtx.focusStep = tab => {
        if (tab === 'distribute') focusDistribution(box);
        else if (tab === 'add') {
          const empty = distribution(d).empty.filter(canAdd);
          if (empty.length === 1) addLine(empty[0]);
          else goTab('pos');
        } else goTab(tab || 'pos');
      };
      const tab = current().params.tab;
      if (['distribute', 'add'].includes(tab)) {
        patch({ tab: undefined }, { replace: true });
        liveCtx.focusStep(tab);
      }
    }).catch((e) => box.replaceChildren(h('p', { class: 'muted' }, 'Позиции не загрузились: ' + (e.message || e))));
    return box;
  },
});
export const salesorders = {
  id: 'salesorders',
  kind: documentKind,
  title: 'Заказы',
  entityType: 'SalesOrder',
  canEdit: () => session.canEditOrders, // директор и бухгалтер только смотрят: сервер им откажет
  // карточка — заказ производства (key = № заказа или id договора без №); старые ссылки по id договора находят свой заказ
  get: async (id) => {
    try { return shape(await api(`/production-orders/${encodeURIComponent(id)}`)); }
    catch (e) {
      if (e?.status !== 404 || !/^[0-9a-f]{24}$/i.test(String(id))) throw e;
      const o = await api(`/salesorders/${id}`);
      return shape(await api(`/production-orders/${encodeURIComponent(o.productionNo || id)}`));
    }
  },

  list: {
    registry: orderRegistry(names),
    viewKey: 'salesorders', path: '/production-orders',
    map: (r) => ({ ...r, id: r.key }),
    export: 'admin',
    sortDefault: 'deadline',
    createLabel: false,
    headActions: () => session.canEditOrders ? [
      button({ label: '+ Заказ', kind: 'primary', title: 'Новый заказ (договор): № заказа можно взять существующий — договоры объединятся в один заказ', onClick: () => patch({ of: 'salesorder', new: '1', open: undefined, assignment: undefined, productionNo: undefined }, { kind: 'card' }) }),
      button({ label: '+ Договор без заказа', title: 'Сохранить договор, производственный заказ менеджер назначит позже', onClick: () => patch({ of: 'salesorder', new: '1', assignment: 'unassigned', open: undefined }, { replace: false }) }),
      button({ label: 'Импорт Excel', title: 'Проверка полей Excel и загрузка заказа на сайт', onClick: () => importOrderExcel().catch((e) => toastError(e)) }),
      button({ label: 'Шаблон', kind: 'ghost', title: 'Скачать пустой шаблон Excel для заказа', onClick: () => downloadOrderTemplate() }),
    ] : [],
    searchPlaceholder: 'Поиск: № заказа, № договора, заказчик, предмет…',
    extraKeys: ['productId', 'stage'],
    query: (P) => ({ productId: P.productId || undefined, ...(P.view === 'table' && P.stage ? { stage: P.stage } : {}) }),
    banner: (P) => P.view === 'table' && STAGE[P.stage] ? { text: `Этап: ${STAGE[P.stage].label}`, keys: ['stage'] } : null,
    emptyText: 'Заказов пока нет.',
    emptyHint: '«+ Заказ» вручную или «Импорт Excel» из файла. Договоры с одним № заказа объединяются.',
    rowClass: (r) => r.stage === 'new' ? 'so-design-row' : '',
    filters: [
      // вкладки: Новые → В работе (по умолчанию) → Отгруженные → Завершённые → Все в конце (ORDERS-1; старый адрес filter=done ведёт на «Завершённые»)
      { key: 'filter', label: 'Статус', type: 'chips', defaultValue: 'active', noAll: true, boardTableLink: true, clearKeys: ['stage'], options: () => [{ value: 'new', label: 'Новые' }, { value: 'active', label: 'В работе' }, { value: 'shipped', label: 'Отгруженные' }, { value: 'closed', label: 'Завершённые' }, { value: 'all', label: 'Все' }], count: (resp, v) => (v === 'new' ? resp.counts?.fresh : resp.counts?.[v]), countWhen: (P) => !P.overdue && !P.stage },
      { key: 'overdue', label: 'Срок', type: 'chips', allLabel: 'Любой срок', options: () => [{ value: '1', label: 'Просрочено' }] },
    ],
    top: (reload) => {
      if (current().params.filter === 'done') setTimeout(() => patch({ filter: 'closed' }), 0);
      return h('div', null, unmatchedTop(), session.canEditOrders ? unassignedTop(reload) : null);
    },
    hints: HINT,
    hintKey: 'filter',
    periods: (P) => (['shipped', 'closed'].includes(P.filter) ? { date: (r) => r.deadline || r.createdAt, total: session.canMoney ? (rs) => money(rs.reduce((s, r) => s + (Number(r.amount) || 0), 0)) : undefined } : null),
    rowAction: listAction,
    columns: [
      { key: 'productionNo', label: '№ заказа', sort: 'productionNo', cls: 'nowrap', render: (r) => (r.productionNo ? h('b', null, r.productionNo) : h('span', { class: 'muted' }, 'нет №')) },
      { key: 'orderNos', label: 'Договоры заказчика', cls: 'clip md-hide order-contracts', render: (r) => h('span', { class: 'muted small', title: names(r.orderNos) }, names(r.orderNos) || '—') },
      { key: 'customer', label: 'Заказчик', sort: 'customer', cls: 'clip order-customer', render: (r) => h('span', { title: names(r.customers) }, names(r.customers)) },
      { key: 'companyName', label: 'Наша компания', cls: 'md-hide', render: (r) => names(r.companyNames) || h('span', { class: 'muted' }, '—') },
      { key: 'lineCount', label: 'Поз.', cls: 'num right', render: (r) => {
        const n = orderCounts(r);
        return h('div', null, qty(r.lineCount), n.unassigned ? h('div', null, countBadge(n.unassigned)) : null,
          n.waiting ? h('div', null, kbadge('Ждут проектировщика: ' + n.waiting, 'warn')) : null);
      } },
      { key: 'deadline', label: 'Срок', sort: 'deadline', cls: 'nowrap', render: due },
      { key: 'amount', money: true, label: 'Сумма', cls: 'num right md-hide', render: (r) => (r.amount ? money(r.amount) : h('span', { class: 'muted' }, '—')) },
      { key: 'priority', label: 'Приоритет', cls: 'nowrap md-hide', render: (r) => prio(r) || '' },
      { key: 'stage', label: 'Этап', cls: 'nowrap', render: stageCell },
    ],
    card: {
      title: (r) => `${heading(r)} · ${names(r.customers)}`,
      sub: (r) => [(r.orderNos || []).length && 'договоры ' + names(r.orderNos), `${r.lineCount} поз.`, r.deadline ? 'срок ' + date(r.deadline) : ''].filter(Boolean).join(' · '),
      side: (r) => [badge(STAGE, r.stage), prio(r)],
    },
    board: {
      default: true,
      tableMore: (c) => ({ filter: 'all', stage: c.key }),
      tableMoreKeys: ['stage'],
      map: (r) => ({ ...r, id: r.key }),
      columns: ['new', 'production', 'ready', 'partly', 'shipped'].map((k) => ({ key: k, label: STAGE[k].label, hint: COL_HINT[k], tone: STAGE[k].tone, query: { stage: k, sort: k === 'shipped' ? '-deadline' : 'deadline', linePreviews: 1 } })),
      card: (r) => boardBody(r),
      canMove: () => session.canEditOrders,
      move: async (r, to) => !!(await setStage(r, to)),
    },
  },

  card: orderCard,
};

const orderCrumb = heading;

/** Подставить свободный № заказа, если поле пусто (новый или заказ без №). */
const fillFreeNo = (fa) => {
  const run = async () => {
    if (String(fa.get('productionNo')).trim()) return;
    const v = await freeNo();
    if (v && !String(fa.get('productionNo')).trim()) fa.set('productionNo', v, { auto: true });
  };
  run();
  const inp = fa.input('productionNo');
  (inp?.el || inp)?.addEventListener?.('change', run);
};

/** «Изменить заказ» (правая панель): № заказа, срок, приоритет → PATCH /salesorders/:id по очереди на каждый договор. */
export const orderEdit = sideForm({
  id: 'orderedit', title: 'Изменить заказ', noun: 'заказ',
  canEdit: () => session.canEditOrders,
  get: (key) => salesorders.get(key),
  heading: (r) => heading(r),
  subheading: (r) => [names(r.customers), `договоров: ${(r.orders || []).length}`].filter(Boolean).join(' · '),
  fields: async (row) => {
    const [nums, next] = await Promise.all([activeOrderNos().catch(() => []), freeNo()]);
    const options = uniq([next, ...nums].filter(Boolean));
    return [
      { section: 'Заказ', tone: 'main', fixed: true },
      { key: '_note', type: 'widget', label: '', wide: true, widget: () => ({ el: sideNote(`Изменения запишутся во все договоры заказа (${(row?.orders || []).length}): ${names((row?.orders || []).map((o) => o.orderNo || '—'))}.`), get value() { return ''; }, set value(_) { /* только показ */ } }) },
      { key: 'productionNo', label: '№ заказа', type: 'combo', options, max: 50,
        hint: row?.productionNo
          ? 'Номер для производства, например 21-26. Выберете № другого заказа — договоры объединятся с ним.'
          : (next ? `Подставлен следующий свободный № ${next} (последний + 1). Можно выбрать другой из списка.` : 'Номер для производства, например 21-26. Выберете № другого заказа — договоры объединятся с ним.'),
        mount: fillFreeNo },
      { key: 'deadline', label: 'Срок (дата отгрузки)', type: 'date', hint: 'Запишется в «Дата отгрузки» каждого договора. Пусто — срок не меняется.' },
      { key: 'priority', label: 'Приоритет', type: 'select', options: Object.entries(ORDER_PRIORITY).map(([value, p]) => ({ value, label: p.label })), hint: 'Срочные заказы выделяются в «Проектировании» и в списках.' },
    ];
  },
  toInitial: (r) => ({ productionNo: r.productionNo || '', deadline: r.deadline ? String(r.deadline).slice(0, 10) : '', priority: r.priority || 'normal' }),
  save: async (v, row) => {
    const no = String(v.productionNo ?? '').trim();
    if (!no) throw new Error('Укажите № заказа');
    const was = row.deadline ? String(row.deadline).slice(0, 10) : '';
    const prioNow = row.priority && row.priority !== 'normal' ? row.priority : '';
    const prioNew = v.priority === 'normal' ? '' : v.priority || '';
    const body = {};
    if (no !== (row.productionNo || '')) body.productionNo = no;
    if (v.deadline && v.deadline !== was) body.shipDate = v.deadline;
    if (prioNew !== prioNow) body.priority = prioNew;
    const list = row.orders || [];
    if (list.some(archivedOrder)) throw new Error('В заказе есть архивный договор. Откройте нужный действующий договор отдельно.');
    const key = body.productionNo || row.productionNo || row.key;
    if (Object.keys(body).length && list.length) {
      const done = [];
      for (const o of list) {
        try { await api(`/salesorders/${o.id}`, { method: 'PATCH', body }); done.push(o); }
        catch (e) {
          if (done.length) window.dispatchEvent(new CustomEvent('data-changed'));
          const left = list.filter((x) => !done.includes(x));
          const nm = (a) => names(a.map((x) => x.orderNo || '—'));
          throw new Error(`${String(errText(e)).replace(/\.?\s*$/, '.')} Изменены договоры: ${done.length ? nm(done) : 'ни одного'}. Не изменены: ${nm(left)}.`);
        }
      }
      toast(`Заказ № ${key} изменён (договоров: ${list.length})`);
    }
    // после «Сохранить» вернуться в карточку заказа (панель-форма сама закрывается чуть раньше)
    setTimeout(() => patch({ of: undefined, open: key }), 60);
    return { ...row, id: row.key };
  },
});

/** Договор (`salesorders`): правка шапки, отмена, удаление. Открывается из группы в карточке заказа. */
export const salesorder = {
  id: 'salesorder',
  kind: 'Договор с заказчиком',
  title: 'Договор с заказчиком',
  newTitle: 'Новый договор', // кнопка «+ Заказ» — заголовок панели совпадает
  entityType: 'SalesOrder',
  canEdit: () => session.canEditOrders,
  historyLabels: { 'salesorder.created': 'Создан', 'salesorder.updated': 'Изменён', 'salesorder.deleted': 'Удалён', 'salesorder.restored': 'Восстановлен' },
  get: (id) => api(`/salesorders/${id}`),

  card: { ...screenCard({
    title: (r) => `Договор ${r.orderNo || '—'}`,
    sub: (r) => [r.customer, r.companyName].filter(Boolean).join(' · '),
    side: (r) => [r.contractDate ? date(r.contractDate) : null, archivedOrder(r) ? kbadge('В архиве', 'ok') : badge(STAGE, r.stage)],
    parent: (r) => r.productionNo ? ({ label: `Заказ № ${r.productionNo}`, run: () => current().section === 'customercontracts'
      ? go('salesorders', { open: r.productionNo }, { kind: 'card' })
      : patch({ of: undefined, open: r.productionNo }, { replace: false }) }) : null,
    bodyFirst: true,
    facts: () => [],
    before: (r) => crumbTrail([...(r.productionNo ? [orderCrumb(r)] : []), `Договор ${r.orderNo || '—'}`]),
    body: (r, ctx) => stack(
      contractLinesBlock(r, { canAdd, addLineBtn, openLine, onAdded: () => ctx.reload() }),
      legalBlocks('salesorders', r, ctx),
      orderArchiveBlock(r),
      section({ title: 'Сведения договора', body: readonlyGroup({ rows: [
      ['№ заказа', r.productionNo || h('span', { class: 'muted' }, 'нет №')],
      ...(r.offerId || r.offerNo ? [['Из КП', r.offerNo ? link({ label: r.offerNo, onClick: () => go('offers', { open: r.offerId }) }) : '—']] : []),
      ['Заказчик', customerLink(r.customer)],
      ['Предмет', r.title],
      ['Наша компания', r.companyName || h('span', { class: 'muted' }, 'не указана')],
      ['Приоритет', r.priority && r.priority !== 'normal' ? prio(r) : ''],
      ['Ответственный', r.responsible],
      ['Форма оплаты', r.paymentForm],
      ['№ госконтракта', r.contractNo], ['Дата договора', date(r.contractDate)],
      ['Срок изготовления', date(r.productionDeadline)],
      ['Дата отгрузки', date(r.shipDate)],
      ['Окончание поставки', date(r.deliveryDeadline)],
      ['Примечание', r.notes],
    ] }) }),
      handoffLine('salesorder', r.id)),
    menu: (r, ctx) => [
      ...(!editableOrder(r) ? [] : [
      r.stage !== 'shipped' && NEXT[r.stage] && (!['new', 'production'].includes(r.stage) || distribution(r).ready)
        && { label: NEXT_LABEL[r.stage], run: async (row, ctx) => ctx.setRow(await setContractStage(row, NEXT[row.stage])) },
      r.stage !== 'cancelled' && !['shipped', 'closed'].includes(r.stage) && { label: 'Отменить договор с заказчиком', run: async (row, ctx) => { if (!(await confirmDlg(`Отменить договор с заказчиком ${row.orderNo || ''}?`, 'Договор перейдёт в «Отменён» и уйдёт из «В работе». Брони и заявки не удаляются — снимите их отдельно. Вернуть можно сменой этапа.', { okText: 'Да, отменить договор с заказчиком', danger: true }))) return; ctx.setRow(await setContractStage(row, 'cancelled')); } },
      !closedStage(r) && ['admin', 'manager'].includes(session.role) && { label: 'Связать с каталогом', title: 'Связать позиции заказчика с нашими изделиями — для паспорта и производства. Договор не меняется.', run: async (row, ctx) => { const s = await matchProducts(row); if (s) ctx.setRow(s); } },
    ]),
      ...orderArchiveActions(r, () => ctx.reload()),
      !archivedOrder(r) && session.canEditOrders && r.legal && { label: 'Уточнить сведения', run: () => editLegal('salesorders', r, ctx) },
      !archivedOrder(r) && session.canEditOrders && !r.productionNo && { label: 'Привязать к заказу', run: async () => { if (await chooseTarget([r.id])) await ctx.reload(); } },
    ],
  }), editable: (r) => !archivedOrder(r) },
  form: {
    fields: async (row) => {
      const [l, nums, next, parties] = await Promise.all([
        incomeLookups().catch(() => ({ companies: [], customers: [], paymentForms: ['б/р', 'б/р 30%', 'б/р 50%', 'нал'] })),
        activeOrderNos().catch(() => []),
        freeNo(),
        api('/counterparties', { query: { limit: 200 } }).then((r) => r.items || []).catch(() => []),
      ]);
      const options = uniq([next, ...nums].filter(Boolean)); const needNo = !row || !String(row.productionNo || '').trim();
      return [
        { section: 'Договор с заказчиком', tone: 'main', fixed: true },
        ...(await memoryFields({ row, customers: l.customers, companies: l.companies, next, needNo: !row })),
        { key: 'productionNo', label: '№ заказа', type: 'combo', options, max: 50,
          hint: needNo
            ? (next
              ? `Новый заказ получит следующий свободный № ${next}. Существующий — выберите № из списка, договор войдёт в него.`
              : 'Номер для производства, например 21-26. Выберите № из списка — договор войдёт в этот заказ.')
            : 'Номер для производства, например 21-26: номер и год. Выберите № из списка — договор войдёт в этот заказ.',
          // новый или без № — сразу last+1
          mount: (fa) => { if (!row && next && fa.get('_noMode') === 'new') fa.set('productionNo', next, { auto: true }); } },
        { key: 'companyId', type: 'hidden' }, { key: '_clientUid', type: 'hidden' }, ...(row ? [{ key: '_noMode', type: 'hidden' }] : []),
        { key: 'counterpartyId', label: 'Покупатель в справочнике', type: 'select', options: [{ value: '', label: 'Не выбран — уточнить позже' }, ...parties.map((p) => ({ value: p.id, label: [p.shortName || p.name, p.inn && 'ИНН ' + p.inn].filter(Boolean).join(' · ') }))], mount: (fa) => fa.on('counterpartyId', () => { const p = parties.find((x) => x.id === fa.get('counterpartyId')); if (p) fa.set('customer', p.shortName || p.name); }) },
        { key: 'orderNo', label: '№ договора', required: true, max: 50 },
        { key: 'title', label: 'Предмет заказа', wide: true, max: 1000 },
        { key: 'companyName', label: 'Наша компания', type: 'select', required: true, choose: true, hint: 'От компании зависят документы. Из прошлого заказа заказчика подставим по кнопке «Да, как в прошлый раз».', options: l.companies.map((c) => c.name), mount: (fa) => { const sync = () => { const c = l.companies.find((x) => x.name === fa.get('companyName')); if (c?.id) fa.set('companyId', c.id); }; fa.on('companyName', sync); sync(); } },
        { key: 'paymentForm', label: 'Форма оплаты', type: 'combo', options: l.paymentForms, max: 50 },
        await responsibleField('Кому передан договор. Смена записывается в историю передач.'),
        { key: 'priority', label: 'Приоритет', type: 'select', options: Object.entries(ORDER_PRIORITY).map(([value, p]) => ({ value, label: p.label })), hint: 'Срочные заказы выделяются в «Проектировании» и в списках.' },
        { section: 'Сроки', tone: 'info' },
        { key: 'productionDeadline', label: 'Срок изготовления', type: 'date' },
        { key: 'shipDate', label: 'Дата отгрузки', type: 'date' },
        { key: 'deliveryDeadline', label: 'Окончание поставки', type: 'date' },
        { section: 'Контракт и примечание', tone: 'who', collapsed: true },
        { key: 'contractNo', label: '№ госконтракта', max: 100 },
        { key: 'contractDate', label: 'Дата контракта', type: 'date' },
        { key: 'notes', label: 'Примечание', type: 'textarea', wide: true },
      ];
    },
    initial: () => {
      const { assignment, productionNo } = current().params;
      return { _clientUid: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), stage: 'new', paymentForm: 'б/р', priority: 'normal',
        _noMode: assignment === 'unassigned' ? 'unassigned' : productionNo ? 'existing' : 'new', productionNo: productionNo || '' };
    },
    toInitial: (r) => ({ ...r, _noMode: r.productionNo ? 'existing' : 'unassigned', priority: r.priority || 'normal', ...Object.fromEntries(['shipDate', 'productionDeadline', 'deliveryDeadline', 'contractDate'].map((k) => [k, r[k] ? String(r[k]).slice(0, 10) : ''])) }),
    toBody: (v) => {
      const s = (x) => (x == null ? '' : String(x));
      return { ...(v._clientUid ? { clientUid: v._clientUid } : {}), ...(v.companyId ? { companyId: v.companyId } : {}), ...('counterpartyId' in v ? { counterpartyId: v.counterpartyId || null } : {}), ...(v._noMode ? { productionAssignment: v._noMode } : {}), orderNo: s(v.orderNo), productionNo: v._noMode === 'unassigned' ? '' : s(v.productionNo), customer: s(v.customer), title: s(v.title), companyName: s(v.companyName), paymentForm: s(v.paymentForm), ...(v.stage ? { stage: v.stage } : {}), priority: v.priority === 'normal' ? '' : v.priority || '',
        ...('responsibleId' in v ? { responsibleId: v.responsibleId || '' } : {}),
        productionDeadline: v.productionDeadline || '', shipDate: v.shipDate || '', deliveryDeadline: v.deliveryDeadline || '', contractNo: s(v.contractNo), contractDate: v.contractDate || '', notes: s(v.notes), requireFields: v._noMode !== 'unassigned' };
    },
    create: (body) => api('/salesorders', { method: 'POST', body: { ...body, ...(body.productionAssignment === 'unassigned' ? { initialLegal: manualLegalDraft(body) } : {}), clientUid: body.clientUid || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) } }),
    update: (id, body) => { const { productionAssignment, ...rest } = body; return api(`/salesorders/${id}`, { method: 'PATCH', body: rest }); },
  },

  remove: { password: true,
    blocked: (r) => archivedOrder(r) ? 'Архивный договор защищён от удаления.' : '',
    text: (r) => `Удалить договор ${r.orderNo || ''} (${r.customer || 'без заказчика'})? Его позиции уйдут в корзину вместе с ним и вернутся при восстановлении. Заявки и брони останутся. Сорвавшийся заказ не удаляют: поставьте этап «Отменён», он останется в списке.`,
    run: (r) => api(`/salesorders/${r.id}`, { method: 'DELETE' }),
    restore: (r) => api(`/salesorders/${r.id}/restore`, { method: 'POST' }),
  },

  searchRow: (r) => ({ title: `${heading(r)} · ${r.customer || ''}`, sub: [hasProductionNumber(r) && r.orderNo && 'договор ' + r.orderNo, r.title, `${r.lineCount} поз.`].filter(Boolean).join(' · '), side: badge(STAGE, r.stage) }),
  open: (id) => go('salesorders', { open: id }),
};
