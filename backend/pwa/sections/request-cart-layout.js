import { h } from '../core/dom.js';
import { normSearch } from '../core/facets.js';
import { paintOrder } from '../core/order-color.js';
import { actions, attachCombo, button, empty, headbar, hint, section, stack, table, textInput } from '../ui/kit/index.js';
import { plural, qty } from '../core/format.js';
import { reviewQuantity, reviewSelection } from './request-cart-review-controls.js';
import { basketLineCaption, basketLinePicture } from './basket-line-details.js';
import { basketLineFacts, basketLineIdentity, basketMaterialIndex } from './basket-line-facts.js';
import { canCountPipe, hasPipeOrder, pipeDescription, pipeInputs } from './request-cart-pipe-input.js';
import { reviewDisclosure } from './request-cart-review-disclosure.js';
import { requestHref } from './request-basket-lines.js';
import { basketGroups, basketSupplierLabel } from './request-supplier-groups.js';

export const quantityWithUnit = (input, unit) => input ? actions(input, h('span', { 'aria-hidden': 'true' }, unit)) : '—';

export function rowButton(label, row, onClick, disabled = false) {
  const name = label + ': ' + row.name;
  const el = button({ label, title: name, size: 'S', onClick, disabled });
  el.setAttribute('aria-label', name);
  return el;
}

export function cartToolbar(title, navigation, side, secondary) {
  const heading = actions(navigation, h('h2', null, title), secondary);
  heading.classList.add('k-cart-heading');
  const toolbar = headbar(heading, side);
  toolbar.classList.add('k-cart-toolbar');
  return toolbar;
}

export function cartReviewToolbar({ count, basket, pending, disabled, toggle, controls }) {
  const title = basket ? 'Позиции · ' + count : `Корзина · ${count} ${plural(count, 'позиция', 'позиции', 'позиций')}`;
  const navigation = basket?.orderedEditor && !basket.orderedCanAdd ? null : button({
    label: pending ? 'К каталогу' : 'Добавить позицию',
    icon: pending ? null : h('span', { 'aria-hidden': 'true' }, '+'),
    disabled, onClick: toggle,
  });
  return cartToolbar(title, navigation, controls);
}

export function cartPickerSummary(positionTitle) {
  const count = h('span', { class: 'num', role: 'status', 'aria-label': 'Позиций в составе' });
  const list = h('ul', { 'aria-label': 'Позиции в составе', tabindex: 0 });
  const blank = hint('Пока нет позиций');
  const el = section({ title: 'Состав', side: count, plain: true, open: true,
    cls: 'k-cart-picker-summary', body: [list, blank] });
  return (container, rows) => {
    count.textContent = String(rows.length);
    list.hidden = !rows.length;
    blank.hidden = !!rows.length;
    const scroll = list.scrollTop;
    list.replaceChildren(...rows.map(row => h('li', null,
      positionTitle(row), h('span', { class: 'num' }, [qty(row.qty), row.unit].filter(Boolean).join(' ')))));
    list.scrollTop = scroll;
    if (container.firstChild !== el) container.replaceChildren(el);
    container.hidden = false;
  };
}

// Размер дополняет только подпись. Название в заявке и ключ выбора остаются прежними.
export function catalogSizeLabel(row, name = row.name) {
  const size = String(row.size ?? '').trim();
  if (!size || row.pipe || row.variantOnly) return name;
  const title = normSearch(name), key = normSearch(size);
  if (!key) return name;
  for (let i = title.indexOf(key); i >= 0; i = title.indexOf(key, i + 1)) {
    if (!/[\d.]/.test(title[i - 1]) && !/[\d.]/.test(title[i + key.length])) return name;
  }
  return name + ' · ' + size;
}

export function cartPosition(row, selected, title, details = basketLineFacts(row)) {
  const caption = basketLineCaption(details);
  const secondary = actions(details.number ? h('small', { class: 'muted' }, 'Заявка ' + details.number) : null,
    row.pipe ? pipeDescription(row) : null, caption ? h('small', { class: 'muted' }, caption) : null, selected);
  secondary.classList.add('k-cart-row-meta');
  return basketLinePicture(details, stack(title || h('strong', null, catalogSizeLabel(row, details.name)), secondary), row);
}

export function cartReview(rows, { pending, numberOf, persist, repaint, remove, removeMany, suppliers, catalogItems, cardEvents, assignSupplier, changeSupplier, canEditLinked = false, showNotes = false }) {
  if (!rows.length) return empty({ title: 'Корзина пуста', hint: 'Выберите позиции в каталоге.' });
  const removable = pending ? [] : rows.filter(row => !row.linked || canEditLinked);
  const selection = removable.length && removeMany ? reviewSelection(removable, removeMany) : null;
  const paired = row => !row.linked && canCountPipe(row) && (!pending || hasPipeOrder(row));
  const hasPairs = rows.some(paired);
  const nativeColumn = row => hasPairs && ['шт', 'м'].includes(row.unit) ? row.unit : null;
  const hasOther = rows.some(row => !paired(row) && !nativeColumn(row));
  const columns = ['Наименование', ...(hasPairs ? ['Штуки', 'Метры'] : []), ...(hasOther ? ['Количество'] : []),
    ...(pending ? [] : ['Действие'])].map(label => ({ label }));
  const disclosure = reviewDisclosure(columns.length);
  const materials = basketMaterialIndex(pending ? [] : catalogItems);
  const current = row => materials.get(String(row.materialId || ''));
  const identity = row => {
    const { name, number } = basketLineIdentity(row, current(row));
    const title = catalogSizeLabel(row, name);
    return { name: title, number, label: number ? number + ' · ' + title : title };
  };
  const groups = basketGroups(rows);
  const options = new Map();
  const names = new Map();
  for (const partner of suppliers || []) {
    const label = partner.shortName || partner.name;
    if (!partner.id || !label || options.has(partner.id)) continue;
    const sub = [partner.inn ? 'ИНН ' + partner.inn : null, partner.name !== label ? partner.name : null].filter(Boolean).join(' · ');
    options.set(partner.id, { value: partner.id, label, sub });
    names.set(label, 1 + (names.get(label) || 0));
  }
  for (const option of options.values()) {
    if (!option.sub && names.get(option.label) > 1) option.sub = 'ID ' + option.value;
  }
  function supplierPicker(group) {
    if (suppliers === undefined) return null;
    const id = group.rows[0].supplierId || '';
    const unassigned = { value: '', label: 'Без поставщика' };
    const previous = id ? { ...options.get(id), value: id, label: basketSupplierLabel(group, suppliers) } : unassigned;
    const list = [unassigned, ...(id && !options.has(id) ? [previous] : []), ...options.values()];
    const picker = textInput({ value: previous.label, cls: 'k-cart-supplier-input',
      hint: suppliers === null ? 'Список поставщиков не загрузился' : null });
    picker.input.id = 'cart-supplier-' + (id || 'unassigned');
    picker.input.setAttribute('aria-label', 'Поставщик: ' + group.label);
    const editable = group.rows.filter(row => !row.linked || canEditLinked);
    if (!editable.length) return null;
    let target = null;
    const caption = hint('');
    const context = actions(caption, button({ label: 'Вся группа', kind: 'ghost', size: 'S', onClick: () => setTarget(null) }));
    context.hidden = true;
    function setTarget(row) {
      target = row;
      caption.textContent = row ? 'Для позиции: ' + identity(row).label : '';
      context.hidden = !row;
      picker.focus();
      picker.input.click();
    }
    const restore = () => { picker.value = previous.label; picker.input.title = previous.label; };
    restore();
    attachCombo(picker.input, {
      options: list, selectedValue: () => id, overlay: true, empty: 'Поставщики не найдены',
      onPick: choice => {
        if (choice.value !== id) {
          assignSupplier(target ? [target] : editable, choice.value ? { id: choice.value, label: choice.label } : null);
        }
      },
    });
    picker.el.addEventListener('focusout', event => { if (!picker.el.contains(event.relatedTarget)) restore(); });
    picker.input.addEventListener('keydown', event => { if (event.key === 'Escape') restore(); });
    const position = (row, details) => disclosure.control(row, details, {
      suppliers,
      chooseOther: editable.includes(row) ? () => setTarget(editable.length > 1 ? row : null) : undefined,
      setSupplier: editable.includes(row) ? supplier => assignSupplier([row], supplier) : undefined,
      extraActions: row.linked ? [{ label: 'Открыть заявку', href: requestHref(row) }] : [],
    });
    return { el: stack(picker.el, context), position };
  }
  return disclosure.bind(stack(selection?.bar, ...groups.map(group => {
    const supplier = supplierPicker(group);
    const label = basketSupplierLabel(group, suppliers);
    const lead = changeSupplier ? actions(h('strong', null, label),
      button({ label: 'Сменить', size: 'S', title: 'Сменить поставщика черновика', onClick: changeSupplier })) : supplier?.el;
    const panel = section({ title: lead ? null : label, lead,
      fixed: true, tone: 'neutral', cls: 'k-cart-supplier', body: table({
    label: groups.length === 1 ? 'Корзина' : 'Корзина: ' + group.label, cls: 'k-cart-review', columns,
    rows: group.rows.map(row => {
      const details = { ...basketLineFacts(row, current(row)), ...identity(row), cardEvents };
      const { label } = details;
      const locked = !!pending || row.linked && (!canEditLinked || row.cuttingLocked);
      const pair = paired(row) ? pipeInputs(row, { quantity: row.qty, disabled: !!pending,
        onChange: (value, length) => { row.qty = value; if (row.orderLengthM || !row.pipe.lengthM) row.orderLengthM = length; persist(); } }) : null;
      const input = pair ? null : textInput({ value: row.qty, short: true, inputmode: 'decimal', disabled: locked,
        onInput: value => { row.qty = value; persist(); } });
      input?.input.setAttribute('aria-label', 'Количество: ' + label);
      const confirm = hasPipeOrder(row) && pair && !pending && pair.quantity() !== numberOf(row.qty)
        ? button({ label: 'Округлить до целых труб', size: 'S', onClick: () => {
          const qty = pair.quantity();
          if (qty != null) { row.qty = qty; persist(); repaint(); }
        } }) : null;
      const removeButton = pending || row.linked && !canEditLinked ? null : button({ label: 'Убрать', title: row.linked ? 'Убрать из корзины, сохранив заявку' : 'Убрать: ' + label, kind: 'ghost', size: 'S', onClick: () => remove(row) });
      removeButton?.setAttribute('aria-label', 'Убрать: ' + label);

      const title = supplier?.position(row, details) || disclosure.control(row, details, {
        note: showNotes ? row.notes : undefined,
        extraActions: row.linked ? [{ label: 'Открыть заявку', href: requestHref(row) }] : [],
      });
      const note = row.cuttingLocked ? h('small', { class: 'muted' }, 'Количество задано раскроем в заявке') : null;
      const position = cartPosition(row, note, title, details);
      const length = pending ? null : pair?.length?.el;
      const item = length ? stack(position, length) : position;
      const amount = input ? reviewQuantity(input, row, numberOf, remove, nativeColumn(row) ? null : row.unit) : null;
      const pieces = pair && (!pending && (pair.lengthM() || row.pipe.unitMode === 'pieces'))
        ? reviewQuantity(pair.pieces, row, numberOf, remove) : pair?.pieces.el;
      return { cells: [selection ? selection.cell(row, item) : item,
        ...(hasPairs ? [pieces ?? (nativeColumn(row) === 'шт' ? amount : ''),
          pair?.metres.el ?? (nativeColumn(row) === 'м' ? amount : '')] : []),
        ...(hasOther ? [input && !nativeColumn(row) ? (locked ? quantityWithUnit(amount, row.unit || '') : amount) : ''] : []),
        ...(pending ? [] : [actions(confirm, removeButton)])] };
    }),
  }) });
    return paintOrder(panel, group.sortLast ? null : group.key);
  })));
}
