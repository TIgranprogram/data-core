import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { failBlock } from '../ui/kit/busy.js';
import { emptyState } from '../ui/kit/empty.js';
import { chipsFilter, link, row, searchBox, section } from '../ui/kit/index.js';

const TYPES = [['', 'Все'], ['change', 'Изменения'], ['line', 'Позиции'], ['design', 'Проектирование'], ['passport', 'Паспорта'], ['shipment', 'Отгрузки'], ['stock', 'Склад'], ['payment', 'Оплаты']];
const stamp = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function eventTime(at) {
  if (!at || !Number.isFinite(Date.parse(at))) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return at.split('-').reverse().join('.');
  return stamp.format(new Date(at)) + ' МСК';
}

function entry(x) {
  return row({ tag: 'li', wrap: true,
    title: [h('time', null, eventTime(x.at)), ' · ', x.who?.trim() || 'Ответственный не указан'],
    meta: link({ wrap: true, label: [h('b', null, x.title || ''), x.text ? ' · ' + x.text : ''] }),
  });
}

/** История заказа. Состав и порядок событий с учётом прав задаёт сервер. */
export function historyBlock(order) {
  let type = '', loaded = false, revision = 0;
  const list = h('div', null);
  const q = searchBox({ label: 'Поиск по истории', placeholder: 'Поиск по истории…', onSearch: load });
  const chips = chipsFilter({ items: TYPES.map(([key, label]) => ({ key, label })), value: type, label: 'Тип событий', pressed: true, cls: 'chips-wrap',
    onChange: k => { type = k; q.set(q.input.value, true); load(); } }).el;
  function load() {
    const current = ++revision, search = q.input.value.trim();
    list.replaceChildren(h('div', { class: 'muted' }, 'Загрузка…'));
    api(`/salesorders/${order.id}/history`, { query: { type, search } }).then(d => {
      if (current !== revision) return;
      const items = d.items || [];
      list.replaceChildren(items.length ? h('ul', null, ...items.map(entry)) :
        emptyState({ title: 'Событий нет', hint: type || search ? 'Смените тип или очистите поиск.' : 'Здесь появятся изменения, отгрузки, паспорта и выдачи со склада.' }));
    }).catch(e => { if (current === revision) list.replaceChildren(failBlock(e)); });
  }
  const det = section({ title: 'История заказа', tone: 'neutral', body: [chips, q.el, list] });
  det.addEventListener('toggle', () => { if (det.open && !loaded) { loaded = true; load(); } });
  return det;
}
