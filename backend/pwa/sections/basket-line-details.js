import { h } from '../core/dom.js';
import { actions, button, hint, posPic, stack } from '../ui/kit/index.js';
import { pic } from '../ui/kit/stock-pic.js';
import { readonlyGroup } from '../ui/kit/readonly.js';
import { purchasePositionItems } from './request-basket-purchase-menu.js';

export function basketLineTitle({ name, number }) {
  return h('span', null, number ? h('small', { class: 'muted' }, number + ' · ') : null, h('strong', null, name));
}

export function basketLineCaption({ article, color }) {
  return [article && 'Арт. ' + article, color && 'Цвет: ' + color].filter(Boolean).join(' · ');
}

export function basketLinePicture(details, label) {
  if (!details) return label;
  const photo = pic(details.photos[0], { fallback: details.photos.slice(1) });
  if (!photo) return label;
  const item = actions(photo, label);
  item.classList.add('k-cart-position');
  return item;
}

export function basketDetailsBody(row, details, options) {
  const facts = readonlyGroup({ rows: [['Артикул', details.article], ['Цвет', details.color]] });
  const image = details.photos.length ? posPic(details.photos[0], 'lg', { fallback: details.photos.slice(1) }) : null;
  const history = stack(hint('Загрузка…'));
  const load = async () => {
    try {
      const { items, actions: choices, empty } = await purchasePositionItems(row, options);
      if (!history.isConnected) return;
      const choice = item => item.href ? h('a', { href: item.href }, item.label) :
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
