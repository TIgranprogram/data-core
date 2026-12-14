/** Ввод и кнопки открытого редактора не запускают повторное открытие родительского поля. */
export function bindBookInlineEvents(view, open) {
  view.addEventListener('click', (event) => {
    if (event.target?.closest?.('.bk-ed, a, button, input, textarea, select, [contenteditable]')) return;
    open();
  });
  view.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || (event.key === ' ' && view.matches('[data-measurement]'))) && event.target === view) { event.preventDefault(); open(); }
  });
}

export function clearBookSide(slot, side, choicesApi) {
  slot._bkLeave = null;
  slot._bkModuleCancel = null;
  slot._bkOpening = null;
  choicesApi?.hideSimple(false);
  side.classList.remove('is-wide', 'is-editing');
  side.closest('.bk-main')?.classList.remove('is-edit-wide');
}

export function bookEscapeHandler(S, slot) {
  return (e) => {
    if (e.key !== 'Escape' || document.querySelector('.modal-back:not(.bk-back)')) return;
    if (S.template?.variant === 'short' && slot.contains(e.target)
      && e.target.matches?.('[role="combobox"][aria-expanded="true"]')) return;
    e.stopImmediatePropagation(); e.preventDefault();
    if (S.cur) S.cur.cancel();
    else void slot._bkModuleCancel?.();
  };
}

/** «Только в этом паспорте»: ручное имя не возвращается к имени изделия при обновлении черновика. */
export function passportNamePatch(row, name, nameSource) {
  const title = name.trim();
  if (!title) throw new Error('Введите название для печати.');
  return { name: title, manualText: [...new Set([...(row.manualText || []), 'name'])],
    ...(row.updatedAt ? { expectedUpdatedAt: row.updatedAt } : {}), ...(nameSource ? { nameSource } : {}) };
}
