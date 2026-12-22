import { h } from '../../core/dom.js';
import { attachCombo, buildForm, button, guide, section, select, stack, textInput } from '../../ui/kit/index.js';
import { money } from '../../core/format.js';

export const blocks = { table: 'Таблица и итог', info: 'Доставка и НДС', terms: 'Условия', notes: 'Примечание' };
export const group = (title, ...body) => h('section', { class: 'bk-panel' },
  h('header', { class: 'bk-panel-h' }, h('h3', { class: 'bk-toc-h' }, title)), ...body);
const field = (label, input) => h('label', { class: 'field' }, h('span', null, label), input);

export const badNumber = side => [...side.querySelectorAll('input[type=number]')].find(el => el.validity.badInput);
export function incompleteNumber(side) {
  const field = badNumber(side);
  const details = field?.closest('details');
  if (details) details.open = true;
  field?.focus();
  return !!field;
}

export function editorControls({ draft, saved, view, backgrounds, parties, changed, selectView, paintNav, editPosition, removeRow, removeText }) {
  const rowIndex = typeof view === 'number' ? view : -1;
  const text = draft.layout.texts?.find((entry) => 'text:' + entry.id === view);
  const target = text || (rowIndex < 0 ? draft : draft.items[rowIndex]);
  // Браузер возвращает пустую строку и для «5e», и для намеренной очистки.
  let errorIndex = 0;
  function numberInput(control, commit) {
    const { input, el } = control;
    let message;
    input.addEventListener('input', () => {
      if (input.validity.badInput) {
        if (!message) {
          message = h('span', { class: 'hint', id: 'offer-number-' + ++errorIndex, role: 'alert' },
            'Завершите ввод числа или очистите поле.');
          el.append(message);
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-errormessage', message.id);
        }
        changed();
        return;
      }
      if (message) {
        message.remove(); message = null;
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-errormessage');
      } else if (!commit) return; // Наценка применяется отдельной кнопкой.
      commit?.(input.value === '' ? null : input.valueAsNumber);
      changed();
    });
  }
  function input(key, label, opts = {}) {
    const { area, type = 'text', min, max, length, step, locked, after } = opts;
    const control = area
      ? buildForm([{ key, label, type: 'textarea', rows: 4, max: length, wide: true }], { [key]: target[key] })
      : textInput({ label, type, max: length, value: target[key], disabled: locked });
    const el = control.input || control.el.querySelector('textarea');
    for (const [attr, v] of Object.entries({ min, max, step })) if (v !== undefined) el.setAttribute(attr, v);
    if (type === 'number') numberInput(control, value => { target[key] = value; });
    else el.addEventListener('input', () => {
      target[key] = el.value;
      after?.(target[key]);
      changed();
    });
    return control.el;
  }
  function choice(key, label, options, after) {
    const el = select({ label, options, value: target[key] ?? '', onChange: (v) => {
      target[key] = v || null; after?.(); changed();
    } });
    return field(label, el);
  }
  function position(key) {
    const make = (prop, label, min, max) => {
      const control = textInput({ type: 'number', label, placeholder: '0', value: draft.layout[key]?.[prop] });
      const el = control.input;
      Object.assign(el, { min, max, step: 1 });
      numberInput(control, value => {
        const values = { ...draft.layout[key] };
        if (value === null) delete values[prop];
        else values[prop] = value;
        if (Object.keys(values).length) draft.layout[key] = values;
        else delete draft.layout[key];
      });
      return control.el;
    };
    return section({ title: 'Точные отступы', plain: true, open: false,
      body: [make('xMm', 'Сдвиг вправо, мм', -10, 10), make('gapMm', 'Отступ сверху, мм', 0, 40)] });
  }
  if (text) {
    return group('Текст на листе', input('text', 'Текст', { area: true, length: 2000 }),
      button({ label: 'Удалить текст', kind: 'danger', size: 'S', onClick: () => removeText(view) }));
  }
  if (view === 'document') {
    const customer = input('customer', 'Заказчик', { length: 300, after: () => { draft.counterpartyId = null; } });
    const name = customer.querySelector('input');
    attachCombo(name, { options: () => parties, onPick: (o) => {
      name.value = draft.customer = o.label; draft.counterpartyId = o.value || null; changed();
    } });
    const background = (page) => {
      const key = page === 1 ? 'bg1Id' : 'bg2Id';
      const own = backgrounds.filter((b) => b.companyId === saved.companyId && Number(b.page) === page);
      const options = [['', 'По умолчанию'], ...(page === 2 ? [['none', 'Белая страница']] : []), ...own.map((b) => [b.id, b.name])];
      if (saved[key] && !options.some(([id]) => id === saved[key])) options.push([saved[key], 'Прежний бланк КП']);
      return choice(key, page === 1 ? 'Бланк первой страницы' : 'Бланк следующих страниц', options);
    };
    return group('Документ', input('date', 'Дата КП', { type: 'date', locked: !!saved.legal }), customer,
      input('objectName', 'Объект', { length: 500 }), background(1), background(2), position('header'));
  }
  if (rowIndex >= 0) {
    const source = !!(target.sourceLine || target.sourceRowKey);
    const page = guide.toggle({ label: 'Начать с новой страницы', checked: !!target.pageBreakBefore, onChange: (checked) => {
      target.pageBreakBefore = checked; changed();
    } });
    function moveRow(delta) {
      const next = rowIndex + delta;
      [draft.items[rowIndex], draft.items[next]] = [draft.items[next], draft.items[rowIndex]];
      changed(); selectView(next);
    }
    return group('Позиция ' + (rowIndex + 1),
      !source && button({ label: 'Редактировать позицию', kind: 'primary', size: 'S', onClick: () => editPosition(target) }),
      h('div', { class: 'bk-ed-row' },
        button({ label: 'Строку выше', disabled: rowIndex === 0, size: 'S', onClick: () => moveRow(-1) }),
        button({ label: 'Строку ниже', disabled: rowIndex === draft.items.length - 1, size: 'S', onClick: () => moveRow(1) })),
      input('productName', 'Наименование', { length: 300, locked: source, after: paintNav }),
      choice('lineKind', 'Вид строки', [['product', 'Изделие'], ['delivery', 'Доставка']]),
      input('description', 'Описание', { area: true, length: 1000 }),
      input('quantity', 'Количество', { type: 'number', min: 0.001, step: 'any', locked: source }),
      input('unit', 'Единица измерения', { length: 20, locked: source }),
      input('unitPrice', 'Цена за единицу, ₽', { type: 'number', min: 0, step: 'any', locked: source }),
      section({ title: 'Параметры строки', plain: true, open: false,
        body: [input('photoMm', 'Размер фотографии, мм', { type: 'number', min: 8, max: 42, step: 1 }),
          input('rowMm', 'Минимальная высота, мм', { type: 'number', min: 7, max: 65, step: 1 }), page] }),
      source ? null : button({ label: 'Удалить позицию', kind: 'danger', size: 'S', onClick: () => removeRow(target) }));
  }
  const order = draft.layout.blocks;
  const at = order.indexOf(view);
  const move = (delta) => {
    [order[at], order[at + delta]] = [order[at + delta], order[at]];
    changed(); selectView(view);
  };
  const arrows = h('div', { class: 'bk-ed-row' },
    button({ label: 'Выше', disabled: at < 1, size: 'S', onClick: () => move(-1) }),
    button({ label: 'Ниже', disabled: at === order.length - 1, size: 'S', onClick: () => move(1) }));
  let content;
  if (view === 'table') {
    const amount = textInput({ type: 'number', label: 'Наценка на изделия, %', placeholder: '0' });
    const markup = amount.input;
    numberInput(amount);
    Object.assign(markup, { min: -50, max: 200, step: 'any' });
    const note = h('span', { class: 'hint', role: 'status' }, 'Доставка и исходные цены юридического документа сохраняются.');
    const apply = () => {
      if (!markup.value || !markup.reportValidity()) { markup.focus(); return; }
      const pct = markup.valueAsNumber;
      if (pct === 0) { markup.value = ''; note.textContent = 'Цены сохранены без изменений.'; return; }
      const rows = draft.items.filter((r) => r.lineKind === 'product' && !r.sourceLine && r.unitPrice != null);
      if (!rows.length) { note.textContent = 'Нет изделий с редактируемой ценой.'; return; }
      for (const r of rows) r.unitPrice = Math.round((r.unitPrice * (100 + pct) / 100 + Number.EPSILON) * 100) / 100;
      markup.value = ''; note.textContent = 'Обновлены цены изделий: ' + rows.length; changed();
    };
    const width = textInput({ type: 'number', label: 'Ширина таблицы, мм', placeholder: '181', value: draft.layout.tableWidthMm });
    Object.assign(width.input, { min: 160, max: 181, step: 1 });
    numberInput(width, value => {
      if (value === null) delete draft.layout.tableWidthMm;
      else draft.layout.tableWidthMm = value;
    });
    content = stack(amount.el, button({ label: 'Применить наценку', size: 'S', onClick: apply }), note,
      section({ title: 'Точная ширина', plain: true, open: false, body: [width.el] }));
  } else if (view === 'info') {
    content = stack(choice('delivery', 'Доставка до объекта', [['', 'Не указывать'], ['included', 'Входит в стоимость'], ['excluded', 'Оплачивается отдельно']]),
      choice('vatMode', 'НДС', [['', 'По фирме'], ['with', 'С НДС'], ['without', 'Без НДС']]),
      input('vatRate', 'Ставка НДС, %', { type: 'number', min: 0, max: 30, step: 'any' }),
      input('validUntil', 'Предложение действует до', { type: 'date' }));
  } else if (view === 'terms') {
    content = stack(input('terms', 'Текст условий', { area: true, length: 3000 }),
      input('prepaymentPercent', 'Предоплата, %', { type: 'number', min: 0, max: 100, step: 'any' }),
      input('productionDays', 'Изготовление, дней', { type: 'number', min: 0, step: 1 }),
      input('deliveryDays', 'Доставка, дней', { type: 'number', min: 0, step: 1 }));
  } else {
    content = input('notes', 'Текст примечания', { area: true, length: 2000 });
  }
  return group(blocks[view], arrows, content, position(view));
}

export function rowTotal(row) {
  if (row.sourceLine?.lineAmount != null) return money(row.sourceLine.lineAmount);
  if (row.unitPrice == null || row.unitPrice === '') return 'Нет цены';
  return money(Math.round(row.unitPrice * row.quantity * 100) / 100);
}

export function editorError(side, draft) {
  if (badNumber(side)) return 'Завершите ввод числа или очистите поле';
  if (!draft.date) return 'Укажите дату КП';
  if (!draft.customer?.trim()) return 'Укажите заказчика';
  if (!draft.items.length) return 'Добавьте хотя бы одну позицию';
  const width = draft.layout.tableWidthMm;
  if (width != null && (!Number.isInteger(width) || width < 160 || width > 181)) return 'Укажите ширину таблицы от 160 до 181 мм';
  const bad = draft.items.findIndex((r) => !r.productName?.trim() || !(r.quantity >= 0.001) || (r.unitPrice != null && !(r.unitPrice >= 0)));
  if (bad >= 0) return 'Проверьте название, количество и цену строки ' + (bad + 1);
  return '';
}
