function readable(field) {
  return field.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/\*\*|\x60/gu, '').trim();
}

export function createProjectPlanView({ api, el }) {
  let panel;

  function task(row) {
    const [title, ...fields] = row.detail.split(' · ');
    const item = el('li');
    item.dataset.taskId = row.id;
    const heading = el('p', 'plan-task-title');
    heading.append(el('strong', '', row.id), document.createTextNode(' · ' + readable(title)));
    const meta = fields.filter(field => readable(field).toLowerCase() !== row.state
      && !/^\[[^\]]+\]\([^)]+\)$/u.test(field) && !/^(?:участ(?:ок|ки)|архив):/iu.test(field));
    item.append(heading, el('p', 'plan-task-meta', [row.state, ...meta.map(readable)].join(' · ')));
    return item;
  }

  async function refresh() {
    const view = panel;
    if (!view?.isConnected || view.getAttribute('aria-busy') === 'true') return;
    view.setAttribute('aria-busy', 'true');
    try {
      const { items } = await api('/api/project-plan');
      const opened = new Set([...view.querySelectorAll('details[open]')].map(d => d.dataset.category));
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
      view.replaceChildren(...(sections.length ? sections : [el('p', 'none', 'В плане пока нет задач.')]));
    } catch {
      view.replaceChildren(el('p', 'none', 'Не удалось прочитать план. Нажмите «Обновить».'));
    } finally {
      view.removeAttribute('aria-busy');
    }
  }

  function mount(box) {
    if (panel?.parentElement === box) return;
    panel = el('div', 'project-plan');
    panel.setAttribute('aria-live', 'polite');
    panel.append(el('p', 'none', 'Загружаю план…'));
    box.replaceChildren(panel);
    return refresh();
  }

  return { mount, refresh };
}
