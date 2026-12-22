import { materialCardLink } from './material-card-link.js';
import { h } from '../core/dom.js';
import { actions, button, hint, posPic, stack } from '../ui/kit/index.js';
import { pic } from '../ui/kit/stock-pic.js';
import { readonlyGroup } from '../ui/kit/readonly.js';
import { positionPhotos } from './basket-line-facts.js';
import { purchasePositionItems } from './request-basket-purchase-menu.js';

export function basketLineTitle({ name, number }) {
  return h('span', null, number ? h('small', { class: 'muted' }, number + ' · ') : null, h('strong', null, name));
}

export function basketLineCaption({ article, color }) {
  return [article && 'Арт. ' + article, color && 'Цвет: ' + color].filter(Boolean).join(' · ');
}

export function positionThumbnail(row, cls) {
  return thumbnailFromPhotos(positionPhotos(row), cls);
}

function thumbnailFromPhotos(photos, cls) {
  return pic(photos[0], { fallback: photos.slice(1), cls });
}

export function basketLinePicture(details, label, row, { zoom = false } = {}) {
  const photos = row ? positionPhotos(row, details?.photos || []) : details?.photos || [];
  const photo = zoom && photos.length ? posPic(photos[0], 'sm', { fallback: photos.slice(1) }) : thumbnailFromPhotos(photos);
  if (!photo) return label;
  const item = actions(photo, label);
  item.classList.add('k-cart-position');
  return item;
}

export function basketDetailsBody(row, details, options) {
  const facts = readonlyGroup({ rows: [['Артикул', details.article], ['Цвет', details.color], ['Примечание', options?.note]] });
  const photos = positionPhotos(row, details.photos);
  const image = photos.length ? posPic(photos[0], 'lg', { fallback: photos.slice(1) }) : null;
  const history = stack(hint('Загрузка…'));
  const load = async () => {
    try {
      const { items, actions: choices, empty } = await purchasePositionItems(row, options);
      if (!history.isConnected) return;
      const choice = item => item.materialId ? materialCardLink(item.materialId, item.label, details.cardEvents) : item.href ? h('a', { href: item.href }, item.label) :
        item.onSelect ? button({ label: item.label, kind: 'ghost', size: 'S', onClick: () => item.onSelect() }) : item.label;
      history.replaceChildren(
        items.length ? h('strong', null, 'Поставщики из закупок') : hint(empty),
        items.length ? actions(...items.map(choice)) : null,
        choices.length ? actions(...choices.map(choice)) : null,
      );
    } catch { if (history.isConnected) history.replaceChildren(hint('История закупок не загрузилась')); }
  };
  return { el: stack(image || facts ? actions(image, facts) : null, history), load };
}
