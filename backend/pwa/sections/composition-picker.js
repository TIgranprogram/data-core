import { catalogPosition, catalogSelection } from '../core/catalog-match.js';
import { h } from '../core/dom.js';
import { normSearch, parseFt, searchTokens } from '../core/facets.js';
import { qty } from '../core/format.js';
import { stockLookup } from '../core/stock-list.js';
import { actions, button, empty, facetFilter, field, navList, posPic, scroll, searchBox, select, stack, tabs } from '../ui/kit/index.js';

const PAGE_SIZE = 40;
const MATERIAL = 'Детали и материалы со склада';
const PRODUCT = 'Изделия';
const GROUP_ORDER = (a, b) => a.group.localeCompare(b.group, 'ru');

export function compositionPicker(products, { add, has }) {
  let kind = 'all';
  let query = '', categoryId = '', ft = '';
  let materials = null;
  let loading = false;
  let failed = false;

  function pagedList(label, lineType) {
    const list = scroll();
    const count = h('div', { role: 'status' });
    const caption = h('div', { role: 'status' });
    const previous = button({ label: 'Назад', title: 'Предыдущая страница: ' + label, size: 'S', onClick: () => change(-1) });
    const next = button({ label: 'Дальше', title: 'Следующая страница: ' + label, size: 'S', onClick: () => change(1) });
    const nav = actions(previous, caption, next);
    const el = stack(count, list, nav);
    let page = 0;
    let items = [];
    function change(offset) {
      page += offset;
      paint();
      list.scrollTop = 0;
      list.querySelector('nav button')?.focus();
    }
    function options() { return [...list.querySelectorAll('nav button')]; }
    list.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const buttons = options();
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      buttons[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    });
    function paint(message) {
      const pages = Math.ceil(items.length / PAGE_SIZE);
      page = Math.max(0, Math.min(page, pages - 1));
      const visible = items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      const groups = new Map(), markers = [];
      for (const [index, item] of visible.entries()) {
        const state = h('small', { class: 'muted' }, 'Уже в составе (+1)');
        state.hidden = !has(lineType, item);
        markers.push(state);
        const description = stack(h('span', null, item.name),
          item.sub ? h('small', { class: 'muted' }, item.sub) : null, state);
        const pic = lineType === 'product' && item.photo ? posPic(item.photo, 'sm') : null;
        if (!groups.has(item.group)) groups.set(item.group, []);
        groups.get(item.group).push({ key: index, label: pic ? actions(pic, description) : description });
      }
      const result = navList({
        label,
        groups: [...groups].map(([title, groupItems]) => ({ title, items: groupItems })),
        onPick: index => { add(lineType, visible[index]); markers[index].hidden = false; result.set(null); },
      });
      if (!visible.length) result.el.append(empty({ title: message || 'Совпадений нет' }));
      list.replaceChildren(result.el);
      nav.hidden = pages < 2;
      count.textContent = label + ' · ' + qty(items.length);
      caption.textContent = 'Страница ' + (page + 1) + ' из ' + pages;
      previous.disabled = page === 0;
      next.disabled = page + 1 >= pages;
    }
    return {
      el, list, reset: () => { page = 0; list.scrollTop = 0; },
      update(nextItems, message) { items = nextItems; paint(message); },
    };
  }
  const materialList = pagedList(MATERIAL, 'material');
  const productList = pagedList(PRODUCT, 'product');
  const kindTabs = tabs({ items: [{ key: 'all', label: 'Все' }, { key: 'material', label: 'Детали и материалы' }, { key: 'product', label: 'Изделия' }],
    value: kind, label: 'Что добавить', onChange: key => {
      kind = key;
      if (key !== 'product') ensureStock();
      paint();
    } });
  const facets = facetFilter({ catalogue: true, inline: false, onChange: ({ ft: selection }) => {
    ft = selection || '';
    materialList.reset();
    paint();
  } });
  const category = select({ label: 'Категория материалов', options: [], onChange: value => {
    categoryId = value; ft = ''; materialList.reset(); paint();
  } });
  const categoryField = field('Категория материалов', category);
  const clear = button({ label: 'Сбросить фильтры', size: 'S', onClick: () => {
    categoryId = ''; ft = ''; query = '';
    search.clear(); materialList.reset(); productList.reset(); paint(); search.focus();
  } });
  const materialFilters = stack(categoryField, facets.quick, facets.el, clear);
  const search = searchBox({ label: 'Найти, что добавить', placeholder: 'Название или артикул', delay: 150,
    onSearch: value => {
      query = value;
      materialList.reset(); productList.reset();
      if (kind !== 'product') ensureStock();
      paint();
    } });
  search.input.addEventListener('focus', () => { if (kind !== 'product') ensureStock(); });
  search.input.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown') return;
    const match = (!materialList.el.hidden && materialList.list.querySelector('nav button'))
      || (!productList.el.hidden && productList.list.querySelector('nav button'));
    if (match) { event.preventDefault(); event.stopPropagation(); match.focus(); }
  });

  function ensureStock() {
    if (materials || loading) return;
    loading = true;
    stockLookup().then(list => {
      materials = list.map(item => {
        const group = item.categoryName || 'Без категории';
        const source = { ...item, id: item.materialId || item.id, categoryId: item.categoryId || group, group,
          sub: item.article ? 'арт. ' + item.article : '' };
        const position = catalogPosition(source);
        position.search.push(group);
        return position;
      });
      failed = false;
    }, () => { failed = true; }).finally(() => { loading = false; paint(); });
  }

  function paint() {
    materialList.el.hidden = materialFilters.hidden = kind === 'product';
    const materialRefinement = Boolean(categoryId || ft);
    productList.el.hidden = kind === 'material' || (kind === 'all' && materialRefinement);
    if (kind !== 'product') {
      const cats = new Map();
      for (const { row } of materials || []) cats.set(row.categoryId, row.group);
      categoryField.hidden = cats.size < 2;
      category.replaceChildren(h('option', { value: '' }, 'Все категории'),
        ...[...cats].sort((a, b) => a[1].localeCompare(b[1], 'ru')).map(([id, label]) => h('option', { value: id }, label)));
      category.value = categoryId;
      clear.hidden = !categoryId && !ft;
      facets.update({ q: query, ft, categoryId });
      const result = catalogSelection(materials || [], { q: query, cat: categoryId, sel: parseFt(ft) });
      facets.receive(result);
      materialList.update(result.items.sort(GROUP_ORDER), loading ? 'Загружаю детали и материалы со склада…'
        : failed ? 'Не удалось загрузить склад — нажмите на поиск ещё раз' : materials ? '' : 'Материалы подгрузятся при поиске');
    }
    if (!productList.el.hidden) {
      const tokens = searchTokens(query);
      productList.update(products.filter(item => {
        const text = normSearch([item.name, item.sku, item.group].filter(Boolean).join(' '));
        return tokens.every(token => text.includes(token));
      }).sort(GROUP_ORDER));
    }
  }

  paint();
  return { el: stack(kindTabs.el, search.el, materialFilters, materialList.el, productList.el), focus: search.focus };
}
