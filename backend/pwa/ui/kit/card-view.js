import { canEditSection } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { failBlock } from './busy.js';

/** Один загрузчик на панель. При А → Б → А одного id мало: первый ответ А уже устарел. */
export function cardViewLoader({ section, drawer, body, titleEl, state, prepare, render, close, edit, markFill }) {
  let generation = 0;
  const current = request => request === generation && !state.disposed;

  async function showView(fresh, options) {
    if (state.disposed) return;
    const request = ++generation;
    // У панели-формы без просмотра «Сохранить» и «Отмена» закрывают панель.
    if (typeof section.card?.view !== 'function') { close(); return; }
    prepare();
    if (!fresh && !state.row) body.replaceChildren(h('div', { class: 'skel', style: { width: '60%' } }), h('p', { class: 'muted' }, 'Загрузка…'));
    if (!fresh && state.row) drawer.classList.add('loading');
    let next;
    try { next = fresh || (await section.get(state.id)); }
    catch (e) {
      if (!current(request)) return;
      drawer.classList.remove('loading');
      body.replaceChildren(failBlock(e, () => showView(), { text: 'Запись не открылась' }));
      titleEl.textContent = section.title;
      return;
    }
    if (!current(request)) return;
    drawer.classList.remove('loading');
    render(next, options);
    return request;
  }

  async function openView(fill) {
    const request = await showView();
    if (!current(request)) return false;
    if (section.form && canEditSection(section)) {
      if (fill) {
        await edit();
        if (current(request) && fill !== 'edit') markFill(fill);
      } else if (section.card.startEdit?.(state.row)) edit();
    }
    return current(request);
  }

  return { showView, openView };
}
