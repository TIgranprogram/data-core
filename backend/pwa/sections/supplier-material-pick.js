import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { qty } from '../core/format.js';
import { catalogFacetQuery, normSearch } from '../core/facets.js';
import { actions, button, facetFilter, hint, row, searchBox, stack } from '../ui/kit/index.js';
import { moveMenuFocus } from '../ui/kit/pop-menu.js';

const pageSize = 30;
const minLength = 2;
const normalize = value => value.replace(/\s+/g, ' ').trim();

// Одна подпись для строки, доступного имени кнопки и подтверждения выбора.
function materialTitle(item) {
  const section = item.sectionProfile;
  const size = section?.state === 'complete' ? section.label : item.assortment?.trim();
  const parts = [item.name];
  const dims = item.dims || {};
  const name = normSearch(item.name);
  if (size) {
    const key = normSearch(size);
    const index = name.indexOf(key);
    const thread = /^м(\d+(?:\.\d+)?)х(\d+(?:\.\d+)?)$/u.exec(key);
    // «Болт М10» и «М10×30» → «Болт М10×30».
    if (thread && name.endsWith('м' + thread[1])) parts[0] += '×' + thread[2].replace('.', ',');
    else if (index < 0 || /[\d.]/.test(name[index - 1]) || /[\d.]/.test(name[index + key.length])) parts.push(size);
  } else {
    const axes = [['diameter', 'диаметр'], ['width', 'ширина'], ['height', 'высота'], ['depth', 'глубина'], ['thickness', 'толщина']];
    for (const [key, label] of axes) {
      if (dims[key] > 0) parts.push(label + ' ' + qty(dims[key]) + ' мм');
    }
  }
  if (dims.length > 0) {
    const title = normSearch(parts.join(' '));
    const measured = [...title.matchAll(/(?:х|длина\s+)(\d+(?:\.\d+)?)/gu)].some(m => Number(m[1]) === dims.length);
    if (!measured) parts.push('длина ' + qty(dims.length) + ' мм');
  }
  return parts.filter(Boolean).join(' · ');
}

export function supplierMaterialPick(onPick) {
  let query = '', ft, page = 1, total = 0, version = 0, timer;
  const results = h('div');
  const status = h('div', { role: 'status' });
  const search = searchBox({ label: 'Поиск по складу', placeholder: 'Найти на складе: название или артикул', minLength, delay: 0,
    onSearch: value => changeQuery(value) });
  search.input.name = 'material';
  const facets = facetFilter({ catalogue: true, onChange: patch => {
    ft = patch.ft;
    load(1);
  } });
  const previous = button({ label: 'Предыдущие позиции', onClick: () => load(page - 1) });
  const next = button({ label: 'Следующие позиции', onClick: () => load(page + 1) });
  const navigation = actions(previous, next);
  const el = stack(search.el, facets.quick, facets.el, status, results, navigation);
  const value = () => normalize(search.input.value);

  function showNavigation() {
    previous.disabled = page <= 1;
    next.disabled = page * pageSize >= total;
    navigation.hidden = total <= pageSize;
  }

  function reset() {
    search.set('', true);
    changeQuery('');
  }

  function changeQuery(q) {
    if (q === query) return;
    query = q;
    clearTimeout(timer);
    version++;
    ft = undefined;
    page = 1;
    total = 0;
    facets.quick.hidden = facets.el.hidden = true;
    results.replaceChildren();
    status.replaceChildren();
    showNavigation();
    if (q.length >= minLength) timer = setTimeout(() => load(1), 250);
  }

  async function load(nextPage) {
    clearTimeout(timer);
    const q = value();
    if (!el.isConnected || q.length < minLength) return;
    const request = ++version;
    const current = () => request === version && el.isConnected && q === value();
    const refocus = navigation.contains(document.activeElement);
    facets.update({ q, ft });
    previous.disabled = next.disabled = true;
    results.replaceChildren();
    status.replaceChildren(hint('Ищем позиции на складе…'));
    try {
      const response = await api('/stock/items', { query: { search: q, page: nextPage, limit: pageSize,
        catalogFacets: '1', ...catalogFacetQuery(ft) } });
      if (!current()) return;
      page = nextPage;
      total = response.total ?? 0;
      facets.el.hidden = false;
      facets.receive(response);
      const options = (response.items || []).map(item => {
        const article = item.article || item.supplierArticle || item.sku;
        const title = materialTitle(item);
        const label = [title, article].filter(Boolean).join(' · ');
        const pick = button({ label: 'Выбрать', size: 'S', cls: 'k-hover', onClick: () => {
          reset();
          onPick(item.id, label);
          search.focus();
        } });
        pick.setAttribute('aria-label', 'Выбрать: ' + label);
        return row({ title, meta: [article, item.categoryName].filter(Boolean).join(' · '), action: pick });
      });
      results.replaceChildren(...options);
      status.replaceChildren(hint(total ? 'Найдено: ' + total + (total > pageSize ? ' · Страница ' + page + ' из ' + Math.ceil(total / pageSize) : '')
        : 'Складские позиции не найдены'));
      showNavigation();
      if (refocus) results.querySelector('button')?.focus();
    } catch {
      if (!current()) return;
      facets.receive({});
      status.replaceChildren(hint('Поиск по складу не выполнен', 'warn'),
        button({ label: 'Повторить поиск', onClick: () => load(nextPage) }));
      navigation.hidden = true;
    }
  }

  search.input.addEventListener('input', () => changeQuery(value()));
  search.input.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown') return;
    const first = results.querySelector('button');
    if (first) { event.preventDefault(); first.focus(); }
  });
  results.addEventListener('keydown', event => moveMenuFocus(event, [...results.querySelectorAll('button')]));
  facets.quick.hidden = facets.el.hidden = true;
  showNavigation();
  return { el, reset };
}
