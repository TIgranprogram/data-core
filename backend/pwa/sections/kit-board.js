import { board, button, confirmDlg } from '../ui/kit/index.js';
import { demoToast as toast } from './kit-demos.js';

export function liveBoard(box, signal) {
  let boardView;
  const prefs = new Map();
  const rows = [
    { id: 'rail', status: 'queue', productName: 'Ограждение', code: 'УЧ-01', orderId: 'demo', productionNo: '10-26' },
    { id: 'bench', status: 'queue', productName: 'Скамья', code: 'УЧ-02', orderId: 'demo', productionNo: '10-26' },
    { id: 'post', status: 'work', productName: 'Стойка', code: 'УЧ-03' },
  ];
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
      move: (row, key) => { row.status = key; return true; },
      cardMenu: (r) => [{ label: 'Показать код', run: () => { toast(r.code); return false; } }, { sep: true }, { label: 'Снять учебную отметку', danger: true, run: async () => {
        if (await confirmDlg('Снять отметку?', 'Это действие относится к примеру.', { okText: 'Снять', danger: true, signal })) toast('Отметка снята');
        return false;
      } }] },
    '/demo-board', {}, {
      groupPrefs: prefs,
      loadRows: async (_path, { query }) => {
        const items = rows.filter(row => row.status === query.status);
        return { items, total: items.length };
      },
      onOpen: (row) => toast(row.code), onChanged: () => boardView?.reload(), onTotal: () => {},
    });
    boardView = b;
    box.append(b.el);
  } }));
  return { el: box, destroy: () => boardView?.destroy() };
}
