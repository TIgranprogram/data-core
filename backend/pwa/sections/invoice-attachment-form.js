import { buildExtraFields } from './invoice-attachment-extra.js';
import { h } from '../core/dom.js';
import { PREFIX } from '../core/api.js';
import { qty } from '../core/format.js';
import { actions, buildForm, button, hint, link, photoField, section, stack, table, textInput } from '../ui/kit/index.js';
import { lookups } from './lookups.js';
import { invoiceTypeSummary, metaBody } from './invoice-workspace-state.js';

const asDate = value => String(value || '').slice(0, 10);
const numberFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const currentOption = (options, id, label) => id && !options.some(o => o.value === String(id))
  ? [...options, { value: String(id), label: label || 'Текущее значение' }] : options;

function thumbnail(line) {
  const picture = line.photo || line.photos?.[0] || line.materialPhoto;
  const src = typeof picture === 'string' ? picture : picture?.thumb || picture?.url;
  const placeholder = () => h('span', { class: 'invoice-attach-no-photo', role: 'img', 'aria-label': 'Нет фото', title: 'Нет фото' }, '—');
  return src ? h('img', { class: 'pic', alt: '', loading: 'lazy', src: PREFIX + src,
    onerror: event => event.currentTarget.replaceWith(placeholder()) }) : placeholder();
}

function primaryAmount(invoice, line) {
  const source = invoice.financialLines?.[line.id];
  if (source?.sourceLineAmount != null || source?.sourceUnitPrice != null || invoice.currency && invoice.currency !== 'RUB') return line.sourceLineAmount ?? '';
  return line.priceHint ?? (line.lineAmount > 0 ? line.lineAmount : '');
}

function amountsGrid(invoice, finance) {
  const original = invoice.currency || 'RUB';
  const unit = () => finance.get('currency') === 'RUB' ? '₽' : finance.get('currency') === 'UE' ? finance.get('currencyName') || 'у. е.' : finance.get('currency');
  const label = h('span'), total = h('strong', { class: 'num', 'aria-live': 'polite' });
  const errors = hint('', 'warn');
  errors.hidden = true;
  const rows = invoice.requests.filter(row => !row.deletedAt && row.status !== 'cancelled').map(line => {
    const title = line.title || line.materialName || 'Позиция ' + (line.num || line.id);
    const start = String(primaryAmount(invoice, line));
    const { input } = textInput({ value: start, inputmode: 'decimal', placeholder: '0,00' });
    input.setAttribute('aria-label', 'Сумма строки: ' + title);
    return { line, input, start, title };
  });
  const valid = value => /^\d+(?:[.,]\d{1,2})?$/.test(value) && Number.isSafeInteger(Math.round(Number(value.replace(',', '.')) * 100));
  const initialDelivery = Number(invoice.deliveryAmount) > 0 ? String(invoice.deliveryAmount) : '';
  const shipping = textInput({ value: initialDelivery, inputmode: 'decimal', placeholder: '0,00' }).input;
  shipping.setAttribute('aria-label', 'Стоимость доставки');
  const shippingLabel = h('span');
  const deliveryRow = h('tr', { hidden: initialDelivery === '' }, h('td', { colspan: 3 },
    actions(shippingLabel, button({ label: 'Убрать', title: 'Убрать доставку', kind: 'ghost', size: 'S', onClick: () => {
      deliveryRow.hidden = true; shipping.value = ''; addDelivery.hidden = false; calculate();
    } }))), h('td', { class: 'right' }, shipping));
  const addDelivery = button({ label: 'Добавить доставку', kind: 'ghost', size: 'S', onClick: () => {
    deliveryRow.hidden = false; addDelivery.hidden = true; shipping.focus(); calculate();
  } });
  addDelivery.hidden = !deliveryRow.hidden;
  const calculate = () => {
    label.textContent = 'Сумма строки, ' + unit();
    const withTax = finance.get('vatMode') === 'excluded' || rows.some(({line}) => invoice.financialLines?.[line.id]?.vatMode === 'excluded');
    shippingLabel.textContent = withTax ? 'Доставка, включая НДС' : 'Доставка';
    let cents = 0, known = true;
    for (const { line, input } of rows) {
      const raw = input.value.trim();
      if (!raw) continue;
      if (!valid(raw)) { known = false; break; }
      const net = Number(raw.replace(',', '.'));
      const tax = invoice.financialLines?.[line.id] || {};
      const mode = tax.vatMode || finance.get('vatMode');
      const rate = tax.vatRate ?? finance.get('vatRate');
      if (mode === 'mixed' || mode === 'excluded' && (rate == null || rate === '')) { known = false; break; }
      const gross = mode === 'excluded' ? net * (1 + Number(rate) / 100) : net;
      cents += Math.round((gross + Number.EPSILON) * 100);
    }
    const raw = shipping.value.trim();
    if (!deliveryRow.hidden && raw) {
      if (valid(raw)) cents += Math.round(Number(raw.replace(',', '.')) * 100);
      else known = false;
    }
    total.textContent = known ? numberFormat.format(cents / 100) + ' ' + unit() : '—';
  };
  const formatted = table({ label: 'Товары счёта', cls: 'invoice-attach-lines', columns: [
    { label: 'Фото', pic: true }, { label: 'Товар', wrap: true }, { label: 'Количество', num: true, nowrap: true }, { label, num: true },
  ], rows: rows.map(({ line, input, title }) => ({ data: line.id, cells: [
    thumbnail(line), title, [qty(line.orderedQty ?? line.qty), line.unit].filter(Boolean).join(' '), input,
  ] })), foot: [deliveryRow, h('tr', { class: 'invoice-attach-add-delivery' }, h('td', { colspan: 4 }, addDelivery)),
    h('tr', { class: 'invoice-attach-total' }, h('td', { colspan: 3, class: 'right' }, 'Итого'), h('td', { class: 'right' }, total))] });
  const valuesByCurrency = new Map();
  let active = original;
  finance.el.addEventListener('change', () => {
    const next = finance.get('currency');
    if (active !== next) {
      valuesByCurrency.set(active, { lines: rows.map(r => r.input.value), delivery: shipping.value });
      const stored = valuesByCurrency.get(next);
      rows.forEach((r, i) => { r.input.value = stored?.lines[i] ?? ''; });
      shipping.value = stored?.delivery ?? '';
      active = next;
    }
    calculate();
  });
  finance.el.addEventListener('input', calculate);
  formatted.addEventListener('input', event => { errors.hidden = true; event.target.removeAttribute('aria-invalid'); calculate(); });
  calculate();
  return { el: stack(formatted, errors), showDelivery() { if (deliveryRow.hidden) addDelivery.click(); else shipping.focus(); }, dirty: () => rows.some(r => r.input.value !== r.start) || shipping.value !== initialDelivery || deliveryRow.hidden !== (initialDelivery === ''),
    delivery() {
      if (deliveryRow.hidden) return initialDelivery === '' ? {} : { deliveryAmount: 0 };
      const raw = shipping.value.trim();
      if (!valid(raw)) {
        const message = 'Укажите стоимость доставки с точностью до двух знаков.';
        errors.textContent = message; errors.hidden = false; shipping.focus();
        throw new Error(message);
      }
      return { deliveryAmount: Number(raw.replace(',', '.')) };
    },
    read() {
      if (!rows.length) throw new Error('В счёте нет позиций для привязки');
      return rows.map(({ line, input, start, title }) => {
        const raw = input.value.trim();
        if (!valid(raw)) {
          errors.textContent = 'Введите сумму для «' + title + '» с точностью до копеек. Для бесплатной позиции укажите 0.';
          errors.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus();
          throw new Error(errors.textContent);
        }
        const amount = Number(raw.replace(',', '.'));
        return { id: line.id, ...(active !== original || start === '' || amount !== Number(start) ? { amount } : {}) };
      });
    } };
}

export async function buildAttachmentForm(invoice, services, financialFields, rights) {
  const [payers, supplierPage, dictionaries] = await Promise.all([services.payers(), services.suppliers(), lookups()]);
  const type = invoiceTypeSummary(invoice);
  const companies = currentOption(payers, invoice.payerCompanyId, invoice.payerName);
  const suppliers = currentOption(supplierPage.items.map(s => ({ value: String(s.id), label: s.name })), invoice.supplierId, invoice.supplierName);
  const records = buildForm([
    { key: 'supplierId', label: 'Поставщик', type: 'select', required: true, options: suppliers },
    { key: 'payerCompanyId', label: 'На кого счёт', type: 'select', required: true, options: [{ value: '', label: 'Выберите нашу компанию' }, ...companies] },
    { key: 'invoiceType', label: 'Вид счёта', type: 'select', options: dictionaries.invoiceTypes || [] },
    { key: 'no', label: '№ счёта', required: true, max: 100 }, { key: 'date', label: 'Дата счёта', required: true, type: 'date' },
  ], { invoiceType: type.value, supplierId: String(invoice.supplierId || ''), payerCompanyId: String(invoice.payerCompanyId || ''), no: invoice.no || '', date: asDate(invoice.date) });
  records.el.classList.add('invoice-attach-head');
  records.el.querySelector('[name="invoiceType"]').setAttribute('aria-label', 'Вид счёта');
  const keepType = records.el.querySelector('[name="invoiceType"] option[value=""]');
  keepType.textContent = type.mixed ? 'Разные по позициям' : type.value ? 'Оставить прежний вид' : 'Не указан';
  for (const [key, name] of [['no', '№ счёта'], ['date', 'Дата счёта'], ['payerCompanyId', 'На кого счёт'], ['supplierId', 'Поставщик']]) {
    const control = records.el.querySelector('[name="' + key + '"]');
    control?.setAttribute('aria-label', name);
    control?.setAttribute('aria-required', 'true');
  }
  const delivery = buildForm([{ key: 'deliveryDate', label: 'Дата поставки', type: 'date' }, { key: 'note', label: 'Комментарий', max: 1000 }],
    { deliveryDate: asDate(invoice.deliveryDate), note: invoice.note || '' });
  const finance = buildForm(financialFields.filter(f => !f.section), { ...invoice, currency: invoice.currency || 'RUB', exchangeRateDate: asDate(invoice.exchangeRateDate) });
  const grid = amountsGrid(invoice, finance);
  const extraFields = buildExtraFields(invoice, { onDelivery: () => grid.showDelivery() });
  const attachedFiles = invoice.files || [];
  const files = photoField(attachedFiles, { pdf: true });
  const oldFiles = (invoice.fileIds || attachedFiles.map(f => f.id)).map(String);
  const unseenFiles = oldFiles.filter(id => !attachedFiles.some(f => String(f.id) === id));
  const fileIds = () => [...unseenFiles, ...files.ids()];
  const financeDetails = section({ title: 'Валюта и НДС', body: finance.el });
  const conflict = hint('', 'warn');
  conflict.hidden = true;
  const duplicate = buildForm([{ key: 'duplicateReason', label: 'Причина отдельного счёта с тем же номером', max: 200, wide: true }]);
  const duplicateField = duplicate.el;
  duplicateField.hidden = true;
  const fields = h('fieldset', { class: 'invoice-attach-fields' }, records.el, grid.el, delivery.el, extraFields.el,
    h('div', { class: 'invoice-attach-options' }, section({ title: 'Файл счёта', count: oldFiles.length || null, body: files.el }), financeDetails), duplicateField);
  const el = h('div', { class: 'invoice-attach', 'data-invoice-operation': 'attach' }, fields, conflict);
  const initialFileList = fileIds().join();
  let blocked = false, submitted, duplicateFor = '', enable;
  const identity = () => [records.get('supplierId'), String(records.get('no') || '').trim()].join('/');
  records.el.addEventListener('input', resetDuplicate);
  records.el.addEventListener('change', resetDuplicate);
  function resetDuplicate() {
    if (duplicateFor && identity() !== duplicateFor) {
      duplicateFor = ''; duplicateField.hidden = true; duplicate.set('duplicateReason', ''); conflict.hidden = true;
    }
  }
  const dirty = () => records.dirty() || delivery.dirty() || finance.dirty() || grid.dirty() || extraFields.dirty() || initialFileList !== fileIds().join() || duplicate.dirty();
  return { el, busy: () => !!files.el.querySelector('.photo-drop.busy'), dirty, focus: () => records.el.querySelector('[name="no"]')?.focus(),
    bindSave(fn) { enable = fn; fn(true, 'Привязать счёт'); },
    get conflicted() { return blocked; },
    read() {
      if (blocked) throw new Error('Обновите счёт перед повторной привязкой');
      if (!submitted) {
        const head = records.read(), extra = finance.read(), shipment = delivery.read();
        if (head.errors || shipment.errors || extra.errors) { if (extra.errors) financeDetails.open = true; return { errors: true }; }
        if (!String(head.values.no).trim()) { records.markErrors([{ key: 'no', message: 'Укажите номер счёта' }]); return { errors: true }; }
        const lines = grid.read();
        let body;
        try {
          body = metaBody(invoice, { ...head.values, ...shipment.values, ...extra.values, contractId: invoice.contractId || '', fileIds: fileIds(),
            duplicateReason: duplicateFor === identity() ? duplicate.get('duplicateReason') : '' }, rights);
        } catch (error) {
          financeDetails.open = true;
          if (error.field) finance.markErrors([{ key: error.field, message: error.message }]);
          throw error;
        }
        const invoiceType = head.values.invoiceType;
        const extraValues = extraFields.read();
        submitted = { ...body, issue: true, attachment: { version: Number(invoice.version ?? 0), clientUid: crypto.randomUUID(), lines, ...grid.delivery(),
          ...(extraValues ? { extraFields: extraValues } : {}), ...(invoiceType && invoiceType !== type.value ? { invoiceType } : {}) } };
      }
      return { values: { invoice, operation: 'attach', body: submitted } };
    },
    onError(error) {
      if (!submitted) return;
      conflict.hidden = false;
      if (error.status === 409 && error.data?.existingInvoiceId) {
        const canSeparate = !submitted.supplierId;
        submitted = undefined;
        duplicateFor = identity(); duplicateField.hidden = !canSeparate;
        conflict.replaceChildren(h('p', null, canSeparate ? 'Такой номер уже есть у поставщика. Для отдельного документа укажите причину.' : 'У выбранного поставщика уже есть счёт с таким номером. Проверьте номер и поставщика.'),
          link({ label: 'Открыть существующий счёт', href: services.href({ of: 'invoicecard', open: error.data.existingInvoiceId, new: undefined }) }));
        if (canSeparate) duplicateField.querySelector('input')?.focus();
      } else if (error.status === 409 || error.status === 403 || error.status === 404) {
        submitted = undefined; blocked = true; enable?.(false);
        conflict.replaceChildren(actions(button({ label: 'Обновить счёт', onClick: services.refresh })));
      } else if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
        submitted = undefined; conflict.hidden = true;
      } else {
        fields.disabled = true;
        conflict.textContent = 'Ответ не получен. Нажмите «Привязать счёт» повторно, чтобы проверить ту же операцию.';
      }
    },
  };
}
