import { session } from '../../core/api.js';
import { patch } from '../../core/router.js';
import { button } from '../../ui/kit/index.js';

export const allowed = () => session.sees('offerproject');

export function projectEntry() {
  if (!allowed()) return [];
  return [button({ label: 'КП из ТЗ', title: 'Загрузить ZIP с ТЗ или открыть сохранённое КП', onClick: () => patch({ of: 'offerproject', open: 'list', new: undefined, fill: undefined }, { kind: 'card' }) })];
}
