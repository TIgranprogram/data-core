import { createStockMove } from './stock-mobile-retry.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { current, go } from '../core/router.js';
import { button, toolbar, searchBox, filter, busyBlock, failBlock, enhanceSelect, select as kitSelect } from '../ui/kit/index.js';
import { pipeWorkerGrid, sheetWorkerGrid } from './stock-worker-grid.js';
import { workerCountBody, workerMaterialId, workerZoneName } from './stock-worker-model.js';
import { workerDetails } from './stock-worker-details.js';
import { workerConfirmation } from './stock-worker-confirm.js';
import { workerCreate } from './stock-worker-create.js';
import { openStockOp } from './stock-ops.js';

const PAGE_SIZE = 100;
const config = {
  pipe: { title: workerZoneName('pipe'), sort: 'sectionSize', sorts: [['sectionSize', 'Сечение'], ['length', 'Длина единицы'], ['quantity', 'Остаток'], ['name', 'Название']] },
  sheet: { title: workerZoneName('sheet'), sort: 'sheetSize', sorts: [['sheetSize', 'Толщина, ширина, длина'], ['thickness', 'Толщина'], ['width', 'Ширина'], ['length', 'Длина'], ['quantity', 'Остаток'], ['name', 'Название']] },
};
/** Рабочие сетки используют те же scope/сортировку/страницы C242; каждый ввод относится к materialId. */
export function mountStockWorktable(kind, { readOnly = false } = {}) {
  const cfg = config[kind];
  let params = { ...current().params }, page = 1, sequence = 0, destroyed = false, zone;
  let reloadPending = false, reloadTimer, selectedMaterial;
  const body = h('div');
  const entryHost = h('div');
  const details = workerDetails();
  const selectMaterial = id => { selectedMaterial = id; load({ reveal: Boolean(id) }); };
  // Пересчёт и повтор после создания координаты используют ключи открытой сетки.
  const move = createStockMove(api);
  const saveBatch = body => move('/stock/batch', body);
  const create = workerCreate({ kind, saveBatch, getZone: () => zone, host: entryHost, openCandidate: selectMaterial, changed: () => {
    if (kind === 'sheet') return load({ keep: true });
    reloadPending = true; resumeReload();
  } });
  const confirmation = kind === 'sheet' ? workerConfirmation((item, text) => gridOptions.saveCount(item, text), () => load()) : null;
  const isPipeInput = input => input?.matches('.pg-worker-pipe input.pg-in') && body.contains(input);
  function deferReload() {
    const active = document.activeElement;
    if (!create.quickPending() && !body.querySelector('.pg-worker-pipe .pg-in.is-busy')
      && !(isPipeInput(active) && active.value !== active.defaultValue)) return false;
    reloadPending = true; return true;
  }
  function resumeReload() {
    if (!reloadPending || destroyed) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => { if (reloadPending) load({ keep: true }); }, 0);
  }
  body.addEventListener('focusout', resumeReload);
  const search = searchBox({ value: params.q || '', label: 'Найти материал', placeholder: kind === 'pipe' ? '80×60×3' : 'Марка или размер', onSearch: value => { params.q = value; page = 1; selectMaterial(null); } });
  const select = kitSelect({ label: 'Сортировка', value: params.sort || cfg.sort,
    options: cfg.sorts.flatMap(([key, label]) => [[key, label + ' ↑'], ['-' + key, label + ' ↓']]),
    onChange: value => { params.sort = value; page = 1; selectMaterial(null); } });
  enhanceSelect(select);
  const availability = filter({ mode: 'chips', items: [{ key: '', label: 'Все' }, { key: 'in', label: 'В наличии' }, { key: 'none', label: 'Нет в наличии' }], value: params.availability || '', onChange: value => { params.held = undefined; params.availability = value || undefined; page = 1; selectMaterial(null); } }).el;
  const add = !readOnly ? button({ label: 'Добавить материал', onClick: () => create.open() }) : null;
  if (add) add.dataset.workerCreate = 'new';
  const receive = !readOnly ? button({ label: 'Принять на склад', kind: 'primary', disabled: true, onClick: () => { if (zone?.id) openStockOp('in', undefined, { zoneId: zone.id, kind }); } }) : null;
  const el = h('div', { class: 'pg-worker' }, h('div', { class: 'page-head' }, h('h1', null, cfg.title), receive, add),
    toolbar(search.el, availability, select, button({ label: 'Журнал движений', kind: 'ghost', onClick: () => go('movements') })),
    h('p', { class: 'hint' }, (readOnly ? 'Только просмотр. ' : '') + (kind === 'pipe'
      ? 'Остаток в штуках. Нажмите на сечение, чтобы увидеть метраж.' : 'Количество листов и обрезков — в единице учёта материала.')), entryHost, body);
  const closeMenu = event => {
    if (event.key !== 'Escape' || !el.isConnected || !matchMedia('(max-width: 1500px)').matches) return;
    const shell = el.closest('.shell');
    if (!shell?.classList.contains('nav-open')) return;
    shell.classList.remove('nav-open'); shell.querySelector('.burger')?.focus();
    event.preventDefault(); event.stopPropagation();
  };
  document.addEventListener('keydown', closeMenu);

  const gridOptions = { readOnly, details, confirmation, create,
    async saveCount(item, text) {
      const count = workerCountBody(item, text, cfg.title, kind);
      try { await saveBatch(count); }
      catch (error) {
        if (kind === 'pipe' && error.status === 409) { reloadPending = true; resumeReload(); }
        throw error;
      } finally { if (kind === 'pipe') resumeReload(); }
      item.quantity = count.lines[0].qty;
      item.free = item.quantity - Number(item.reservedQty || 0);
      details.invalidate(workerMaterialId(item));
    },
    async saveNote(item, value) {
      await api('/stock/items/' + encodeURIComponent(workerMaterialId(item)), { method: 'PATCH', body: { notes: value } });
      item.notes = value;
      details.invalidate(workerMaterialId(item));
    },
  };
  async function load({ keep = false, reveal = false } = {}) {
    // Фоновый GET не заменяет черновик и не меняет expected до окончания записи.
    if (destroyed || (keep && deferReload())) return;
    reloadPending = false;
    const own = ++sequence;
    if (!keep) body.replaceChildren(busyBlock('Загружаю материалы'));
    try {
      if (!zone) {
        const result = await api('/stock/zones');
        zone = (result.items || []).find(value => value.name?.trim().toLowerCase() === cfg.title.toLowerCase());
      }
      if (own !== sequence || destroyed) return;
      if (!zone?.id) throw new Error('Зона «' + cfg.title + '» недоступна. Проверьте назначение складской зоны.');
      if (receive) receive.disabled = false;
      const query = selectedMaterial ? { ids: selectedMaterial, limit: 1, page: 1 }
        : { search: params.q || undefined, held: params.held, availability: params.availability, sort: params.sort || cfg.sort, limit: PAGE_SIZE, page };
      const result = await api('/stock/items', { query: { ...query, zoneId: zone.id, withParts: '0' } });
      if (own !== sequence || destroyed || (keep && deferReload())) return;
      if (selectedMaterial) result.items = result.items.filter(item => workerMaterialId(item) === selectedMaterial && item.metal === kind);
      if (!selectedMaterial && page > 1 && !result.items.length) { page = Math.max(1, Math.min(page - 1, Math.ceil(result.total / PAGE_SIZE))); return load(); }
      // dc:changed перечитывает view после записи. Берём текущий фокус/черновик перед заменой, а не при старте запроса.
      const active = document.activeElement;
      const focus = keep && body.contains(active) && active.dataset.workerKey && /^(INPUT|BUTTON)$/.test(active.tagName)
        ? { key: active.dataset.workerKey, value: active.value, start: active.selectionStart, end: active.selectionEnd, input: active.tagName === 'INPUT', editedNote: active.classList.contains('pg-note') && active.value !== active.defaultValue } : null;
      if (focus) active.dataset.gridReplacing = '1';
      const scroll = keep ? [...body.querySelectorAll('.table-wrap')].map(node => ({ top: node.scrollTop, left: node.scrollLeft })) : [];
      const pages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
      create.preserve(); confirmation?.begin();
      details.begin();
      body.replaceChildren(selectedMaterial
        ? toolbar(button({ label: 'Вернуться к списку', onClick: () => selectMaterial(null) }), h('strong', { role: 'status' }, result.items[0]?.name || 'Позиция больше недоступна в этой зоне'))
        : h('p', { class: 'hint', role: 'status' }, pages > 1
        ? `Страница ${page} из ${pages} · показано ${result.items.length} из ${result.total} материалов. Сетка содержит только эту страницу.`
        : `Все материалы выбранного отбора · ${result.total}`),
        ...(kind === 'pipe' ? pipeWorkerGrid(result.items, gridOptions) : sheetWorkerGrid(result.items, gridOptions)));
      if (reveal && selectedMaterial) {
        const toggle = body.querySelector('[data-worker-row]');
        if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
        (toggle || body.querySelector('button'))?.focus();
      }
      if (!selectedMaterial && !result.items.length) body.append(h('p', { class: 'hint' }, 'Материалы не найдены. Очистите поиск или проверьте выбранную зону.'));
      body.append(h('p', { class: 'hint' }, '0 — остатка нет. «—» — материала в ячейке нет.'));
      if (pages > 1) body.append(toolbar(button({ label: 'Назад', disabled: page === 1, onClick: () => { page--; load(); } }),
        h('span', { class: 'muted' }, `Страница ${page} из ${pages} · ${result.total} материалов`),
        button({ label: 'Далее', disabled: page * PAGE_SIZE >= result.total, onClick: () => { page++; load(); } })));
      if (focus) {
        const target = [...body.querySelectorAll('[data-worker-key]')].find(node => node.dataset.workerKey === focus.key);
        if (target) {
          // Черновик количества возвращает workerConfirmation. Без правки показываем свежий остаток.
          if (focus.editedNote) target.value = focus.value;
          target.focus({ preventScroll: true });
          if (focus.input && target.value === focus.value) target.setSelectionRange(focus.start, focus.end);
        }
      }
      if (keep) [...body.querySelectorAll('.table-wrap')].forEach((node, index) => { if (scroll[index]) { node.scrollTop = scroll[index].top; node.scrollLeft = scroll[index].left; } });
    } catch (error) { if (own === sequence && !destroyed) body.replaceChildren(failBlock(error, load)); }
  }
  load();
  return { el, reload: () => load({ keep: true }), update(next) { if (JSON.stringify(params) !== JSON.stringify(next)) { params = { ...next }; page = 1; select.value = params.sort || cfg.sort; load(); } }, destroy() { destroyed = true; sequence++; clearTimeout(reloadTimer); details.destroy(); confirmation?.destroy(); create.destroy(); document.removeEventListener('keydown', closeMenu); } };
}
