import { api } from '../core/api.js';
import { zoneQuery } from '../core/zone.js';
import { h } from '../core/dom.js';
import { qty } from '../core/format.js';
import { parseFt } from '../core/facets.js';
import { catalogPosition, catalogSearchMatches, catalogSelection } from '../core/catalog-match.js';
import { loadStockPages, stockList, stockScopeKey } from '../core/stock-list.js';
import { badge, button, facetFilter, empty, funnel, hint, posPic, row, stack, STOCK_STATUS } from '../ui/kit/index.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { lookups } from './lookups.js';

const RKEY = (op) => 'dc-ops-recent-' + op;
const readRecent = (op) => { try { return JSON.parse(localStorage.getItem(RKEY(op)) || '[]') || []; } catch { return []; } };

/** П-1 п. 5: что этот пользователь брал в этой операции — «Недавно» (последние 6, в этом браузере). */
export function rememberPick(op, it) {
  if (!it?.id) return;
  try { localStorage.setItem(RKEY(op), JSON.stringify([{ id: it.id, name: it.name, unit: it.unit, quantity: it.quantity }, ...readRecent(op).filter((x) => x.id !== it.id)].slice(0, 6))); } catch { /* приватный режим */ }
}

/** Поиск и признаки используют один доступный набор для текущего склада. */
export function stockPick({ op, input: pickIn, add, onCat, workerScope = null }) {
  const zone = zoneQuery();
  const scope = stockScopeKey();
  const inScope = () => stockScopeKey() === scope && zoneQuery().zoneId === zone.zoneId;
  let positions = null;
  let pending = null;
  let cats = [];
  let cat = '';
  let ft = '';
  let limit = 30;
  const listBox = h('div');
  const filter = facetFilter({ catalogue: true, inline: false, onChange: ({ ft: next }) => {
    ft = next || '';
    limit = 30;
    paintList();
  } });
  const fun = funnel({ steps: [], onChange: (_key, value) => {
    cat = value || '';
    ft = '';
    limit = 30;
    paintCats();
    if (positions) paintList();
    else ensureAll();
  } });

  function ensureAll() {
    if (!inScope() || positions) return Promise.resolve(positions);
    pending ??= Promise.resolve().then(() => workerScope ? workerScope.items()
      : zone.zoneId ? loadStockPages({ ...zone, sort: 'name' }) : stockList()).then(items => {
      if (!inScope()) return null;
      positions = items.map(catalogPosition);
      paintRecent();
      paintCats();
      paintList();
      return positions;
    }).catch(error => {
      if (inScope()) {
        listBox.replaceChildren(hint('Список позиций не загрузился'));
        toastError(error);
      }
      return null;
    }).finally(() => { pending = null; });
    return pending;
  }

  function pick(item) {
    if (!inScope()) return;
    if (pickIn.value) {
      pickIn.value = '';
      paintList();
    }
    add(item);
  }

  async function createNew(name) {
    if (!inScope()) return;
    try {
      const item = await api('/stock/items', { method: 'POST', body: { name, unit: 'шт' } });
      if (!inScope()) return;
      lookups.reset?.();
      pick(item);
      toast(`Позиция «${item.name}» создана — укажите количество`);
    } catch (error) { if (inScope()) toastError(error); }
  }

  function paintRecent() {
    const allowed = new Map((positions || []).map(({ row: item }) => [item.id, item]));
    const recent = readRecent(op).filter(item => positions ? allowed.has(item.id) : !workerScope && !zone.zoneId);
    fun.setRecent(recent.map(item => ({
      title: item.name, meta: `на складе ${qty(item.quantity)} ${item.unit || ''}`.trim(),
      onClick: async () => {
        await ensureAll();
        const current = positions?.find(({ row }) => row.id === item.id)?.row;
        if (current) pick(current);
        else if (inScope()) toast('Этой позиции уже нет на складе');
      },
    })));
  }

  function paintCats() {
    const counts = new Map();
    const query = pickIn.value.trim();
    for (const { search, row: item } of positions || []) {
      if (!catalogSearchMatches(search, query)) continue;
      counts.set(item.categoryId, (counts.get(item.categoryId) || 0) + 1);
    }
    const values = cats.filter(category => !query || !positions || counts.has(category.id) || category.id === cat)
      .map(category => ({ id: category.id, label: category.name, count: positions ? counts.get(category.id) || 0 : category.total }));
    fun.update({ steps: [
      { key: 'category', label: 'Категория', ask: 'выберите категорию', skip: cats.length < 2, value: cat, values },
    ] });
    onCat?.();
  }

  function paintList() {
    if (!positions || !inScope()) return;
    const q = pickIn.value.trim();
    const categoryId = cat;
    const selected = catalogSelection(positions, { q, cat: categoryId, sel: parseFt(ft) });
    filter.update({ q, ft, categoryId });
    filter.receive(selected);
    const chooseCategory = !cat && cats.length > 1 && !q;
    filter.el.hidden = chooseCategory;
    if (chooseCategory) filter.quick.hidden = true;
    if (chooseCategory) { listBox.replaceChildren(); return; }
    const items = selected.items;
    const rows = items.slice(0, limit).map(it => {
      const option = row({
        tag: 'button',
        lead: posPic((it.photos || [])[0], 'sm'), title: it.name,
        meta: [it.article || it.sku, `на складе ${qty(it.quantity)} ${it.unit || ''}`.trim()].filter(Boolean).join(' · '),
        side: it.status && it.status !== 'ok' ? [badge(STOCK_STATUS, it.status)] : null,
        onClick: () => pick(it),
      });
      option.type = 'button';
      return option;
    });
    if (!items.length) rows.push(empty({ title: 'Позиции не найдены', hint: 'Уточните поиск или снимите условия отбора.' }));
    if (items.length > limit) rows.push(button({
      label: `Показать ещё · ${items.length - limit}`,
      onClick: () => {
        const firstNew = limit;
        limit += 30;
        paintList();
        listBox.children[firstNew]?.focus();
      },
    }));
    if (!workerScope && op === 'in' && q.length > 2 && !positions.some(({ row: item }) => item.name.toLowerCase() === q.toLowerCase())) {
      rows.push(button({ label: `Создать «${q}»`, onClick: () => createNew(q) }));
    }
    listBox.replaceChildren(...rows);
  }

  pickIn.addEventListener('focus', ensureAll);
  pickIn.addEventListener('input', () => {
    limit = 30;
    if (positions) { paintCats(); paintList(); }
    else ensureAll();
  });
  pickIn.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown') return;
    const first = listBox.querySelector('button');
    if (first) { event.preventDefault(); first.focus(); }
  });

  filter.quick.hidden = filter.el.hidden = true;
  (workerScope ? workerScope.categories().then(items => ({ items })) : api('/stock/categories', { query: zone })).then(response => {
    if (!inScope()) return;
    cats = (response.items || []).filter(category => category.id !== 'none');
    paintCats();
    if (positions) paintList();
    else if (cats.length < 2 || readRecent(op).length) ensureAll();
  }).catch(() => { if (inScope()) ensureAll(); });
  paintRecent();

  return {
    el: stack(fun.el, filter.quick, filter.el, listBox), focus: () => pickIn.focus(),
    refreshRecent: paintRecent, setNext: text => fun.setNext(text),
    hasCats: () => cats.length > 1, catChosen: () => Boolean(cat),
  };
}
