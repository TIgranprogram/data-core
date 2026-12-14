import { h } from '../../core/dom.js';
import { photoUrl } from '../../core/photo-url.js';
import { actions, button, confirmDlg } from '../../ui/kit/index.js';
import { sidePanel } from './book-shared.js';
import { setSideWide } from './book-side-edit.js';
import { modulesEditor } from './modules.js';

/** Настройки печатных строк шаблона, отдельно от дерева изделия. */
export function openBookModules(slot, template, { save, done, isCurrent }) {
  const editor = modulesEditor({
    value: template.defaults.modules || [],
    productId: () => template.productId,
    explicit: true,
    externalControls: true,
    save: async (modules) => {
      if (!isCurrent()) return false;
      await save({ modules }, template.defaults);
      return true;
    },
    onDone: () => { if (isCurrent()) done({ saved: true }); },
  });
  const leave = async () => !editor.busy() && (!editor.dirty() || await confirmDlg(
    'Выйти без сохранения?', 'Изменения списка модулей не сохранятся.', { okText: 'Выйти', danger: true }));
  slot._bkLeave = leave;
  async function cancel() {
    if (await leave() && isCurrent()) done({ saved: false });
  }
  slot._bkModuleCancel = cancel;
  setSideWide(slot, true, { editing: true });
  const panel = sidePanel('Модули изделия',
    actions(editor.controls, button({ label: 'Отмена', kind: 'ghost', size: 'S', onClick: cancel })),
    h('div', { 'data-book-module-fields': '' }, editor.el));
  panel.dataset.bookModuleEditor = '';
  slot.replaceChildren(panel);
  void editor.loadPhotos();
}

export function visibleShortModules(row) {
  if (row.shortModules !== true || row.presentationVersion !== 1 || row.variant !== 'short') return [];
  return (row.modules || []).filter((item) => item?.name?.trim() && Number(item.qty) > 0);
}

/** Строка и обе подписи остаются одним измеряемым блоком книжки. */
export function shortModuleBlocks(modules, photoUrls = {}) {
  const total = modules.reduce((sum, item) => sum + Number(item.qty), 0);
  return modules.map((item, index) => {
    const src = item.photoId ? photoUrl(photoUrls[String(item.photoId)]) : null;
    const details = [item.dims ? 'Габариты: ' + item.dims : '', `Количество: ${item.qty} шт.`].filter(Boolean).join(' · ');
    return h('div', { 'data-book-module': '', 'data-focus': `modules:${index + 1}` },
      src ? h('img', { 'data-book-module-image': '', src, alt: `Рисунок модуля: ${item.name}` }) : null,
      h('p', { class: 'bk-p' }, `${index + 1}. ${item.name}`),
      h('p', { class: 'bk-p' }, details),
      index === modules.length - 1 && modules.length > 1 ? h('p', { class: 'bk-p' }, `Итого модулей: ${total} шт.`) : null);
  });
}
