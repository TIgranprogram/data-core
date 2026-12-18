import { canOpenOfferEditor, offerEditorButton } from './offers/editor.js';
import { api, apiFile, apiBlob, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, isoDay, money, parseNum } from '../core/format.js';
import { go } from '../core/router.js';
import { offerSelection } from './offers/selection.js';
import { projectEntry } from './offers/project-entry.js';
import { badge } from '../ui/kit/badges.js';
import { button, iconButton, enhanceSelect, section, stack, readonlyGroup, openPdfPreview, modal, buildForm } from '../ui/kit/index.js';
import { confirmDlg } from '../ui/kit/dialog.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { incomeLookups } from './orders.js';
import { screenCard } from '../ui/kit/screens/card.js';
import { editLegal, legalBlocks } from './sales-legal.js';
import { offerHistory, offerPositions, linkOfferContract } from './offer-source.js';
import { isAdmin, withReason } from './admin-override.js';
import { packBlock, openOfferPack, packListMark, funnelButton } from './offer-pack.js';
import { LAST_KEYS, applyLastToForm, bindCustomer, lastOfferBanner, loadOfferParties, partyOptions, partyPick, rubWas } from './offer-memory.js';
/** КП: исходный документ, согласованный состав и ручное сопоставление строк с каталогом. */
export const STATUS = {
  draft: { label: 'Черновик', tone: 'dim' },
  sent: { label: 'Отправлено', tone: 'info' },
  accepted: { label: 'Принято', tone: 'primary' },
  paid: { label: 'Оплачено', tone: 'ok' },
  rejected: { label: 'Отклонено', tone: 'danger' },
  cancelled: { label: 'Отменено', tone: 'dim' },
};
const ORDER = ['draft', 'sent', 'accepted', 'paid', 'rejected', 'cancelled'];
const day = (v) => String(v || '').slice(0, 10);
const num = (v) => { const n = parseNum(String(v ?? '')); return Number.isFinite(n) ? n : 0; };
const lineSum = (l) => Math.round(num(l.quantity) * num(l.unitPrice) * 100) / 100;
const backgrounds = () => api('/offers/backgrounds').then(r => Array.isArray(r) ? r : r?.items || []).catch(() => null);
/** Выбор фона страницы. Пусто — бланк нашей фирмы из «Контрагентов» (К11). Загрузка бланка фирмы — только там. */
function bgWidget(page, initial, companies, blanks, firmOnly) {
  const sel = enhanceSelect(h('select', { 'aria-label': page === 1 ? 'Бланк первой страницы' : 'Бланк второй и следующих страниц' }));
  const ownerName = (id) => companies.find((c) => c.id === id)?.name;
  const fill = (id, keep = sel.value) => {
    const all = (blanks || []).filter(b => Number(b.page) === page && (!firmOnly || (id && b.companyId === id)));
    const opts = [{ value: '', label: 'Бланк нашей фирмы (по умолчанию)' }];
    if (page === 2) opts.push({ value: 'none', label: 'Без фона (белая страница)' });
    if (!blanks && keep && keep !== 'none') opts.push({ value: keep, label: 'Прежний бланк КП' });
    for (const b of all) {
      opts.push({ value: b.id, label: [b.name, ownerName(b.companyId), b.isDefault && b.companyId ? 'бланк фирмы' : b.isDefault ? 'общий' : '', b.builtin ? 'встроенный' : ''].filter(Boolean).join(' · ') });
    }
    sel.replaceChildren(...opts.map((o) => h('option', { value: o.value }, o.label)));
    sel.value = opts.some((o) => o.value === keep) ? keep : '';
  };
  return {
    mount(fapi) {
      fill(fapi.get('companyId'), initial);
      if (firmOnly) fapi.on('companyId', () => fill(fapi.get('companyId')));
    },
    el: h('div', { class: 'of-bg' },
      sel, h('p', { class: 'muted small' }, 'Свой бланк А4 загружается у нашей фирмы: Контрагенты → Наши компании → «Бланк КП».')),
    get value() { return sel.value ? JSON.stringify(sel.value) : ''; },
  };
}

/** Таблица строк КП: название*, кол-во*, ед., цена, цвет, размер. Значение — JSON списка. */
function itemsWidget(initial, ctx) {
  const rows = (Array.isArray(initial) ? initial : []).map((l) => ({ ...l }));
  const box = h('div', { class: 'of-lines' });
  const total = h('div', { class: 'of-total num' });
  const sum = () => { total.textContent = `Итого: ${money(rows.reduce((s, l) => s + lineSum(l), 0))}`; };
  let dlSeed = 0;
  const paint = () => {
    sum();
    box.replaceChildren(...rows.map((l, i) => {
      const inp = (key, label, extra = {}) => {
        const el = h('input', { value: l[key] ?? '', 'aria-label': label, placeholder: extra.ph || label, inputmode: extra.dec ? 'decimal' : undefined, maxlength: extra.max || 200 });
        el.addEventListener('input', () => { l[key] = el.value; el.classList.remove('has-error'); if (extra.dec) sumRow(); });
        return el;
      };
      const sumEl = h('span', { class: 'of-sum num' });
      const sumRow = () => { sumEl.textContent = lineSum(l) ? money(lineSum(l)) : ''; sum(); };
      const name = inp('productName', 'Название *', { max: 300 });
      const q = inp('quantity', 'Кол-во', { dec: true, ph: 'Кол' });
      const price = inp('unitPrice', 'Цена, ₽', { dec: true, ph: 'Цена' });
      const unitInp = inp('unit', 'Ед.', { ph: 'шт', max: 20 });
      const uid = `of-u-${++dlSeed}`;
      unitInp.setAttribute('list', uid);
      const unitDl = h('datalist', { id: uid }, ...['шт', 'компл.', 'пар', 'м', 'м²', 'кг'].map((u) => h('option', { value: u })));
      l._name = name; l._qty = q;
      price.addEventListener('input', () => { l.fromLast = false; price.parentElement?.querySelector('[data-mark]')?.remove(); });
      sumRow();
      const pid = String(l.productId || '');
      const past = pid && ctx?.prices?.get(pid);
      const cur = num(l.unitPrice);
      const differ = typeof past === 'number' && !Number.isNaN(past) && (!(cur > 0) || Math.round(cur * 100) !== Math.round(past * 100));
      const take = differ ? button({ label: `в прошлом КП было ${rubWas(past)} — взять?`, size: 'S', kind: 'ghost', onClick: () => { l.unitPrice = String(past); l.fromLast = true; paint(); } }) : null;
      const from = l.fromLast && !differ ? h('span', { class: 'muted small', 'data-mark': 'last' }, 'из прошлого КП') : null;
      const desc = l.description ? h('div', { class: 'muted small', title: 'из изделия' }, String(l.description).slice(0, 200), ' · из изделия') : null;
      return h('div', { class: 'of-line' },
        h('div', { class: 'of-l1' },
          h('b', { class: 'of-n' }, String(i + 1)), name,
          q, unitInp, h('div', null, price, from, take), sumEl,
          iconButton({ icon: '×', label: 'Убрать строку', title: 'Убрать строку', size: 'S', onClick: () => { rows.splice(i, 1); paint(); } }),
          unitDl),
        desc,
        h('div', { class: 'of-l3' }, inp('color', 'Цвет', { max: 80 }), inp('size', 'Размер', { max: 80 })));
    }), h('div', { class: 'of-add' }, button({ label: '+ Строка', size: 'S', onClick: () => { rows.push({ productName: '', quantity: '1', unit: 'шт', unitPrice: '' }); paint(); rows.at(-1)._name.focus(); } }), total));
  };
  if (!rows.length) rows.push({ productName: '', quantity: '1', unit: 'шт', unitPrice: '' });
  if (ctx) ctx.repaint = paint;
  paint();
  return {
    el: box,
    get value() {
      return JSON.stringify(rows.map((l) => {
        const o = { productName: String(l.productName || '').trim(), quantity: num(l.quantity), unit: String(l.unit || '').trim() || 'шт' };
        if (String(l.unitPrice ?? '') !== '' && num(l.unitPrice) > 0) o.unitPrice = num(l.unitPrice);
        for (const k of ['productId', 'productSku', 'description', 'color', 'size', 'photoUrl']) if (l[k]) o[k] = String(l[k]).trim();
        for (const k of ['sourceRowKey', 'sourceLine', 'scopeState', 'exclusionReason', 'exclusionConfirmedAt', 'exclusionEventDate', 'matchStatus', 'lineKind', 'photoMm', 'rowMm', 'pageBreakBefore']) if (l[k] !== undefined) o[k] = l[k];
        return o;
      }));
    },
    set value(_) { /* только показ */ },
    /** Подсветить незаполненное; true — всё в порядке. */
    check() {
      let ok = true;
      rows.forEach((l) => { if (!String(l.productName || '').trim()) { l._name.classList.add('has-error'); ok = false; } if (!(num(l.quantity) > 0)) { l._qty.classList.add('has-error'); ok = false; } });
      return ok;
    },
  };
}

let formItems = null; // виджет строк открытой формы — для подсветки при сохранении
/** Наши фирмы для КП — с «только для КП» (Приват-деал и т. п.); в Деньгах их нет. */
const ourCompanies = () => api('/offers/companies').then((r) => (Array.isArray(r) ? r : r?.items || [])).catch(() => []);
const VAT_OPTS = [{ value: '', label: 'Как у нашей фирмы' }, { value: 'with', label: 'С НДС' }, { value: 'without', label: 'Без НДС' }];
const DELIVERY_OPTS = [{ value: '', label: 'Не указывать' }, { value: 'included', label: 'Включена в стоимость' }, { value: 'excluded', label: 'Не входит в стоимость' }];

/** Тело КП из текущих значений формы (для предпросмотра до сохранения). */
function bodyOfForm(fapi) {
  const v = Object.fromEntries(fapi.keys().map(k => [k, fapi.get(k)]));
  try { v.items = v.items ? JSON.parse(v.items) : []; } catch { v.items = []; }
  for (const k of ['bg1Id', 'bg2Id']) if (v[k]) v[k] = JSON.parse(v[k]);
  if (!v.companyId) throw new Error('Выберите нашу компанию');
  if (!String(v.customer || '').trim()) throw new Error('Укажите заказчика');
  return strip(toBody(v));
}
const previewBlob = (body) => apiBlob('/offers/preview', { method: 'POST', body, fallback: 'КП-черновик.pdf' });

/** Кнопка «Предпросмотр» внутри формы: читает значения соседних полей через mount(fapi). */
function previewWidget() {
  const ref = { fapi: null };
  const run = () => {
    try { bodyOfForm(ref.fapi); } catch (e) { toastError(e); return; }
    openPdfPreview({ title: 'Предпросмотр КП', load: () => previewBlob(bodyOfForm(ref.fapi)) });
  };
  return {
    ref,
    el: h('div', { class: 'of-bg' },
      button({ label: 'Предпросмотр', onClick: run }),
      h('p', { class: 'muted small' }, 'Покажет PDF до сохранения. Номер не тратится, КП в списке не появится.')),
    get value() { return ''; },
    set value(_) { /* только показ */ },
  };
}

const fields = async (row) => {
  partyPick.id = row?.counterpartyId ? String(row.counterpartyId) : '';
  const firmOnly = !row?.id || row.firmBlanksOnly || !!row.packId;
  const [il, companies, loaded, blanks] = await Promise.all([
    incomeLookups().catch(() => ({ companies: [], customers: [] })),
    ourCompanies(), loadOfferParties(), backgrounds(),
  ]);
  const source = { parties: loaded.parties, recent: loaded.recent, extra: il.customers || [], partyId: partyPick.id, options: [] };
  source.options = partyOptions(source.parties, source.recent, source.extra);
  const bag = { fapi: null, prices: new Map(), repaint() {} };
  const gap = (fa, k) => {
    if (!fa || fa.manual(k)) return false;
    const cur = String(fa.get(k) ?? '').trim();
    if (!cur) return true;
    const src = fa.field(k)?.querySelector?.(':scope > span')?.dataset.src || '';
    return src === 'из шаблона фирмы' || src === 'из настроек фирмы';
  };
  const hint = lastOfferBanner({
    customer: () => bag.fapi?.get('customer') || '',
    get partyId() { return partyPick.id; },
    setPrices: (m) => { bag.prices = m; },
    repaint: () => bag.repaint(),
    apply: (d) => applyLastToForm(bag.fapi, d),
    hasGap: () => LAST_KEYS.some((k) => gap(bag.fapi, k)),
  });
  const pw = previewWidget();
  return [
    { section: 'Предложение', tone: 'main', fixed: true },
    { key: 'companyId', label: 'Наша компания', type: 'select', required: true, choose: true, options: companies.map((c) => ({ value: c.id, label: c.name })),
      // стандартные тексты и НДС выбранной фирмы — только в пустые поля
      mount: (fapi) => fapi.on('companyId', async () => {
        const id = fapi.get('companyId');
        if (!id) return;
        const d = await api('/offers/defaults', { query: { companyId: id } }).catch(() => null);
        if (!d || id !== fapi.get('companyId')) return;
        if (d.terms && gap(fapi, 'terms')) fapi.set('terms', d.terms, { auto: true, src: 'из шаблона фирмы' });
        if (d.vatMode && gap(fapi, 'vatMode')) fapi.set('vatMode', d.vatMode, { auto: true, src: 'из настроек фирмы' });
        if (d.vatRate != null && gap(fapi, 'vatRate')) fapi.set('vatRate', String(d.vatRate), { auto: true, src: 'из настроек фирмы' });
      }) },
    { key: 'customer', label: 'Заказчик', type: 'combo', required: true, max: 300, options: () => source.options, hint: 'Контрагент из списка (недавние сверху) или новое название',
      mount: (fa) => bindCustomer(fa, source, () => hint.ask()) },
    { key: '_last', label: '', type: 'widget', wide: true, widget: () => hint, mount: (fa) => { bag.fapi = fa; if (String(fa.get('customer') || '').trim() || partyPick.id) hint.ask(); } },
    { key: '_legalVersion', type: 'hidden' },
    { key: 'date', label: 'Дата', type: 'date', required: true },
    { key: 'validUntil', label: 'Действительно до', type: 'date', required: !row?.legal },
    { key: 'title', label: 'Тема', max: 200, wide: true, hint: 'Необязательно — для себя, в PDF не попадает' },
    { section: 'Объект и доставка', tone: 'neutral', collapsed: !(row?.objectName || row?.delivery) },
    { key: 'objectName', label: 'Объект', type: 'textarea', max: 500, wide: true, hint: 'Печатается жирным под заказчиком. Необязательно' },
    { key: 'delivery', label: 'Доставка до объекта', type: 'select', options: DELIVERY_OPTS },
    { section: 'Изделия', tone: 'money', fixed: true },
    { key: 'items', label: 'Строки', type: 'widget', wide: true, widget: (v) => (formItems = itemsWidget(v, bag)) },
    { section: 'Условия', tone: 'info' },
    { key: 'vatMode', label: 'НДС', type: 'select', options: VAT_OPTS },
    { key: 'vatRate', label: 'Ставка НДС, %', type: 'number', min: 0, hint: 'Пусто — ставка фирмы' },
    { key: 'prepaymentPercent', label: 'Предоплата, %', type: 'number', min: 0 },
    { key: 'productionDays', label: 'Срок изготовления, дн.', type: 'number', min: 0 },
    { key: 'deliveryDays', label: 'Срок доставки, дн.', type: 'number', min: 0 },
    { key: 'terms', label: 'Условия', type: 'textarea', wide: true, hint: 'Стандартные тексты фирмы подставляются сами; правка здесь шаблон не меняет. Попадёт в PDF' },
    { key: 'notes', label: 'Примечание', type: 'textarea', wide: true },
    { section: 'Просмотр', tone: 'neutral', fixed: true },
    { key: '_preview', label: 'PDF до сохранения', type: 'widget', wide: true, widget: () => pw, mount: (fapi) => { pw.ref.fapi = fapi; } },
    { section: 'Фон PDF', tone: 'who', collapsed: true },
    { key: 'bg1Id', label: 'Бланк 1-й страницы', type: 'widget', wide: true, widget: (v) => bgWidget(1, v, companies, blanks, firmOnly), mount: fa => fa.input('bg1Id').mount(fa), hint: 'Пусто — бланк выбранной нашей фирмы' },
    { key: 'bg2Id', label: 'Бланк 2-й и следующих', type: 'widget', wide: true, widget: (v) => bgWidget(2, v, companies, blanks, firmOnly), mount: fa => fa.input('bg2Id').mount(fa), hint: 'Пусто — бланк фирмы; «без фона» — белая страница' },
  ];
};
const numOrNull = (v) => (v === null || v === undefined || v === '' ? undefined : Number(v));
const toBody = (v) => {
  if (formItems && !formItems.check()) throw new Error('В строках укажите название и количество');
  const items = Array.isArray(v.items) ? v.items : [];
  if (!items.length) throw new Error('Добавьте хотя бы одну строку');
  const clean = (s) => (s === null || s === undefined ? '' : String(s).trim());
  return {
    ...(v._legalVersion === '' || v._legalVersion == null ? {} : { version: Number(v._legalVersion) }),
    companyId: v.companyId, customer: clean(v.customer), counterpartyId: partyPick.id || null, date: v.date, validUntil: v.validUntil, title: clean(v.title),
    items,
    prepaymentPercent: numOrNull(v.prepaymentPercent), productionDays: numOrNull(v.productionDays), deliveryDays: numOrNull(v.deliveryDays),
    objectName: clean(v.objectName), vatMode: v.vatMode || '', vatRate: numOrNull(v.vatRate), delivery: v.delivery || '',
    terms: clean(v.terms), notes: clean(v.notes), bg1Id: v.bg1Id || '', bg2Id: v.bg2Id || '',
  };
};
const strip = (b) => Object.fromEntries(Object.entries(b).filter(([, x]) => x !== undefined && x !== ''));

const pdf = async (r) => { const name = await apiFile(`/offers/${r.id}/pdf`, { fallback: `КП-${r.number || 'без-номера'}.pdf` }); toast(`Скачан: ${name}`); };
const setStatus = async (r, ctx, status) => {
  const res = await withReason((reason) => api(`/offers/${r.id}/status`, { method: 'POST', body: { status, ...(reason ? { reason } : {}) } }), 'Сменить статус КП');
  if (res === null) return; // отказ от причины
  toast(`КП ${r.number}: ${STATUS[status].label}`);
  ctx.setRow(res?.id && res.items ? res : await api(`/offers/${r.id}`));
};
const makeOrder = async (r, ctx) => {
  try {
    const res = await api(`/offers/${r.id}/create-order`, { method: 'POST', body: r.legal ? { version: r.legalVersion } : {} });
    toast(`Заказ: ${res.orderNo || '—'} · № ${res.productionNo || '—'}`);
    ctx.setRow(await api(`/offers/${r.id}`));
    if (res.orderId) go('salesorders', { open: res.orderId });
  } catch (e) { toastError(e, 'создать заказ из КП'); }
};
const preview = (r) => openPdfPreview({ title: `КП ${r.number || ''}`.trim(), load: () => apiBlob(`/offers/${r.id}/pdf`, { fallback: `КП-${r.number || 'без-номера'}.pdf` }) });
/** «Копия для другой фирмы»: выбор фирмы + наценка, % → открыть новую копию-черновик. */
async function copyDialog(r) {
  const companies = await ourCompanies();
  const f = buildForm([
    { key: 'companyId', label: 'Наша фирма', type: 'select', required: true, choose: true, wide: true, options: companies.map((c) => ({ value: c.id, label: c.name })) },
    { key: 'markupPercent', label: 'Наценка, %', type: 'number', hint: 'От −50 до 100. Цены строк округлятся до рубля' },
    { note: 'Копия — черновик с бланком выбранной фирмы; заказчик, объект и строки те же.' },
  ], { markupPercent: '0' });
  const id = await modal({ title: 'Копия для другой фирмы', okText: 'Сделать копию', body: f.el, onOk: async () => {
    const res = f.read();
    if (res.errors) throw new Error('Заполните отмеченные поля');
    const n = res.values.markupPercent ?? 0;
    if (n < -50 || n > 100) throw new Error('Наценка — от −50 до 100 %');
    const c = await api(`/offers/${r.id}/copy`, { method: 'POST', body: { companyId: res.values.companyId, markupPercent: n } });
    return c?.id || c?._id || true;
  } });
  if (id && id !== true) { toast('Копия создана'); go('offers', { open: id }); }
}
const actions = (r) => {
  const to = (status, label, extra = {}) => ({ label, run: (row, ctx) => setStatus(row, ctx, status), ...extra });
  const out = [{ label: 'Предпросмотр', run: (row) => preview(row) }, { label: '⇩ Скачать PDF', run: (row) => pdf(row), primary: r.status === 'paid' || r.status === 'rejected' || r.status === 'cancelled' }];
  if (canOpenOfferEditor(r)) out.unshift({ label: 'Изменить реквизиты и состав', run: (_row, ctx) => ctx.edit() });
  if (r.orderId) out.unshift({ label: r.legal ? 'Открыть договор' : 'Открыть заказ', primary: true, run: () => go('salesorders', { open: r.orderId }) });
  else if (['accepted', 'paid'].includes(r.status)) out.push({ label: 'Сделать заказ', primary: r.status === 'accepted', run: (row, ctx) => makeOrder(row, ctx) });
  out.push({ label: 'Копия для другой фирмы', more: true, run: () => copyDialog(r) });
  out.push({ label: 'КП от других фирм', more: true, run: (row) => openOfferPack(row.id) });
  if (r.status === 'draft') out.push(to('sent', 'Отметить: отправлено клиенту', { primary: true }));
  if (r.status === 'sent') out.push(to('accepted', 'Отметить: принято клиентом', { primary: true }));
  if (r.status === 'accepted') out.push(to('paid', 'Отметить: оплачено', { primary: true }));
  if (['draft', 'sent', 'accepted'].includes(r.status)) out.push(to('rejected', 'Отметить: отклонено клиентом', { more: true }));
  if (!['paid', 'cancelled'].includes(r.status)) {
    out.push({ label: 'Отменить КП', more: true, run: async (row, ctx) => {
      if (!(await confirmDlg(`Отменить КП ${row.number}?`, 'КП останется в списке со статусом «Отменено».', { okText: 'Да, отменить' }))) return;
      await setStatus(row, ctx, 'cancelled');
    } });
  }
  if (isAdmin()) {
    // Администратор: любой статус, в том числе выход из «Оплачено» (пока заказ не создан); сервер спросит причину.
    const have = new Set(out.map((a) => a.label));
    for (const k of ORDER) {
      const label = `Вернуть статус: ${STATUS[k].label}`;
      if (k === r.status || have.has(label) || (r.status === 'paid' && r.orderId)) continue;
      if (canPlain(r.status, k)) continue;
      out.push({ label, more: true, run: (row, ctx) => setStatus(row, ctx, k) });
    }
  }
  return out;
};
/** Обычный переход (кнопка уже есть у всех): вперёд по цепочке или «Отклонено / Отменено» не из «Оплачено». */
const canPlain = (from, to) => from !== 'paid' && (['rejected', 'cancelled'].includes(to) || { draft: 'sent', sent: 'accepted', accepted: 'paid' }[from] === to);

const cell = (v) => v || h('span', { class: 'muted' }, '—');
const totalOf = (r) => (r.total ? money(r.total) : h('span', { class: 'muted' }, 'без цены'));

export const offers = {
  id: 'offers',
  title: 'КП',
  newTitle: 'Новое КП',
  noun: 'КП',
  entityType: 'CommercialOffer',
  get: (id) => api(`/offers/${id}`),
  list: {
    path: '/offers',
    viewKey: 'offers',
    downloadSelection: ctx => session.canMoney ? offerSelection(ctx) : null,
    sortDefault: '-date',
    export: false,
    createLabel: 'КП', headActions: () => [...projectEntry(), funnelButton()],
    searchPlaceholder: 'Поиск: номер, заказчик…',
    wrapChips: true,
    emptyText: 'КП пока нет.',
    emptyHint: 'Добавьте изделия из «Продукции» кнопкой «В КП» или нажмите «+ КП».',
    filters: [
      { key: 'needsReview', label: 'Заполнение', type: 'chips', allLabel: 'Все', options: () => [{ value: '1', label: 'Требует заполнения' }] },
      { key: 'status', label: 'Статус', type: 'chips', options: () => ORDER.map((k) => ({ value: k, label: STATUS[k].label })),
        count: (resp, v) => (v === '' ? Object.values(resp.counts || {}).reduce((s, n) => s + (Number(n) || 0), 0) : resp.counts?.[v] || 0) },
    ],
    columns: [
      { key: 'number', label: '№ КП', sort: 'number', cls: 'nowrap', render: (r) => { const mark = packListMark(r); return h('span', null, h('b', null, r.number || '—'), mark ? h('span', null, ' ', mark) : null); } },
      { key: 'date', label: 'Дата', sort: 'date', cls: 'nowrap', render: (r) => date(r.date) },
      { key: 'companyName', label: 'Наша фирма', cls: 'clip nowrap md-hide', render: (r) => cell(r.companyName) },
      { key: 'customer', label: 'Заказчик', cls: 'clip', render: (r) => cell(r.customer) },
      { key: 'total', money: true, label: 'Сумма', sort: 'total', cls: 'num right nowrap', render: totalOf },
      { key: 'status', label: 'Статус', cls: 'nowrap', render: (r) => badge(STATUS, r.status) },
    ],
    card: {
      title: (r) => [r.number || 'КП', r.customer].filter(Boolean).join(' · '),
      sub: (r) => [r.companyName, date(r.date), r.total ? money(r.total) : 'без цены', r.packSize > 1 ? `пакет из ${r.packSize}` : ''].filter(Boolean).join(' · '),
      side: (r) => [badge(STATUS, r.status)],
    },
  },
  card: { ...screenCard({
    title: (r) => r.number || 'КП',
    sub: (r) => [r.companyName, r.customer].filter(Boolean).join(' · '),
    side: (r) => [date(r.date), badge(STATUS, r.status)],
    bodyFirst: true,
    facts: () => [],
    body: (r, ctx) => stack(
      offerPositions(r, ctx),
      legalBlocks('offers', r, ctx),
      section({ title: 'Сведения КП', body: readonlyGroup({ rows: [
      ['Наша фирма', r.companyName], ['Заказчик', r.customer], ['Дата', date(r.date)], ['Действительно до', r.validUntil ? date(r.validUntil) : ''],
      ...(session.canMoney ? [['Исходная сумма', r.total ? money(r.total) : 'цены не указаны']] : []),
      ['Объект', r.objectName], ['НДС', r.vatMode === 'without' ? 'Без НДС' : r.vatMode === 'with' ? `С НДС${r.vatRate ? ` ${r.vatRate} %` : ''}` : ''],
      ['Доставка до объекта', r.delivery === 'included' ? 'Включена в стоимость' : r.delivery === 'excluded' ? 'Не входит в стоимость' : ''],
      ['Предоплата', r.prepaymentPercent ? `${r.prepaymentPercent} %` : ''], ['Срок изготовления', r.productionDays ? `${r.productionDays} дн.` : ''], ['Срок доставки', r.deliveryDays ? `${r.deliveryDays} дн.` : ''],
      ['Условия', r.terms], ['Примечание', r.notes],
      ['Статус', badge(STATUS, r.status)],
    ] }) }),
      offerHistory(r), packBlock(r)),
    menu: (r, ctx) => [
      ...actions(r),
      session.canEditOrders && r.legal && { label: 'Уточнить сведения', run: () => editLegal('offers', r, ctx) },
      session.canEditOrders && r.legal && !r.orderId && { label: 'Связать с договором', run: () => linkOfferContract(r, ctx) },
    ],
  }), editable: () => false, headStrip: offerEditorButton },

  form: {
    fields,
    initial: () => ({ date: isoDay(), validUntil: isoDay(new Date(Date.now() + 10 * 86400000)), items: [] }), // срок КП по умолчанию — 10 дней (как в форме; корзина kp.js — то же)
    toInitial: (r) => ({ ...r, _legalVersion: r.legal ? r.legalVersion : '', companyId: r.companyId ? String(r.companyId) : '', date: day(r.date), validUntil: day(r.validUntil), bg1Id: r.bg1Id ? String(r.bg1Id) : '', bg2Id: r.bg2Id ? String(r.bg2Id) : '', vatMode: r.vatMode || '', delivery: r.delivery || '', objectName: r.objectName || '', items: r.items || [] }),
    toBody,
    create: (b) => api('/offers', { method: 'POST', body: strip(b) }),
    update: async (id, b) => (await withReason((reason) => api(`/offers/${id}`, { method: 'PATCH', body: { ...strip(b), bg1Id: b.bg1Id || null, bg2Id: b.bg2Id || null, objectName: b.objectName || '', vatMode: b.vatMode || null, delivery: b.delivery || null, ...(reason ? { reason } : {}) } }), 'Править оплаченное КП')) ?? api(`/offers/${id}`),
  },
  remove: {
    text: (r) => `Удалить КП ${r.number}?`,
    run: (r) => api(`/offers/${r.id}`, { method: 'DELETE' }),
    restore: (r) => api(`/offers/${r.id}/restore`, { method: 'POST' }),
  },
  open: (id) => go('offers', { open: id }),
  searchRow: (r) => ({ title: [r.number, r.companyName, r.customer].filter(Boolean).join(' · '), sub: date(r.date), side: badge(STATUS, r.status) }),
};

/** Создать КП из корзины (sections/kp.js). 404 — сервер старый: вернуть null, вызвавший печатает по-старому. */
export async function createOffer(body) {
  try { return await api('/offers', { method: 'POST', body }); }
  catch (e) { if (e?.status === 404) return null; throw e; }
}
