import { catalogHeader, catalogMaterialMatches, catalogPositionActions, refreshCatalogItems, openStockMaterial, regularCatalogLine, supplierPricesLink } from './request-catalog-position.js';
import { catalogSearch, catalogSearchEmpty, renderCatalogTiles } from './request-catalog-search.js';
import { readCart, storeCart, freezeCart, storageUnavailable, unconfirmedCarts } from './request-cart-drafts.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { parseNum, plural } from '../core/format.js';
import { bulkLines } from './request-cart-output.js';
import { createCartExcel } from './request-cart-excel.js';
import { supplierGroup } from './request-supplier-groups.js';
import { serializeBasket, toFormation } from './request-baskets.js';
import { saveCatalogBasket } from './request-basket-product.js';
import { basketEditorActions, discardPendingFromBrowser, linkedBasketDraft, requestCartSection } from './request-cart-section.js';
import { orderedBasketChanges } from './request-ordered-basket.js';
import { catalogSelection } from './request-cart-selection.js';
import { cartPickerSummary, cartPosition, cartReview, cartToolbar, quantityWithUnit, rowButton } from './request-cart-layout.js';
import { saveCatalogPipeLength } from './request-cart-save-length.js';
import { catalogRows, opensMetalList, UNCATEGORIZED } from './request-cart-catalog.js';
import { cartCatalogCascade, catalogFacetValue, catalogFilters, filteredCatalogRows } from './request-cart-filters.js';
import { canCountPipe, hasPipeOrder, orderLineKey, pipeInputs, pipeOrder, restorePipeDraft } from './request-cart-pipe-input.js';
import { groupPipeVariants, pipeFamilyKey, pipeVariantView } from './request-cart-pipe-variants.js';
import { purchaseSignals } from './request-cart-open-orders.js';
import { actions, badge, button, empty, hint, stack, table, textInput, toast, toastError } from '../ui/kit/index.js';
const CAP = 200;
const PAGE = 30;
const MIN = 0.000001;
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
function makeForm(standalone, items, key, draft, catalogError, demo = false, basket = null, ctx = null, suppliers = []) {
  let catalog = catalogRows(items);
  if (!basket) restorePipeDraft(draft, catalog, numberOf);
  const supplierFor = row => {
    if (basket?.orderedEditor) return { supplierId: basket.supplierId, supplierName: basket.supplierName };
    const saved = draft.rows.find(item => item.materialId === row.materialId && Object.hasOwn(item, 'supplierId'));
    const source = saved || items.find(item => String(item.materialId || item.id) === row.materialId);
    return source ? { supplierId: source.supplierId || null, supplierName: source.supplierName || '' } : {};
  };
  if (!draft.pending) for (const row of draft.rows) {
    if (!Object.hasOwn(row, 'supplierId')) Object.assign(row, supplierFor(row));
  }
  const { rows: linkedRows, collect: collectLinkedEdits } = linkedBasketDraft(basket, numberOf);
  const excel = createCartExcel({ currentRows: () => [...draft.rows, ...linkedRows.values()], numberOf,
    suppliers: basket ? suppliers : undefined, currentItems: () => catalogError ? null : items });
  let search = catalogSearch(items, linkedRows);
  let inCart = Boolean(basket || draft.pending || draft.rows.length);
  let changed = false, sharing = false;
  let category = demo ? 'Трубы' : '', type = demo ? 'Прямоугольные трубы' : null, query = '', page = 0, bindSave;
  let sort = 'name', filters = {}, allSearch = false;
  let updateProfileOptions = null;
  const cascade = cartCatalogCascade(() => { page = 0; paintCatalog(); });
  const entered = new Map();
  const chosenVariant = new Map();
  let openFamily = null, openPosition = null;
  const refreshCatalog = () => refreshCatalogItems(fresh => {
    catalog = catalogRows(items = fresh);
    search = catalogSearch(items, linkedRows);
    catalogError = null;
    if (cascade.prepare(groupRows(), search, category)) type = '';
    paint();
  }, error => feedback.replaceChildren(hint(error.message || 'Каталог не обновился', 'warn')));
  const el = h('div', { 'data-cart-basket': basket ? '' : null });
  const actionBar = h('div');
  const pickerSummary = basket ? cartPickerSummary(row => search.title(row)) : null;
  const feedback = h('div', { 'data-cart-feedback': '', role: 'status' });
  const body = h('div');
  el.append(stack(demo ? hint('Демонстрационный пример · бронь и заказ условные') : null, actionBar, feedback, body));
  const valid = () => (basket || !!draft.rows.length) &&
    (!basket?.orderedEditor || linkedRows.size + draft.rows.length > 0) && draft.rows.every(row => {
    const qty = numberOf(row.qty);
    return qty != null && (draft.pending || !hasPipeOrder(row) || pipeOrder(row, qty)?.[row.pipe.unitMode] === qty);
  });
  const saveState = () => {
    if (demo) { bindSave?.(false, 'Просмотр примера'); return; }
    if (inCart) bindSave?.(!sharing && (valid() && (!basket || changed) && !collectLinkedEdits().some(edit => edit.qty === null)), basket ? 'Сохранить корзину' : draft.pending ? 'Повторить отправку' : 'Создать заявки');
    else bindSave?.(!sharing, basket ? 'Готово' : 'Корзина (' + draft.rows.length + ')', toggle);
  };
  const persist = () => { changed = true; if (!basket) storeCart(key, draft); };
  const showStorageError = () => feedback.replaceChildren(hint(storageUnavailable, 'warn'));
  const toggle = () => {
    if (inCart && draft.pending) {
      const active = readCart(key);
      if (active.pending) {
        try { freezeCart(key, active); }
        catch { showStorageError(); return; }
      }
      draft = readCart(key);
    }
    feedback.replaceChildren(); inCart = !inCart; paint();
    if (basket) (inCart ? actionBar.querySelector('button') : body.querySelector('input[type=search]'))?.focus({ preventScroll: true });
  };
  const groupRows = () => catalog.filter(row => row.category === category);
  let pickedMaterial;
  const matchesQuery = row => pickedMaterial ? catalogMaterialMatches(row, pickedMaterial) : search.matches(row, query);
  const matchesFilters = (row, except = []) => Object.entries(filters).every(([key, value]) => except.includes(key) || !value || (key === 'availability'
    ? (Number(row.quantity) > 0) === (value === 'in') : String(catalogFacetValue(row, key)) === value));
  const setSearchScope = (all) => { allSearch = all; page = 0; paint(); };
  const nothingFound = () => catalogSearchEmpty(query, category && !allSearch ? () => setSearchScope(true) : null);
  const clear = () => { cascade.reset(); pickedMaterial = null; query = ''; page = 0; sort = 'name'; filters = {}; };
  const choose = (nextCategory, nextType) => {
    cascade.reset(); category = nextCategory; type = cascade.prepare(groupRows(), search, category) ? '' : nextType;
    pickedMaterial = null; allSearch = false; page = 0; sort = 'name'; filters = {}; feedback.replaceChildren(); paint();
  };
  function useExisting({ value, label }) {
    const row = catalog.find(item => catalogMaterialMatches(item, value));
    if (!row || row.materialId !== value) return openStockMaterial(value);
    pickedMaterial = value; query = label; category = row.category; type = ''; page = 0; allSearch = false; filters = {};
    cascade.reset(); cascade.prepare(groupRows(), search, category);
    if (row.pipe) chosenVariant.set(pipeFamilyKey(row), row.materialId);
    paint();
  }
  const catalogTable = h('div');
  catalogTable.addEventListener('click', event => {
    if (event.target.closest('button, input, select, textarea, label, a, .field')) return;
    event.target.closest('tr')?.querySelector('.k-pipe-disclosure, [data-catalog-disclosure]')?.click();
  });
  function paintCatalog(focusTarget) {
    const narrowed = !allSearch && cascade.select({ category, query, picked: pickedMaterial, availability: filters.availability,
      accepts: row => matchesFilters(row) && (!pickedMaterial || catalogMaterialMatches(row, pickedMaterial)) });
    const filtered = filteredCatalogRows({ search, rows: allSearch ? catalog : groupRows().filter(row => !type || row.type === type), category: allSearch ? '' : category,
      sort: allSearch ? 'name' : sort, matchesQuery, matchesFilters: allSearch ? () => true : matchesFilters, cascade: narrowed || null });
    updateProfileOptions?.(filtered.length);
    let nextFocus;
    const isPipe = allSearch ? filtered.length > 0 && filtered.every(row => row.pipe) : category === 'Трубы';
    const groups = isPipe ? groupPipeVariants(filtered, sort) : allSearch
      ? [...filtered.filter(row => !row.pipe).map(row => [row]), ...groupPipeVariants(filtered.filter(row => row.pipe), 'name')]
      : filtered.map(row => [row]);
    const showOtherUnit = isPipe && filtered.some(row => !row.pipe.unitMode);
    const columns = isPipe ? ['Сортамент', 'Материал', 'Штуки', 'Метры', ...(showOtherUnit ? ['Количество'] : []), 'Действие']
      : ['Наименование', 'Ед.', 'Количество', 'Действие'];
    const pages = Math.max(1, Math.ceil(groups.length / PAGE));
    page = Math.min(page, pages - 1);
    catalogTable.replaceChildren(catalogError ? empty({ title: 'Каталог не загрузился', hint: 'Закройте панель и откройте её ещё раз.' }) : filtered.length ? table({
      label: 'Товары каталога', cls: isPipe ? 'k-pipe-table' : ['Профили', 'Метизы'].includes(category)
        || filtered.every(row => row.category === 'Метизы') ? 'k-cart-review k-profile-catalog' : 'k-cart-review',
      columns: columns.map(label => ({ label })),
      rows: groups.slice(page * PAGE, (page + 1) * PAGE).flatMap(variants => {
        const family = variants[0].pipe ? pipeFamilyKey(variants[0]) : null;
        const row = variants.find(item => item.materialId === chosenVariant.get(family)) || variants[0];
        const signals = purchaseSignals(row.linkedIds && (!row.pipe || row.linkedPipeVariant) ? [] : variants).map(text => text.startsWith('Оплачено,') ? badge(text, 'ok') : hint(text));
        const editLength = () => { openFamily = family; paintCatalog({ family, edit: true }); };
        const add = () => {
          if (demo || draft.pending || row.variantOnly) return;
          const qty = pair ? pair.quantity() : numberOf(input.value);
          if (qty == null && pair?.length && !pair.lengthM()) { toast('Укажите длину для пересчёта между штуками и метрами', { error: true }); editLength(); return; }
          if (qty == null) { toast('Укажите положительное количество', { error: true }); (pair?.pieces || input).focus(); return; }
          const sourceRow = catalog.find(item => item.materialId === row.materialId) || row;
          const orderRow = { ...sourceRow, ...supplierFor(row), ...(pair?.lengthM() && pair.length ? { orderLengthM: pair.lengthM() } : {}) };
          const same = draft.rows.find(item => !item.rowId && orderLineKey(item) === orderLineKey(orderRow) && (item.supplierId || null) === (orderRow.supplierId || null));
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
          selection.refresh();
          selection.focus();
          feedback.replaceChildren(hint(`Добавлено · ${supplierGroup(same || orderRow).label}`));
        };
        let selection;
        const pair = !row.linkedPipeVariant && canCountPipe(row) ? pipeInputs(row, { typed: entered.get(row.catalogKey || row.materialId),
          onChange: (_qty, _length, typed) => { entered.set(row.catalogKey || row.materialId, typed); selection?.refresh(); }, onEnter: add }) : null;
        const input = pair ? null : textInput({ label: undefined, placeholder: '1', inputmode: 'decimal', short: true,
          value: entered.get(row.catalogKey || row.materialId) ?? '1', onInput: v => entered.set(row.catalogKey || row.materialId, v), onEnter: add });
        input?.input.setAttribute('aria-label', 'Количество: ' + row.name);
        const addButton = demo && row.pipe ? button({ label: 'В корзину', disabled: true }) : rowButton('В корзину', row, add, !!draft.pending);
        selection = catalogSelection({
          row, numberOf, draft, linkedRows, addButton, input: pair ? null : input, length: pair?.length ? pair.lengthM : null,
          editable: line => !demo && !draft.pending && !sharing && (!line.linked || session.canEdit && session.sees('requests')),
          changed: value => {
            if (!value && input && !pair) entered.delete(row.catalogKey || row.materialId);
            persist();
            paintBar();
            feedback.replaceChildren();
          },
        });
        const quick = () => demo ? null : catalogPositionActions(row, { alternatives: variants.length > 1 && !chosenVariant.has(family) ? variants : [row], refreshed: refreshCatalog, useExisting });
        const actionCell = stack(addButton, selection.el);
        actionCell.classList.add('k-cart-add-action');
        if (row.linkedPipeVariant) {
          const title = cartPosition(row, null);
          return { cells: isPipe ? [title, row.pipe.material, '—', '—', ...(showOtherUnit ? ['—'] : []), actionCell]
            : [title, row.unit, '—', actionCell] };
        }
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
            signals: expanded ? [...signals, quick()] : signals,
            editor: pair?.length ? actions(pair.length.el, saveLength) : null,
            toggle: () => {
              openFamily = expanded ? null : family;
              paintCatalog({ family, length: false });
            },
            pick: id => { chosenVariant.set(family, id); paintCatalog({ family, length: true }); } });
          if (focusTarget?.family === family) nextFocus = focusTarget.edit ? pair?.length?.input : focusTarget.length ? length : trigger;
          const pieces = quantityWithUnit(pair?.pieces.el ?? (row.pipe.unitMode === 'pieces' ? input.el : null), 'шт');
          const metres = quantityWithUnit(pair?.metres.el ?? (row.pipe.unitMode === 'metres' ? input.el : null), 'м');
          const line = { cells: isPipe ? [trigger, row.pipe.material, pieces, metres,
            ...(showOtherUnit ? [row.pipe.unitMode ? '—' : stack(input.el, hint('Единица: ' + (row.unit || '—')))] : []),
            actionCell] : [trigger, row.unit, pair ? stack(pieces, metres) : input.el, actionCell] };
          return detail ? [line, detail] : [line];
        }
        return regularCatalogLine(row, { openPosition, focusTarget, signals, input, actionCell, quick, columns,
          toggle: value => { openPosition = value; paintCatalog({ position: row.catalogKey || row.materialId }); },
          focus: el => { nextFocus = el; } });
      }),
    }) : nothingFound(),
    pages > 1 ? actions(
      button({ label: 'Назад', disabled: page === 0, onClick: () => { page--; paintCatalog(); } }),
      hint('Страница ' + (page + 1) + ' из ' + pages),
      button({ label: 'Дальше', disabled: page >= pages - 1, onClick: () => { page++; paintCatalog(); } }),
    ) : null);
    nextFocus?.focus({ preventScroll: true });
  }
  function paintBar() {
    saveState();
    if (!inCart && pickerSummary) return pickerSummary(actionBar, [...linkedRows.values(), ...draft.rows]);
    const cartActions = actions(
      inCart && !basket && !demo ? supplierPricesLink() : null,
      inCart && (basket && ctx || valid()) ? basketEditorActions(basket, ctx, numberOf, () => changed,
        () => ({ ...basket, rows: draft.rows, linkedRequests: [...linkedRows.values()] }), valid() ? () => excel.run(false) : null) : null,
      inCart && !draft.pending && !basket && !demo ? button({ label: 'Сохранить на доске', disabled: sharing || !valid(), onClick: saveShared }) : null,
      inCart && draft.pending && !demo ? button({ label: 'Убрать из списка', kind: 'ghost', disabled: sharing, onClick: async () => { if (await discardPendingFromBrowser(key, draft.pending.clientUid)) toggle(); } }) : null,
      inCart ? excel.button(!valid()) : null,
    );
    const count = draft.rows.length + linkedRows.size;
    const title = basket ? 'Позиции · ' + count : `Корзина · ${count} ${plural(count, 'позиция', 'позиции', 'позиций')}`;
    actionBar.replaceChildren(inCart ? cartToolbar(title,
      basket?.orderedEditor && !basket.orderedCanAdd ? null : button({ label: draft.pending ? 'К каталогу' : 'Добавить позицию', icon: draft.pending ? null : h('span', { 'aria-hidden': 'true' }, '+'),
        onClick: toggle, disabled: sharing }), cartActions) : null);
    const waiting = demo || basket ? [] : unconfirmedCarts(key).filter(cart => cart.pending.clientUid !== draft.pending?.clientUid);
    for (const [i, cart] of waiting.entries()) actionBar.append(button({
      label: 'Проверить отправку' + (waiting.length > 1 ? ' №' + (i + 1) : '') + ' (' + cart.pending.items.length + ')',
      onClick: () => { draft = cart; inCart = true; feedback.replaceChildren(); paint(); },
    }));
    actionBar.hidden = !inCart && !waiting.length;
  }
  async function saveShared() {
    if (sharing || !valid() || draft.pending || basket) return;
    sharing = true;
    const controls = [...body.querySelectorAll('button,input,select')].filter(el => !el.disabled);
    controls.forEach(el => { el.disabled = true; });
    paintBar();
    let submitted = false;
    try {
      const saved = await saveCatalogBasket(draft, serializeBasket(draft.rows, numberOf), persist);
      if (saved === undefined) { sharing = false; paintBar(); return; }
      if (!saved?.id) throw new Error('Сервер не подтвердил сохранение корзины');
      submitted = saved.state === 'submitted';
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
    toast(submitted ? 'Из этой корзины уже созданы заявки' : 'Корзина сохранена в «Формировать»');
    ctx?.changed();
    toFormation();
  }

  function paint() {
    updateProfileOptions = null;
    paintBar();
    if (!inCart) {
      const backButton = (label, onClick) => button({ label, onClick, cls: 'btn-gold', icon: h('span', { 'aria-hidden': 'true' }, '←') });
      const back = category ? actions(backButton('Все категории', () => choose('', null)),
        !cascade.active && type !== null && category !== UNCATEGORIZED && !opensMetalList(category) ? backButton('Подкатегории: ' + category, () => choose(category, null)) : null) : null;
      const location = allSearch ? 'Все категории' : [category, type].filter(Boolean).join(' → ');
      const header = catalogHeader({ title: basket ? ['Подбор позиций', location].filter(Boolean).join(' → ') : location || 'Категории номенклатуры',
        back: allSearch ? backButton('К категории', () => setSearchScope(false)) : back, query, blank: catalogError || !catalog.length, showPrices: !basket && !demo, allowCreate: standalone && !demo,
        category: category === UNCATEGORIZED ? '' : category, refresh: refreshCatalog, useExisting,
        onSearch: value => { pickedMaterial = null; query = value; page = 0; if (!allSearch && (!category || type === null)) paintTiles(); else paintCatalog(); } });
      if (catalogError || !catalog.length) {
        body.replaceChildren(stack(header, empty({ title: catalogError ? 'Каталог не загрузился' : 'В каталоге пока нет позиций' })));
        return;
      }
      const navigation = h('div');
      const paintTiles = () => renderCatalogTiles(navigation, category ? groupRows() : catalog, category, search, matchesQuery, choose, nothingFound);
      if (allSearch) { body.replaceChildren(stack(header, catalogTable)); paintCatalog(); return; }
      if (!category || type === null) {
        body.replaceChildren(stack(header, navigation,
          category ? actions(button({ label: 'Все позиции категории', onClick: () => choose(category, '') })) : null));
        paintTiles();
        return;
      }
      const controls = catalogFilters({ cascade: cascade.active, category, rows: groupRows().filter(row => !type || row.type === type), values: filters, sort,
        matchesQuery: row => search.variants(row).some(matchesQuery), matchesFilters,
        changeFilter: (key, value) => { filters[key] = value; page = 0; paintCatalog(); },
        changeSort: value => { sort = value; page = 0; paintCatalog(); },
        clear: () => { clear(); paint(); body.querySelector('.k-catalog-clear')?.focus(); },
      });
      updateProfileOptions = controls.refresh;
      const facets = cascade.active ? stack(cascade.control.quick, cascade.control.el) : null;
      body.replaceChildren(stack(header, facets, controls.el, controls.status, catalogTable));
      paintCatalog();
      return;
    }
    const removeRows = rows => {
      for (const row of rows) if (row.linked) linkedRows.delete(row.id);
      if (cascade.active) cascade.prepare(groupRows(), search, category);
      draft.rows = draft.rows.filter(item => !rows.includes(item));
      persist(); paint();
    };
    body.replaceChildren(stack(
      draft.pending ? hint('Отправка ожидает подтверждения. Повторите её или уберите из списка.') : null,
      cartReview([...draft.rows, ...linkedRows.values()], {
        canEditLinked: session.canEdit && session.sees('requests'),
        showNotes: basket?.fullDraft === true,
        pending: draft.pending, numberOf, persist: () => { persist(); paintBar(); }, repaint: paint,
        suppliers: basket && !basket.orderedEditor ? suppliers : undefined, catalogItems: items,
        assignSupplier: (rows, supplier) => {
          for (const row of rows) {
            row.supplierId = supplier?.id ?? null;
            row.supplierName = supplier?.label || '';
          }
          persist(); paint();
          body.querySelector('#' + CSS.escape('cart-supplier-' + (supplier?.id || 'unassigned')))?.focus({ preventScroll: true });
        },
        remove: row => removeRows([row]), removeMany: removeRows,
      }),
    ));
  }
  paint();

  return {
    el, busy: () => sharing, dirty: () => !!basket && changed,
    bindSave: fn => { bindSave = fn; saveState(); },
    onError: paint,
    read: () => {
      if (demo || !inCart || !valid()) return { errors: true };
      if (basket) {
        const linkedEdits = collectLinkedEdits();
        if (linkedEdits.some(edit => edit.qty === null)) return { errors: true };
        if (basket.orderedEditor) {
          const values = orderedBasketChanges(basket, draft.rows, linkedEdits, numberOf);
          if (!values) toast('Уточните раскрой или количество новых позиций', { error: true });
          return values ? { values } : { errors: true };
        }
        return { values: { revision: basket.revision,
          ...(draft.rows.length || basket.rows?.length ? { rows: serializeBasket(draft.rows, numberOf) } : {}),
          ...(linkedEdits.length ? { linkedEdits } : {}) } };
      }
      if (!draft.pending) {
        const items = bulkLines(draft.rows, numberOf);
        if (items.some(item => item.note?.length > 2000 || !Number.isFinite(item.qty))) {
          toast('Разделите заказ: слишком много длин или слишком большое количество для одной позиции', { error: true });
          return { errors: true };
        }
        const next = { ...draft, pending: { clientUid: newUid(), items } };
        try { freezeCart(key, next); }
        catch {
          const active = readCart(key);
          if (active.pending?.clientUid === next.pending.clientUid) { draft = active; throw new Error(storageUnavailable); }
          showStorageError();
          return { errors: true };
        }
        draft = next;
      }
      return { values: { request: draft.pending, key } };
    },
  };
}
export const requestCart = requestCartSection(makeForm.bind(null, false), numberOf, storageKey);
export const standaloneRequestCart = requestCartSection(makeForm.bind(null, true), numberOf, storageKey);
