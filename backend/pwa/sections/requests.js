import { materialCardLink } from './material-card-link.js';
import { grp, enhanceSelect } from '../ui/kit/index.js';
import { mountRequestBoard } from './design-board-view.js';
import { paintOrder } from '../core/order-color.js';
import { api, canUseRequestCart, session } from '../core/api.js';
import { normSearch } from '../core/facets.js';
import { h } from '../core/dom.js';
import { responsibleField, handoffLine } from '../ui/responsible.js';
import { actions, button, stack, stepFunnel, table } from '../ui/kit/index.js';
import { date, isoDay, money, qty } from '../core/format.js';
import { current, go, patch } from '../core/router.js';
const invoiceHref = (id) => { const route = current(); return '#' + (route.section || 'requests') + '?' + new URLSearchParams(Object.entries({ ...route.params, of: 'invoicecard', open: id, new: undefined, fill: undefined, draftLines: undefined }).filter(([, value]) => value !== undefined && value !== '')).toString(); };
import { stockLookup } from '../core/stock-list.js';
import { receiptBody, receiptCommandId, receiptStockField } from './request-receipt-stock.js';
import { badge, COST_CENTER, PRIORITY, SUPPLY_STATUS, supplyKey } from '../ui/kit/badges.js';
import { requestHeading, requestPositionBody } from './request-position-card.js';
import { FACTS, requestPairs } from './request-facts.js';
import { screenCard } from '../ui/kit/screens/card.js';
import { modal, confirmDlg } from '../ui/kit/dialog.js';
import { quickAdd } from '../ui/quick.js';
import { openSide, sideForm } from '../ui/kit/side-form.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { lookups, UNITS, unitList, partnerAction, customerActions } from './lookups.js';
import { positionThumbnail } from './basket-line-details.js';
import { dictNames } from '../ui/dict-options.js';
import { joinRef, orderLabel, orderOptions } from './order-options.js';
import { requestBody, requestPatch, toInitial } from './request-form-payload.js';
import { categoryMaterial, wireCategory, wireFill } from './request-fill.js';
import { adminAction, isAdmin, withReason } from './admin-override.js';
import { ordersLookup } from '../core/orders-lookup.js';
import { needsRequestSupplier, pickRequestSupplier } from './request-supplier-pick.js';
import { advance, linkedInvoiceNext, missingFor, nextStep } from './request-step.js';
import { requestBulk } from './request-bulk.js';
import { supplierGroup } from './request-supplier-groups.js';
import { canMoveBasketRequests, chooseRequestBasket, collectBasketAction } from './request-basket-moves.js';
import { COLUMN_EMPTY, COLUMN_HINT, COLUMN_LABEL } from './request-board-stages.js';
import { basketOrderGroup, orderedInvoiceGroup, paidInvoiceGroup } from './request-basket-order-card.js';
import { requestDragCaption } from './request-drag-frame.js';
import { isOrderInWork, orderInWorkBox } from './request-order-in-work.js';
import { requestBoardExtraDrag } from './request-invoice-merge.js'; import { formationActions, formationOrderAction } from './request-board-actions.js';
import { invoiceActions } from './request-invoice-actions.js'; import { linkStockFields } from './request-link.js'; import { articleTree, articleFilterOptions, requestArticleField } from './expense-article-options.js';
/** Раздел «Заявки» (PRODUCT §1) — коллекция supplyrequests через /api/supply. */
export const STATUS_ORDER = ['requested', 'ordered', 'paid', 'received', 'in_progress', 'cancelled'];
const requestStages = Object.fromEntries(STATUS_ORDER.map(key => [
  key, { ...SUPPLY_STATUS[key], label: COLUMN_LABEL[key] || SUPPLY_STATUS[key].label },
]));
const statusOptions = () => STATUS_ORDER.map((key) => ({ value: key, label: requestStages[key].label }));
export const NEXT = { in_progress: 'requested', requested: 'ordered', ordered: 'paid' };

export const name = (r) => r.title || r.materialName || '—';
export const heading = requestHeading;

/** Сменить статус (без окна). Возвращает обновлённую заявку. */
export function patchStatus(r, key) {
  return api(`/supply/requests/${r.id}`, { method: 'PATCH', body: { statusLabel: SUPPLY_STATUS[key].label } });
}
async function setStatus(r, key, ctx) {
  const saved = await patchStatus(r, key);
  toast(`Статус: ${requestStages[key].label}`, { undo: async () => ctx.setRow(await patchStatus(saved, supplyKey(r))) });
  ctx.setRow(saved);
}

/** «Принять» — правая панель (П3, было окно; 2026-10-20): сколько пришло, куда пошло (Цех / Офис / СМР / Под заказ) и ставить ли на склад.
 *  Без склада — заявка «Получено» с отметкой, куда ушло (сразу в работу, в офис, на объект): в воздухе ничего не остаётся. */
export const receiveDialog = (r) => { openSide('reqreceive', r.id); return Promise.resolve(null); };
export const reqReceive = sideForm({
  id: 'reqreceive', title: 'Принять заявку', entityType: 'SupplyRequest', noun: 'заявку',
  get: (id) => api(`/supply/requests/${id}`),
  heading: (r) => 'Принять: ' + name(r),
  subheading: (r) => (r.num ? '№' + r.num : ''),
  saveLabel: 'Принять на склад',
  fields: (r) => [
    { key: 'qty', label: `Количество${r.unit ? ', ' + r.unit : ''}`, type: 'number', min: 0, required: true, wide: true,
      hint: r.qty == null ? '' : `К приёмке: ${r.qty} ${r.unit || ''}`.trim() },
    { key: 'clientUid', type: 'hidden' },
    { key: 'costCenter', label: 'Куда пошло', type: 'segment', wide: true, options: Object.entries(COST_CENTER).map(([value, label]) => ({ value, label })),
      mount: (fapi) => {
        const sync = (auto) => {
          const cc = fapi.get('costCenter');
          const lab = fapi.field('costObject'); if (lab) lab.hidden = cc !== 'smr';
          if (auto) fapi.set('toStock', cc === 'workshop' || cc === 'order' ? '1' : '0');
          const hint = fapi.field('toStock')?.querySelector('.hint'); if (hint) hint.textContent = fapi.get('toStock') === '1' ? 'Остаток на складе увеличится.' : 'Заявка станет «Получено». Товар поступит прямо по выбранному назначению.';
        };
        fapi.on('costCenter', () => sync(true)); fapi.on('toStock', () => sync(false)); sync(false);
      } },
    { key: 'costObject', label: 'Объект СМР', max: 200, placeholder: 'объект / адрес', wide: true },
    { key: 'toStock', label: 'Поставить на склад?', type: 'segment', wide: true, options: [{ value: '1', label: 'Да, на склад' }, { value: '0', label: 'Нет, сразу в работу' }],
      hint: 'Остаток на складе увеличится.' },
    receiptStockField(r),
  ],
  toInitial: (r) => { const cc = r.costCenter || (r.salesOrderId ? 'order' : 'workshop'); return { qty: r.qty ?? null, clientUid: receiptCommandId(), costCenter: cc, costObject: r.costObject || '', toStock: cc === 'workshop' || cc === 'order' ? '1' : '0' }; },
  toBody: receiptBody,
  save: async (body, row) => {
    const saved = await api(`/supply/requests/${row.id}/receive`, { method: 'POST', body });
    toast(saved.receivedTo === 'direct' ? `Получено — ${COST_CENTER[body.costCenter]}, без склада`
      : saved.status === 'received' ? 'Принято на склад' : 'Часть принята на склад');
    return saved;
  },
});
/** Администратор: вернуть приход и статус заявки (сервер сам убирает товар со склада; не хватает остатка — скажет). */
export async function rollbackReceipt(r, ctx) {
  try {
    const saved = await adminAction(`/supply/requests/${r.id}/rollback-receipt`, { title: 'Отменить приёмку?', okText: 'Отменить приёмку', lead: 'Товар уйдёт со склада, заявка вернётся на прежний этап.' });
    if (!saved) return;
    toast('Приёмка отменена');
    ctx?.setRow?.(saved);
  } catch (e) { toastError(e, 'отменить приёмку'); }
}
async function receive(r, ctx) { const saved = await receiveDialog(r); if (saved) ctx.setRow(saved); }

async function changeStatus(r, ctx) {
  const sel = enhanceSelect(h('select', { name: 'status', value: supplyKey(r) }, statusOptions().filter((o) => !['ordered', 'paid'].includes(o.value) || o.value === supplyKey(r)).map((o) => h('option', { value: o.value }, o.label))));
  const key = await modal({
    title: 'Сменить статус', okText: 'Сохранить',
    body: h('div', null, h('label', { class: 'field' }, h('span', null, 'Статус'), sel),
      h('p', { class: 'hint' }, '«Получено» — откроется приём на склад: товар обязательно приходует, ничего не теряется.')),
    onOk: async () => sel.value,
  });
  if (key === 'received' && supplyKey(r) !== 'received') { await receive(r, ctx); return; }
  if (key && key !== supplyKey(r)) {
    if (missingFor(r, key).length) { await advance(r, key, patchStatus); return; } // не хватает данных — панель «Следующий шаг», статус не меняется
    await setStatus(r, key, ctx);
  }
}

/** Ранее заказанное + склад для подсказок в новой заявке. Совпадение названий не связывает товары. */
let pastCache = null, pastAt = 0;
export function pastItems() {
  if (Date.now() - pastAt > 120000) pastCache = null; // кэш на 2 мин: список в форме не должен стареть надолго
  if (!pastCache) pastAt = Date.now();
  pastCache ||= loadPast().catch((e) => { pastCache = null; throw e; });
  return pastCache;
}
async function loadPast() {
  const [reqs, stockRes] = await Promise.all([
    // SPEED-2: лёгкая подсказка /supply/requests/lookup; сервер без неё (404) — прежний полный список
    api('/supply/requests/lookup', { query: { limit: 2000 } }).catch((e) => {
      if (e.status !== 404) { if (e.status === 403) toast('Нет доступа к прошлым заявкам', { error: true }); return { items: [] }; }
      return api('/supply/requests', { query: { limit: 2000, sort: '-requestDate' } }).catch((e2) => { if (e2.status === 403) toast('Нет доступа к прошлым заявкам', { error: true }); return { items: [] }; });
    }),
    stockLookup().catch(() => []), // короткий список склада (/stock/lookup, SK-8d) — общий кэш (core/stock-list.js); pastItems зовут по действию
  ]);
  const by = new Map();
  // У одного материала могут быть варианты с разными артикулами и единицами.
  const key = (id, row) => id ? JSON.stringify([String(id), String(row.article || '').trim(), String(row.unit || '').trim()]) : row;
  for (const it of stockRes) {
    const materialId = it.materialId || it.id;
    by.set(key(materialId, it), { label: it.name, cat: it.categoryName || '', stock: it, values: { title: it.invoiceName || it.name, unit: it.unit, categoryName: it.categoryName, article: it.article, materialId } });
  }
  for (const r of reqs.items) {
    if (!r.title) continue;
    const k = key(r.materialId, r);
    const x = by.get(k) || { label: r.title, cat: r.categoryName || '', values: { title: r.title } };
    if (!x.last) {
      x.last = r;
      x.values = { ...x.values, unit: x.values.unit || r.unit, categoryName: x.values.categoryName || r.categoryName, supplierName: r.supplierName, article: x.values.article || r.article, materialId: x.values.materialId || r.materialId };
      if (!x.cat) x.cat = r.categoryName || '';
    }
    x.n = (x.n || 0) + (r.count || 1); // lookup — одна строка на название, count = сколько раз заказывали
    by.set(k, x);
  }
  return [...by.values()].map((x) => ({
    ...x,
    search: normSearch([x.label, x.values.title, x.last?.title, x.cat, x.values.article, x.values.unit, x.last?.supplierName].filter(Boolean).join(' ')),
    sub: [x.values.article && 'арт. ' + x.values.article, x.values.unit, x.last?.supplierName, !x.stock && 'из заявки'].filter(Boolean).join(' · '),
  }));
}

/** Показ без правки: значение берётся из счёта (правится только в счёте). */
const fromInvoice = (label, text) => ({ key: '_inv' + label, type: 'widget', label, hint: 'Из счёта — правится в счёте', widget: () => ({ el: h('div', null, text || '—'), get value() { return ''; }, set value(_) { /* только показ */ } }) });
/** Поля позиции склада в заявке только для чтения: править — в карточке `#stock?open=…`. */
const fromStock = (label, text) => ({ key: '_stk_' + label, type: 'widget', label, hint: 'Из позиции склада — правится только в её карточке', widget: () => ({ el: h('div', null, text || '—'), get value() { return ''; }, set value(_) { /* только показ */ } }) });

const initialArticles = new WeakMap();
const fields = async (r) => {
  const [lk, tree] = await Promise.all([lookups(), articleTree().catch(() => [])]);
  const inv = !!r?.invoiceId; // З6: № счёта, дата, поставщик лежат в счёте — в заявке только показ
  const linked = !!r?.materialId; // связана со складом — название/артикул/категория не правятся здесь
  const material = linked ? await categoryMaterial(r.materialId) : null;
  const articleField = requestArticleField(tree, lk, r, linked);
  const mountArticle = articleField.mount;
  articleField.mount = (form) => {
    mountArticle(form);
    if (!r) return;
    if (form.input('articleId').classList.contains('is-default')) initialArticles.set(r, form.get('articleId'));
    else initialArticles.delete(r);
  };
  return [
    { section: 'Что заказать', tone: 'main', fixed: true },
    r ? null : { key: '_pick', type: 'pick', categoryLabel: 'Фильтр по категории', notifyClear: true, load: pastItems, target: 'title' }, // C036 Ш7: старая заявка без позиции склада — выбрать или создать
    ...(r && !linked ? linkStockFields(r, { past: pastItems, onLinked: () => { pastCache = null; } }) : []),
    { key: 'materialId', type: 'hidden' }, { key: 'num', type: 'hidden' },
    linked
      ? { key: '_stk_open', type: 'widget', label: 'Номенклатура', hint: 'Название и реквизиты хранятся в каталоге', widget: () => ({
        el: h('div', { class: 'rq-stock-ref' },
          h('div', null, r.title || r.materialName || '—'),
          materialCardLink(r.materialId)),
        get value() { return ''; }, set value(_) { /* только показ */ },
      }), span: 3 }
      : { key: 'title', mount: wireFill, label: 'Название', required: true, max: 500, suggest: r ? undefined : pastItems, suggestTitle: 'Выбрать из каталога или прошлых заявок', hint: r ? undefined : 'Новая позиция сохранится в каталоге даже без поставщика', span: 3 },
    linked ? fromStock('Артикул', r.article) : { key: 'article', label: 'Артикул', max: 100, span: 1 },
    { key: 'qty', label: 'Количество', type: 'number', required: true, min: 0, span: 1 },
    linked && r.unit ? fromStock('Единица', r.unit) : { key: 'unit', label: 'Единица', type: 'combo', options: unitList(lk), max: 30, span: 1 },
    { key: 'priority', label: 'Приоритет', type: 'segment', options: Object.entries(PRIORITY).map(([value, p]) => ({ value, label: p.label, tone: value === 'urgent' ? 'danger' : value === 'low' ? 'dim' : '' })) },
    { key: 'requestDate', label: 'Дата заявки', type: 'date' },
    { key: 'notes', label: 'Примечание', type: 'textarea', wide: true },
    { section: 'Детали товара', tone: 'info', collapsed: true },
    linked ? fromStock('Категория товара', material?.categoryName) : { key: 'categoryName', label: 'Категория товара', type: 'combo', mount: wireCategory, options: lk.categories.map((c) => c.name), max: 100 },
    linked ? fromStock('Цвет', r.color) : { key: 'color', label: 'Цвет', type: 'combo', max: 100, load: dictNames('colors') },
    { key: 'productUrl', label: 'Ссылка на товар', max: 1000, placeholder: 'https://…', wide: true },
    { key: 'deliveryNote', label: 'Доставка', max: 300, wide: true },
    { key: 'photos', label: 'Фото', type: 'photos', hint: 'Своё фото заявки показывается вместо фото позиции склада' },
    { section: 'Поставщик и счёт', tone: 'money' },
    // «Получено» — только через «Принять» (приход на склад), в форме его не выбрать
    inv ? fromInvoice('Статус', requestStages[supplyKey(r)]?.label) : { key: 'status', label: 'Статус', type: 'select', options: statusOptions().filter((o) => !['received', 'ordered', 'paid'].includes(o.value) || (r && supplyKey(r) === o.value)), /* «В работе»/«Оплачено» — кнопками шага (Д 2026-11-06) */ hint: r && supplyKey(r) === 'received' ? undefined : '«Получено» ставится после завершения приёмки' },
    inv ? { ...fromInvoice('Поставщик', r.supplierName), hint: 'Один поставщик для всех позиций счёта', widget: () => ({
      el: h('div', null, h('div', null, r.supplierName || '—'), h('a', { class: 'link-btn', href: invoiceHref(r.invoiceId) }, 'Изменить в счёте →')),
      get value() { return ''; }, set value(_) { /* только переход в счёт */ },
    }) } : { key: 'supplierName', label: 'Поставщик', type: 'combo', options: lk.suppliers, max: 200, extra: (t, shown, form) => partnerAction('supplier', t, lk.suppliers, (n) => { form.add(n); form.set('supplierName', n); }) },
    { key: 'priceHint', money: true, label: 'Вся сумма с НДС, ₽', type: 'money', min: 0, hint: 'За всю позицию целиком, не цена за штуку. На складе закупка без НДС — не копируйте слепо' }, articleField,
    inv ? fromInvoice('Наша компания', r.companyName) : { key: 'companyName', label: 'Компания', type: 'select', options: lk.companies, hint: 'Нужна для платёжного календаря' },
    { key: 'invoiceType', label: 'Тип счёта', type: 'combo', options: lk.invoiceTypes || [], max: 60 },
    inv ? fromInvoice('№ счёта', r.invoiceNo) : { key: 'invoiceNo', label: '№ счёта', max: 100, span: 1 },
    inv ? fromInvoice('Дата счёта', r.invoiceDate ? date(r.invoiceDate) : '') : { key: 'invoiceDate', label: 'Дата счёта', type: 'date', hint: 'День расхода в календаре', span: 1 },
    { section: 'Для кого', tone: 'who' },
    { key: 'costCenter', label: 'Куда (направление затрат)', type: 'select', options: Object.entries(COST_CENTER).map(([value, label]) => ({ value, label })), hint: 'Для «Денег»: сколько ушло на цех, офис, СМР, заказы' },
    { key: 'costObject', label: 'Объект СМР / уточнение', max: 200 },
    { key: 'salesOrderRef', label: 'Под заказ (позиция)', type: 'select', options: await orderOptions(r ? joinRef(r) : '').catch(() => []), hint: 'Заявка появится в карточке заказа', wide: true },
    // ЗЧ.2: заказчик — из «Контрагентов» (один список); новый — явным «+ Новый заказчик «…»»; «X, Y» — разнести на заказчика и объект
    { key: 'orderLabel', label: 'Заказчик', type: 'combo', options: lk.customers || [], max: 300, wide: true, strict: true,
      strictText: 'Выберите заказчика из списка или нажмите «+ Новый заказчик «…»» в списке. Участок / объект — в поле «Объект СМР / уточнение»',
      hint: 'Из «Контрагентов». Участок, объект — в «Объект СМР / уточнение»', extra: customerActions },
    { key: 'requestedBy', label: 'Кто подал', type: 'combo', options: lk.requestedBy, max: 200 },
    await responsibleField(),
  ];
};

/** Низ карточки доски: короткая метка «не хватает» (kit.badge warn) и ОДНА кнопка-глагол в k-actions (kit.card actions). */
function stepFoot(r, ctx) {
  if (needsRequestSupplier(r)) return actions(button({ label: 'Выбрать поставщика', kind: 'primary', size: 'S', onClick: async () => {
    if (await pickRequestSupplier(r)) ctx.changed();
  } }));
  const st = nextStep(r);
  if (!st) return null;
  const miss = st.kind === 'receive' ? [] : missingFor(r, st.to);
  const btn = button({ label: st.verb, size: 'S', kind: st.kind === 'receive' ? 'primary' : 'secondary', title: st.kind === 'receive' ? 'Принять на склад' : 'Статус → «' + requestStages[st.to].label + '»', onClick: async () => {
    btn.disabled = true; btn.classList.add('is-busy');
    try {
      if (st.kind === 'receive') { if (await receiveDialog(r)) ctx.changed(); }
      else if (await advance(r, st.to, patchStatus)) { toast(`${heading(r)} → ${requestStages[st.to].label}`); ctx.changed(); }
    } catch (e) { toastError(e); } finally { btn.disabled = false; btn.classList.remove('is-busy'); }
  } });
  // Полный список — в title; на карточке коротко, иначе текст вылезает за край (как на скрине).
  const missTip = miss.length ? 'не хватает: ' + miss.map((f) => f.label.toLowerCase()).join(', ') : '';
  const missBadge = miss.length
    ? h('span', { class: 'badge warn', title: missTip },
        miss.length === 1 ? 'не хватает: ' + miss[0].label.toLowerCase() : `не хватает ${miss.length}`)
    : null;
  return actions(missBadge, btn);
}
/** Кнопка шага в карточке-панели: тот же глагол и те же ворота. */
function stepAct(r) {
  const st = nextStep(r);
  if (!st || st.kind === 'receive') return null;
  return { label: st.verb, run: async (row, ctx) => { const done = await advance(row, st.to, patchStatus); if (done) { toast(`Статус: ${requestStages[st.to].label}`); ctx.setRow(done === true ? await api(`/supply/requests/${row.id}`) : done); } } };
}

/** З5: метка заказа на карточке и в списке — «Заказ № N» (номер берётся из подписи заявки). */
export const orderTag = (r) => (r.salesOrderId ? 'Заказ № ' + (/№\s*([^\s·]+)/.exec(r.orderLabel || '')?.[1] || '—') : '');

function orderedFreeGroup(row) {
  if (supplyKey(row) !== 'ordered' || row.invoiceId) return null;
  const group = row.invoiceNo ? { key: 'request:' + row.id, label: 'Счёт № ' + row.invoiceNo, alwaysGroup: true } : supplierGroup(row);
  return { ...group, stateKey: rows => group.key + ':' + rows[0].id, key: group.key + ':' + (row.orderInWork === true) };
}

export const requests = {
  id: 'requests',
  title: 'Заявки',
  newTitle: 'Новая заявка',
  entityType: 'SupplyRequest',
  historyLabels: { 'supply.request.created': 'Создана', 'supply.request.updated': 'Изменена', 'supply.request.deleted': 'Удалена', 'supply.request.restored': 'Восстановлена', 'supply.request.received': 'Оприходована', 'supply.request.photo.added': 'Добавлено фото', 'supply.request.photo.removed': 'Убрано фото' },
  get: (id) => api(`/supply/requests/${id}`),

  list: {
    path: '/supply/requests',
    export: 'admin',
    sortDefault: '-requestDate',
    viewKey: 'requests', // выбор «Доска / Таблица» запоминается в браузере
    defaults: { status: 'requested' }, // таблица: начинает с «Формировать»; чип «Все» сбрасывает статус
    createLabel: 'Заявка',
    // «+ Счёт» — внести уже оплаченный/полученный счёт с позициями одним окном (TASKS В.3)
    // П2: один главный вход «+ Заявка», каталог — вторичный способ создания.
    canHeadActions: canUseRequestCart,
    headActions: () => [button({ label: 'Из каталога', title: 'Собрать заявки в корзину', onClick: () => patch({ of: 'requestcart', new: '1', open: undefined }) })],
    moreActions: () => [
      { label: 'Заявки из таблицы', title: 'Скопировать строки из Excel / корзины сайта — заявки на все позиции сразу', onSelect: () => patch({ of: 'pasteorder', new: '1', open: undefined }) },
      { label: 'Счёт без заявок', title: 'Счёт, которого не было в заявках: внести уже оплаченный или полученный счёт со всеми позициями', onSelect: () => patch({ of: 'invoice', new: '1', open: undefined }) }],
    searchPlaceholder: 'Поиск: наименование, №, поставщик, заказ…',
    sidebar: true,
    chipsTop: true, // статусы — строкой над списком
    toolbarExtra: () => {
      const funnel = stepFunnel({
        steps: [{ key: 'supplierId', label: 'Поставщик' }, { key: 'categoryId', label: 'Категория' }, { key: 'requestedBy', label: 'Кто подал' }],
        load: async (P) => {
          const keys = ['status', 'supplierId', 'categoryId', 'requestedBy', 'from', 'to', 'needsFill', 'salesOrderId', 'articleId'];
          const r = await api('/supply/requests', { query: { facets: 1, limit: 1, ...(P.q ? { search: P.q } : {}), ...Object.fromEntries(keys.filter((k) => P[k]).map((k) => [k, P[k]])) } });
          return r.facets || {};
        },
      });
      return { el: funnel.el, update: (params, view) => funnel.update(view.board ? { ...params, status: undefined } : params) };
    },
    emptyText: 'Заявок пока нет.', emptyHint: 'Нажмите «+ Заявка»: что нужно, сколько, под какой заказ. Позиции берутся из «Остатков» и «Каталога поставщиков».',
    filters: [
      { key: 'articleId', label: 'Статья расходов', allLabel: 'Все статьи', type: 'select', options: async () => articleFilterOptions(await articleTree(true)) },
      { key: 'status', label: 'Статус', type: 'chips', options: statusOptions, count: (resp, v) => (v === '' ? resp.counts?.all : resp.counts?.[v]) ?? undefined },
      // Б4: поставщик / категория / кто подал — воронкой в левой панели (числа при уже выбранном); здесь — для «Сбросить всё»
      { key: 'supplierId', label: 'Поставщик', type: 'hidden' },
      { key: 'categoryId', label: 'Категория', type: 'hidden' },
      { key: 'requestedBy', label: 'Кто подал', type: 'hidden' },
      { key: 'from', label: 'С даты', short: 'с', type: 'date' },
      { key: 'to', label: 'До даты', short: 'до', type: 'date' },
      { key: 'needsFill', type: 'hidden' },
      { key: 'salesOrderId', label: 'По заказу', allLabel: 'Все заказы', type: 'select', options: async () => (await ordersLookup({ filter: 'active' }).catch(() => [])).map((o) => ({ value: o.id, label: orderLabel(o) })) },
    ],
    banner: (P) => (P.needsFill ? { text: 'Показаны заявки, которые не попадают в выплаты: нет суммы, даты счёта или нашей компании. Откройте и допишите.', keys: ['needsFill'] } : null),
    columns: [
      { key: 'pic', label: '', cls: 'pic-cell', render: (r) => positionThumbnail(r) },
      { key: 'num', label: '№', sort: 'num', cls: 'num', render: (r) => r.num ?? '' },
      { key: 'requestDate', label: 'Дата', sort: 'requestDate', cls: 'num', render: (r) => date(r.requestDate || r.createdAt) },
      { key: 'title', label: 'Название', sort: 'title', cls: 'clip', render: (r) => h('span', { title: name(r) }, name(r)) },
      { key: 'qty', label: 'Кол.', sort: 'qty', cls: 'num right', render: (r) => `${qty(r.qty)} ${r.unit || ''}`.trim() },
      { key: 'supplierName', label: 'Поставщик', cls: 'md-hide', render: (r) => r.supplierName || '' },
      { key: 'invoiceNo', label: 'Счёт', sort: 'invoiceNo', cls: 'nowrap md-hide', render: (r) => (r.invoiceId ? h('a', { class: 'link-btn', href: invoiceHref(r.invoiceId), onclick: (e) => e.stopPropagation() }, r.invoiceNo ? '№ ' + r.invoiceNo : r.invoiceStatus === 'draft' ? 'Черновик' : 'Без номера') : r.invoiceNo ? paintOrder(h('span', { class: 'db-chip' }, h('i', { class: 'db-dot' }), '№ ' + r.invoiceNo), 'n:' + r.invoiceNo) : '') },
      { key: 'orderTag', label: 'Заказ', cls: 'nowrap md-hide', render: (r) => (r.salesOrderId ? h('a', { href: '#salesorders?open=' + r.salesOrderId, title: r.orderLabel || '' }, orderTag(r)) : '') },
      { key: 'requestedBy', label: 'Кто подал', sort: 'requestedBy', cls: 'nowrap md-hide', render: (r) => r.requestedBy || '' },
      { key: 'priceHint', money: true, label: 'Сумма с НДС', sort: 'priceHint', cls: 'num right', render: (r) => money(r.priceHint) },
      { key: 'status', label: 'Статус', sort: 'status', cls: 'nowrap', render: (r) => h('span', null, badge(requestStages, supplyKey(r)), r.priority === 'urgent' ? h('span', null, ' ', badge(PRIORITY, 'urgent')) : null) },
    ],
    card: {
      title: heading,
      sub: (r) => [`${qty(r.qty)} ${r.unit || ''}`.trim(), r.supplierName, r.requestedBy, date(r.requestDate)].filter(Boolean).join(' · '),
      side: (r) => [badge(requestStages, supplyKey(r)), r.priceHint && session.canMoney ? h('span', { class: 'num small' }, money(r.priceHint)) : null],
    },
    footer: (resp) => (session.canMoney ? h('span', { class: 'sum-line', title: 'Сумма всех заявок в списке — с учётом вкладки, поиска и фильтров, по всем страницам' }, `Итого по списку: ${money(resp.sum || 0)} · ${qty(resp.total)} заявок`) : null),
    // Завершённое копится — сворачивается по месяцам получения/отмены (TASKS фаза М)
    periods: (P) => (['received', 'cancelled'].includes(P.status) ? { date: (r) => r.receivedAt || r.requestDate || r.updatedAt, total: session.canMoney ? (rs) => money(rs.reduce((s, r) => s + (Number(r.priceHint) || 0), 0)) : undefined } : null),
    hints: {
      '': 'Все заявки и их текущие статусы.',
      in_progress: 'Ждут решения: заказывать («Заказать») или отменить в карточке.',
      requested: 'Нужно заказать у поставщика. Заказали — «Заказал у поставщика».',
      ordered: COLUMN_HINT.ordered,
      paid: 'Оплачено, ждём поставку. Пришло — «Принять»: товар встанет на склад.',
      received: 'Получено на складе или напрямую на объекте.',
      cancelled: 'Отменённые заявки — в расчёты не идут.',
    },
    bulk: requestBulk,
    rowAction: (r) => {
      const k = supplyKey(r);
      if (needsRequestSupplier(r)) return session.canEdit ? { label: 'Выбрать поставщика', run: async row => !!(await pickRequestSupplier(row)) } : null;
      const st = nextStep(r);
      if (!st) return null;
      if (st.kind === 'receive') return { label: st.verb, title: 'Принять на склад', run: async (row) => !!(await receiveDialog(row)) };
      return { label: st.verb, title: 'Статус → «' + requestStages[st.to].label + '»', run: async (row) => {
        if (!(await advance(row, st.to, patchStatus))) return false; // не хватает данных — открылась панель «Следующий шаг»
        toast(`${heading(row)} → ${requestStages[st.to].label}`, { undo: async () => { await patchStatus(row, k); window.dispatchEvent(new Event('data-changed')); } });
      } };
    },
    board: {
      mount: mountRequestBoard,
      groupOpen: (_column, key) => key.startsWith('supplier:'),
      // карточки одного счёта — рядом, своим цветом (как заказы на доске «Проектирование»)
      group: (r) => orderedInvoiceGroup(r, invoiceHref) || paidInvoiceGroup(r, invoiceHref) || basketOrderGroup(r, stepFoot) || orderedFreeGroup(r) || ((!r.invoiceId && !r.invoiceNo && supplyKey(r) === 'requested') ? supplierGroup(r) : (r.invoiceId || r.invoiceNo) ? { key: String(r.invoiceId || 'n:' + r.invoiceNo), label: r.invoiceNo ? 'Счёт № ' + r.invoiceNo : 'Счёт без номера', sub: r.supplierName || '', date: r.invoiceDate ? 'от ' + date(r.invoiceDate) : '', details: r.invoiceRequiresPaymentDate || r.invoicePaymentState === 'date_required' || r.invoiceDeliveryDate || r.invoiceNote ? h('div', { class: 'muted small' }, r.invoiceRequiresPaymentDate || r.invoicePaymentState === 'date_required' ? h('p', { class: 'hint' }, 'Оплата подтверждена — заполнить дату') : null,         r.invoiceDeliveryDate ? h('div', null, 'Доставка ' + date(r.invoiceDeliveryDate)) : null,         r.invoiceNote ? h('div', null, r.invoiceNote) : null) : null, ...(r.invoiceId ? { open: { href: invoiceHref(r.invoiceId) } } : {}) } : null),
      groupActions: (rows) => {
        const collect = collectBasketAction(rows);
        return collect ? [{ ...collect, icon: '⊞' }] : invoiceActions(rows, { standalone: true });
      },
      groupControls: (rows, column, refresh) => column.key === 'ordered' ? [orderInWorkBox(rows, refresh)] : [],
      groupSum: (r) => r.priceHint,
      cardMenu: (r) => canMoveBasketRequests([r])
        ? [formationOrderAction(r, patchStatus), { label: 'Поместить в корзину', run: () => chooseRequestBasket([r]) }] : null,
      extraDrag: requestBoardExtraDrag,
      dragCaption: (rows, group) => requestDragCaption(group ? supplierGroup(rows[0]).label : 'Заявка ' + heading(rows[0]), rows.length),
      groupTotal: (r) => r.invoiceAmount, // нет цен у позиций — сумма из записи счёта
      colOf: (r) => supplyKey(r), // колонка доски по записи — для точечного обновления после смены статуса
      cls: 'board-pics',
      default: true, // доска — вид по умолчанию; «Таблица» — переключатель, выбор запоминается (viewKey)
      columns: STATUS_ORDER.map((k) => ({
        key: k, label: requestStages[k].label,
        tone: SUPPLY_STATUS[k].tone, query: { status: k, sort: '-requestDate', ...(k === 'requested' ? { excludeBaskets: 1 } : ['ordered', 'paid'].includes(k) ? { basketOrigins: 1, ...(k === 'ordered' ? { orderedBoard: 1 } : {}) } : {}) },
        hint: COLUMN_HINT[k], emptyText: COLUMN_EMPTY[k], money: true, freshRead: ['requested', 'ordered', 'paid'].includes(k),
        ...(k === 'ordered' ? { portion: true, partition: { label: 'В работе', includes: isOrderInWork, prefKey: 'requests:ordered' } } : {}),
        get multi() { return k === 'requested' && session.canEdit ? requestBulk : undefined; }, // роль известна после входа
      })),
      card: (r, c, ctx) => ({
        body: requestPositionBody(r, { order: orderTag(r) }),
        headActions: session.canEdit && c.key === 'requested' ? formationActions(r, ctx) : null,
        foot: session.canEdit && c.key !== 'requested' ? stepFoot(r, ctx) : null,
      }),
      /** Перетаскивание в колонку: «Получено» — через приём на склад, не хватает данных — панель «Следующий шаг», остальное — смена статуса. */
      move: async (r, to) => {
        if (to === 'received') return !!(await receiveDialog(r));
        if (!(await advance(r, to, patchStatus))) return false;
        toast(`«${name(r)}» → ${requestStages[to].label}`);
        return true;
      },
    },
  },

  card: {
    // Свои фото заявки; нет своих — фото позиции склада (его меняют в карточке склада)
    gallery: (r) => (r.photos?.length ? r.photos : r.materialPhoto ? [r.materialPhoto] : []),
    photoOwn: (r) => Boolean(r.photos?.length),
    photoAdd: (r, photoId) => api(`/supply/requests/${r.id}/photos`, { method: 'POST', body: { photoId } }),
    photoMain: (r, photoId) => (photoId && r.photos?.length ? api(`/supply/requests/${r.id}/photos/${photoId}/main`, { method: 'PUT' }) : r),
    photoRemove: (r, photoId) => {
      if (!photoId) throw new Error('Это фото позиции склада — поменять его можно в карточке склада');
      return api(`/supply/requests/${r.id}/photos/${photoId}`, { method: 'DELETE' });
    },
    editTitle: (r) => 'Заявка — ' + name(r),
    historyRestore: {
      fields: ['notes', 'deliveryNote'],
      update: (id, { field, expected, value }) => api(`/supply/requests/${id}/${field === 'deliveryNote' ? 'restore-delivery-note' : 'restore-note'}`,
        { method: 'PATCH', body: { expected, value } }),
    },
    ...screenCard({
      title: heading,
      sub: (r) => ['Заявка', date(r.requestDate || r.createdAt), r.requestedBy].filter(Boolean).join(' · '),
      stage: (r) => h('span', null, r.maxHistory ? badge('Принято ранее', 'ok') : badge(requestStages, supplyKey(r)),
        r.priority && r.priority !== 'normal' ? badge(PRIORITY, r.priority) : null),
      stageInSub: true,
      photoInOverview: true,
      next: (r, ctx) => {
        if (r.invoiceId) return linkedInvoiceNext(r);
        if (needsRequestSupplier(r)) return session.canEdit ? { primary: { label: 'Выбрать поставщика', run: async () => {
          const saved = await pickRequestSupplier(r);
          if (saved) await ctx.setRow(saved);
        } } } : null;
        const st = nextStep(r);
        const miss = st && st.kind !== 'receive' ? missingFor(r, st.to) : [];
        const text = !st ? (supplyKey(r) === 'received' ? 'Принято. Делать ничего не нужно.' : supplyKey(r) === 'cancelled' ? 'Заявка отменена — в расчёты не идёт.' : '')
          : miss.length ? 'Перед шагом заполните: ' + miss.map((x) => x.label.toLowerCase()).join(', ') : COLUMN_HINT[supplyKey(r)] || '';
        const act = st && st.kind !== 'receive' ? stepAct(r) : null;
        const step = !st ? null : st.kind === 'receive' ? { label: st.verb, run: () => receive(r, ctx) } : act ? { label: act.label, run: () => act.run(r, ctx) } : null;
        const primary = session.canEdit ? step : null;
        return primary ? { text, tone: miss.length ? 'warn' : 'neutral', primary } : null; // нет кнопки шага — «Что дальше» не показываем
      },
      facts: (r) => FACTS.map((k) => requestPairs(r).find((p) => p[0] === k)).filter(Boolean),
      more: (r) => requestPairs(r).filter(([label, value]) => typeof label === 'string' && value != null && value !== '' && !FACTS.includes(label) && label !== 'Статус'),
      menu: (r) => r.maxHistory ? [] : [
        { label: 'Изменить', run: (row, ctx) => ctx.edit() }, // правка — в «⋯»: одна главная кнопка этапа
        !r.invoiceId && !['received', 'cancelled'].includes(supplyKey(r)) ? { label: 'Сменить статус…', run: changeStatus } : null, // в счёте статус ведёт счёт
        supplyKey(r) === 'received' && isAdmin() ? { label: 'Отменить приёмку', run: rollbackReceipt } : null,
        !isAdmin() ? { label: 'Удаление через администратора', run: () => toast('Чтобы удалить заявку, обратитесь к администратору') } : null,
      ],
    }),
    editable: () => false,
    extra: (r) => handoffLine('supplyrequest', r.id),
  },
  form: {
    readAfterUnconfirmed: (id) => api('/supply/requests/' + id, { fresh: true }),
    canRetryAfterUnconfirmed: (sent) => Object.hasOwn(sent, 'expectedQty'),
    onStale: (form, error, ctx) => {
      form.conflicted = true;
      error.append(h('div', null, button({ label: 'Перечитать карточку', size: 'S', onClick: ctx.reload })));
      form.revealSaveError?.(error);
    },
    fields: (row) => fields(row),
    initial: () => ({ qty: 1, unit: 'шт', status: 'requested', priority: 'normal', requestedBy: session.name, requestDate: isoDay() }),
    toInitial,
    toBody: (v, row) => {
      const body = requestBody(v, row);
      return row ? requestPatch(v, row, body, initialArticles.get(row)) : body;
    },
    create: async (body) => { const r = await api('/supply/requests', { method: 'POST', body }); pastCache = null; if (r?.supplierName) lookups.reset(); return r; },
    update: async (id, body) => {
      if (!Object.keys(body).length) return api(`/supply/requests/${id}`);
      const r = (await withReason((reason) => api(`/supply/requests/${id}`, { method: 'PATCH', body: reason ? { ...body, reason } : body }), 'Изменить заявку по счёту')) ?? await api(`/supply/requests/${id}`);
      if ('supplierName' in body || 'categoryName' in body || 'companyName' in body) lookups.reset();
      return r;
    },
  },
  /** Быстрая заявка одной строкой над списком (и на «Главной»). */
  quick: (after) => quickAdd({
    placeholder: 'Быстрая заявка: что нужно заказать?  (Enter — добавить)',
    unitOptions: UNITS,
    create: (v) => api('/supply/requests', { method: 'POST', body: { title: v.title, qty: v.qty, unit: v.unit, statusLabel: SUPPLY_STATUS.requested.label, requestedBy: session.name } }),
    after: (row) => { lookups.reset(); toast(`Заявка №${row.num} добавлена в «Формировать»`); after?.(row); },
  }),

  duplicate: (r) => ({ ...toInitial(r), status: 'requested', requestDate: isoDay(), requestedBy: session.name, invoiceNo: '', invoiceDate: '', num: undefined }),

  remove: { password: true,
    text: (r) => `Удалить заявку ${heading(r)}?` + (r.status === 'received' ? ' Приход на склад по ней останется — при необходимости отмените его в «Движениях».' : ''),
    get run() { return isAdmin() ? (r) => api(`/supply/requests/${r.id}`, { method: 'DELETE' }) : undefined; },
    restore: (r) => api(`/supply/requests/${r.id}/restore`, { method: 'POST' }),
  },

  /** Для поиска по всему и корзины. */
  searchRow: (r) => ({ title: heading(r), sub: [r.supplierName, date(r.requestDate)].filter(Boolean).join(' · '), side: badge(requestStages, supplyKey(r)) }),
  open: (id) => go('requests', { open: id }),
};
