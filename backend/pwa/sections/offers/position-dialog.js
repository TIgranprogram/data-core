import { h } from '../../core/dom.js';
import { parseNum, money } from '../../core/format.js';
import { photoUrl } from '../../core/photo-url.js';
import { attachCombo, button, modal, segmented, textInput, fileButton, uploadPhoto, buildForm, hint } from '../../ui/kit/index.js';
import { offerProductSearch } from './funnel/items-step.js';

// Меняем только снимок позиции в КП. Поля импортированной строки принадлежат источнику.
export async function editOfferItem(row = {}, { isNew = false } = {}) {
  const locked = Boolean(row.sourceRowKey || row.sourceLine);
  const field = (label, key, max, numeric = false) => textInput({
    label, value: row[key] ?? '', max, disabled: locked, inputmode: numeric ? 'decimal' : undefined,
  });
  const name = field('Название', 'productName', 300);
  const sku = field('Артикул', 'productSku', 100);
  const unit = field('Единица', 'unit', 20);
  const qty = field('Количество', 'quantity', 20, true);
  const price = field('Цена за единицу, ₽', 'unitPrice', 20, true);
  if (!locked) {
    unit.input.value ||= 'шт';
    qty.input.value ||= '1';
  }
  function variant(label, value, choices) {
    const values = Array.isArray(choices) ? [...new Set(choices.filter(Boolean))] : [];
    const control = textInput({ label, value: value || values[0] || '', max: 100 });
    if (values.length) attachCombo(control.input, { options: values.map(label => ({ label })) });
    return control;
  }
  let color = variant('Цвет', row.color);
  let size = variant('Размер', row.size);
  const description = buildForm([{ key: 'description', label: 'Описание', type: 'textarea', rows: 5, max: 1000, wide: true }],
    { description: row.description || '' });
  const text = description.el.querySelector('textarea');
  const total = h('strong');
  function decimal(control) {
    const raw = control.input.value.trim();
    return !raw || /^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d*)?$|^[.,]\d+$/.test(raw) ? parseNum(raw) : NaN;
  }
  function updateTotal() {
    const quantity = decimal(qty);
    const cost = decimal(price);
    total.textContent = 'Сумма — ' + (cost === undefined ? 'без цены'
      : quantity >= 0.001 && Number.isFinite(quantity * cost) ? money(quantity * cost) : 'проверьте ввод');
  }
  for (const control of [qty, price]) control.input.addEventListener('input', updateTotal);
  updateTotal();

  let productId = row.productId;
  let photo = row.photoUrl;
  let file, preview;
  const frame = h('div', { class: 'offer-position-photo' });
  const remove = button({ label: 'Убрать', size: 'S', onClick: () => setPhoto(null) });
  function setPhoto(url, nextFile) {
    if (preview) URL.revokeObjectURL(preview);
    photo = url;
    file = nextFile;
    preview = file && URL.createObjectURL(file);
    const src = preview || (photo?.startsWith('/uploads/') && photoUrl(photo));
    frame.replaceChildren(src ? h('img', { src, alt: 'Фото позиции',
      onerror: e => e.target.replaceWith(hint('Фото недоступно')) }) : hint('Нет фото'));
    remove.disabled = !photo && !file;
  }
  setPhoto(photo);
  const choose = fileButton({ label: 'Выбрать фото', accept: 'image/jpeg,image/png,image/webp', onFile: f => setPhoto(null, f) });
  const picker = offerProductSearch(p => {
    if (locked) return;
    productId = p.id;
    name.input.value = p.name || '';
    sku.input.value = p.sku || '';
    unit.input.value = p.unit || 'шт';
    price.input.value = p.price ?? '';
    color = variant('Цвет', p.color, p.colors);
    size = variant('Размер', p.size, p.sizes);
    variants.replaceChildren(color.el, size.el);
    text.value = p.description || '';
    setPhoto(p.photo?.url || p.photo?.thumb || null);
    clearError();
    updateTotal();
    tabs.set('main');
    show('main');
    qty.input.select();
  });
  picker.hidden = true;
  const pick = button({ label: 'Выбрать из продукции', size: 'S', onClick: () => {
    picker.hidden = !picker.hidden;
    if (!picker.hidden) picker.querySelector('input').focus();
  } });
  const line = (...nodes) => h('div', { class: 'offer-position-line' }, ...nodes);
  const main = h('div', { class: 'offer-position-main' },
    h('div', { class: 'offer-position-fields' }, name.el, line(sku.el, unit.el), line(qty.el, price.el), total),
    h('div', { class: 'offer-position-fields' }, frame, line(choose, remove)));
  const variants = line(color.el, size.el);
  const details = h('div', { class: 'offer-position-fields' }, variants, description.el);
  details.hidden = true;
  function show(key) {
    main.hidden = key !== 'main';
    details.hidden = !main.hidden;
    picker.hidden = true;
  }
  const tabs = segmented({ label: 'Раздел позиции', fit: true, onChange: show,
    items: [{ key: 'main', label: 'Основное' }, { key: 'details', label: 'Характеристики' }] });
  const body = h('div', { class: 'offer-position' }, line(tabs.el, locked ? null : pick), locked ? null : picker,
    main, details, hint(locked ? 'Название, артикул, единица, количество и цена взяты из источника.' : 'Изменения сохранятся только в этом КП.'));
  function clearError() {
    const error = body.closest('.modal-body')?.querySelector('.form-error');
    if (error) error.hidden = true;
  }
  body.addEventListener('input', clearError);
  try {
    return await modal({ title: isNew ? 'Новая позиция' : 'Позиция КП', body, wide: true,
      okText: isNew ? 'Добавить в КП' : 'Применить', onOk: async () => {
        const quantity = decimal(qty);
        const unitPrice = decimal(price) ?? null;
        const check = (control, message) => {
          const key = details.contains(control) ? 'details' : 'main';
          tabs.set(key);
          show(key);
          control.focus();
          throw new Error(message);
        };
        if (!locked) {
          if (!name.input.value.trim()) check(name.input, 'Укажите название позиции.');
          if (!unit.input.value.trim()) check(unit.input, 'Укажите единицу измерения.');
          if (!(quantity >= 0.001)) check(qty.input, 'Укажите количество от 0,001.');
          if (unitPrice !== null && !(unitPrice >= 0)) check(price.input, 'Укажите неотрицательную цену или оставьте поле пустым.');
        }
        for (const el of body.querySelectorAll('[maxlength]')) {
          if (!el.disabled && el.value.length > el.maxLength) check(el, 'Сократите текст до ' + el.maxLength + ' знаков.');
        }
        const { _name, _qty, ...result } = row;
        if (!locked) Object.assign(result, { productId, productName: name.input.value.trim(), productSku: sku.input.value.trim(),
          unit: unit.input.value.trim(), quantity, unitPrice });
        if (row.fromLast && (productId !== row.productId || unitPrice !== parseNum(row.unitPrice))) result.fromLast = false;
        return { ...result, description: text.value.trim(), color: color.input.value.trim(), size: size.input.value.trim(),
          photoUrl: file ? (await uploadPhoto(file)).url : photo };
      } });
  } finally {
    if (preview) URL.revokeObjectURL(preview);
  }
}
