import { h } from '../../core/dom.js';

// Меняем только порядок готовых строк. Их dataset.i и привязки выбора остаются исходными.
export function registryView(section, onOpen, onVisibility = () => {}, reload = () => {}) {
  const spec = section.list.registry;
  let grouped = true, arrange, active;
  const collapsed = new Set();
  const mode = h('div', { class: 'seg registry-mode', role: 'group', 'aria-label': 'Группировка таблицы' });
  let foldGroups;
  const collapseAll = spec.subgroup && h('button', { type: 'button', class: 'btn btn-sm',
    onclick: () => foldGroups?.() }, 'Свернуть группы');
  function select(value) {
    grouped = value;
    if (collapseAll) collapseAll.hidden = !grouped;
    [...mode.children].forEach((btn, i) => {
      btn.classList.toggle('active', grouped === !!i);
      btn.setAttribute('aria-pressed', String(grouped === !!i));
    });
    arrange?.();
    if (arrange) onVisibility();
  }
  mode.append(...['Список', spec.label].map((label, i) => h('button', { type: 'button', onclick: () => select(!!i) }, label)));
  select(true);

  function close(focus = false) {
    if (!active) return;
    const { tr, toggle, preview } = active;
    active = null;
    preview.remove();
    tr.classList.remove('registry-active');
    toggle.setAttribute('aria-expanded', 'false');
    if (focus) toggle.focus();
  }
  function reset() { close(); arrange = null; foldGroups = null; if (collapseAll) collapseAll.disabled = true; }

  async function expand(tr, toggle, row, colspan) {
    if (active?.tr === tr) { close(true); return; }
    close();
    const body = h('div', { class: 'registry-body', 'aria-live': 'polite' }, 'Загрузка…');
    const tabs = h('div', { class: 'registry-tabs', role: 'group', 'aria-label': 'Разделы записи' });
    const actions = h('div', { class: 'registry-actions' }, tabs,
      h('button', { type: 'button', class: 'btn', onclick: () => close(true) }, 'Свернуть'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { close(true); onOpen(row); } }, spec.openLabel || 'Открыть карточку'));
    const preview = h('tr', { class: 'registry-preview', onkeydown: e => {
      if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); close(true); }
    } }, h('td', { colspan }, body, actions));
    active = { tr, toggle, preview };
    tr.classList.add('registry-active');
    toggle.setAttribute('aria-expanded', 'true');
    tr.after(preview);
    try {
      const full = await section.get(row.id);
      if (active?.preview !== preview || !preview.isConnected) return;
      const pages = spec.tabs(full, row);
      function show(index) {
        [...tabs.children].forEach((btn, i) => btn.setAttribute('aria-pressed', String(i === index)));
        body.replaceChildren(pages[index].render());
        body.scrollTop = 0;
      }
      pages.forEach(({ label }, i) => tabs.append(h('button', { type: 'button', class: 'chip', onclick: () => show(i) }, label)));
      show(0);
      if (spec.actions) {
        const extra = spec.actions(full, { reload, close: () => close(true), open: () => { close(true); onOpen(row); } });
        if (extra?.length) {
          actions.lastElementChild.classList.remove('btn-primary');
          actions.append(...extra);
        }
      }
    } catch {
      if (active?.preview !== preview) return;
      tabs.replaceChildren();
      body.replaceChildren('Не удалось открыть сведения. ', h('button', { type: 'button', class: 'btn', onclick: () => {
        const current = active;
        close(true); expand(current.tr, current.toggle, row, colspan);
      } }, 'Повторить'));
    }
  }

  function beginRetry(foot) {
    if (section.id !== 'offers' || !active) return false;
    if (foot.contains(document.activeElement)) active.toggle.focus({ preventScroll: true });
    return true;
  }

  // Снимаем состояние при ответе, а не при запросе: за это время можно сменить фокус или свернуть КП.
  function keepRetry(wrap, rows) {
    const focused = document.activeElement;
    const opened = active;
    const button = wrap.contains(focused) && focused.matches('.registry-toggle') ? focused : null;
    const anchor = opened?.tr || button?.closest('tr');
    if (!anchor) return;
    const id = rows[Number(anchor.dataset.i)]?.id;
    const top = anchor.getBoundingClientRect().top;
    const focusId = button && rows[Number(button.closest('tr').dataset.i)]?.id;
    return (tbody, next) => {
      const find = key => tbody.querySelector('tr[data-i="' + next.findIndex(row => row.id === key) + '"]:not([hidden])');
      const tr = find(id);
      if (!tr) return;
      if (opened) {
        const toggle = tr.querySelector('.registry-toggle');
        active = { tr, toggle, preview: opened.preview };
        tr.classList.add('registry-active');
        toggle.setAttribute('aria-expanded', 'true');
        tr.after(opened.preview);
      }
      // При группировке вторая страница может добавить строки выше текущего КП.
      wrap.scrollTop += tr.getBoundingClientRect().top - top;
      const target = button ? find(focusId)?.querySelector('.registry-toggle') : opened?.preview.contains(focused) && focused;
      if (target && document.activeElement === document.body) target.focus({ preventScroll: true });
    };
  }

  function paint(tbody, rows, total, opened) {
    reset();
    const records = [...tbody.querySelectorAll(':scope > tr[data-i]')];
    if (!records.length) return;
    const pick = records[0].cells[0].classList.contains('pick');
    for (const tr of records) tr.querySelector(':scope > .registry-control')?.remove();
    const colspan = records[0].cells.length + 1;
    const groups = new Map();
    function addGroup(map, key, label) {
      if (!map.has(key)) map.set(key, { key, label, rows: [], children: new Map(), direct: [] });
      return map.get(key);
    }
    for (const tr of records) {
      const row = rows[Number(tr.dataset.i)];
      const label = spec.group(row) || 'Без группы';
      const key = JSON.stringify([label]);
      const group = addGroup(groups, key, label);
      group.rows.push(tr);
      const sub = spec.subgroup?.(row);
      const child = sub && addGroup(group.children, JSON.stringify([key, sub]), sub);
      if (child) child.rows.push(tr);
      (child || group).direct.push(tr);
      if (row.id === opened) {
        collapsed.delete(key);
        if (child) collapsed.delete(child.key);
      }
      const toggle = h('button', { class: 'registry-toggle', type: 'button', 'aria-expanded': 'false',
        'aria-label': 'Сведения · ' + (row.number || row.productionNo || row.article || row.name || Number(tr.dataset.i) + 1),
        onclick: e => { e.stopPropagation(); expand(tr, toggle, row, colspan); },
        onkeydown: e => { if (e.key === 'Escape' && active?.tr === tr) { e.stopPropagation(); close(true); } },
      });
      tr.cells[Number(pick)].before(h('td', { class: 'registry-control' }, toggle));
    }
    arrange = () => {
      close();
      const headers = [];
      records.forEach(tr => { tr.hidden = false; });
      if (!grouped) { tbody.replaceChildren(...records); return; }
      const result = [];
      const anyExpanded = () => [...groups.keys()].some(key => !collapsed.has(key));
      function updateAllLabel() {
        if (collapseAll) collapseAll.textContent = anyExpanded()
          ? 'Свернуть группы' : 'Раскрыть группы';
      }
      function renderGroup(group, nested = false) {
        const { key, label, rows: list, children, direct } = group;
        const button = h('button', { type: 'button', onclick: () => {
          if (collapsed.has(key)) collapsed.delete(key);
          else { if (list.includes(active?.tr)) close(); collapsed.add(key); }
          update();
          updateAllLabel();
          onVisibility();
        } }, label, h('span', { class: 'muted' }, list.length + (spec.countLabel || '') + (total > rows.length ? ' на странице' : '')));
        headers.push(key);
        const header = h('tr', { class: 'group-row registry-group' + (nested ? ' registry-subgroup' : '') },
          pick ? h('td', { class: 'pick' }) : null, h('td', { colspan: colspan - Number(pick) }, button));
        result.push(header, ...direct);
        const updates = [...children.values()].map(child => renderGroup(child, true));
        function update(hidden = false) {
          header.hidden = hidden;
          const folded = collapsed.has(key);
          button.setAttribute('aria-expanded', String(!folded));
          direct.forEach(tr => { tr.hidden = hidden || folded; });
          updates.forEach(fn => fn(hidden || folded));
        }
        return update;
      }
      const roots = [...groups.values()].map(group => renderGroup(group));
      foldGroups = () => {
        close();
        const fold = anyExpanded();
        for (const key of headers) {
          if (fold) collapsed.add(key);
          else collapsed.delete(key);
        }
        roots.forEach(fn => fn());
        updateAllLabel();
        onVisibility();
      };
      roots.forEach(fn => fn());
      if (collapseAll) collapseAll.disabled = false;
      updateAllLabel();
      tbody.replaceChildren(...result);
    };
    arrange();
  }
  function visible(tbody, rows) {
    if (!arrange || !tbody.getClientRects().length) return rows;
    return [...tbody.querySelectorAll(':scope > tr[data-i]:not([hidden])')].map(tr => rows[Number(tr.dataset.i)]);
  }
  function hint(bar, tbody, rows, picked) {
    bar.querySelector('.registry-hidden')?.remove();
    const count = picked.size - visible(tbody, rows).filter(row => picked.has(row.id)).length;
    if (count > 0) bar.append(h('b', { class: 'registry-hidden', role: 'status' }, 'В том числе вне видимых строк: ' + count));
  }
  function toggleRow(tr) {
    const toggle = tr.querySelector(':scope > .registry-control > .registry-toggle');
    if (!toggle) return;
    toggle.focus({ preventScroll: true });
    toggle.click();
  }
  return { mode, collapseAll, paint, reset, visible, hint, toggleRow, beginRetry, keepRetry };
}
