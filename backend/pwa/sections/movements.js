import { api, captureRequestSession } from '../core/api.js';
import { h } from '../core/dom.js';
import { newKey } from '../core/write-retry.js';
import { qty, parseNum } from '../core/format.js';
import { go } from '../core/router.js';
import { zoneQuery } from '../core/zone.js';
import { stack, readonlyGroup } from '../ui/kit/index.js';
import { confirmDlg, modal } from '../ui/kit/dialog.js';
import { targetNote, targetShort } from '../ui/kit/target-picker.js';
import { toast } from '../ui/kit/toast.js';

/** Раздел «Движения» (PRODUCT §2): журнал приходов/списаний по всем позициям, отмена ошибочного движения. */
const TYPE_LABEL = { in: 'Приход', out: 'Списание', adjust: 'Корректировка', transfer: 'Перемещение' };
const TYPE_TONE = { in: 'ok', out: 'warn', adjust: 'info', transfer: 'dim' };

// Группа, строки и карточка используют тот же календарь, что и фильтры журнала.
const zone = 'Europe/Moscow';
const calendar = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric' });
const clock = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
const shortDay = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, day: 'numeric', month: 'long' });
const fullDay = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, day: 'numeric', month: 'long', year: 'numeric' });

function date(value, withTime = false) {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return String(value);
  return calendar.format(d) + (withTime ? ' ' + clock.format(d) : '');
}

const dateTime = value => date(value, true);

/** Подпись дня: «Сегодня», «Вчера», «14 октября», в другом году — с годом. */
export function dayLabel(value) {
  const d = new Date(value);
  if (!value || !Number.isFinite(d.getTime())) return '';
  const today = calendar.format(new Date());
  const day = calendar.format(d);
  if (day === today) return 'Сегодня';
  const [dd, mm, yyyy] = today.split('.').map(Number);
  if (day === calendar.format(new Date(Date.UTC(yyyy, mm - 1, dd - 1)))) return 'Вчера';
  return (day.slice(-4) === today.slice(-4) ? shortDay : fullDay).format(d);
}

export const moveLabel = (m) => (m.cancelOf ? 'Отмена' : TYPE_LABEL[m.type] || m.type);
const typeBadge = (m) => h('span', { class: 'badge ' + (m.cancelOf ? 'dim' : TYPE_TONE[m.type] || 'dim') }, moveLabel(m));
const deltaCell = (m) => h('span', { class: 'num ' + (m.delta > 0 ? 'pos' : m.delta < 0 ? 'neg' : '') }, `${m.delta > 0 ? '+' : ''}${qty(m.delta)} ${m.unit || ''}`.trim());

// Один ключ на неизменённое исправление в открытом окне, в том числе
// при возврате из подтверждения выхода без сохранения.
export async function correctMovement(m, refresh) {
  const session = captureRequestSession();
  const original = Math.abs(m.delta ?? m.qty);
  const input = h('input', { inputmode: 'decimal', value: String(original) });
  const purpose = targetNote(m) || (m.salesOrderId ? 'Под заказ' : '');
  const state = h('span', { class: 'badge ok' }, 'Проведено');
  const hint = h('p', { class: 'hint' }, 'Прежнее списание отменится. Новое сохранит назначение.');
  const body = stack(
    readonlyGroup({ rows: [
      ['Материал', m.materialName || m.name],
      ['Дата и время (МСК)', dateTime(m.date)],
      ['Состояние записи', state],
      ['Назначение', [purpose, purpose && m.issuedTo ? ' · ' : '', m.issuedTo || (!purpose ? 'не указано' : '')]],
      ['Списано', `${qty(original)} ${m.unit || ''}`.trim()],
    ] }),
    h('label', { class: 'field' }, h('span', null, `Фактически выдано${m.unit ? ', ' + m.unit : ''}`), input), hint);
  const keys = new Map();
  let cancelled, pending;
  async function submit() {
    const n = parseNum(input.value);
    if (!(n > 0)) throw new Error('Укажите количество больше нуля');
    if (!keys.has(n)) keys.set(n, newKey());
    input.readOnly = true;
    try {
      const item = await api(`/stock/movements/${m.id}/correct`, { method: 'POST', body: { qty: n }, writeKey: keys.get(n) });
      if (item?.id !== m.materialId || item?.queued) throw new Error('Исправление не подтверждено. Повторите без изменения количества.');
      return item;
    } catch (error) {
      // Сам конфликт ещё не доказывает отмену. Сверяем запись, а не текст ошибки.
      if (error.status !== 409) throw error;
      const latest = await movements.get(m.id).catch(() => null);
      if (latest?.id !== m.id) {
        state.className = 'badge dim';
        state.textContent = 'Не удалось проверить';
        throw error;
      }
      if (!latest.cancelledAt) throw error;
      cancelled = true;
      state.className = 'badge dim';
      state.textContent = 'Отменено ' + dateTime(latest.cancelledAt);
      hint.textContent = 'Списание уже отменено. Сверьте результат исправления в журнале.';
    } finally { input.readOnly = !!cancelled; }
  }
  while (!session.signal.aborted) {
    if (cancelled) {
      await modal({ title: 'Списание отменено', body, okText: 'Закрыть', cancelText: null });
    } else {
      let saved = await modal({ title: 'Исправить списание', body, okText: 'Исправить', onOk: () => (pending = submit()) });
      // Окно можно закрыть клавишей Escape и во время запроса.
      if (!saved && pending) saved = await pending.catch(() => null);
      if (session.signal.aborted) return null;
      if (saved) { refresh?.(); toast('Списание исправлено'); return saved; }
      if (cancelled) continue;
    }
    if (session.signal.aborted) return null;
    if (parseNum(input.value) === original || await confirmDlg('Отказаться от изменений?', 'Введённое количество не сохранится.', { okText: 'Выйти без сохранения', danger: true })) {
      if (cancelled) refresh?.();
      return null;
    }
  }
}

export async function cancelMovement(m, batch = false) {
  const what = `${moveLabel(m)} ${qty(Math.abs(m.delta))} ${m.unit || ''} «${m.materialName}» от ${dateTime(m.date)}`;
  const label = batch ? 'Отменить всю операцию' : 'Отменить движение';
  const warning = batch ? 'Будут отменены все позиции этой операции, в том числе не показанные текущим фильтром.'
    : 'Будет проведено обратное движение. Запись останется в журнале с пометкой «отменено».';
  const writeKey = newKey();
  const saved = await modal({
    title: label + '?', okText: label, danger: true, body: h('p', null, what + '. ' + warning),
    onOk: async () => {
      const path = batch ? `/stock/batch/${m.batchId}/cancel` : `/stock/movements/${m.id}/cancel`;
      const result = await api(path, { method: 'POST', writeKey });
      const confirmed = batch ? result?.batchId === m.batchId && result?.type === 'cancel' : result?.id === m.materialId;
      if (!confirmed || result?.queued) throw new Error('Отмена не подтверждена. Повторите в этом окне.');
      return result;
    },
  });
  if (saved) toast(batch ? 'Операция отменена целиком' : 'Движение отменено');
  return saved;
}

export const movements = {
  id: 'movements',
  title: 'Движения',
  entityType: 'StockMovement',
  historyLabels: { 'stock.movement.cancelled': 'Отменено' },
  get: async (id) => {
    const r = await api('/stock/movements', { query: { id, limit: 1 } });
    if (!r.items[0]) throw new Error('Движение не найдено');
    return r.items[0];
  },

  list: {
    path: '/stock/movements',
    sortDefault: '-date',
    query: () => zoneQuery(),
    createLabel: false,
    searchPlaceholder: 'Поиск: позиция или примечание…',
    emptyText: 'Движений пока нет.', emptyHint: 'Они появятся после кнопок «Принять», «Выдать» и «Списать» на складе.',
    filters: [
      { key: 'type', label: 'Операция', type: 'chips', options: () => [{ value: 'in', label: 'Приход' }, { value: 'out', label: 'Списание' }, { value: 'adjust', label: 'Корректировка' }] },
      { key: 'from', label: 'С даты (МСК)', short: 'с', type: 'date' },
      { key: 'to', label: 'По дату (МСК)', short: 'по', type: 'date' },
      { key: 'materialId', label: 'Позиция', type: 'hidden' },
    ],
    hints: {
      '': 'Все приходы и списания по дням. Ошибочное движение — «Отменить» в строке: проведётся обратное, история сохранится.',
      in: 'Поступления на склад.', out: 'Выдача и расход.', adjust: 'Инвентаризация и ручные исправления остатка.',
    },
    groupBy: (m) => dayLabel(m.date),
    groupTotal: (ms) => {
      const plus = ms.filter((m) => m.delta > 0 && !m.cancelledAt && !m.cancelOf).length, minus = ms.filter((m) => m.delta < 0 && !m.cancelledAt && !m.cancelOf).length;
      const reversals = ms.filter(m => m.cancelOf).length;
      return h('span', { class: 'g-tot' }, plus ? h('span', { class: 'pos' }, `приход ${plus}`) : null, minus ? h('span', { class: 'neg' }, `расход ${minus}`) : null, reversals ? h('span', { class: 'muted' }, `отмены ${reversals}`) : null);
    },
    rowAction: (m) => (m.canCancel ? [...(m.type === 'out' && !m.reservationId ? [{ label: 'Исправить', title: 'Указать верное количество', run: (row) => correctMovement(row) }] : []), { label: 'Отменить', title: 'Провести обратное движение', run: (row) => cancelMovement(row) }] : null),
    columns: [
      { key: 'date', label: 'Дата', sort: 'date', cls: 'num md-hide', render: (m) => date(m.date) },
      { key: 'materialName', label: 'Позиция', cls: 'clip', render: (m) => h('span', { title: m.materialName }, m.materialName) },
      { key: 'type', label: 'Операция', sort: 'type', cls: 'nowrap', render: (m) => h('span', null, m.date && Number.isFinite(Date.parse(m.date)) ? clock.format(new Date(m.date)) + ' ' : '', typeBadge(m), m.cancelledAt ? ' ' : '', m.cancelledAt ? h('span', { class: 'badge dim' }, 'отменено') : null) },
      { key: 'delta', label: 'Кол-во', cls: 'right', render: deltaCell },
      { key: 'issuedTo', label: 'Кому / под что', cls: 'clip md-hide', render: (m) => { const tn = targetNote(m); return h('span', { title: m.issuedTo || '' }, tn, tn && m.issuedTo ? ' · ' : '', m.issuedTo || ''); } },
      { key: 'note', label: 'Примечание', cls: 'clip md-hide', render: (m) => h('span', { title: m.note || '' }, m.note || '') },
      { key: 'createdBy', label: 'Кто', cls: 'nowrap', render: (m) => m.createdBy || (m.fromSheet ? 'из таблицы' : '') },
    ],
    card: {
      title: (m) => m.materialName,
      sub: (m) => [dateTime(m.date), moveLabel(m), targetShort(m), m.issuedTo && 'кому: ' + m.issuedTo, m.note].filter(Boolean).join(' · '),
      side: (m) => [deltaCell(m), m.cancelledAt ? h('span', { class: 'badge dim' }, 'отменено') : null],
    },
  },

  card: {
    heading: (m) => `${moveLabel(m)}: ${m.materialName}`,
    subheading: (m) => dateTime(m.date),
    view: (m) => [
      ['Операция', typeBadge(m)],
      ['Количество', deltaCell(m)],
      ['Остаток', m.qtyBefore != null ? `${qty(m.qtyBefore)} → ${qty(m.qtyAfter)} ${m.unit || ''}`.trim() : ''], // ФИ.5: было → стало
      ['Позиция', h('a', { href: '#stock?open=' + m.materialId, title: 'Открыть позицию склада' }, m.materialName + ' →')],
      ['Под что', targetNote(m)],
      ['Кому выдано', m.issuedTo],
      ['По брони', m.reservationId ? h('a', { href: '#ops?mode=reserve' }, 'выдано по брони — брони →') : ''],
      ['Под заказ', m.salesOrderId ? h('a', { href: '#salesorders?open=' + m.salesOrderId }, 'открыть заказ →') : ''],
      ['Все движения позиции', h('a', { href: '#movements?materialId=' + m.materialId }, 'показать →')],
      ['Операция', m.batchId ? 'часть операции склада (несколько позиций разом)' : ''],
      ['Примечание', m.note],
      ['Кто провёл', m.createdBy],
      ['Источник', m.fromSheet ? 'Google-таблица (история; остаток по ней не менялся)' : ''],
      ['Отменено', m.cancelledAt ? dateTime(m.cancelledAt) : ''],
    ],
    actions: (m) => [
      m.canCancel && m.type === 'out' && !m.reservationId && { label: 'Исправить списание', primary: true, run: (row, ctx) => correctMovement(row, () => { ctx.changed(); ctx.reload(); }) },
      m.canCancel && { label: 'Отменить движение', run: async (row, ctx) => { if (await cancelMovement(row)) { ctx.changed(); ctx.reload(); } } },
      m.batchId && !m.cancelledAt && { label: 'Отменить всю операцию', run: async (row, ctx) => { if (await cancelMovement(row, true)) { ctx.changed(); ctx.reload(); } } },
      { label: 'Открыть позицию', run: (row) => go('stock', { open: row.materialId }) },
    ],
  },

  searchRow: (m) => ({ title: m.materialName, sub: [dateTime(m.date), moveLabel(m)].join(' · '), side: deltaCell(m) }),
  open: (id) => go('movements', { open: id }),
};
