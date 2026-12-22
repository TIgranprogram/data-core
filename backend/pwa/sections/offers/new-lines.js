import { h } from '../../core/dom.js';
import { money } from '../../core/format.js';
import { actions, button, hint, iconButton, table } from '../../ui/kit/index.js';
import { confirmDlg } from '../../ui/kit/dialog.js';
import { toastError } from '../../ui/kit/toast.js';
import { offerPicture } from '../registry-sales.js';
import { editOfferItem } from './position-dialog.js';
import { hasPrice, lineSum, num } from './items-widget.js';

const columns = [
  { label: '№', num: true }, { label: 'Фото', pic: true },
  { label: 'Название и характеристики', wrap: true }, { label: 'Кол-во', num: true },
  { label: 'Базовая цена', money: true, num: true }, { label: 'Сумма без наценки', money: true, num: true },
  { label: '' },
];

export function newLines(lines, onChange) {
  const box = h('div');
  const add = button({ label: '+ Позиция', size: 'S', onClick: () => edit().catch(toastError) });
  const limit = hint('В КП допускается до 300 позиций.');
  const host = h('div', null, box, add, limit);
  function changed() {
    paint();
    onChange();
  }
  async function edit(item) {
    const result = await editOfferItem(item, { isNew: !item });
    if (!result) return;
    if (item) {
      const index = lines.indexOf(item);
      if (index < 0) return;
      lines[index] = result;
    } else lines.push(result);
    changed();
  }
  async function remove(item) {
    if (!await confirmDlg('Убрать позицию из КП?', item.productName, { okText: 'Убрать', danger: true })) return;
    const index = lines.indexOf(item);
    if (index < 0) return;
    lines.splice(index, 1);
    changed();
  }
  function row(item, index) {
    const details = [item.description, item.color, item.size].filter(Boolean).join(' · ');
    const sum = lineSum(item);
    const controls = actions(
      iconButton({ icon: '✎', label: 'Редактировать позицию', size: 'S', onClick: () => edit(item).catch(toastError) }),
      item.sourceLine || item.sourceRowKey ? null : iconButton({ icon: '×', label: 'Убрать строку', size: 'S',
        onClick: () => remove(item).catch(toastError) }));
    return { cells: [
      index + 1, offerPicture(item.photoUrl),
      h('div', null, h('strong', null, [item.productSku, item.productName].filter(Boolean).join(' ')), details ? hint(details) : null),
      String(item.quantity).replace('.', ',') + ' ' + (item.unit || 'шт'),
      hasPrice(item) ? money(num(item.unitPrice)) : '—',
      item.scopeState === 'excluded' ? 'Исключено' : sum == null ? '—' : money(sum), controls,
    ] };
  }
  function paint() {
    box.replaceChildren(table({ columns, rows: lines.map(row), label: 'Состав КП' }));
    add.disabled = lines.length >= 300;
    limit.hidden = !add.disabled;
  }
  paint();
  return host;
}
