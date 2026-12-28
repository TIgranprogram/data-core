import { h } from '../core/dom.js';
import { afterDrag, board as mountBoard, button, layout } from '../ui/kit/index.js';
import { importRail } from './request-imports.js';
import { designSide } from './design-side.js';
import { mountSharedBaskets } from './request-baskets.js';

export function mountRequestBoard(board, path, query, options) {
  return mountStatusBoard(board, path, query, options, 'requests', ['received', 'in_progress', 'cancelled']);
}

export function mountDesignBoard(board, path, initialQuery, options) {
  return mountStatusBoard(board, path, initialQuery, options, 'design', ['done', 'cancelled', 'paused']);
}

function mountStatusBoard(board, path, initialQuery, options, id, statuses) {
  const design = id === 'design';
  let query = initialQuery;
  const sideColumns = statuses.map((key) => board.columns.find((col) => col.key === key));
  const imports = design ? null : importRail(initialQuery);
  if (imports) sideColumns.push(imports);
  const views = new Map();
  const panel = h('section', { class: 'design-status-panel', id: id + '-status-panel', hidden: true });
  let shown;
  const pauseTarget = (target) => shown && shown !== imports && (!design || shown.key === 'paused') && target.parentElement === views.get(shown.key)?.el;
  const baskets = !design ? mountSharedBaskets() : null;
  const columns = board.columns.filter((col) => !statuses.includes(col.key))
    .map(col => col.key === 'requested' && baskets ? { ...col, before: baskets.el } : col);
  const active = mountBoard({ ...board, cls: ['design-board', board.cls].filter(Boolean).join(' '), prefKey: board.prefKey || board.cls || (design ? 'design-board' : path), columns, externalDrop: pauseTarget }, path, query, options);
  baskets?.reload();
  const reloadColumns = () => {
    active.reload();
    baskets?.reload();
    views.get(shown?.key)?.reload();
  };
  const side = design ? designSide({ query, board: active.el, pauseTarget, env: board.env, onBoard: reloadColumns }) : null;

  const tabs = sideColumns.map((col) => {
    const tab = button({ label: col.label, size: 'S', kind: 'ghost', cls: 'design-status-tab', onClick: () => show(shown === col ? null : col) });
    tab.id = `${id}-status-tab-${col.key}`;
    tab.setAttribute('aria-controls', panel.id);
    tab.setAttribute('aria-expanded', 'false');
    return tab;
  });
  if (imports) imports.attach(tabs.at(-1));
  const rail = h('div', { class: 'design-status-rail', role: 'group', 'aria-label': design ? 'Дополнительные статусы задач' : 'Дополнительные статусы заявок' }, ...tabs);
  const main = h('div', { class: 'design-board-area' }, active.el, rail, panel);
  const el = side ? layout.split({ side: side.el, main, sideLabel: 'Заказы в проектировании' }) : main;
  if (side) el.classList.add('design-board-layout');

  function show(col) {
    shown = col;
    imports?.remember(col === imports);
    panel.classList.toggle('import-panel', !!imports && col === imports);
    tabs.forEach((tab, i) => tab.setAttribute('aria-expanded', String(sideColumns[i] === shown)));
    panel.hidden = !col;
    for (const [key, view] of views) view.el.hidden = key !== col?.key;
    if (!col) return;

    panel.setAttribute('aria-labelledby', `${id}-status-tab-${col.key}`);
    const existing = views.get(col.key);
    if (existing) existing.setQuery(query);
    else {
      const interactive = !design || col.key === 'paused';
      const view = col === imports ? imports.mount(reloadColumns, query) : mountBoard({ ...board, cls: ['design-status-board', board.cls].filter(Boolean).join(' '), prefKey: design ? 'design-status-board' : (board.prefKey || board.cls || path) + '-' + col.key, columns: [col], headCount: false,
        move: interactive ? board.move : undefined, add: interactive ? board.add : undefined,
        externalDrop: interactive ? (target) => target.parentElement === active.el : undefined,
      }, path, query, options);
      views.set(col.key, view);
      panel.append(view.el);
    }
  }
  if (imports?.restore) show(imports);
  main.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !shown || (!panel.contains(e.target) && !rail.contains(e.target))) return;
    // Фокус может остаться на задаче в колонке. Первый Esc обрабатывает открытая карточка с защитой ввода.
    if (design && (e.defaultPrevented || document.querySelector('.drawer[role="dialog"]:not([inert]), .modal-back'))) return;
    e.stopPropagation();
    tabs[sideColumns.indexOf(shown)].focus();
    show(null);
  });

  const reload = () => afterDrag(() => {
    reloadColumns();
    side?.reload();
  });
  return {
    el, reload, reloadColumns: () => afterDrag(reloadColumns),
    reloadFor: design ? reload : (row) => {
      active.reloadFor(row);
      views.get(shown?.key)?.reloadFor(row);
    },
    destroy() {
      imports?.stop();
      active.destroy();
      baskets?.destroy();
      for (const view of views.values()) view.destroy();
      views.clear();
    },
    setQuery: (next) => {
      // Открытие соседней панели не должно сбрасывать выбор и перезагружать колонки при тех же фильтрах.
      if (JSON.stringify(next) === JSON.stringify(query)) return;
      query = next;
      if (imports && shown !== imports) imports.updateBadge(query);
      afterDrag(() => {
        active.setQuery(query);
        side?.setQuery(query);
        views.get(shown?.key)?.setQuery(query);
      });
    },
  };
}
