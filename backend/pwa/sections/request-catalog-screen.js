import { canUseRequestCart, session } from '../core/api.js';
import { canOpen } from '../core/route-access.js';
import { go } from '../core/router.js';
import { hint, link } from '../ui/kit/index.js';
import { openCard } from '../ui/kit/card.js';
import { requestCart } from './request-cart.js';

export const requestCatalogScreen = {
  title: 'Каталог номенклатуры',
  mount(host) {
    if (!canUseRequestCart() || !canOpen(session, 'requestcart')) {
      host.append(hint('Для вашей роли доступен просмотр прайсов.'), link({ label: 'Прайсы поставщиков', href: '#suppliercatalog' }));
      return;
    }
    const card = openCard({ ...requestCart, newTitle: 'Каталог номенклатуры' }, { mode: 'create', host },
      { changed() {}, close: () => go('requests') });
    return { destroy: card.close, canLeave: card.canLeave };
  },
};
