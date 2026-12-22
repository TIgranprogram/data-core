import { session } from '../../core/api.js';
import { patch } from '../../core/router.js';
import { button, openPopMenu } from '../../ui/kit/index.js';

export const allowed = () => session.sees('offerproject');

export function projectEntry() {
  if (!session.canEditOrders || !session.canMoney) return [];
  const anchor = button({ label: 'Другие способы ▾', title: 'Создать КП по шагам или из технического задания',
    onClick: () => session.canEditOrders && session.canMoney && openPopMenu({ anchor, side: 'down', groups: [{ items: [
      { label: 'Новое КП по шагам', onSelect: () => patch({ of: 'offerfunnel', new: '1', open: undefined }) },
      { label: 'Расширенная форма', onSelect: () => patch({ of: undefined, new: 'classic', open: undefined }) },
      allowed() && { label: 'КП из ТЗ', onSelect: () => patch({ of: 'offerproject', open: 'list', new: undefined, fill: undefined }, { kind: 'card' }) },
    ] }] }) });
  anchor.setAttribute('aria-haspopup', 'menu');
  return [anchor];
}
