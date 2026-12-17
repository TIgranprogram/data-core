import { session } from '../../core/api.js';
import { patch } from '../../core/router.js';
import { button } from '../../ui/kit/index.js';

export const allowed = () => session.sees('offerproject');

export function projectEntry() {
  if (!allowed()) return [];
  return [button({ label: 'Проекты КП', title: 'Позиции Hermes, расчёт и выпуск КП по фирмам', onClick: () => patch({ of: 'offerproject', open: 'list', new: undefined, fill: undefined }, { kind: 'card' }) })];
}
