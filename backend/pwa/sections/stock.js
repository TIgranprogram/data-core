import { stockCopyId } from './stock-copy.js';
import { stockCreateName } from './stock-create-fields.js';
import { stockCard } from './stock-card.js';
import { stockTableColumns, stockRowClass } from './stock-table-columns.js';
import { catalogueStockList, catalogueStockQuery, heldStockList, heldStockQuery, stockScopeKey } from '../core/stock-list.js';
import { stockPositionCode, stockPositionName } from '../core/stock-display.js';
import { api, PREFIX, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { newUid, qty, plural } from '../core/format.js';
import { go, patch, current } from '../core/router.js';
import { STOCK_STATUS } from '../ui/kit/badges.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { lookups, UNITS, unitList } from './lookups.js';
import { facetFilter, field, modal, select } from '../ui/kit/index.js';
import { ordered } from './item-orders.js';
import { parseFt, stockFacetQuery } from '../core/facets.js';
import { typeExpand } from './stock-types.js';
import { stockRequestsBox, requestFromHash, catalogFromHash, closeRequest } from './stock-requests.js';
import { loadZones, setZone, zoneNow } from '../core/zone.js';
import { segmented, toolbar, catArt, section, stack, button as kitButton, badge, card, row, tileGrid, landing, hint, empty, posPic } from '../ui/kit/index.js';

/** Переключатель склада над списком (kit.segmented): виден, если доступно больше одного склада. Выбор запоминается; список и категории перечитываются. */
function zoneBar() {
  const box = toolbar();
  box.hidden = true;
  loadZones().then((zs) => {
    // При одном складе сервер сам ограничивает список по роли.
    if (zs.length < 2) return;
    box.hidden = false;
    box.replaceChildren(segmented({ label: 'Склад', scroll: true, items: zs.map((z) => ({ key: z.id, label: z.name })), value: zoneNow(),
      onChange: (id) => {
        setZone(id);
        patch({ categoryId: undefined, ft: undefined, galleryType: undefined, page: undefined, open: undefined }, { replace: true, kind: 'screen' });
        window.dispatchEvent(new CustomEvent('data-changed'));
      } }).el);
  }).catch(() => { /* без списка складов экран работает как раньше: сервер сам ограничивает по роли */ });
  return box;
}

export { mountPipeGrid } from './pipe-grid.js';
export { mountSheetGrid } from './sheet-grid.js';
import { metalBody, metalFields, metalInitial, metalKindUi } from './metal.js';
import { weightCount } from '../ui/weight-count.js';
import { errText } from '../ui/kit/errors.js';
import { openStockOp, openStockIssue } from './stock-ops.js';
import { passportSpecField, savePassportSpec } from './stock-passport.js';
import { mobileStockDashboard } from './warehouse-mobile.js';
import { qrBulkAction } from './qr.js';
import { stockDuplicateAction } from './stock-duplicate-preview.js';
import { stockOrderAction } from './order-bulk.js';
import { openStockBulk } from './stock-bulk.js';

/** Раздел «Склад» (PRODUCT §2): materials + storageitems через /api/stock. */
const unit = (r) => r.unit || '';
/** Миниатюра в строке списка (или пустое место того же размера — колонки не прыгают). */
/** Миниатюра в ячейке таблицы; фото нет (или битое) — ячейка пустая, без квадрата-заглушки. */
import { pic } from '../ui/kit/stock-pic.js';
export { pic };
let knownStockZones = [];
const columnScopes = new Map();
const scopeKey = () => JSON.stringify([stockScopeKey(), zoneNow()]);
const columnScope = (params = {}) => {
  const rows = columnScopes.get(scopeKey()) || [];
  const categories = params.categoryId ? new Set(params.categoryId.split(',')) : null;
  return categories ? rows.filter(item => categories.has(item.categoryId || 'none')) : rows;
};
const zoneStockKind = () => {
  const name = knownStockZones.find(zone => zone.id === zoneNow())?.name?.toLowerCase() || '';
  return /труб/.test(name) ? 'pipe' : /лист/.test(name) ? 'sheet' : /дерев/.test(name) ? 'wood' : 'main';
};
const stockKind = (params = {}) => {
  const zoneKind = zoneStockKind();
  const rows = params.categoryId ? columnScope(params) : [];
  return zoneKind !== 'main' ? zoneKind : rows.length && rows.every(item => item.metal === 'pipe') ? 'pipe'
    : rows.length && rows.every(item => item.metal === 'sheet') ? 'sheet' : 'main';
};
const photoThumb = (r) => posPic((r.photos || [])[0], 'sm');

/** Шапка «Остатков» (УПР-1/Д5): одна синяя «Принять на склад» + «Ещё ▾» (Бронь по списку, Пересчёт, Движения; ⇩ Excel добавляет list.js автоматически). */
const stockActions = () => kitButton({ label: 'Принять на склад', onClick: () => openStockOp('in') });
/** «Поставка» только открывает заявку. Количество и единицу берём из каждой её строки. */
async function openSupply(row) {
  const origin = location.hash;
  const { open } = await ordered(row.id);
  if (location.hash !== origin || !session.sees('requests')) return false;
  if (!open.length) {
    toast('Открытых заявок по позиции больше нет.');
    return true; // перечитать остатки, убрать устаревшую кнопку
  }
  let id = open[0].id;
  if (open.length > 1) {
    const choice = select({ label: 'Открытая заявка', options: open.map(x => [x.id,
      [`№${x.num ?? '—'}`, x.supplier, [qty(x.qty), x.unit].filter(Boolean).join(' '), x.statusLabel].filter(Boolean).join(' · ')]) });
    id = await modal({ title: 'Поставка', body: stack(h('p', null, stockPositionName(row)), field('Открытая заявка', choice)),
      okText: 'Открыть заявку', onOk: () => choice.value });
  }
  if (id && location.hash === origin && session.sees('requests')) go('requests', { open: id });
  return false;
}

const stockMore = () => [
  { items: [
    { label: 'Бронь по списку', onSelect: () => openStockOp('reserve') },
    { label: 'Пересчёт', onSelect: () => openStockOp('count') }] },
  { sep: true, items: [{ label: 'Движения', href: '#movements' }] },
];

/** Новая позиция: подсказка «уже есть на складе», иначе одно и то же заводится второй раз с другим написанием. */
async function linkSupplierOffer(offerId, materialId) {
  await api(`/supply/catalog/items/${encodeURIComponent(offerId)}`, { method: 'PATCH', body: { materialId } });
  toast('Позиция связана с прайсом');
  go('suppliercatalog', { open: offerId });
}

async function useStockPosition({ value: id }) {
  const offerId = catalogFromHash().id;
  const requestId = requestFromHash().id;
  if (offerId) return linkSupplierOffer(offerId, id);
  if (requestId) await closeRequest(requestId, 'done', id);
  go('stock', { open: id }, { replace: true, kind: 'card' });
}


/** Выборка «Остатков»: список и признаки получают одну зону с сервера. */
async function balanceQuery(P) {
  knownStockZones = await loadZones().catch(() => []);
  const zoneId = zoneNow();
  const query = { priority: 1, catalogFacets: '1', ...stockFacetQuery(P.ft),
    ...(P.held === '1' ? heldStockQuery(zoneId) : catalogueStockQuery(zoneId)) };
  // Краткий тип из галереи не меняет смысл прежних ссылок с полным типом каталога.
  if (P.galleryType && P.galleryType === query.catalogType) query.catalogGrouping = 'gallery';
  if (zoneStockKind() === 'main') {
    const key = scopeKey(); const catalogue = await catalogueStockList(zoneId);
    if (key === scopeKey()) columnScopes.set(key, catalogue);
  }
  return query;
}

// ---------- первая страница «Остатков»: плитки категорий (эталон cat-tile, как «Каталог поставщиков») ----------
const nPos = (n) => `${qty(n)} ${plural(n, 'позиция', 'позиции', 'позиций')}`;
const showLanding = P => !P.categoryId && !P.q && !P.ft && !P.status && !P.all && !P.availability && !P.held;
function stockTop() {
  const bar = h('div', null, zoneBar());
  const top = h('div', null, bar, stockRequestsBox(), mobileStockDashboard());
  // Общая галерея показывает все склады. Переключатель относится к списку одного склада.
  top.onParams = (P, view) => { bar.hidden = view.gallery && showLanding(P); };
  return top;
}

async function stockLanding() {
  const categories = (zoneId) => api('/stock/categories', { query: catalogueStockQuery(zoneId) });
  const [summary, zones] = await Promise.all([categories(), loadZones().catch(() => [])]);
  const cats = (summary.items || []).filter((c) => c.id !== 'none');
  const open = (p) => patch({ ...p, view: 'table', page: undefined, sort: undefined });
  const zone = zones.find(z => z.id === zoneNow());
  const all = kitButton({ label: zone ? `Позиции склада «${zone.name}» списком` : 'Все позиции списком', onClick: () => open({ all: '1' }) });
  if (!summary.total) { const box = empty({ title: 'На складе пока нет позиций в наличии.' }); box.append(all); return box; }
  const art = (name) => { const el = h('span'); el.innerHTML = catArt(name); return el; }; // предметная иллюстрация из набора приложения
  const catTile = (c, zoneId) => card({ size: 'S', artCover: true, art: art(c.name), title: c.name, meta: nPos(c.total), low: c.low ? `к закупке ${c.low}` : undefined,
    ...typeExpand({ categoryId: c.id, categoryName: c.name, zoneId, onPick: (t) => {
      if (zoneId) setZone(zoneId);
      open({ categoryId: c.id, ft: t ? `type:${t}` : undefined, galleryType: t || undefined });
    } }) });
  const head = `Выберите ${zones.length > 1 ? 'склад' : 'категорию'} · всего ${nPos(summary.total)}`;
  // один склад или ни одного — сразу категории
  if (zones.length < 2) return landing({ head: cats.length ? head : `Всего ${nPos(summary.total)}`, action: all, body: tileGrid(...cats.map((c) => catTile(c, ''))) });
  const zoneItems = await Promise.all(zones.map(async (z) => {
    const one = await categories(z.id);
    const zc = one.items.filter((c) => c.id !== 'none');
    return card({ size: 'S', artCover: true, art: art(z.name), title: z.name, meta: nPos(one.total) + (zc.length ? ` · категорий ${zc.length}` : ''),
      expand: { title: 'Категории склада «' + z.name + '»',
        action: kitButton({ label: 'Весь склад →', kind: 'ghost', size: 'S', onClick: () => { setZone(z.id); open({ all: '1' }); } }),
        body: zc.length ? tileGrid(...zc.map((c) => catTile(c, z.id))) : hint(one.total ? 'В наличии только позиции без категории.' : 'В этой зоне пока нет позиций в наличии.') } });
  }));
  return landing({ head, action: all, body: tileGrid(...zoneItems) });
}

export const stock = {
  id: 'stock',
  title: 'Остатки',
  newTitle: 'Новая позиция склада',
  entityType: 'Material',
  historyLabels: { 'stock.item.created': 'Создана', 'stock.item.updated': 'Изменена', 'stock.item.deleted': 'Удалена', 'stock.item.restored': 'Восстановлена', 'stock.item.moved': 'Движение по складу' },
  get: (id) => api(`/stock/items/${id}`, { fresh: true }),

  list: {
    path: '/stock/items',
    // левая панель (NAV F2): поиск → категории → состояние → признаки «тип / резьба / длина / стандарт»; выбранное уходит словами поиска
    sidebar: true,
    rememberFiltersOpen: false,
    catalogueInPanel: true,
    chipsTop: true, // СКФ.2: «Состояние» — строкой над таблицей
    toolbarExtra: () => facetFilter({ categoryKey: 'categoryId', inline: true, catalogue: true, guideNext: true,
      onChange: next => {
        const { galleryType } = current().params;
        patch({ ...next, galleryType: parseFt(next.ft).type === galleryType ? galleryType : undefined });
      },
      loadItems: (zoneId, P) => (P.held === '1' ? heldStockList : catalogueStockList)(zoneId) }),
    extraKeys: ['ft', 'all', 'held', 'galleryType'],
    countExtraFilters: P => Object.keys(parseFt(P.ft)).length + Number(!!P.held),
    // первая страница — плитки категорий с рисунками (как «Продукция» и «Каталог номенклатуры»); галерея — карточки позиций с фото
    gallery: { limit: 100, card: (r) => ({ pic: r.photos?.[0] ? PREFIX + (r.photos[0].thumb || r.photos[0].url) : null, title: stockPositionName(r), meta: [r.categoryName, stockPositionCode(r)].filter(Boolean).join(' · '), price: `${qty(r.quantity)} ${unit(r)}` }) },
    landing: { when: showLanding, render: stockLanding },
    // priority=1: «заканчивается» и «в брони» — сверху (внутри групп — выбранный порядок)
    query: balanceQuery,
    export: 'admin',
    exportLimit: Infinity,
    bulk: { open: (ids, { done }) => openStockBulk({ ids, done }), extra: [stockOrderAction, stockDuplicateAction(), qrBulkAction('S')] },
    headActions: () => [kitButton({ label: 'Выдать материалы', kind: 'primary', onClick: openStockIssue }), stockActions()],
    moreActions: stockMore,
    top: stockTop,
    sortDefault: 'name',
    sortFor: P => ({ pipe: 'sectionSize', sheet: 'sheetSize', wood: 'woodSize' }[stockKind(P)] || 'name'),
    columnsFor: P => stockTableColumns(stockKind(P), pic, columnScope(P), parseFt(P.ft).type),
    rowClass: stockRowClass,
    createLabel: 'Новая позиция склада',
    searchPlaceholder: 'Название, размер, стандарт…',
    emptyText: 'На складе пока нет позиций.', emptyHint: 'Позиции появляются из прихода по заявке или кнопкой «Новая позиция склада» (категория, ед. изм., остаток).',
    filters: [
      { key: 'status', label: 'Состояние', type: 'chips',
        options: () => [
          { value: 'low', label: 'Ниже минимума' },
          { value: 'ordered', label: 'Ждут поставку' },
          { value: 'reserved', label: 'В брони' },
          { value: 'ok', label: 'В норме' },
        ],
        count: (resp, v) => resp.counts?.[v || 'all'],
      },
      { key: 'availability', label: 'Наличие', type: 'select', options: () => [{ value: 'in', label: 'В наличии' }, { value: 'none', label: 'Нет в наличии' }] },
      { key: 'categoryId', label: 'Категория', type: 'hidden' }, // выбирается списком «Категории» в левой панели
    ],
    // C266: подсказки над таблицей убраны — занимали место, смысл и так в чипах/кнопках строк
    hints: undefined,
    rowAction: (r) => {
      const actions = [];
      if (r.reservedQty > 0) actions.push({ label: 'Выдать', title: 'Выдать из брони', run: row => { openStockOp('fromres', row.id); return false; } });
      else if (Number(r.free ?? r.quantity) > 0) actions.push({ label: 'Забронировать', title: 'Забронировать под заказ', run: row => { openStockOp('reserve', row.id); return false; } });
      if (r.ordered > 0 && session.sees('requests')) actions.push({ label: 'Поставка', title: 'Открыть заявки по позиции', run: openSupply });
      return actions;
    },
    tiles: {
      key: 'categoryId', title: 'Категории',
      load: async () => {
        knownStockZones = await loadZones().catch(() => []);
        return (await api('/stock/categories', { query: catalogueStockQuery(zoneNow()) })).items.filter((c) => c.id !== 'none').map((c) => ({
          value: c.id, label: c.name, n: c.total,
          sub: h('span', null, c.low ? h('span', { class: 'warn' }, `к закупке ${c.low}`) : 'всё в норме', c.ordered ? ` · заказано ${c.ordered}` : null),
        }));
      },
    },
    columns: stockTableColumns('main', pic, []),
    card: {
      thumb: photoThumb,
      title: stockPositionName,
      sub: (r) => [r.categoryName, r.reservedQty ? `бронь ${qty(r.reservedQty)}` : '', stockPositionCode(r)].filter(Boolean).join(' · '),
      side: (r) => [h('b', { class: 'num' }, `${qty(r.quantity)} ${unit(r)}`), badge(STOCK_STATUS, r.status)],
    },
  },

  card: stockCard,
  form: {
    focusSaveError: true,
    fields: async (row, copyId = stockCopyId(), onUseExisting = useStockPosition, initial) => {
      const lk = await lookups().catch(() => ({ categories: [] }));
      const [ps, metal] = await Promise.all([passportSpecField(row), metalFields(lk.categories)]);
      const namesOpen = !!(row?.fullName || row?.invoiceName);
      const stockOpen = !!(row?.weightG || row?.minQuantity);
      return [
        // C022: воронка — сначала категория и ед., затем названия; металл только у трубы/листа
        { section: 'Что за позиция', tone: 'main', fixed: true },
        { key: 'categoryName', label: 'Категория', type: 'combo', required: !row, options: lk.categories.map((c) => c.name), max: 100 },
        { key: 'unit', label: 'Ед. изм.', type: 'combo', required: true, options: unitList(lk), max: 30 },
        ...stockCreateName(row ? null : onUseExisting, initial),
        { key: 'article', label: 'Артикул номенклатуры', max: 100, span: 1, hint: 'Общий артикул позиции. Артикулы поставщиков хранятся в прайсах.' },
        { section: 'Ещё названия', tone: 'info', collapsed: !namesOpen },
        { key: 'fullName', label: 'Длинное название', max: 500, span: 3, hint: 'Для документов и паспорта. Пусто — берётся короткое' },
        { key: 'invoiceName', label: 'Название в счёте', max: 500, span: 3, hint: 'Как пишет поставщик — поиск найдёт позицию и по нему' },
        ...(row || copyId ? [] : [{ section: 'Начальный остаток', tone: 'info', fixed: true },
          { key: 'initial', type: 'widget', label: '', wide: true,
            widget: () => {
              const host = h('div');
              const q = h('input', { inputmode: 'decimal', placeholder: '0' });
              let wc = weightCount({ qtyInput: q, unit: 'шт', label: 'Количество' });
              host.append(wc.el);
              const api = {
                el: host,
                get value() { return JSON.stringify(wc.get()); },
                set value(_) { /* только ввод */ },
                setUnit(u) { wc = weightCount({ qtyInput: q, unit: u || 'шт', label: 'Количество' }); host.replaceChildren(wc.el); },
              };
              return api;
            },
            mount: (f) => {
              const sync = () => f.input('initial')?.setUnit?.(f.get('unit') || 'шт');
              f.on('unit', sync); sync();
            } }]),
        ...metal,
        { section: 'Фото и примечание', tone: 'main' },
        { key: 'photos', label: 'Фото', type: 'photos' },
        { key: 'notes', label: 'Примечание', type: 'textarea', wide: true },
        { section: 'Склад', tone: 'info', collapsed: !stockOpen },
        { key: 'minQuantity', label: 'Минимальный остаток', type: 'number', min: 0, hint: 'Станет меньше — позиция попадёт в «К закупке»' },
        { key: 'weightG', label: 'Вес 1 шт., г', type: 'number', min: 0, hint: 'Для счёта по весу: штуки = вес партии ÷ вес 1 шт.' },
        ...(ps ? [{ section: 'Для паспорта', tone: 'neutral' }, ps] : []),
      ];
    },
    initial: async (copyId = stockCopyId()) => {
      if (copyId) {
        const r = await api('/stock/items/' + encodeURIComponent(copyId));
        return { name: r.name.slice(0, 292) + ' (копия)', categoryName: r.categoryName, unit: r.unit, fullName: r.fullName, invoiceName: r.invoiceName,
          assortment: r.assortment, materialGrade: r.materialGrade, ...metalInitial(r, { copy: true }),
          minQuantity: r.minQuantity, weightG: r.weightG, notes: r.notes };
      }
      const fromReq = requestFromHash();
      const fromCat = catalogFromHash();
      const context = current().params;
      return { unit: context.unit || 'шт', categoryName: context.categoryName || '', photos: [], name: fromReq.name || fromCat.name || '' };
    },
    toInitial: (r) => ({ ...r, article: r.supplierArticle || '', ...metalInitial(r), weightG: r.weightG ?? null, photos: r.photos || [] }),
    toBody: (v, row) => {
      const b = { photoIds: v.photos || [], name: v.name, fullName: v.fullName || '', invoiceName: v.invoiceName || '', unit: v.unit || 'шт', categoryName: v.categoryName || '', notes: v.notes || '' };
      if (v.article) b.article = v.article;
      // пустое поле = стереть значение (В.7): null уходит на сервер, мин. остаток станет 0
      b.minQuantity = v.minQuantity;
      b.weightG = v.weightG; // НО: вес 1 шт. в граммах (сервер хранит кг)
      if (v.initial) b.initial = v.initial;
      if (v.passportSpec) b.passportSpec = v.passportSpec;
      const wasKind = row ? (row.metal || metalKindUi(row.categoryName, row.unit)) : null;
      return { ...b, ...metalBody(v, { wasKind, previous: row }) };
    },
    create: async (body, copying = Boolean(stockCopyId()), { linkSource = true } = {}) => {
      const { photoIds, initial, ...rest } = body;
      let r = await api('/stock/items', { method: 'POST', query: { createOnly: 1 }, body: rest });
      if (!r?.id) throw new Error('Создание позиции не подтверждено. Проверьте её через поиск.');
      // начальный остаток — штуками или по весу (НО.2): приход в штуках, расчёт — в примечании
      if (!copying && (initial?.byWeight || initial?.qty > 0)) {
        try { r = await api(`/stock/items/${r.id}/move`, { method: 'POST', body: { type: 'in', qty: initial.qty || 1, note: 'Ввод начального остатка', clientUid: newUid(), ...(initial.byWeight ? { byWeight: initial.byWeight } : {}) } }); }
        catch (e) { toast(`Позиция создана. Не удалось подтвердить начальный остаток: ${errText(e)}. Сверьте движения позиции перед ручной приёмкой.`, { error: true }); }
      }
      for (const photoId of photoIds || []) {
        try { r = await api(`/stock/items/${r.id}/photos`, { method: 'POST', body: { photoId } }); }
        catch (e) { toast(`Позиция создана, но фото не прикрепилось: ${errText(e)}. Добавьте фото в карточке.`, { error: true }); break; }
      }
      lookups.reset();
      const fromReq = linkSource && !copying && requestFromHash().id; // создано по заявке кладовщика — закрываем её
      if (fromReq) await closeRequest(fromReq, 'done', r.id).catch(() => toast('Позиция создана, но заявка осталась открытой — отклоните или закройте её в списке', { error: true }));
      const fromCat = linkSource && !copying && catalogFromHash().id; // C009: из каталога — связать и вернуться, без второго «того же» имени
      if (fromCat) {
        try {
          await linkSupplierOffer(fromCat, r.id);
        } catch (e) {
          toast(`Позиция создана, но связь с каталогом не записалась: ${errText(e)}. Откройте строку каталога и выберите её вручную.`, { error: true });
        }
      }
      return r;
    },
    update: async (id, body) => {
      const { photoIds, passportSpec, ...rest } = body;
      let r = await api(`/stock/items/${id}`, { method: 'PATCH', body: rest });
      // Основные данные уже записаны; сбой паспорта оставляет форму с текстами для повторного сохранения.
      try { await savePassportSpec(id, passportSpec); }
      catch (e) { throw new Error(`Основные данные сохранены. Блок «Для паспорта» не записался: ${errText(e)} Повторите сохранение.`, { cause: e }); }
      try {
        const have = new Set((r.photos || []).map((p) => p.id));
        for (const photoId of photoIds || []) if (!have.has(photoId)) r = await api(`/stock/items/${id}/photos`, { method: 'POST', body: { photoId } });
        for (const p of have) if (photoIds && !photoIds.includes(p)) r = await api(`/stock/items/${id}/photos/${p}`, { method: 'DELETE' });
        if (photoIds?.[0] && r.photos?.[0]?.id !== photoIds[0]) r = await api(`/stock/items/${id}/photos/${photoIds[0]}/main`, { method: 'PUT' }); // ★ в форме
      } catch (e) { toast(`Название сохранено. Фото не обновились: ${errText(e)}. Добавьте фото в карточке.`, { error: true }); }
      lookups.reset(); return r;
    },
  },

  remove: { password: true,
    blocked: (r) => (r.quantity > 0 ? `Нельзя удалить: на складе ${qty(r.quantity)} ${unit(r)}. Сначала спишите или сделайте инвентаризацию до 0.`
      : r.reservedQty > 0 ? 'Нельзя удалить: по позиции есть бронь. Сначала снимите её.' : null),
    text: (r) => `Удалить позицию «${r.name}»?`,
    run: (r) => api(`/stock/items/${r.id}`, { method: 'DELETE' }),
    restore: (r) => api(`/stock/items/${r.id}/restore`, { method: 'POST' }),
  },

  searchRow: (r) => ({ title: stockPositionName(r), sub: [stockPositionCode(r), r.categoryName, `${qty(r.quantity)} ${unit(r)}`].filter(Boolean).join(' · '), side: badge(STOCK_STATUS, r.status) }),
  open: (id) => go('stock', { open: id }),
};

