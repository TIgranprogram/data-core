import { current, go } from '../core/router.js';

export const stockCopyId = () => /^copy:(.+)$/.exec(current().params.new || '')?.[1];
export const stockCopyAction = materialId => ({
  label: 'Копировать карточку', more: true,
  run: () => go('stock', { new: 'copy:' + materialId }),
});
