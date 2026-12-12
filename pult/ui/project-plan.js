function readable(field) {
  return field.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/\*\*|\x60/gu, '').trim();
}

export function createProjectPlanView({ api, el }) {
  let panel, status, content;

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
      const { items } = await api('/api/project-plan');
      if (view !== panel || !view.isConnected) return;
      const opened = new Set([...view.querySelectorAll('details[open]')].map(d => d.dataset.category));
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
    status = el('p', 'plan-status', 'Загружаю план…');
    status.setAttribute('role', 'status');
    content = el('div', 'plan-categories');
    panel.append(status, content);
    box.replaceChildren(panel);
    return refresh();
  }

  return { mount, refresh };
}
