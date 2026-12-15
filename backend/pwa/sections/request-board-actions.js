import { patch } from '../core/router.js';
import { iconButton, toast, toastError } from '../ui/kit/index.js';
import { canMoveBasketRequests } from './request-basket-moves.js';
import { requestHeading } from './request-position-card.js';
import { advance } from './request-step.js';
import { pickRequestSupplier } from './request-supplier-pick.js';

export function formationActions(r, ctx) {
  const hasSupplier = !!r.supplierId;
  const choose = iconButton({ icon: '⇄', label: hasSupplier ? 'Сменить поставщика' : 'Выбрать поставщика', size: 'S',
    onClick: async () => {
      try { if (await pickRequestSupplier(r, { formation: true })) ctx.changed(); }
      catch (error) { toastError(error); }
    } });
  const edit = iconButton({ icon: '✎', label: 'Редактировать заявку', size: 'S', onClick: () => patch({ of: undefined, open: r.id, fill: 'edit', new: undefined, draftLines: undefined }, { replace: false }) });
  if (!canMoveBasketRequests([r])) return [edit];
  return [edit, choose];
}

export function formationOrderAction(r, patchStatus) {
  if (!r.supplierId || !canMoveBasketRequests([r])) return null;
  return { label: 'В «Заказать»', run: async () => {
    if (!(await advance(r, 'ordered', patchStatus))) return false;
    toast([requestHeading(r), '«Заказать»', r.supplierName?.trim()].filter(Boolean).join(' · '));
    return true;
  } };
}
