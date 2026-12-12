import { CATALOG_FACETS, chooseCatalogFamily, facetLabel, formatFt, normSearch, parseFt } from '../../core/facets.js';
import { h } from '../../core/dom.js';
import { mark } from './mark.js';
import { searchBox } from './searchbox.js';

const VALUE_PREVIEW = 24;

export default function catalogueFilter(legacy, onChange, chipsFilter) {
  const quick = h('div', { hidden: true });
  const body = h('div', { hidden: true });
  const el = mark(h('div', null, body, legacy?.el), 'filter');
  const typed = new Map(), expanded = new Set();
  let P = {}, model = {}, pending = false;
  const queryKey = (p) => JSON.stringify([p.q, p.categoryId, p.ft, p.status, p.availability, p.held]);
  const values = (k) => model[k === 'std' ? 'standard' : k] || [];
  const select = (k, v, keep) => {
    if (pending) return;
    const sel = parseFt(P.ft);
    const next = k === 'family' ? chooseCatalogFamily(sel, v, keep) : { ...sel, [k]: sel[k] === v ? undefined : v };
    onChange({ ft: formatFt(next), page: undefined });
  };
  function valueGroup(k, label, all, current) {
    const term = typed.get(k) || '';
    const matched = all.filter((v) => !term || normSearch(v.label || v.id).includes(normSearch(term)));
    const shown = expanded.has(k) ? matched : matched.slice(0, VALUE_PREVIEW);
    const chips = chipsFilter({ label, pressed: true, value: current || '', cls: 'k-variant-values k-catalogue-values',
      items: shown.map(v => ({ key: v.id, label: v.label || facetLabel(k, v.id), count: v.count })),
      onChange: (id) => select(k, id, all.find(v => v.id === id)?.keep) });
    for (const [i, chip] of [...chips.el.children].entries()) {
      chip.dataset.fk = `v:${k}:${chip.dataset.key}`;
      const option = shown[i];
      if (option?.count !== undefined) {
        chip.setAttribute('aria-label', `${option.label || facetLabel(k, option.id)}, позиций: ${option.count}`);
      }
    }
    const search = all.length > VALUE_PREVIEW ? searchBox({ value: term, label: `Найти: ${label}`, placeholder: 'Найти значение…', className: 'k-catalogue-value-search', delay: 0,
      onSearch: (q) => { typed.set(k, q); expanded.delete(k); render(); } }) : null;
    if (search) search.input.dataset.fk = 'q:' + k;
    const more = matched.length - shown.length;
    return h('div', null, search?.el, chips.el, !shown.length ? h('div', { class: 'muted small', role: 'status' }, 'Значений не найдено') : null,
      more ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-fk': 'more:' + k,
        onclick: () => { expanded.add(k); render(`v:${k}:${matched[shown.length].id}`); } }, `Ещё ${more}`) : null);
  }
  function render(focusKey) {
    const active = document.activeElement;
    const key = focusKey || active?.dataset?.fk;
    const caret = key?.startsWith('q:') ? [active.selectionStart, active.selectionEnd] : null;
    const selected = parseFt(P.ft);
    const families = values('family');
    const resolved = selected.family || selected.type || families.length === 1;
    const currentFamily = selected.family || (families.length === 1 ? families[0].id : null);
    const order = currentFamily === 'nut' ? ['thread', 'std', 'type', 'pitch'] : ['thread', 'length', 'type', 'std', 'pitch'];
    const nextAxis = resolved && order.find(k => !selected[k] && values(k).length > 1);
    const nextLabel = nextAxis && CATALOG_FACETS.find(([k]) => k === nextAxis)[1];
    const applied = CATALOG_FACETS.filter(([k]) => selected[k]).map(([k, label]) => {
      const current = values(k).find(v => v.id === selected[k]);
      return h('button', { type: 'button', class: 'tag active ff-tag', title: 'Убрать: ' + label, 'data-fk': 'x:' + k,
        onclick: () => select(k, selected[k]) }, `${label}: ${current?.label || facetLabel(k, selected[k])} ×`);
    });
    const familyVisible = families.length > 1 || (families.length === 1 && (P.q || selected.family));
    quick.hidden = !familyVisible && !applied.length && !nextAxis;
    quick.replaceChildren(...[
      familyVisible ? valueGroup('family', 'Группа товаров', families, selected.family) : null,
      applied.length ? h('div', { class: 'ff-crumbs', role: 'group', 'aria-label': 'Выбранные признаки' }, ...applied) : null,
      nextAxis ? h('div', { class: 'ls-group' }, h('div', { class: 'ls-h' }, nextLabel), valueGroup(nextAxis, nextLabel, values(nextAxis), selected[nextAxis])) : null,
    ].filter(Boolean));
    const detail = CATALOG_FACETS.filter(([k]) => resolved && k !== 'family' && k !== nextAxis && !selected[k] && values(k).length > 1)
      .map(([k, label]) => h('div', { class: 'ls-group' }, h('div', { class: 'ls-h' }, label), valueGroup(k, label, values(k), selected[k])));
    body.hidden = !detail.length;
    body.replaceChildren(...detail);
    if (key) {
      const nodes = [...quick.querySelectorAll('[data-fk]'), ...body.querySelectorAll('[data-fk]')];
      const same = nodes.find(n => n.dataset.fk === key);
      const axis = key.split(':')[1];
      const next = same || nodes.find(n => n.dataset.fk === 'x:' + axis) || nodes.find(n => n.dataset.fk?.startsWith(`v:${axis}:`));
      next?.focus({ preventScroll: !!same && !focusKey });
      if (caret && same) same.setSelectionRange(...caret);
    }
  }
  return {
    el, quick,
    update(next, view) {
      if (queryKey(P) !== queryKey(next)) pending = true;
      if (P.categoryId !== next.categoryId || parseFt(P.ft).family !== parseFt(next.ft).family) { typed.clear(); expanded.clear(); }
      P = { ...next };
      legacy?.update(P, view);
    },
    receive(response) {
      model = response.catalogFacets || {};
      pending = false;
      render();
    },
    reset() { legacy?.reset(); },
    destroy() { legacy?.destroy?.(); },
  };
}
