import { session } from '../core/api.js';
import { canFollow } from '../core/route-access.js';
import { link } from '../ui/kit/index.js';
import { openCard } from '../ui/kit/card.js';
import { toastError } from '../ui/kit/toast.js';

export function materialCardLink(id, label = 'Открыть товар') {
  const href = '#stock?open=' + encodeURIComponent(id);
  if (!id || !canFollow(session, href)) return null;
  return link({ label, href, onClick: async (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const parent = event.currentTarget.closest('.drawer');
    event.preventDefault();
    try {
      const { stock } = await import('./stock.js');
      if (parent && !parent.isConnected) return;
      openCard(stock, { id, parent }, { changed() {}, close() {} });
    } catch (error) { toastError(error, 'открыть товар'); }
  } });
}
