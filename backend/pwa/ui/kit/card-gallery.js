import { PREFIX } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { openZoom } from './gallery.js';

import { photoDrop } from './photos.js';
import { confirmDlg } from './dialog.js';
import { toast, toastError } from './toast.js';

// Общие операции фото работают с той записью, к которой принадлежит эта галерея.
export function cardPhotos(card, row, { canEdit, onChange }) {
  const pics = card.gallery?.(row) || [];
  const canPhoto = canEdit && card.photoAdd;
  const gal = pics.length ? gallery(pics, canPhoto && card.photoRemove ? async (p) => {
    if (!(await confirmDlg('Убрать фото?', 'Фото пропадёт из карточки.', { okText: 'Убрать' }))) return;
    try { onChange(await card.photoRemove(row, p.id)); toast('Фото убрано'); } catch (e) { toastError(e); }
  } : null, canEdit && card.photoMain ? async (p) => {
    try { onChange(await card.photoMain(row, p.id)); toast('Главное фото выбрано'); } catch (e) { toastError(e); }
  } : null) : null;
  const drop = canPhoto ? photoDrop({ attach: (pid) => card.photoAdd(row, pid), done: (saved) => { onChange(saved); toast('Фото добавлено'); }, searchText: card.photoSearch?.(row) }) : null;
  return { gallery: gal, drop, remove: gal?.delBtn };
}

/** Фото записи: большое + миниатюры; клик — на весь экран (Esc / клик — закрыть). pics: [{ url, thumb }] */
export function gallery(pics, onRemove, onMain) {
  const big = h('img', { class: 'g-big', src: PREFIX + (pics[0].medium || pics[0].url), alt: 'Фото', loading: 'lazy', decoding: 'async', tabindex: 0, title: 'Открыть крупно' });
  let cur = 0;
  // первое фото — главное (обложка в списках); ☆ на миниатюре ставит это фото первым — без лишнего шага
  const star = (p, i) => (onMain ? h('button', { type: 'button', class: 'pf-main' + (i ? '' : ' on'), title: i ? 'Сделать главным' : 'Главное фото', 'aria-label': i ? 'Сделать главным' : 'Главное фото', onclick: (e) => { e.stopPropagation(); if (i) onMain(p); } }, i ? '☆' : '★') : null);
  const show = (i) => { cur = i; big.src = PREFIX + (pics[i].medium || pics[i].url); strip.querySelectorAll('img').forEach((x, j) => x.classList.toggle('active', j === i)); };
  const strip = pics.length > 1 ? h('div', { class: 'g-strip' }, pics.map((p, i) => h('div', { class: 'g-th' }, h('img', { src: PREFIX + (p.thumb || p.url), alt: '', loading: 'lazy', decoding: 'async', class: i ? '' : 'active', onclick: () => show(i) }), star(p, i)))) : h('div');
  const enlarge = () => openZoom(pics, cur);
  big.addEventListener('click', enlarge);
  big.addEventListener('keydown', (e) => {
    if (!['Enter', ' '].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation(); enlarge();
  });
  const del = onRemove ? h('button', { class: 'btn btn-ghost btn-sm g-del', type: 'button', title: 'Убрать это фото из карточки', onclick: (e) => { e.stopPropagation(); onRemove(pics[cur]); } }, 'Убрать фото') : null;
  const mainHint = onMain && pics.length > 1 ? h('p', { class: 'hint' }, 'Первое фото — главное. Чтобы выбрать другое, нажмите ☆ на миниатюре.') : null;
  // «Убрать фото» уезжает к зоне загрузки (card() ставит её рядом с photoDrop); сама галерея кнопку не рисует
  const g = h('div', { class: 'gallery' }, big, strip, mainHint);
  g.delBtn = del;
  return g;
}
