import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { toastError, toast, link, actions, button, confirmDlg } from '../ui/kit/index.js';

/** Выбор общий с таблицей позиций. Завершённые задания повторяют только явным действием. */
export function orderDesign(order, lines, reload, many, selected = new Map()) {
  if (!session.sees('design')) return null;
  const items = lines.filter(l => l.designState && !l.cancelledAt);
  if (!items.length) return null;
  const can = session.canEditOrders && !order.activeArchiveVersion && ['new', 'production'].includes(order.stage);
  const box = h('div');
  let busy = false;
  const href = '#design?view=board&orderId=' + encodeURIComponent(order.id) + '&status=queue,work,done,paused';
  async function send(rows, repeat = false) {
    if (busy || !rows.length || !can) return;
    busy = true;
    try {
      if (repeat && !await confirmDlg('Повторное проектирование', 'Создать новые задачи для позиций с завершёнными или отменёнными задачами (' + rows.length + ')?', { okText: 'Создать задачи' })) return;
      const result = await api('/design-tasks/from-order', { method: 'POST', body: {
        orderId: order.id, lineIds: rows.map(l => String(l.id)), onlyMissing: !repeat,
      } });
      toast(result.created ? 'Передано в проектирование: ' + result.created : 'Новых задач нет. Проверьте уже переданные позиции.');
      window.dispatchEvent(new CustomEvent('data-changed'));
      await reload();
    } catch (e) { toastError(e, 'передать в проектирование'); }
    finally { busy = false; }
  }
  function paint() {
    const picked = selected.size > 0;
    const scope = picked ? items.filter(l => selected.has(String(l.id))) : items;
    const pending = scope.filter(l => l.designState === 'pending' && (l.productId
      ? l.matched !== false && l.matchStatus !== 'auto'
      : picked && l.lineType !== 'new_product' && l.matchingMode !== 'manual'));
    const done = picked ? scope.filter(l => ['done', 'cancelled'].includes(l.designState)) : [];
    const total = items.filter(l => !['pending', 'cancelled'].includes(l.designState)).length;
    const cancelled = items.filter(l => l.designState === 'cancelled').length;
    const caption = many ? 'Договор ' + (order.orderNo || 'без номера') + ' · ' : '';
    const assigned = items.filter(l => l.designState !== 'pending' || (l.productId && l.matched !== false && l.matchStatus !== 'auto') || pending.includes(l)).length;
    if (!assigned && !pending.length) { box.replaceChildren(); return; }
    box.replaceChildren(actions(
      h('b', null, caption + 'Проектирование · передано ' + total + ' из ' + assigned),
      cancelled ? h('span', null, 'Отменено задач: ' + cancelled + (can ? '. Отметьте позицию для повтора.' : '')) : null,
      can && pending.length ? button({ kind: 'primary', size: 'S',
        label: (picked ? 'Передать отмеченные' : 'Передать в проектирование') + ' (' + pending.length + ')',
        onClick: () => send(pending) }) : null,
      total ? link({ href, label: 'Открыть в проектировании' }) : null,
      can && done.length ? button({ size: 'S', label: 'Повторить проектирование (' + done.length + ')', onClick: () => send(done, true) }) : null,
    ));
  }
  box.addEventListener('selectionchange', paint);
  paint();
  return box;
}
