function readable(field) {
  return field.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/\*\*|\x60/gu, '').trim();
}

export function createProjectPlanView({ api, el }) {
  let panel, status, content, toolbar, search, preview, result, totals;
  let exactId = '', rows = [], state = '', mentions = {}, priority = '';

  let map, stamp, scope, selection;
  const expanded = new Set();

  function projectMap() {
    const categories = new Map();
    for (const row of rows) {
      if (!categories.has(row.category)) categories.set(row.category, new Map());
      const directions = categories.get(row.category);
      if (!directions.has(row.direction)) directions.set(row.direction, []);
      directions.get(row.direction).push(row);
    }
    const grid = el('table', 'plan-grid');
    const header = grid.createTHead().insertRow();
    for (const name of ['Раздел и направление', 'Принято', 'В работе', 'Готово к работе', 'Осталось всего']) header.append(el('th', '', name));
    function line(body, name, items, category, direction) {
      const row = body.insertRow();
      const label = el('button', 'ghost', name);
      label.setAttribute('aria-label', name);
      row.insertCell().append(label);
      const states = ['принято', 'в работе', 'готово к работе'];
      function jump(filter) {
        selection = { category, direction, remaining: filter === 'remaining' };
        exactId = search.value = priority = toolbar.value = '';
        state = states.includes(filter) ? filter : '';
        draw();
        search.focus();
        search.scrollIntoView({ block: 'start' });
      }
      if (direction === undefined) {
        const toggle = () => {
          const open = expanded.has(category);
          label.setAttribute('aria-expanded', String(open));
          for (const child of [...body.rows].slice(1)) child.hidden = !open;
        };
        label.onclick = () => { if (!expanded.delete(category)) expanded.add(category); toggle(); };
        label.setAttribute('aria-expanded', String(expanded.has(category)));
      } else {
        row.hidden = !expanded.has(category);
        label.onclick = () => jump('');
      }
      for (const filter of [...states, 'remaining']) {
        const n = items.filter(item => filter === 'remaining' ? item.state !== 'принято' : item.state === filter).length;
        const cell = row.insertCell();
        if (!n) { cell.textContent = '0'; continue; }
        const button = el('button', 'ghost', String(n));
        button.setAttribute('aria-label', name + ' · ' + (filter === 'remaining' ? 'осталось всего' : filter) + ' · ' + n);
        button.onclick = () => jump(filter);
        cell.append(button);
      }
    }
    for (const [category, directions] of categories) {
      const body = grid.createTBody();
      line(body, category, [...directions.values()].flat(), category);
      for (const [name, items] of directions) line(body, name, items, category, name);
    }
    map.replaceChildren(grid);
    map.hidden = !rows.length;
  }

  function draw() {
    scope.textContent = selection ? [selection.category, selection.direction, selection.remaining && 'Все непринятые'].filter(Boolean).join(' → ') : '';
    const query = search.value.trim().toLowerCase();
    const filtered = Boolean(query || state || priority || selection);
    const match = row => (!selection || (row.category === selection.category
      && (selection.direction === undefined || row.direction === selection.direction)
      && (!selection.remaining || row.state !== 'принято')))
      && (!state || row.state === state)
      && (!priority || row.detail.split(' · ').includes(priority))
      && (!exactId || row.id === exactId)
      && (!query || [row.id, row.category, row.direction, readable(row.detail)].join(' ').toLowerCase().includes(query));
    let count = 0;
    for (const section of content.children) {
      if (!section.matches('details')) continue;
      if (filtered && !section.hasAttribute('data-before')) section.dataset.before = String(section.open);
      if (!filtered && section.hasAttribute('data-before')) {
        section.open = section.dataset.before === 'true';
        delete section.dataset.before;
      }
      let visible = 0;
      for (const list of section.querySelectorAll('ul')) {
        let any = false;
        for (const item of list.children) {
          item.hidden = !match(item.planRow);
          if (!item.hidden) { any = true; visible++; }
        }
        list.hidden = list.previousElementSibling.hidden = !any;
      }
      section.hidden = !visible;
      if (filtered) section.open = !!visible;
      count += visible;
    }
    for (const button of totals.children) button.setAttribute('aria-pressed', String(button.dataset.state === state));
    result.textContent = count ? 'Показано ' + count + ' из ' + rows.length : 'Совпадений нет';
  }

  function overview() {
    const counts = new Map();
    for (const row of rows) counts.set(row.state, (counts.get(row.state) || 0) + 1);
    if (state && !counts.has(state)) counts.set(state, 0);
    const active = totals.contains(document.activeElement) ? document.activeElement.dataset.state : null;
    totals.replaceChildren();
    for (const [key, count] of [['', rows.length], ...counts]) {
      const label = key ? key[0].toUpperCase() + key.slice(1) : 'Все';
      const button = el('button', 'ghost', label + ' · ' + count);
      button.dataset.state = key;
      button.onclick = () => { selection = null; state = key; draw(); };
      totals.append(button);
      if (key === active) button.focus({ preventScroll: true });
    }
    preview.replaceChildren();
    const ready = mentions ? rows.filter(r => r.state === 'готово к работе' && !mentions[r.id]) : [];
    const next = ['P1', 'P2', 'P3'].map(p => ready.find(r => r.detail.split(' · ').includes(p))).find(Boolean) || ready[0];
    if (next) {
      const link = el('button', 'ghost', next.id);
      link.onclick = () => {
        state = priority = toolbar.value = '';
        selection = null;
        exactId = search.value = next.id;
        draw();
        content.querySelector('li:not([hidden])')?.scrollIntoView({ block: 'nearest' });
      };
      preview.append(el('strong', '', 'Первая по приоритету в плане'), link, el('span', '', readable(next.detail.split(' · ')[0])));
    }
    const conflicts = rows.filter(r => r.state !== 'принято' && mentions?.[r.id]);
    if (conflicts.length || !mentions) preview.append(el('small', '', !mentions ? 'Журнал выпусков недоступен' :
      'Сверить с журналом выпусков · ' + conflicts.map(r => r.id + ' (' + mentions[r.id] + ')').join(', ')));
    draw();
  }

  function planLink(view, { task, href }) {
    return [...view.querySelectorAll('button[data-plan-link]')]
      .find(button => button.dataset.planLink === href && button.closest('[data-task-id]').dataset.taskId === task);
  }

  async function showDocument(task, { label, href }) {
    const dialog = el('dialog', 'plan-document');
    const title = el('h2', '', `${task} · ${label}`);
    title.id = 'plan-document-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const message = el('p', '', 'Читаю документ…');
    message.setAttribute('role', 'status');
    const close = el('button', 'ghost', 'Закрыть');
    close.onclick = () => dialog.close();
    const actions = el('div', 'dlg-actions');
    actions.append(close);
    dialog.append(title, message, actions);
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      planLink(panel, { task, href })?.focus({ preventScroll: true });
    }, { once: true });
    dialog.showModal();
    try {
      const { file, text } = await api('/api/project-plan/document?' + new URLSearchParams({ task, href }));
      if (!dialog.open) return;
      message.textContent = file;
      const source = el('pre', '', text);
      source.tabIndex = 0;
      source.setAttribute('aria-label', 'Текст документа');
      actions.before(source);
    } catch (error) {
      if (dialog.open) message.textContent = error.message;
    }
  }

  function task(row) {
    const [title, ...fields] = row.detail.split(' · ');
    const item = el('li');
    item.dataset.taskId = row.id;
    item.planRow = row;
    if (mentions?.[row.id]) item.append(el('small', '', 'В журнале выпусков · ' + mentions[row.id]));
    const heading = el('p', 'plan-task-title');
    heading.append(el('strong', '', row.id), document.createTextNode(' · ' + readable(title)));
    const meta = fields.filter(field => readable(field).toLowerCase() !== row.state
      && !/^\[[^\]]+\]\([^)]+\)$/u.test(field) && !/^(?:участ(?:ок|ки)|архив):/iu.test(field));
    item.append(heading, el('p', 'plan-task-meta', [row.state, ...meta.map(readable)].join(' · ')));
    if (row.links?.length) {
      const links = el('div', 'plan-links');
      links.append(...row.links.map(link => {
        const button = el('button', 'ghost', link.label);
        button.dataset.planLink = link.href;
        button.setAttribute('aria-label', `${link.label} · ${row.id}`);
        button.onclick = () => showDocument(row.id, link);
        return button;
      }));
      item.append(links);
    }
    return item;
  }

  async function refresh() {
    const view = panel;
    if (!view?.isConnected || view.getAttribute('aria-busy') === 'true') return;
    view.setAttribute('aria-busy', 'true');
    try {
      const { items, mentions: releases } = await api('/api/project-plan');
      if (view !== panel || !view.isConnected) return;
      const changed = JSON.stringify(rows) !== JSON.stringify(items);
      rows = items;
      if (changed || !map.childElementCount) projectMap();
      mentions = releases === undefined ? {} : releases;
      const opened = new Set([...view.querySelectorAll('details[data-before=true], details[open]:not([data-before])')].map(d => d.dataset.category));
      const focused = document.activeElement;
      const focusedLink = focused?.closest('[data-plan-link]');
      const focusedSummary = focused?.closest('.plan-category summary')?.parentElement.dataset.category;
      const scroller = view.closest('main');
      const scrollTop = scroller?.scrollTop;
      const sections = [];
      let category, direction, group, list;
      for (const row of items) {
        if (row.category !== category) {
          category = row.category;
          direction = undefined;
          group = el('details', 'plan-category');
          group.dataset.category = category;
          group.open = opened.has(category);
          group.append(el('summary', '', category));
          sections.push(group);
        }
        if (row.direction !== direction) {
          direction = row.direction;
          list = el('ul');
          group.append(el('h3', '', direction), list);
        }
        list.append(task(row));
      }
      content.replaceChildren(...(sections.length ? sections : [el('p', 'none', 'В плане пока нет задач.')]));
      for (const section of sections) {
        for (const list of section.querySelectorAll('ul')) {
          const done = [...list.children].filter(entry => entry.planRow.state === 'принято').length;
          list.previousElementSibling.append(el('span', 'plan-count', done + ' из ' + list.childElementCount + ' принято'));
        }
        const entries = [...section.querySelectorAll('li')];
        const accepted = entries.filter(entry => entry.planRow.state === 'принято').length;
        section.querySelector('summary').append(el('span', 'plan-count', 'Принято ' + accepted + ' из ' + entries.length));
      }
      overview();
      stamp.textContent = 'Локальный PLAN.md · прочитан ' + new Date().toLocaleString('ru-RU');
      status.textContent = '';
      if (focusedLink && !focusedLink.isConnected) {
        planLink(view, { task: focusedLink.closest('[data-task-id]').dataset.taskId, href: focusedLink.dataset.planLink })?.focus({ preventScroll: true });
      } else if (focusedSummary && view.contains(focused) === false) {
        sections.find(section => section.dataset.category === focusedSummary)?.querySelector('summary')?.focus({ preventScroll: true });
      }
      if (scroller) scroller.scrollTop = scrollTop;
    } catch {
      if (view !== panel) return;
      status.textContent = 'Не удалось прочитать план. Нажмите «Обновить».';
    } finally {
      view.removeAttribute('aria-busy');
    }
  }

  function mount(box) {
    if (panel?.parentElement === box) return;
    panel = el('div', 'project-plan');
    selection = null;
    scope = el('strong');
    stamp = el('small');
    map = el('div', 'plan-map');
    const intro = el('div', 'plan-tools');
    intro.append(el('strong', '', 'Карта проекта'), stamp);
    const note = el('small', '', 'Раскройте раздел или нажмите число. В остаток входят все непринятые задачи, включая отложенные.');
    status = el('p', 'plan-status', 'Загружаю план…');
    status.setAttribute('role', 'status');
    content = el('div', 'plan-categories');
    exactId = state = priority = '';
    preview = el('div', 'plan-preview');
    totals = el('div', 'plan-totals');
    const tools = el('div', 'plan-tools');
    search = el('input');
    search.type = 'search';
    search.placeholder = 'Номер, задача или направление';
    search.setAttribute('aria-label', 'Поиск по плану');
    search.oninput = () => { exactId = ''; draw(); };
    toolbar = el('select');
    toolbar.setAttribute('aria-label', 'Приоритет');
    for (const p of ['', 'P1', 'P2', 'P3']) toolbar.add(new Option(p || 'Все приоритеты', p));
    toolbar.onchange = () => { priority = toolbar.value; draw(); };
    result = el('span');
    result.setAttribute('role', 'status');
    const reset = el('button', 'ghost', 'Сбросить фильтры');
    reset.onclick = () => { selection = null; exactId = search.value = state = priority = toolbar.value = ''; draw(); };
    tools.append(search, toolbar, reset, result);
    panel.append(status, intro, note, map, preview, totals, scope, tools, content);
    box.replaceChildren(panel);
    return refresh();
  }

  return { mount, refresh };
}
