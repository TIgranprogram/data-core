import { h } from '../../core/dom.js';

// Меняем только порядок готовых строк. Их dataset.i и привязки выбора остаются исходными.
export function registryView(section, onOpen, onVisibility = () => {}) {
  const spec = section.list.registry;
  let grouped = true, arrange, active;
  const collapsed = new Set();
  const mode = h('div', { class: 'seg registry-mode', role: 'group', 'aria-label': 'Группировка таблицы' });
  function select(value) {
    grouped = value;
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
  function reset() { close(); arrange = null; }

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
      const pages = spec.tabs(full);
      function show(index) {
        [...tabs.children].forEach((btn, i) => btn.setAttribute('aria-pressed', String(i === index)));
        body.replaceChildren(pages[index].render());
        body.scrollTop = 0;
      }
      pages.forEach(({ label }, i) => tabs.append(h('button', { type: 'button', class: 'chip', onclick: () => show(i) }, label)));
      show(0);
    } catch {
      if (active?.preview !== preview) return;
      tabs.replaceChildren();
      body.replaceChildren('Не удалось открыть сведения. ', h('button', { type: 'button', class: 'btn', onclick: () => {
        close(true); expand(tr, toggle, row, colspan);
      } }, 'Повторить'));
    }
  }

  function paint(tbody, rows, total, opened) {
    reset();
    const records = [...tbody.querySelectorAll(':scope > tr[data-i]')];
    if (!records.length) return;
    const pick = records[0].cells[0].classList.contains('pick');
    for (const tr of records) tr.querySelector(':scope > .registry-control')?.remove();
    const colspan = records[0].cells.length + 1;
    const groups = new Map();
    for (const tr of records) {
      const row = rows[Number(tr.dataset.i)];
      const key = spec.group(row) || 'Без группы';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(tr);
      if (row.id === opened) collapsed.delete(key);
      const toggle = h('button', { class: 'registry-toggle', type: 'button', 'aria-expanded': 'false',
        'aria-label': 'Сведения · ' + (row.number || row.productionNo || row.article || row.name || Number(tr.dataset.i) + 1),
        onclick: e => { e.stopPropagation(); expand(tr, toggle, row, colspan); },
        onkeydown: e => { if (e.key === 'Escape' && active?.tr === tr) { e.stopPropagation(); close(true); } },
      });
      tr.cells[Number(pick)].before(h('td', { class: 'registry-control' }, toggle));
    }
    arrange = () => {
      close();
      records.forEach(tr => { tr.hidden = false; });
      if (!grouped) { tbody.replaceChildren(...records); return; }
      const result = [];
      for (const [key, list] of groups) {
        const button = h('button', { type: 'button', onclick: () => {
          if (collapsed.has(key)) collapsed.delete(key);
          else { if (list.includes(active?.tr)) close(); collapsed.add(key); }
          update();
          onVisibility();
        } }, key, h('span', { class: 'muted' }, list.length + (total > rows.length ? ' на странице' : '')));
        function update() {
          button.setAttribute('aria-expanded', String(!collapsed.has(key)));
          list.forEach(tr => { tr.hidden = collapsed.has(key); });
        }
        update();
        result.push(h('tr', { class: 'group-row registry-group' }, pick ? h('td', { class: 'pick' }) : null, h('td', { colspan: colspan - Number(pick) }, button)), ...list);
      }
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
  return { mode, paint, reset, visible, hint, toggleRow };
}
