const status = {
  passed: ['ok', 'Проверено'],
  findings: ['warn', 'Есть находки'],
  stale: ['warn', 'Проверка устарела'],
  'report-unavailable': ['warn', 'Отчёт недоступен'],
  empty: ['', 'Проверок ещё нет'],
};
const sourceNames = { 'dc-check': 'Проверка кода (dc check)', 'dc-audit': 'Обход сайта (dc audit)' };
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });

export function createAreaStatusView({ api, el }) {
  let panel, statusLine, content;

  function card(area, opened) {
    const { id, title, state, check } = area;
    const [tone, label] = status[state];
    const badge = el('span', `pill ${tone}`, label);
    const tile = el(check ? 'details' : 'article', 'card area-card');
    tile.dataset.areaId = id;
    tile.dataset.state = state;
    if (!check) {
      tile.append(el('h3', '', title), badge);
      return tile;
    }
    tile.open = opened.has(id);
    const summary = el('summary');
    summary.append(el('span', 'area-title', title), badge);
    const date = el('time', '', dateFormat.format(new Date(check.date)));
    date.dateTime = check.date;
    const metadata = el('dl', 'area-metadata');
    const source = Object.hasOwn(sourceNames, check.source) ? sourceNames[check.source] : check.source;
    for (const [label, value] of [['Когда', date], ['Коммит', el('code', '', check.commit)], ['Источник', source]]) {
      const entry = el('dd');
      entry.append(value);
      metadata.append(el('dt', '', label), entry);
    }
    tile.append(summary, el('p', 'area-last', 'Сохранённая проверка'), metadata);
    return tile;
  }

  function notice(text) {
    const node = el('p', 'none', text);
    node.setAttribute('role', 'status');
    return node;
  }

  function preservePosition(view, update) {
    const scroller = view.closest('main');
    const scrollTop = scroller.scrollTop;
    const top = scroller.getBoundingClientRect().top;
    const screenRows = () => [...view.querySelectorAll('[data-area-id]')];
    const anchor = scrollTop > 0 && screenRows().find(tile => tile.getBoundingClientRect().bottom > top);
    const anchorTop = anchor && anchor.getBoundingClientRect().top;
    const focused = view.contains(document.activeElement) && document.activeElement.closest('summary')?.parentElement;
    update();
    const find = id => screenRows().find(tile => tile.dataset.areaId === id);
    if (focused && !focused.isConnected) find(focused.dataset.areaId)?.querySelector('summary')?.focus({ preventScroll: true });
    const nextAnchor = anchor && find(anchor.dataset.areaId);
    if (nextAnchor) scroller.scrollTop += nextAnchor.getBoundingClientRect().top - anchorTop;
    else scroller.scrollTop = scrollTop;
  }

  async function refresh() {
    const view = panel;
    if (!view?.isConnected || view.getAttribute('aria-busy') === 'true') return;
    view.setAttribute('aria-busy', 'true');
    try {
      const { items } = await api('/api/area-status');
      if (view !== panel || !view.isConnected) return;
      const opened = new Set([...view.querySelectorAll('details[open]')].map(tile => tile.dataset.areaId));
      preservePosition(view, () => {
        statusLine.textContent = '';
        content.replaceChildren(...(items.length ? items.map(area => card(area, opened)) : [notice('В карте пока нет участков.')]));
      });
    } catch {
      if (view !== panel || !view.isConnected) return;
      preservePosition(view, () => {
        const hasSnapshot = content.querySelector('[data-area-id]');
        statusLine.textContent = 'Не удалось прочитать проверки. Нажмите «Обновить».' +
          (hasSnapshot ? ' Показаны результаты последнего чтения.' : '');
        for (const tile of content.querySelectorAll('[data-state="passed"]')) {
          tile.dataset.state = 'snapshot';
          const badge = tile.querySelector('.pill');
          badge.className = 'pill warn';
          badge.textContent = 'Ранее проверено';
        }
      });
    } finally {
      view.removeAttribute('aria-busy');
    }
  }

  function mount(box) {
    if (panel?.parentElement === box) return;
    panel = el('div', 'area-status');
    statusLine = el('p', 'area-load-status', 'Загружаю проверки…');
    statusLine.setAttribute('role', 'status');
    content = el('div', 'cards');
    panel.append(statusLine, content);
    box.replaceChildren(panel);
    return refresh();
  }

  return { mount, refresh };
}
