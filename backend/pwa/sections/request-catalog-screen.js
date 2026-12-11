import { canUseRequestCart, session } from '../core/api.js';
import { canOpen } from '../core/route-access.js';
import { go } from '../core/router.js';
import { actions, hint } from '../ui/kit/index.js';
import { openCard } from '../ui/kit/card.js';
import { catalogCreatePosition, supplierPricesLink } from './request-catalog-position.js';
import { standaloneRequestCart } from './request-cart.js';

export const requestCatalogScreen = {
  title: 'Каталог номенклатуры',
  mount(host) {
    if (!canUseRequestCart() || !canOpen(session, 'requestcart')) {
      let editor;
      const create = catalogCreatePosition('', { opened: card => { editor = card; }, closed: () => { editor = null; } });
      host.append(hint('Для вашей роли доступен просмотр прайсов.'), actions(create, supplierPricesLink()));
      return { destroy: () => editor?.close(), canLeave: () => editor?.canLeave() ?? true };
    }
    const card = openCard({ ...standaloneRequestCart, newTitle: 'Каталог номенклатуры' }, { mode: 'create', host },
      { changed() {}, close: () => go('requests') });
    return { destroy: card.close, canLeave: card.canLeave };
  },
};
