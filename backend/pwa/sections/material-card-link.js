import { session } from '../core/api.js';
import { canFollow } from '../core/route-access.js';
import { link } from '../ui/kit/index.js';
import { openCard } from '../ui/kit/card.js';
import { toastError } from '../ui/kit/toast.js';

export function materialCardLink(id, label = 'Открыть товар', catalog) {
  const href = '#stock?open=' + encodeURIComponent(id);
  if (!id || !canFollow(session, href)) return null;
  return link({ label, href, onClick: async (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const parent = event.currentTarget.closest('.drawer');
    event.preventDefault();
    try {
      const { stock } = await import('./stock.js');
      if (parent && !parent.isConnected) return;
      // В подбор возвращаем уже загруженную карточку, без второго запроса на каждую строку.
      let changed = false, viewed;
      const section = catalog ? { ...stock, get: async key => (viewed = await stock.get(key)) } : stock;
      openCard(section, { id, parent }, {
        changed() { changed = true; },
        close() {
          if (!catalog || (parent && !parent.isConnected)) return;
          if (changed) void catalog.refreshed();
          else if (String(viewed?.materialId || viewed?.id) === String(id)) catalog.viewed(viewed);
        },
      });
    } catch (error) { toastError(error, 'открыть товар'); }
  } });
}
