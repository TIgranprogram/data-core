import { h } from '../core/dom.js';
import { button } from '../ui/kit/index.js';
import { basketLineLabel } from './basket-line-facts.js';
import { basketDetailsBody } from './basket-line-details.js';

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
  return {
    control(row, details, options) {
      const title = details.label || basketLineLabel(row);
      const control = button({ label: details.name, kind: 'ghost', size: 'S', cls: 'k-cart-position-menu', onClick: () => {
        if (opened?.control === control) { close(true); return; }
        close();
        const { el: body, load } = basketDetailsBody(row, details, options);
        const id = 'cart-position-' + crypto.randomUUID();
        body.id = id;
        body.setAttribute('role', 'region');
        body.setAttribute('aria-label', 'Подробности: ' + title);
        const detail = h('tr', { class: 'cart-review-detail' }, h('td', { colspan: columns }, body));
        control.closest('tr').after(detail);
        control.setAttribute('aria-expanded', 'true');
        control.setAttribute('aria-controls', id);
        opened = { control, detail };
        void load();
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
