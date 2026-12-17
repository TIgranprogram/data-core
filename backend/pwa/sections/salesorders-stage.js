import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { isoDay } from '../core/format.js';
import { row as kitRow, toast, modal } from '../ui/kit/index.js';
import { toggle } from '../ui/kit/guide.js';
import { nextCard } from '../ui/kit/screens/blocks.js';
import { STAGE } from './order-stage.js';
import { heading } from './order-options.js';
import { canEditOrder as editableOrder } from './order-archive.js';
import { NEXT_TIP, STAGE_NOW } from './order-blocks.js';
import { distribution, isService, liveLines } from './salesorders-next.js';

export const NEXT = { new: 'production', production: 'ready', ready: 'shipped', shipped: 'closed' };
export const NEXT_LABEL = { new: 'В производство', production: 'Готово к отгрузке', ready: 'Отгружен', shipped: 'Завершить этап' };
const stageBody = stage => stage === 'production' ? { stage, requireDistribution: true } : { stage };
const STAGE_ORDER = Object.keys(STAGE);

export const uniq = (a) => [...new Set(a.filter(Boolean))];

const sumOf = (os, k) => os.reduce((s, o) => s + (Number(o[k]) || 0), 0);
/** Карточка заказа с сервера → вид строки раздела (id = key). */
export function shape(d) {
  const os = d.orders || [];
  return { ...d, id: d.key, orderNos: os.map((o) => o.orderNo), customers: uniq(os.map((o) => o.customer)), companyNames: uniq(os.map((o) => o.companyName)),
    lineCount: os.filter(o => o.stage !== 'cancelled').reduce((s, o) => s + (o.lines ? liveLines(o).length : o.lineCount || 0), 0), amount: sumOf(os, 'amount'), paidAmount: sumOf(os, 'paidAmount') };
}

export const full = async (r) => (r.orders ? r : shape(await api(`/production-orders/${encodeURIComponent(r.key)}`)));

/** Договор: свой этап (PATCH /salesorders/:id), с отменой. */
export async function setContractStage(r, stage) {
  const saved = await api(`/salesorders/${r.id}`, { method: 'PATCH', body: { ...stageBody(stage), ...(stage === 'shipped' && !r.shipDate ? { shipDate: isoDay() } : {}) } });
  toast(`Договор ${r.orderNo || ''} → ${STAGE[stage].label}`, { undo: async () => { await api(`/salesorders/${r.id}`, { method: 'PATCH', body: { stage: r.stage } }); window.dispatchEvent(new CustomEvent('data-changed')); } });
  return saved;
}

/** Договоры заказа, которые отстают от этапа `stage` (отменённые не в счёт). */
const lagging = (r, stage) => (r.orders || []).filter((o) => o.stage !== 'cancelled' && STAGE_ORDER.indexOf(o.stage || 'new') < STAGE_ORDER.indexOf(stage));
/** Выбор договоров галочками: все отстающие отмечены. null — отказались, иначе id выбранных. */
function pickContracts(r, stage, list) {
  const picked = new Set(list.map(o => o.id));
  return modal({
    title: `${heading(r)}: «${STAGE[stage].label}»`, okText: 'Применить к выбранным',
    body: h('div', null, h('p', { class: 'muted' }, 'Отметьте договоры, у которых сменится этап. Остальные останутся как есть.'),
      ...list.map(o => toggle({ checked: true, onChange: checked => checked ? picked.add(o.id) : picked.delete(o.id),
        label: kitRow({ title: 'Договор ' + (o.orderNo || '—'),
          meta: [o.customer, 'сейчас: ' + (STAGE[o.stage || 'new']?.label || o.stage)].filter(Boolean).join(' · ') }) }))),
    onOk: async () => { if (!picked.size) throw new Error('Отметьте хотя бы один договор'); return [...picked]; },
  });
}
/** Заказ: следующий этап. Несколько отстающих договоров — выбор галочками; все выбраны — сервер подтягивает отстающие. null — отказались. */
export async function setStage(r, stage) {
  // строка списка — без договоров: догрузить карточку, чтобы показать выбор
  if (!r.orders) r = await full(r);
  const list = lagging(r, stage);
  if (list.some(o => o.stage === 'new' && !distribution(o).ready)) {
    throw new Error('Сначала добавьте и распределите позиции каждого договора. Проверьте заявки на новые изделия.');
  }
  const ids = list.length > 1 ? await pickContracts(r, stage, list) : list.map(o => o.id);
  if (!ids?.length) return null;
  const body = { ...stageBody(stage), expectedOrderIds: r.orders.map(o => o.id), selectedOrderIds: ids };
  const saved = await api(`/production-orders/${encodeURIComponent(r.key)}/stage`, { method: 'POST', body });
  toast(`${heading(r)} → ${STAGE[stage].label}${saved?.changed?.length ? ` (договоров: ${saved.changed.length})` : ''}`);
  if (saved?.warnings?.length) toast('Не всё готово', { tone: 'warn', sub: saved.warnings.map((w) => (typeof w === 'string' ? w : w.label || w.hint || '')).filter(Boolean).join('; ') });
  return shape(saved);
}

export const pendingDesign = r => (r.orders || []).some(o => ['new', 'production'].includes(o.stage) &&
  liveLines(o).some(l => l.designState === 'pending' && l.productId && !isService(l)));

export function stageAction(r, ctx) {
  const stage = NEXT[r.stage];
  const many = lagging(r, stage).length > 1;
  return { label: NEXT_LABEL[r.stage], title: NEXT_TIP[r.stage] + (many ? ' Договоры выберете галочками.' : ''),
    run: async () => { const saved = await setStage(r, stage); if (saved) ctx.setRow(saved); } };
}

export function nextAction(d, ctx, goReady) {
  if (!editableOrder(d) || !NEXT[d.stage]) return null;
  if (['new', 'production'].includes(d.stage) && !distribution(d).ready) return null;
  if (d.stage === 'new' && pendingDesign(d)) return null;
  const primary = d.stage === 'production' ? { label: 'Проверить готовность', run: goReady } : stageAction(d, ctx);
  return nextCard({ text: STAGE_NOW[d.stage], primary });
}
