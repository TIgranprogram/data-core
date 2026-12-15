import { draggable } from './drag.js';
import { toastError } from './toast.js';

/** Перетаскивание отдельной карточки и, при наличии маршрута, группы целиком. */
export function boardDrag(board, el, canMove, dropTo) {
  const frame = (rows, group) => board.dragCaption ? { caption: board.dragCaption(rows, group) } : undefined;
  function row(card, entry, from) {
    const extra = canMove && board.extraDrag?.([entry], from, false);
    const isExtra = (target) => extra && target.matches(extra.selector);
    draggable(card, {
      frame: frame([entry], false),
      canStart: () => canMove,
      targetSel: extra ? `.col, ${extra.selector}` : '.col',
      scroller: el, scrollAxis: 'x',
      canDrop: (target) => isExtra(target) ? el.contains(target) && extra.canDrop(target)
        : (el.contains(target) || board.externalDrop?.(target)) && target.dataset.key !== from && (!board.canDrop || board.canDrop(entry, target.dataset.key)),
      onReject: (target) => { if (isExtra(target)) extra.onReject?.(target); },
      onDrop: (target) => isExtra(target) ? Promise.resolve(extra.run(target)).catch(toastError)
        : dropTo(card, entry, target),
    });
  }

  function group(card, rows, from) {
    const extra = canMove && board.extraDrag?.(rows, from, true);
    if (!extra) return;
    draggable(card, {
      frame: frame(rows, true),
      handleSel: '.db-oh-main', targetSel: extra.selector, scroller: el, scrollAxis: 'x',
      canDrop: (target) => el.contains(target) && extra.canDrop(target),
      onReject: (target) => extra.onReject?.(target),
      onDrop: (target) => Promise.resolve(extra.run(target)).catch(toastError),
    });
  }

  return { row, group };
}
