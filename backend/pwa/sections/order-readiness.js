import { h } from '../core/dom.js';
import { table } from '../ui/kit/index.js';

/** Перечень и результат проверок даёт сервер. Не подменяем неизвестное состояние успешной проверкой. */
export function readinessTable(checks, addPosition) {
  return table({
    label: 'Проверка заказа',
    columns: ['Проверка заказа', 'Требуется', 'Фактически', 'Отклонение'].map(label => ({ label })),
    rows: checks.map(c => {
      const unknown = c.state === 'unknown';
      const name = { lines: 'Состав', design: 'Проектирование', made: 'Изготовление', requests: 'Снабжение', issued: 'Склад' }[c.key];
      const action = c.ok ? null : c.key === 'lines' ? addPosition()
        : c.href ? h('a', { href: c.href.startsWith('#') ? c.href : '#' + c.href.replace(/^\//, ''), class: 'small' }, ' Открыть') : null;
      return { cells: [
        name || c.label,
        unknown && c.key === 'issued' ? 'Уточнить потребность' : c.label,
        unknown ? c.label : c.hint || (c.ok ? 'Выполнено' : 'Не выполнено'),
        h('span', null, unknown ? 'Нет данных. ' + (c.hint || 'Уточните состояние') : c.ok ? 'Нет' : c.key === 'made' ? 'Не завершено' : 'Не выполнено', action),
      ].map(value => h('div', { class: 'u-pre' }, value)) };
    }),
    empty: { title: 'Нет результатов проверки' },
  });
}
