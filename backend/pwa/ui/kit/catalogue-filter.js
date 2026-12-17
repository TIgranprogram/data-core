import { CATALOG_FACETS, WHEEL_FACETS, chooseCatalogFamily, facetLabel, formatFt, normSearch, parseFt } from '../../core/facets.js';
import { h } from '../../core/dom.js';
import { mark } from './mark.js';
import { searchBox } from './searchbox.js';

const VALUE_PREVIEW = 7;
const nextAction = { family: 'Выберите группу', thread: 'Выберите резьбу', length: 'Выберите длину, мм', type: 'Выберите тип', std: 'Выберите стандарт', pitch: 'Выберите шаг резьбы, мм' };

export default function catalogueFilter(legacy, onChange, chipsFilter, { guideNext = false } = {}) {
  const applied = h('div', { class: 'ff-crumbs k-catalogue-applied', role: 'group', 'aria-label': 'Выбранные признаки', hidden: true });
  const steps = h('div', { class: 'k-catalogue-steps', hidden: true });
  const quick = h('div', { class: 'k-catalogue-quick', hidden: true }, applied, steps);
  const body = h('div', { class: 'k-catalogue-facets', hidden: true });
  const el = mark(h('div', null, body, legacy?.el), 'filter');
  const typed = new Map(), expanded = new Set();
  let P = {}, model = {}, pending = false;
  const queryKey = (p) => JSON.stringify([p.galleryType, p.q, p.categoryId, p.ft, p.status, p.availability, p.held]);
  const values = (k) => model[k === 'std' ? 'standard' : k] || [];
  const select = (k, v, keep) => {
    if (pending) return;
    const sel = parseFt(P.ft);
    const next = k === 'family' ? chooseCatalogFamily(sel, v, keep) : { ...sel, [k]: sel[k] === v ? undefined : v };
    if (guideNext && (k === 'type' || k === 'family')) {
      for (const [axis] of WHEEL_FACETS) delete next[axis];
    }
    onChange({ ft: formatFt(next), page: undefined });
  };
  function valueGroup(k, label, all, current, next = false) {
    const action = next && nextAction[k];
    const textRows = guideNext && (k === 'family' || k === 'type');
    const previewLimit = guideNext && k === 'family' && all.length === 8 ? all.length : VALUE_PREVIEW;
    const open = expanded.has(k);
    const term = typed.get(k) || '';
    const matched = term ? all.filter(v => normSearch(v.label || v.id).includes(normSearch(term))) : all;
    const preview = open ? matched : matched.slice(0, previewLimit);
    const chosen = k === 'family' && current ? all.find(option => option.id === current) : null;
    const shown = chosen && !preview.includes(chosen) ? [...preview.slice(0, open ? preview.length : previewLimit - 1), chosen] : preview;
    const chips = chipsFilter({ label, pressed: true, value: current || '',
      cls: 'k-variant-values k-catalogue-values' + (guideNext ? ' k-catalogue-guided' : '') + (textRows ? ' k-catalogue-text-list' : ''),
      items: shown.map(v => {
        const name = v.label || facetLabel(k, v.id);
        return { key: v.id, label: textRows ? h('span', { class: 'k-catalogue-option-label' }, name) : name, count: v.count };
      }),
      onChange: (id) => select(k, id, all.find(v => v.id === id)?.keep) });
    if (action) chips.el.setAttribute('aria-description', action);
    for (const [i, chip] of [...chips.el.children].entries()) {
      chip.dataset.fk = `v:${k}:${chip.dataset.key}`;
      const option = shown[i];
      if (k === 'family') {
        if (!guideNext) chip.querySelector('.k-chip-check').textContent = '×';
        if (option.id === current) chip.title = 'Снять группу: ' + (option.label || facetLabel(k, option.id));
      }
      if (option?.count !== undefined) {
        chip.setAttribute('aria-label', `${option.label || facetLabel(k, option.id)}, позиций: ${option.count}`);
      }
    }
    const long = all.length > previewLimit;
    const search = long && open ? searchBox({ value: term, label: `Найти: ${label}`, placeholder: 'Найти значение…',
      className: 'k-catalogue-value-search', delay: 0, onSearch: q => { typed.set(k, q); render(); } }) : null;
    if (search) search.input.dataset.fk = 'q:' + k;
    const more = long ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-fk': 'more:' + k,
      'aria-expanded': String(open), onclick: () => {
        if (open) { expanded.delete(k); typed.delete(k); render('more:' + k); }
        else { expanded.add(k); render('q:' + k); }
      } }, open ? 'Свернуть' : `Ещё ${all.length - shown.length}`) : null;
    return h('div', { class: 'k-catalogue-step' + (action ? ' is-next' : '') },
      h('span', { class: 'k-catalogue-label', 'aria-hidden': 'true' }, action || (k === 'family' ? 'Группа' : label)),
      h('div', { class: 'k-catalogue-options' },
        search?.el, chips.el, !matched.length ? h('span', { class: 'muted small', role: 'status' }, 'Значений не найдено') : null, more));
  }
  function render(focusKey) {
    const active = document.activeElement;
    const ownFocus = steps.contains(active) || applied.contains(active) || body.contains(active);
    const key = focusKey || (guideNext && !ownFocus ? undefined : active?.dataset?.fk);
    const caret = active?.dataset?.fk === key && key?.startsWith('q:') ? [active.selectionStart, active.selectionEnd] : null;
    const selected = parseFt(P.ft);
    const families = values('family');
    const familyOptions = selected.family && !families.some(option => option.id === selected.family)
      ? [{ id: selected.family, label: facetLabel('family', selected.family), count: 0 }, ...families] : families;
    const resolved = selected.family || selected.type || families.length === 1;
    const currentFamily = selected.family || (families.length === 1 ? families[0].id : null);
    const scoped = guideNext && !!selected.type;
    const order = scoped ? [...WHEEL_FACETS.map(([k]) => k), 'thread', 'length', 'std', 'pitch'] : currentFamily === 'nut' ? ['thread', 'std', 'type', 'pitch'] : ['thread', 'length', 'type', 'std', 'pitch'];
    const nextAxis = resolved && order.find(k => !selected[k] && values(k).length > 1);
    const nextLabel = nextAxis && CATALOG_FACETS.find(([k]) => k === nextAxis)[1];
    const activeValues = CATALOG_FACETS.filter(([k]) => (k !== 'family' || scoped) && selected[k]).map(([k, label]) => {
      const current = values(k).find(v => v.id === selected[k]);
      return h('button', { type: 'button', class: 'tag active ff-tag', title: 'Убрать: ' + label, 'data-fk': 'x:' + k,
        onclick: () => select(k, selected[k]) }, `${label}: ${current?.label || facetLabel(k, selected[k])} ×`);
    });
    const familyVisible = !scoped && (!!selected.family || families.length > 1 || (families.length === 1 && !!P.q));
    applied.hidden = !activeValues.length;
    applied.replaceChildren(...activeValues);
    steps.hidden = !familyVisible && !nextAxis;
    quick.hidden = steps.hidden && (applied.parentElement !== quick || applied.hidden);
    steps.replaceChildren(...[
      familyVisible ? valueGroup('family', 'Группа товаров', familyOptions, selected.family, guideNext && !resolved) : null,
      nextAxis ? valueGroup(nextAxis, nextLabel, values(nextAxis), selected[nextAxis], guideNext) : null,
    ].filter(Boolean));
    const detail = CATALOG_FACETS.filter(([k]) => resolved && k !== 'family' && k !== nextAxis && !selected[k] && values(k).length > 1)
      .map(([k, label]) => h('div', { class: 'ls-group' }, valueGroup(k, label, values(k), selected[k])));
    body.hidden = !detail.length;
    body.replaceChildren(...detail);
    if (key) {
      const nodes = [...steps.querySelectorAll('[data-fk]'), ...applied.querySelectorAll('[data-fk]'), ...body.querySelectorAll('[data-fk]')];
      const same = nodes.find(n => n.dataset.fk === key);
      const axis = key.split(':')[1];
      const next = same || nodes.find(n => n.dataset.fk === 'x:' + axis) ||
        nodes.find(n => n.dataset.fk?.startsWith(`v:${axis}:`)) || nodes.find(n => n.dataset.fk?.startsWith('v:'));
      next?.focus({ preventScroll: !!same && !focusKey });
      if (caret && same) same.setSelectionRange(...caret);
    }
  }
  return {
    el, quick, applied,
    update(next, view) {
      if (queryKey(P) !== queryKey(next)) pending = true;
      if (P.categoryId !== next.categoryId || parseFt(P.ft).type !== parseFt(next.ft).type || parseFt(P.ft).family !== parseFt(next.ft).family) { typed.clear(); expanded.clear(); }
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
