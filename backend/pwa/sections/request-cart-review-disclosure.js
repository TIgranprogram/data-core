import { h } from '../core/dom.js';
import { actions, button, hint, stack } from '../ui/kit/index.js';
import { purchasePositionItems } from './request-basket-purchase-menu.js';

export function reviewDisclosure(columns) {
  let opened;
  const close = (focus = false) => {
    if (!opened) return;
    const { control, detail } = opened;
    opened = null;
    control.setAttribute('aria-expanded', 'false');
    control.removeAttribute('aria-controls');
    detail.remove();
    if (focus) control.focus({ preventScroll: true });
  };
  async function populate(container, row, options) {
    const { items, actions: choices, empty } = await purchasePositionItems(row, options);
    if (!container.isConnected) return;
    const choice = item => item.href ? h('a', { href: item.href }, item.label) :
      item.onSelect ? button({ label: item.label, kind: 'ghost', size: 'S', onClick: () => item.onSelect() }) : item.label;
    container.replaceChildren(...[
      items.length ? h('strong', null, 'Поставщики из закупок') : hint(empty),
      items.length ? actions(...items.map(choice)) : null,
      choices.length ? actions(...choices.map(choice)) : null,
    ].filter(Boolean));
  }
  return {
    control(row, options) {
      const title = row.name || row.title;
      const control = button({ label: title, kind: 'ghost', size: 'S', cls: 'k-cart-position-menu', onClick: () => {
        if (opened?.control === control) { close(true); return; }
        close();
        const body = stack(hint('Загрузка…'));
        const id = 'cart-position-' + crypto.randomUUID();
        body.id = id;
        body.setAttribute('role', 'region');
        body.setAttribute('aria-label', 'Подробности: ' + title);
        const detail = h('tr', { class: 'cart-review-detail' }, h('td', { colspan: columns }, body));
        control.closest('tr').after(detail);
        control.setAttribute('aria-expanded', 'true');
        control.setAttribute('aria-controls', id);
        opened = { control, detail };
        populate(body, row, options).catch(() => { if (body.isConnected) body.replaceChildren(hint('История закупок не загрузилась')); });
      } });
      control.setAttribute('aria-label', title);
      control.setAttribute('aria-expanded', 'false');
      return control;
    },
    bind(root) {
      root.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !opened || event.target.closest('[role="combobox"], [role="listbox"]')) return;
        event.preventDefault(); event.stopPropagation(); close(true);
      }, true);
      root.addEventListener('click', event => {
        if (event.target.closest('button,a,input,label,select,textarea,.cart-review-detail')) return;
        event.target.closest('tr')?.querySelector('.k-cart-position-menu')?.click();
      });
      return root;
    },
  };
}
