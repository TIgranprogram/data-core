import { button, toast } from '../ui/kit/index.js';
import { errText } from '../ui/kit/errors.js';
import { refreshCatalogItems } from './request-catalog-position.js';
import { exportCart } from './request-cart-output.js';

export function cartExcelButton(disabled, currentRows, numberOf, suppliers, articles) {
  return button({ label: 'Скачать Excel', disabled, onClick: async event => {
    const control = event.currentTarget;
    const hadFocus = document.activeElement === control;
    try {
      if (!articles) articles = await new Promise((resolve, reject) => refreshCatalogItems(resolve, reject));
      exportCart(currentRows(), numberOf, suppliers, articles);
    } catch (error) {
      toast('Не удалось скачать Excel', { error: true, sub: errText(error) });
      if (hadFocus) requestAnimationFrame(() => {
        const active = document.activeElement;
        if (control.isConnected && !control.disabled && (active == null || active === document.body || active === control)) {
          control.focus({ preventScroll: true });
        }
      });
    }
  } });
}
