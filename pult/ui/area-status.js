const status = {
  passed: ['ok', 'Проверено'],
  findings: ['warn', 'Есть находки'],
  stale: ['warn', 'Проверка устарела'],
  empty: ['', 'Проверок ещё нет'],
};
const sourceNames = { 'dc-check': 'Проверка кода (dc check)', 'dc-audit': 'Обход сайта (dc audit)' };
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });

export function createAreaStatusView({ api, el }) {
  let panel;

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

  async function refresh() {
    const view = panel;
    if (!view?.isConnected || view.getAttribute('aria-busy') === 'true') return;
    view.setAttribute('aria-busy', 'true');
    try {
      const { items } = await api('/api/area-status');
      const opened = new Set([...view.querySelectorAll('details[open]')].map(tile => tile.dataset.areaId));
      view.replaceChildren(...(items.length ? items.map(area => card(area, opened)) : [notice('В карте пока нет участков.')]));
    } catch {
      view.replaceChildren(notice('Не удалось прочитать проверки. Нажмите «Обновить».'));
    } finally {
      view.removeAttribute('aria-busy');
    }
  }

  function mount(box) {
    if (panel?.parentElement === box) return;
    panel = el('div', 'cards area-status');
    panel.append(notice('Загружаю проверки…'));
    box.replaceChildren(panel);
    return refresh();
  }

  return { mount, refresh };
}
