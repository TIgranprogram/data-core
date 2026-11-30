import { board, button, toast, withConfirm } from '../ui/kit/index.js';

export function liveBoard(box) {
  box.append(button({ label: 'Показать живой пример', onClick: (e) => {
    e.currentTarget.remove();
    // selectionActions: пример выбора только показывает коды и снимает обработанные отметки.
    const multi = { actions: [{ label: 'Показать коды', run: (rows) => {
      toast(rows.map(r => r.code || r.title).join(', ')); return { succeededIds: rows.map(r => r.id) };
    } }] };
    const b = board({ density: 'normal', groupOpen: true,
      columns: [{ key: 'queue', label: 'Распределение', tone: 'dim', multi, query: { status: 'queue', sort: 'seq' }, per: 6 }, { key: 'work', label: 'В работе', tone: 'info', multi, query: { status: 'work', sort: 'seq' }, per: 6 }],
      card: (r) => ({ title: r.productName || r.title || 'Без названия', meta: r.code, orderKey: r.orderId || '' }),
      group: (r) => (r.orderId ? { key: String(r.orderId), label: r.productionNo ? '№ ' + r.productionNo : 'Заказ, нет №' } : null),
      cardMenu: (r) => [{ label: 'Копировать код', run: () => { toast(String(r.code || '')); return false; } }, { sep: true }, { label: 'Опасное действие (пример)', danger: true, run: async () => {
        await withConfirm(() => toast('Действие подтверждено'), { text: 'Введите пароль для проверки подтверждения.' }); return false;
      } }] },
    '/design-tasks', {}, { onOpen: (r) => toast('Открыть ' + (r.code || '')), onChanged: () => {}, onTotal: () => {} });
    box.append(b.el);
  } }));
  return box;
}
