import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { catalogFacetQuery } from '../core/facets.js';
import { actions, button, facetFilter, hint, row, searchBox, stack } from '../ui/kit/index.js';
import { moveMenuFocus } from '../ui/kit/pop-menu.js';

const pageSize = 30;
const minLength = 2;
const normalize = value => value.replace(/\s+/g, ' ').trim();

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
        const label = [item.name, article].filter(Boolean).join(' · ');
        const pick = button({ label: 'Выбрать', size: 'S', cls: 'k-hover', onClick: () => {
          reset();
          onPick(item.id, label);
          search.focus();
        } });
        pick.setAttribute('aria-label', 'Выбрать: ' + label);
        return row({ title: item.name, meta: [article, item.categoryName].filter(Boolean).join(' · '), action: pick });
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
