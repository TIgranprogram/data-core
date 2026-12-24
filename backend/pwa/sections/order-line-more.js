/**
 * Подробности позиции заказа — раскрываются под её строкой в таблице «Позиции» (владелец 2026-11-15: вместо отдельной панели позиции).
 * Карточки: «Состав», «Выполнение», «Вложения», «Документы» (заготовки — C121). Деньги и правка позиции — в договоре.
 */
import { h } from '../core/dom.js';
import { date, qty } from '../core/format.js';
import { api } from '../core/api.js';
import { button, card, badge, empty, stack, busyBlock, failBlock, DESIGN_STATUS } from '../ui/kit/index.js';
import { tileGrid } from '../ui/kit/blocks.js';
import { readonlyGroup } from '../ui/kit/readonly.js';
import { toastError } from '../ui/kit/toast.js';
import { markToday } from './orders.js';
import { patch, go } from '../core/router.js';
import { lineFilesCard } from './order-line-files.js';
import { documentsCard } from './order-line-passports.js';

const box = (title, rows, acts) => card({ size: 'M', title, variant: 'fields', body: rows.length ? readonlyGroup({ rows }) : null, actions: acts.filter(Boolean) });

/** «Состав»: до 6 строк из GET /showcase/:id (composition), только чтение; «Весь состав» — изделие. */
function compositionCard(l) {
  const body = h('div');
  const open = () => patch({ of: 'products', open: l.productId, new: undefined }, { replace: false });
  const load = async () => {
    body.replaceChildren(busyBlock('состав', { retry: load }));
    try {
      const p = await api(`/showcase/${l.productId}`);
      const lines = p.composition || [];
      if (!lines.length) { body.replaceChildren(empty({ title: 'Состав не заполнен', hint: 'Откройте изделие → «Изменить состав», чтобы добавить модули и детали.' })); return; }
      const rows = lines.slice(0, 6).map((x) => [x.name || 'Без названия', `${qty(x.quantity)} ${x.unit || 'шт'}`]);
      body.replaceChildren(readonlyGroup({ rows }), lines.length > 6 ? h('p', { class: 'muted small' }, `и ещё ${lines.length - 6}`) : null);
    } catch (e) { body.replaceChildren(failBlock(e, load, { text: 'Состав не загрузился' })); }
  };
  if (l.productId) load(); else body.replaceChildren(h('p', { class: 'muted small' }, 'У позиции нет изделия.'));
  return card({ size: 'M', title: 'Состав', variant: 'fields', body, actions: l.productId ? [button({ label: 'Весь состав', size: 'S', kind: 'ghost', onClick: open })] : [] });
}

/** «Выполнение»: проектирование позиции (задача «Проектирования» по incomeId) + отгрузка. */
function executionCard(l, d, rows, acts) {
  const ONE = { queue: 'на распределении', work: 'в работе', done: 'готово', paused: 'на паузе', cancelled: 'снята' }; // DESIGN_STATUS — во множественном (колонки доски)
  const design = h('div');
  const orderId = l.orderId || d.orderId;
  if (orderId) api('/design-tasks', { query: { orderId, limit: 200 } }).then((r) => {
    const t = (r.items || []).find((x) => String(x.incomeId) === String(l.id));
    design.replaceChildren(readonlyGroup({ rows: [['Проектирование', t
      ? h('span', null, h('a', { href: '#', onclick: (e) => { e.preventDefault(); e.stopPropagation(); go('design', { open: t.id }); } }, `задача D-${t.seq}`), ' ', badge(ONE[t.status] || t.status, DESIGN_STATUS[t.status]?.tone || 'dim'))
      : h('span', { class: 'muted' }, 'задачи нет')]] }));
  }).catch(() => {}); // нет прав на «Проектирование» или сбой — карточка без этой строки
  return card({ size: 'M', title: 'Выполнение', variant: 'fields', body: stack(design, rows.length ? readonlyGroup({ rows }) : null), actions: acts.filter(Boolean) });
}

/** Без положительного количества заказа показываем только факт отгрузки. */
export function shippedText({ shipped, qty: ordered }) {
  if (!Number.isFinite(shipped)) return '';
  return qty(shipped) + (Number.isFinite(ordered) && ordered > 0 ? ' из ' + qty(ordered) : '');
}

/** lineMore(l, o — договор, d — заказ, { reload, editable, closed, passports }) → сетка карточек. passports — pack вкладки (C138). */
export function lineMore(l, o, d, { reload, editable, passports }) {
  const qtyN = Number(l.qty) || 0, shipped = Number(l.shipped) || 0;
  const fact = shippedText(l);
  const ownDate = l.shipDate && d.deadline && String(l.shipDate).slice(0, 10) !== String(d.deadline).slice(0, 10);
  const done = (r) => { if (r) reload(); };
  const fail = (e) => toastError(e);
  // деньги и правка позиции — в договоре («⋯ → Договор»), здесь только сама позиция (владелец 15.11)
  const cards = [
    // заготовки C121 (владелец 15.11: «накидай куски, потом дорабатываем») — порядок: из чего состоит → работы → вложения → документы
    compositionCard(l),
    executionCard(l, d, [
      ['Отгружено', fact ? `${fact} ${l.unit || ''}`.trim() : '—'],
      ownDate ? ['Отгрузка', date(l.shipDate)] : null,
    ].filter(Boolean), [
      editable && shipped < qtyN && !l.shipDate && button({ label: 'Отгрузить сегодня', size: 'S', onClick: () => markToday(l, 'shipDate').then(done).catch(fail) }),
    ]),
    lineFilesCard(l),
    documentsCard(l, d, passports),
  ].filter(Boolean);
  return tileGrid(...cards);
}
