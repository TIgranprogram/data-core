import { h } from '../core/dom.js';
import { catalogPosition, catalogSelection } from '../core/catalog-match.js';
import { parseFt } from '../core/facets.js';
import { actions, autoMore, button, confirmDlg, field, filter, headbar, hint, link, mobile, modal, mountList, openCard, openPopMenu,
  photoField, select, sideForm, sideNote, stack, table, targetPicker, textInput, toast as appToast } from '../ui/kit/index.js';
import { fillCardMenu } from '../ui/kit/card-menu.js';
import { busyBlock, busyBtn } from '../ui/kit/busy.js';
import { carousel } from '../ui/kit/gallery.js';
import { pic } from '../ui/kit/stock-pic.js';
import { recentCardsButton } from '../ui/kit/recent-cards.js';
import { screenCard } from '../ui/kit/screens/card.js';

export const demoToast = text => appToast(text, { notice: false });
const toast = demoToast;

export function scannerDemo(disposers) {
  const box = h('div');
  let scanner;
  const restore = () => { scanner = null; box.replaceChildren(trigger); trigger.focus({ preventScroll: true }); };
  const trigger = mobile.bigButton({ label: 'Сканировать QR', onClick: () => {
    scanner = mobile.scan({ onCode: value => { restore(); toast('Считано: ' + value); }, onCancel: restore });
    box.replaceChildren(scanner.el);
  } });
  box.append(trigger);
  disposers.push(() => scanner?.stop());
  return box;
}

export function cardMenuDemo(disposers) {
  const menuBox = h('div', { class: 'rel' });
  const message = h('p', { class: 'hint', role: 'status' }, 'Труба профильная 40×20, шт');
  const rare = [
    { label: 'Показать артикул', run: () => { message.textContent = 'Артикул: ТР-4020'; } },
    { label: 'Проверить вид строки', sep: true, run: () => { message.textContent = 'Строка доступна для просмотра'; } },
  ];
  const dispose = fillCardMenu({ menuBox, rare, hasTabs: true, section: { canEdit: () => true },
    runAction: action => action.run() });
  if (dispose) disposers.push(dispose);
  return headbar(message, menuBox);
}

export function overlayDemo(signal) {
  const menuButton = label => {
    const menu = button({ label, onClick: event => {
      openPopMenu({ anchor: event.currentTarget, groups: [{ items: [
        { label: 'Показать остаток', onSelect: () => toast('На складе 12 шт') },
        { label: 'Показать бронь', onSelect: () => toast('В броне 3 шт') },
      ] }] });
    } });
    menu.setAttribute('aria-haspopup', 'menu');
    return menu;
  };
  const dialog = button({ label: 'Открыть диалог', onClick: async () => {
    const comment = textInput({ label: 'Комментарий к позиции', value: 'Сверено' });
    const body = stack(comment.el, actions(menuButton('Действия в диалоге')));
    const value = await modal({ title: 'Комментарий', body, okText: 'Применить', signal,
      onOk: () => { if (!comment.value.trim()) throw new Error('Впишите комментарий'); return comment.value; } });
    if (value) toast('Комментарий принят');
  } });
  const confirm = button({ label: 'Открыть подтверждение', kind: 'ghost', onClick: async () => {
    if (await confirmDlg('Снять отметку?', 'Отметка снимется в учебном примере.', { okText: 'Снять', signal })) toast('Отметка снята');
  } });
  return actions(menuButton('Открыть меню действий'), dialog, confirm);
}

export function feedbackDemo(disposers, signal) {
  const loading = busyBlock('Сверяем позиции', { signal });
  let timer, finishBusy;
  const busy = button({ label: 'Пересчитать', onClick: event => {
    finishBusy = busyBtn(event.currentTarget, 'Пересчитываем…');
    timer = setTimeout(() => { finishBusy(); finishBusy = null; toast('Остаток пересчитан'); }, 500);
  } });
  disposers.push(() => { clearTimeout(timer); finishBusy?.(); });
  return stack(loading, actions(busy));
}

export function pictureDemo(first) {
  const picture = { url: first };
  const second = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#ddd"/><circle cx="40" cy="30" r="20" fill="#557"/></svg>');
  const fallback = hint('Нет фото');
  const history = [{ section: 'kit', of: 'kit', id: '000000000000000000000316', kind: 'Пример', title: 'Труба профильная 40×20' }];
  const recent = recentCardsButton(() => true, { getStore: () => ({ list: () => history, clear: () => history.splice(0) }) });
  return {
    pic: actions(pic(picture), pic(null, { empty: fallback })),
    carousel: carousel([picture, { url: second }]).el,
    recent,
  };
}

export function pdfDemo() {
  const contents = '0.1 0.3 0.5 RG 2 w 36 290 280 90 re S 36 350 m 316 350 l S 36 320 m 316 320 l S\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 420] /Resources << >> /Contents 4 0 R >>',
    '<< /Length ' + contents.length + ' >>\nstream\n' + contents + 'endstream',
  ];
  let doc = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = doc.length;
    doc += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const start = doc.length;
  doc += 'xref\n0 5\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return { blob: new Blob([doc], { type: 'application/pdf' }), name: 'Эталон.pdf' };
}

export function fieldsDemo() {
  return actions(field('Единица', select({ label: 'Единица', options: [['шт', 'шт'], ['м', 'м']], value: 'шт' })),
    link({ label: 'Снять отметку', onClick: () => toast('Отметка снята') }));
}

const materials = [
  { id: 'm8', name: 'Болт М8×40', categoryName: 'Крепёж', unit: 'шт', quantity: 120 },
  { id: 'm10', name: 'Болт М10×60', categoryName: 'Крепёж', unit: 'шт', quantity: 30 },
  { id: 'pipe', name: 'Труба 40×20×2', categoryName: 'Трубы', unit: 'м', quantity: 48 },
];

export function filterFacets() {
  let params = {};
  const ctl = filter({ mode: 'facets', resizable: false, loadZones: async () => [], loadItems: async () => materials,
    onChange: delta => { params = { ...params, ...delta }; ctl.update(params); } });
  ctl.update(params);
  return ctl;
}

export function catalogueFacetsDemo() {
  const positions = [
    { name: 'Гайка М10 DIN 934' }, { name: 'Гайка М10 DIN 985' }, { name: 'Шайба М10 DIN 125' },
    ...Array.from({ length: 10 }, (_, i) => ({ name: `Болт М10×${i + 15} DIN 933` })),
  ].map(catalogPosition);
  const result = h('div', { role: 'status' });
  let params = { ft: 'family:bolt' };
  const ctl = filter({ mode: 'facets', catalogue: true, onChange: delta => {
    params = { ...params, ...delta };
    update();
  } });
  function update() {
    ctl.update(params);
    const data = catalogSelection(positions, { sel: parseFt(params.ft) });
    ctl.receive(data);
    result.textContent = 'Подходит: ' + data.items.length;
  }
  update();
  return stack(ctl.quick, ctl.el, result);
}

export function listDemo() {
  let params = {};
  const view = mountList({ id: 'kit', title: 'Учебная номенклатура', get: async id => materials.find(r => r.id === id), list: {
    registry: { label: 'По единицам', group: r => r.unit, tabs: r => [
      { label: 'Основное', render: () => h('b', null, r.name) },
      { label: 'Остаток', render: () => h('span', null, r.quantity + ' ' + r.unit) },
    ] }, export: false, path: '/demo-list', sortDefault: 'name',
    card: { title: row => row.name, sub: row => row.quantity + ' ' + row.unit },
    columns: [{ label: 'Позиция', key: 'name' }, { label: 'Ед.', key: 'unit' }, { label: 'Количество', key: 'quantity', cls: 'num' }] } }, {}, {
    loadRows: async (_path, { query }) => {
      const filterText = String(query.search ?? '').trim().toLowerCase();
      const items = materials.filter(row => row.name.toLowerCase().includes(filterText));
      return { items, total: items.length };
    },
    patch: delta => { params = { ...params, ...delta }; view.update(params); },
    onOpen: item => toast(item.name), onChanged: () => {},
  });
  return view;
}

export function photoFieldDemo(photo, disposers) {
  const urls = [];
  let disposed = false;
  const field = photoField([{ id: 'demo', url: photo }], { main: true, uploadFile: async file => {
    if (disposed) return {};
    const url = URL.createObjectURL(file);
    urls.push(url);
    return { id: url, url, thumb: url };
  } });
  disposers.push(() => { disposed = true; field.destroy(); urls.forEach(url => URL.revokeObjectURL(url)); });
  return field.el;
}

export function sideFormDemo(disposers) {
  let handle, saveClose;
  return button({ label: 'Открыть учебную форму', onClick: event => {
    const trigger = event.currentTarget;
    const refocus = () => trigger.focus({ preventScroll: true });
    const form = sideForm({ id: 'kit-example', title: 'Примечание к учёту', canEdit: () => true,
      get: async () => ({ note: 'Проверено на складе' }), heading: () => 'Примечание к учёту',
      fields: () => [{ key: 'note', label: 'Примечание', required: true, type: 'textarea' }],
      save: async values => values,
      onSaved: () => { saveClose = setTimeout(() => { handle.close(); refocus(); }, 0); },
    });
    handle = openCard({ ...form, popout: false }, { id: 'demo', resizable: false },
      { close: refocus, changed: () => {}, notify: toast, publishChange: () => {} });
    disposers.push(() => { clearTimeout(saveClose); handle.close(); });
  } });
}

export function screenDemo(disposers) {
  return button({ label: 'Открыть карточку объекта', onClick: event => {
    const trigger = event.currentTarget;
    const card = screenCard({
      title: row => row.name, sub: () => 'Труба профильная', noHistory: true,
      facts: row => [['Артикул', row.article], ['Единица', 'м'], ['Остаток', '48 м']],
      warns: () => [{ title: 'Уточните размещение', sub: 'В позиции две складские ячейки' }],
      next: () => ({ text: 'Сверьте остаток', primary: { label: 'Показать остаток', run: () => toast('В наличии 48 м') } }),
    });
    const handle = openCard({ id: 'kit-stock', title: 'Карточка объекта', popout: false, canEdit: () => false, card,
      get: async () => ({ id: 'demo', name: 'Труба 40×20×2', article: 'ТР-4020' }) }, { id: 'demo', resizable: false },
    { close: () => trigger.focus({ preventScroll: true }), changed: () => {}, notify: toast, publishChange: () => {} });
    disposers.push(handle.close);
  } });
}

export function targetDemo() {
  return stack(sideNote('Учебный возврат со сборки'), targetPicker({ mode: 'return',
    loadOrders: async () => [{ id: 'demo', orderNo: '52-26', title: 'Ограждение' }],
    loadLines: async () => [{ id: 'demo-line', orderNo: '52-26', lineNo: 1, title: 'Секция ограждения', qty: 6 }],
  }).el);
}

export function paginationDemo(disposers) {
  const box = h('div', { class: 'state' });
  const more = autoMore({ root: box, limit: 10,
    load: async (page, { limit }) => {
      const start = (page - 1) * limit;
      return { items: Array.from({ length: Math.max(0, Math.min(limit, 45 - start)) }, (_, i) => start + i + 1), total: 45 };
    },
    render: items => box.replaceChildren(table({ label: 'Пример подгрузки', maxHeight: 'M',
      columns: [{ label: '№', num: true }, { label: 'Строка' }], rows: items.map(n => ({ cells: [String(n), 'Позиция ' + n] })) })),
  });
  void more.reload();
  disposers.push(more.destroy);
  return stack(box, more.el);
}
