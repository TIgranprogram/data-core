import { readCart, storeCart, freezeCart, unconfirmedCarts } from './request-cart-drafts.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { normSearch } from '../core/facets.js';
import { parseNum } from '../core/format.js';
import { bulkLines, exportCart } from './request-cart-output.js';
import { groupBySupplier, supplierGroup } from './request-supplier-groups.js';
import { basketsPath, serializeBasket, toFormation } from './request-baskets.js';
import { discardPendingFromBrowser, requestCartSection } from './request-cart-section.js';
import { saveCatalogPipeLength } from './request-cart-save-length.js';
import { catalogRows, metalArt, opensMetalList, pipeArt, UNCATEGORIZED } from './request-cart-catalog.js';
import { canCountPipe, hasPipeOrder, orderLineKey, pipeDescription, pipeInputs, pipeOrder, restorePipeDraft } from './request-cart-pipe-input.js';
import { groupPipeVariants, pipeFamilyKey, pipeVariantView, uniquePurchaseRows } from './request-cart-pipe-variants.js';
import { purchaseSignals } from './request-cart-open-orders.js';
import { actions, badge, button, card, catalogShelves, catArt, empty, field, hint, searchBox, select, stack, table, textInput, tileGrid, toast, toastError, typeArt } from '../ui/kit/index.js';

const CAP = 200;
const PAGE = 30;
const MIN = 0.000001;
const shelves = [
  ['Металлопрокат', /труб|лист|металл|прокат|швеллер|балк|арматур|уголок/i],
  ['Крепёж и комплектующие', /креп|метиз|фурнит|комплект|подшип/i],
  ['Расходники и материалы', /расход|краск|хими|древ|пиломат|пласт|электр|резин|упаков/i],
];
const storageKey = () => 'dc-requestcart:' + (session.user?.id || session.user?._id || 'local');

const numberOf = value => {
  if (typeof value !== 'number' && !/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(String(value ?? '').replace(/\s/g, ''))) return null;
  const n = parseNum(value);
  return Number.isFinite(n) && n >= MIN ? n : null;
};
const newUid = () => globalThis.crypto?.randomUUID?.() || Array.from(
  globalThis.crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0'),
).join('');
const quantityWithUnit = (input, unit) => input ? actions(input, h('span', { 'aria-hidden': 'true' }, unit)) : '—';
const rowButton = (label, row, onClick, disabled = false) => {
  const name = label + ': ' + row.name;
  const el = button({ label, title: name, size: 'S', onClick, disabled });
  el.setAttribute('aria-label', name);
  return el;
};

function makeForm(items, key, draft, catalogError, demo = false, basket = null, ctx = null) {
  let catalog = catalogRows(items);
  if (!basket) restorePipeDraft(draft, catalog, numberOf);
  const supplierByMaterial = new Map(items.map(item => [String(item.materialId || item.id), {
    supplierId: item.supplierId || null, supplierName: item.supplierName || '',
  }]));
  const supplierFor = row => supplierByMaterial.get(row.materialId) || {};
  if (!draft.pending) for (const row of draft.rows) {
    if (!Object.hasOwn(row, 'supplierId')) Object.assign(row, supplierFor(row));
  }
  let inCart = Boolean(basket || draft.pending || draft.rows.length);
  let changed = false, sharing = false;
  let category = demo ? 'Трубы' : '', type = demo ? 'Прямоугольные трубы' : null, query = '', page = 0, bindSave;
  let sort = 'name', filters = {};
  const entered = new Map();
  const chosenVariant = new Map();
  let openFamily = null;
  const el = h('div');
  const actionBar = h('div');
  const feedback = h('div', { role: 'status' });
  const body = h('div');
  el.append(stack(demo ? hint('Демонстрационный пример · бронь и заказ условные') : null, actionBar, feedback, body));
  const valid = () => !!draft.rows.length && draft.rows.every(row => {
    const qty = numberOf(row.qty);
    return qty != null && (draft.pending || !hasPipeOrder(row) || pipeOrder(row, qty)?.[row.pipe.unitMode] === qty);
  });
  const saveState = () => {
    if (demo) { bindSave?.(false, 'Просмотр примера'); return; }
    if (inCart) bindSave?.(!sharing && (valid() || (!!basket && !draft.rows.length)), basket ? 'Сохранить корзину' : draft.pending ? 'Повторить отправку' : 'Создать заявки');
    else bindSave?.(!sharing, 'Корзина (' + draft.rows.length + ')', toggle);
  };
  const persist = () => { changed = true; if (!basket) storeCart(key, draft); };
  const toggle = () => {
    if (inCart && draft.pending) draft = readCart(key);
    feedback.replaceChildren(); inCart = !inCart; paint();
  };
  const position = row => stack(h('strong', null, row.name),
    row.pipe ? pipeDescription(row) : row.article ? hint('Арт. ' + row.article) : null);
  const compare = (a, b) => String(a).localeCompare(String(b), 'ru', { numeric: true });
  const groupRows = () => catalog.filter(row => row.category === category);
  const typeRows = () => groupRows().filter(row => !type || row.type === type);
  const matchesQuery = row => normSearch(query).split(/\s+/).every(part =>
    normSearch([row.name, row.article, row.category, row.type, row.size, row.grade,
      (opensMetalList(row.category) || row.pipe || row.category === 'Листы') ? 'Металлопрокат' : '',
      ...(row.pipe?.sourceMaterials || []).map(source => source.name + ' ' + (source.article || ''))].filter(Boolean).join(' ')).includes(part));
  const facetValue = (row, key) => key === 'material' ? row.pipe?.material : row[key];
  const filterRows = () => {
    return typeRows().filter(row =>
      matchesQuery(row) &&
      Object.entries(filters).every(([key, value]) => !value || (key === 'availability'
        ? (Number(row.quantity) > 0) === (value === 'in') : String(facetValue(row, key)) === value)))
      .sort((a, b) => {
        if (sort === 'size') return compare(a.size == null ? '\uffff' : a.size, b.size == null ? '\uffff' : b.size) || compare(a.name, b.name);
        if (sort === 'thickness') return (a.thickness ?? Infinity) - (b.thickness ?? Infinity) || compare(a.name, b.name);
        if (sort === 'stock') return (Number(b.quantity) || 0) - (Number(a.quantity) || 0) || compare(a.name, b.name);
        return sort === '-name' ? compare(b.name, a.name) : compare(a.name, b.name);
      });
  };
  const clear = () => { query = ''; page = 0; sort = 'name'; filters = {}; };
  const choose = (nextCategory, nextType) => {
    category = nextCategory; type = nextType; page = 0; sort = 'name'; filters = {}; feedback.replaceChildren(); paint();
  };
  function tiles(rows, key, onPick) {
    const counts = new Map();
    for (const row of uniquePurchaseRows(rows)) counts.set(row[key], (counts.get(row[key]) || 0) + 1);
    const makeTile = ([label, count]) => {
      const art = h('span', { 'aria-hidden': 'true' });
      if (key === 'category' && metalArt.has(label)) {
        art.append(h('img', { src: new URL('../ui/catalog-art/' + metalArt.get(label) + '.webp', import.meta.url).href, alt: '' }));
      } else if (key === 'category' || category === 'Листы') {
        art.innerHTML = catArt(key === 'category' ? label : category);
      } else if (category === 'Трубы' && pipeArt.has(label)) {
        art.append(h('img', { src: new URL('../ui/catalog-art/' + pipeArt.get(label) + '.webp', import.meta.url).href, alt: '' }));
      } else {
        art.innerHTML = typeArt(label, category);
      }
      return card({ size: 'S', artCover: true, art, title: label, meta: 'Позиций: ' + count, onClick: () => onPick(label) });
    };
    const sorted = [...counts].sort(([a], [b]) => compare(a, b));
    if (key !== 'category') return tileGrid({ compact: true }, ...sorted.map(makeTile));
    const groups = new Map();
    for (const entry of sorted) {
      const shelf = opensMetalList(entry[0]) ? 'Металлопрокат' : shelves.find(([, pattern]) => pattern.test(entry[0]))?.[0] || 'Другие категории';
      if (!groups.has(shelf)) groups.set(shelf, []);
      groups.get(shelf).push(entry);
    }
    return catalogShelves([...shelves.map(([title]) => title), 'Другие категории']
      .filter(title => groups.has(title)).map(title => [title, groups.get(title).map(makeTile)]));
  }

  const catalogTable = h('div');
  catalogTable.addEventListener('click', event => {
    if (event.target.closest('button, input, select, textarea, label, a, .field')) return;
    event.target.closest('tr')?.querySelector('.k-pipe-disclosure')?.click();
  });
  function paintCatalog(focusTarget) {
    const filtered = filterRows();
    let nextFocus;
    const isPipe = category === 'Трубы';
    const groups = isPipe ? groupPipeVariants(filtered, sort) : filtered.map(row => [row]);
    const showOtherUnit = isPipe && filtered.some(row => !row.pipe.unitMode);
    const columns = isPipe ? ['Сортамент', 'Материал', 'Штуки', 'Метры', ...(showOtherUnit ? ['Количество'] : []), 'Действие']
      : ['Наименование', 'Ед.', 'Количество', 'Действие'];
    const pages = Math.max(1, Math.ceil(groups.length / PAGE));
    page = Math.min(page, pages - 1);
    catalogTable.replaceChildren(catalogError ? empty({ title: 'Каталог не загрузился', hint: 'Закройте панель и откройте её ещё раз.' }) : filtered.length ? table({
      label: 'Товары каталога', cls: isPipe ? 'k-pipe-table' : 'k-cart-review',
      columns: columns.map(label => ({ label })),
      rows: groups.slice(page * PAGE, (page + 1) * PAGE).flatMap(variants => {
        const family = isPipe && pipeFamilyKey(variants[0]);
        const row = variants.find(item => item.materialId === chosenVariant.get(family)) || variants[0];
        const signals = purchaseSignals(variants).map(text => text.startsWith('Оплачено,') ? badge(text, 'ok') : hint(text));
        const selected = h('div');
        const showSelected = () => {
          const count = draft.rows.filter(line => line.materialId === row.materialId).reduce((sum, line) => sum + (numberOf(line.qty) || 0), 0);
          selected.replaceChildren(...(count > 0 ? [hint(`В корзине: ${count.toLocaleString('ru-RU', { maximumFractionDigits: 15 })} ${row.unit || ''}`)] : []));
        };
        const editLength = () => { openFamily = family; paintCatalog({ family, edit: true }); };
        const add = () => {
          if (demo || draft.pending) return;
          const qty = pair ? pair.quantity() : numberOf(input.value);
          if (qty == null && pair?.length && !pair.lengthM()) { toast('Укажите длину для пересчёта между штуками и метрами', { error: true }); editLength(); return; }
          if (qty == null) { toast('Укажите положительное количество', { error: true }); (pair?.pieces || input).focus(); return; }
          const orderRow = { ...row, ...supplierFor(row), ...(pair?.lengthM() && pair.length ? { orderLengthM: pair.lengthM() } : {}) };
          const same = draft.rows.find(item => orderLineKey(item) === orderLineKey(orderRow));
          if (!same && draft.rows.length >= CAP) { toast('В корзине может быть не больше 200 позиций', { error: true }); return; }
          if (same) {
            const previous = numberOf(same.qty);
            if (previous == null) { toast('Поправьте количество этой позиции в корзине', { error: true }); return; }
            const sum = previous + qty;
            if (!Number.isFinite(sum)) { toast('Количество слишком большое', { error: true }); return; }
            same.qty = Number(sum.toPrecision(15));
          } else draft.rows.push({ ...orderRow, qty });
          persist();
          paintBar();
          showSelected();
          feedback.replaceChildren(hint(`Добавлено: ${row.name} · ${supplierGroup(same || orderRow).label} · позиций в корзине: ${draft.rows.length}`));
        };
        const pair = canCountPipe(row) ? pipeInputs(row, { typed: entered.get(row.materialId),
          onChange: (_qty, _length, typed) => entered.set(row.materialId, typed), onEnter: add }) : null;
        const input = pair ? null : textInput({ label: undefined, placeholder: '1', inputmode: 'decimal', short: true,
          value: entered.get(row.materialId) ?? '1', onInput: v => entered.set(row.materialId, v), onEnter: add });
        input?.input.setAttribute('aria-label', 'Количество: ' + row.name);
        showSelected();
        if (row.pipe) {
          const expanded = openFamily === family;
          const saveLength = pair?.length && !demo && session.canEdit ? button({ label: 'Сохранить длину в позиции', size: 'S', onClick: async () => {
            const metres = pair.lengthM();
            if (!metres) { toast('Укажите длину хлыста', { error: true }); pair.length.focus(); return; }
            try {
              await saveCatalogPipeLength(row.materialId, metres);
              const source = items.find(item => String(item.materialId || item.id) === row.materialId);
              source.dims = { ...source.dims, length: Number((metres * 1000).toPrecision(15)) };
              catalog = catalogRows(items);
              const updated = catalog.find(item => item.pipe?.sourceMaterials.some(source => source.materialId === row.materialId));
              if (updated) chosenVariant.set(pipeFamilyKey(updated), updated.materialId);
              feedback.replaceChildren(hint('Длина сохранена в позиции: ' + metres.toLocaleString('ru-RU') + ' м'));
              paintCatalog({ family: updated && pipeFamilyKey(updated), length: false });
            } catch (error) {
              feedback.replaceChildren(hint(error.message || 'Не удалось сохранить длину', 'warn'));
              if (pair.length.input.isConnected) pair.length.focus();
            }
          } }) : null;
          const { trigger, detail, length } = pipeVariantView(variants, row, { expanded, colspan: columns.length,
            signals: [...signals, selected],
            editor: pair?.length ? actions(pair.length.el, saveLength) : null,
            toggle: () => {
              openFamily = expanded ? null : family;
              paintCatalog({ family, length: false });
            },
            pick: id => { chosenVariant.set(family, id); paintCatalog({ family, length: true }); } });
          if (focusTarget?.family === family) nextFocus = focusTarget.edit ? pair?.length?.input : focusTarget.length ? length : trigger;
          const line = { cells: [trigger, row.pipe.material,
            quantityWithUnit(pair?.pieces.el ?? (row.pipe.unitMode === 'pieces' ? input.el : null), 'шт'),
            quantityWithUnit(pair?.metres.el ?? (row.pipe.unitMode === 'metres' ? input.el : null), 'м'),
            ...(showOtherUnit ? [row.pipe.unitMode ? '—' : stack(input.el, hint('Единица: ' + (row.unit || '—')))] : []),
            demo ? button({ label: 'В корзину', disabled: true }) : rowButton('В корзину', row, add, !!draft.pending)] };
          return detail ? [line, detail] : [line];
        }
        return { cells: [stack(position(row), ...signals, selected), row.unit || '—', input.el, rowButton('В корзину', row, add, !!draft.pending)] };
      }),
    }) : empty({ title: 'Ничего не найдено', hint: 'Измените запрос или выберите другую категорию.' }),
    pages > 1 ? actions(
      button({ label: 'Назад', disabled: page === 0, onClick: () => { page--; paintCatalog(); } }),
      hint('Страница ' + (page + 1) + ' из ' + pages),
      button({ label: 'Дальше', disabled: page >= pages - 1, onClick: () => { page++; paintCatalog(); } }),
    ) : null);
    nextFocus?.focus({ preventScroll: true });
  }

  function paintBar() {
    actionBar.replaceChildren(actions(
      inCart ? button({ label: 'К каталогу', disabled: sharing, onClick: toggle }) : null,
      inCart && !draft.pending && !basket && !demo ? button({ label: 'Сохранить на доске', disabled: sharing || !valid(), onClick: saveShared }) : null,
      inCart && draft.pending && !demo ? button({ label: 'Убрать из списка', kind: 'ghost', disabled: sharing, onClick: async () => { if (await discardPendingFromBrowser(key, draft.pending.clientUid)) toggle(); } }) : null,
      inCart ? button({ label: 'Скачать Excel', disabled: !valid(), onClick: () => exportCart(draft.rows, numberOf) }) : null,
    ));
    const waiting = demo || basket ? [] : unconfirmedCarts(key).filter(cart => cart.pending.clientUid !== draft.pending?.clientUid);
    for (const [i, cart] of waiting.entries()) actionBar.append(button({
      label: 'Проверить отправку' + (waiting.length > 1 ? ' №' + (i + 1) : '') + ' (' + cart.pending.items.length + ')',
      onClick: () => { draft = cart; inCart = true; feedback.replaceChildren(); paint(); },
    }));
    actionBar.hidden = !inCart && !waiting.length;
    saveState();
  }

  async function saveShared() {
    if (sharing || !valid() || draft.pending || basket) return;
    sharing = true;
    const controls = [...body.querySelectorAll('button,input,select')].filter(el => !el.disabled);
    controls.forEach(el => { el.disabled = true; });
    paintBar();
    try {
      const rows = serializeBasket(draft.rows, numberOf);
      const snapshot = JSON.stringify(rows);
      if (draft.shareAttempt?.snapshot !== snapshot) {
        draft.shareAttempt = { snapshot, clientUid: crypto.randomUUID() };
        persist();
      }
      const saved = await api(basketsPath, { method: 'POST', body: { rows, clientUid: draft.shareAttempt.clientUid } });
      if (!saved?.id) throw new Error('Сервер не подтвердил сохранение корзины');
    } catch (e) {
      sharing = false;
      paintBar();
      toastError(e, 'сохранить корзину');
      return;
    } finally { sharing = false; controls.forEach(el => { el.disabled = false; }); }
    // Маршрутизатор не закрывает занятую панель. После подтверждения
    // сразу очищаем ещё и форму, а не только локальное хранилище.
    draft = { rows: [], pending: null };
    storeCart(key, draft);
    paint();
    toast('Корзина сохранена в «Формировать»');
    ctx?.changed();
    toFormation();
  }

  function paint() {
    paintBar();
    if (!inCart) {
      const back = category ? actions(button({ label: 'Все категории', onClick: () => choose('', null) }),
        type !== null && category !== UNCATEGORIZED && !opensMetalList(category) ? button({ label: 'Подкатегории: ' + category, onClick: () => choose(category, null) }) : null) : null;
      if (catalogError || !catalog.length) {
        body.replaceChildren(empty({ title: catalogError ? 'Каталог не загрузился' : 'В каталоге пока нет позиций' }));
        return;
      }
      const navigation = h('div');
      const centeredSearch = searchBox({ centered: true, label: 'Поиск по каталогу', placeholder: 'Название или артикул', value: query,
        onSearch: value => { query = value; page = 0; if (!category || type === null) paintTiles(); else paintCatalog(); } }).el;
      const paintTiles = () => {
        const found = (category ? groupRows() : catalog).filter(matchesQuery);
        navigation.replaceChildren(found.length ? (category ? tiles(found, 'type', value => choose(category, value))
          : tiles(found, 'category', value => choose(value, value === UNCATEGORIZED || opensMetalList(value) ? '' : null))) : empty({ title: 'Ничего не найдено' }));
      };
      if (!category || type === null) {
        body.replaceChildren(stack(centeredSearch, back, h('h2', null, category || 'Категории номенклатуры'), navigation,
          category ? actions(button({ label: 'Все позиции категории', onClick: () => choose(category, '') })) : null));
        paintTiles();
        return;
      }
      const rows = typeRows();
      const facet = (key, label) => {
        const values = [...new Set(rows.map(row => facetValue(row, key)).filter(v => v != null && v !== '').map(String))].sort(compare);
        return (values.length > 1 || (key === 'material' && values.length)) ? field(label, select({ label, value: filters[key] || '', options: [['', 'Все'], ...values.map(v => [v, v])],
          onChange: value => { filters[key] = value; page = 0; paintCatalog(); } })) : null;
      };
      const sorting = [['name', 'Название А–Я'], ['-name', 'Название Я–А'],
        ...(rows.some(row => row.size) ? [['size', 'По сечению']] : []),
        ...(rows.some(row => row.thickness != null) ? [['thickness', 'По толщине']] : []),
        ...(rows.some(row => row.quantity != null) ? [['stock', 'По остатку']] : [])];
      body.replaceChildren(stack(
        centeredSearch, back, h('h2', null, [category, type].filter(Boolean).join(' → ')),
        actions(
          opensMetalList(category) ? facet('type', 'Вид') : null,
          category === 'Трубы' ? facet('material', 'Материал') : null, facet('unit', 'Единица'),
          facet('grade', 'Марка'), category === 'Трубы' ? null : facet('size', 'Сечение'), facet('thickness', 'Толщина, мм'),
          rows.some(row => row.quantity != null) ? field('Наличие', select({ label: 'Наличие', value: filters.availability || '',
            options: [['', 'Все'], ['in', 'Есть на складе'], ['out', 'Нет на складе']],
            onChange: value => { filters.availability = value; page = 0; paintCatalog(); } })) : null,
          field('Сортировка', select({ label: 'Сортировка', value: sort, options: sorting,
            onChange: value => { sort = value; page = 0; paintCatalog(); } })),
          button({ label: 'Сбросить фильтры', kind: 'ghost', onClick: () => { clear(); paint(); } }),
        ),
        catalogTable,
      ));
      paintCatalog();
      return;
    }
    const paired = row => canCountPipe(row) && (!draft.pending || hasPipeOrder(row));
    const hasPairs = draft.rows.some(paired);
    const nativeColumn = row => hasPairs && (row.unit === 'шт' || row.unit === 'м') ? row.unit : null;
    const hasOther = draft.rows.some(row => !paired(row) && !nativeColumn(row));
    const groups = groupBySupplier(draft.rows);
    body.replaceChildren(stack(
      draft.pending ? hint('Отправка ожидает подтверждения. Повторите её с теми же позициями или перейдите в каталог, чтобы собрать новую корзину.') : null,
      ...(groups.length ? groups.map(group => stack(h('h3', null, group.label), table({
        label: groups.length === 1 ? 'Корзина' : 'Корзина: ' + group.label, cls: 'k-cart-review',
        columns: ['Наименование', ...(hasPairs ? ['Штуки', 'Метры'] : []),
          ...(hasOther ? ['Количество'] : []), ...(draft.pending ? [] : ['Действие'])].map(label => ({ label })),
        rows: group.rows.map(row => {
          const pair = paired(row) ? pipeInputs(row, { quantity: row.qty, disabled: !!draft.pending,
            onChange: (value, length) => { row.qty = value; if (row.orderLengthM || !row.pipe.lengthM) row.orderLengthM = length; persist(); paintBar(); } }) : null;
          const input = pair ? null : textInput({ value: row.qty, short: true, inputmode: 'decimal', disabled: !!draft.pending,
            onInput: value => { row.qty = value; persist(); paintBar(); } });
          input?.input.setAttribute('aria-label', 'Количество: ' + row.name);
          const needsConfirmation = hasPipeOrder(row) && pair && !draft.pending && pair.quantity() !== numberOf(row.qty);
          const confirm = needsConfirmation ? button({ label: 'Округлить до целых труб', size: 'S', onClick: () => {
            const qty = pair.quantity();
            if (qty != null) { row.qty = qty; persist(); paint(); }
          } }) : null;
          return { cells: [pair?.length && !draft.pending ? stack(position(row), pair.length.el) : position(row),
            ...(hasPairs ? [pair?.pieces.el ?? (nativeColumn(row) === 'шт' ? input.el : ''),
              pair?.metres.el ?? (nativeColumn(row) === 'м' ? input.el : '')] : []),
            ...(hasOther ? [input && !nativeColumn(row) ? quantityWithUnit(input.el, row.unit || '') : ''] : []),
            ...(draft.pending ? [] : [actions(confirm, rowButton('Убрать', row, () => {
              draft.rows = draft.rows.filter(item => item !== row); persist(); paint();
            }))])] };
        }),
      }))) : [empty({ title: 'Корзина пуста', hint: 'Выберите позиции в каталоге.' })]),
      !draft.pending && !basket ? hint('Сохраните общую корзину на доске «Формировать» или создайте заявки сразу.') : null,
    ));
  }
  paint();

  return {
    el, busy: () => sharing, dirty: () => !!basket && changed,
    bindSave: fn => { bindSave = fn; saveState(); },
    onError: paint,
    read: () => {
      if (demo || !inCart || (!valid() && !(basket && !draft.rows.length))) return { errors: true };
      if (basket) return { values: { rows: serializeBasket(draft.rows, numberOf), revision: basket.revision } };
      if (!draft.pending) {
        const items = bulkLines(draft.rows, numberOf);
        if (items.some(item => item.note?.length > 2000 || !Number.isFinite(item.qty))) {
          toast('Разделите заказ: слишком много длин или слишком большое количество для одной позиции', { error: true });
          return { errors: true };
        }
        draft.pending = {
          clientUid: newUid(),
          items,
        };
        freezeCart(key, draft);
      }
      return { values: { request: draft.pending, key } };
    },
  };
}

export const requestCart = requestCartSection(makeForm, numberOf, storageKey);
