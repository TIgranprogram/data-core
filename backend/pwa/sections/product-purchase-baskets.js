import { api, canUseRequestCart, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { parseNum, qty } from '../core/format.js';
import { actions, busyBlock, button, card, confirmDlg, failBlock, hint, section, segmented, stack, table, textInput, toast, toastError } from '../ui/kit/index.js';
import { basketCommandId } from './request-basket-moves.js';
import { basketTemplatesPath, validProductQty } from './request-basket-product.js';
import { pipeOrder } from './request-cart-pipe-input.js';
import { toOrderColumn } from './request-baskets.js';

const pathFor = id => basketTemplatesPath + '/' + encodeURIComponent(id);
const canOrder = () => session.canEdit && session.sees('requests') && canUseRequestCart();
const attemptKey = (template, salesOrderLineId) => [
  'dc-template-order', session.user?.id || session.user?._id || 'local', template.id, salesOrderLineId || '',
].join(':');

function pending(key) {
  try {
    const command = JSON.parse(localStorage.getItem(key));
    return command?.operationId && validProductQty(command.qty) && ['all', 'shortage'].includes(command.mode) ? command : null;
  } catch { return null; }
}

function templateRows(rows, preview = false) {
  const values = [ ['onHand', 'Остаток'], ['free', 'Свободно'], ['openQty', 'Заказано'], ['shortageQty', 'Недостаёт'] ];
  const checks = preview && rows.some(row => values.some(([key]) => Number.isFinite(row[key])));
  const amount = (row, value) => (qty(value) + ' ' + (row.unit || '')).trim();
  const orderQty = row => {
    const pair = pipeOrder(row, row.qty);
    return pair ? `${qty(pair.pieces)} шт · ${qty(pair.metres)} м` : amount(row, row.qty);
  };
  const title = row => {
    const length = row.orderLengthM || row.pipe?.lengthM;
    const sub = [row.article ? 'Арт. ' + row.article : null, length ? 'Хлыст ' + qty(length) + ' м' : null].filter(Boolean).join(' · ');
    const name = row.name || row.title || 'Позиция';
    const supplier = row.supplierId ? row.supplierName || 'Поставщик без названия' : 'Без поставщика';
    return stack(h('strong', null, name), h('small', null, supplier), sub ? h('small', { class: 'muted' }, sub) : null);
  };
  function quantity(row) {
    if (!checks) return orderQty(row);
    return stack(h('span', null, orderQty(row)), ...values.filter(([key]) => Number.isFinite(row[key]))
      .map(([key, label]) => h('small', { class: 'muted' }, label + ' ' + amount(row, row[key]))));
  }
  return table({ label: preview ? 'Состав закупки' : 'Состав сохранённой корзины', cls: 'k-cart-review',
    columns: [{ label: 'Позиция' }, { label: 'Количество', num: true }],
    rows: rows.map(row => ({ cells: [title(row), quantity(row)] })),
  });
}

function orderPreview(template, { initialQty, salesOrderLineId, afterOrder, close }) {
  const key = attemptKey(template, salesOrderLineId);
  let preview, sequence = 0, saving = false, loading = false;
  let mode = pending(key)?.mode || 'all';
  const notice = h('div', { role: 'status' });
  const result = h('div');
  const field = textInput({
    label: 'Количество изделий', value: pending(key)?.qty ?? initialQty, inputmode: 'decimal', short: true,
    onInput: () => { sequence++; preview = null; loading = false; result.replaceChildren(); sync(); },
    onEnter: () => load(),
  });
  const previewButton = button({ label: 'Проверить состав', onClick: () => load() });
  const confirmButton = button({ label: 'Заказать', kind: 'primary', onClick: () => order() });
  const cancel = button({ label: 'Закрыть предпросмотр', kind: 'ghost', onClick: close });
  const modeBox = h('div');
  const el = section({ title: 'Предпросмотр закупки', fixed: true, tone: 'info',
    body: stack(actions(field.el, previewButton), modeBox, notice, result, actions(confirmButton, cancel)) });
  const readQty = () => parseNum(field.value);
  const hasShortage = () => !!preview?.rows?.length && preview.rows.every(row => Number.isFinite(row.shortageQty));
  const usable = () => !!preview?.rows?.length && preview.qty === readQty()
    && (mode !== 'shortage' || (hasShortage() && preview.rows.some(row => row.shortageQty > 0)));

  function sync() {
    const waiting = pending(key);
    field.input.disabled = saving || !!waiting;
    previewButton.disabled = saving || loading || !!waiting || !validProductQty(readQty());
    confirmButton.disabled = saving || (!waiting && !usable());
    confirmButton.textContent = waiting ? 'Проверить заказ' : 'Заказать';
    cancel.disabled = saving;
    modeBox.hidden = !hasShortage() || !!waiting;
    modeBox.replaceChildren(!modeBox.hidden ? segmented({
      label: 'Состав заказа', value: mode, fit: true, items: [
        { key: 'all', label: 'Весь состав' }, { key: 'shortage', label: 'Только недостающее' },
      ], onChange: value => { mode = value; confirmButton.disabled = !usable(); },
    }).el : null);
    notice.hidden = !waiting || saving;
    if (!notice.hidden) notice.replaceChildren(hint('Сервер ещё не подтвердил заказ. Проверьте прежнюю отправку.', 'warn'));
    else notice.replaceChildren();
  }

  async function load() {
    const quantity = readQty();
    if (!validProductQty(quantity) || saving || pending(key)) return;
    const run = ++sequence;
    loading = true;
    preview = null;
    result.replaceChildren(busyBlock('состав закупки'));
    sync();
    try {
      const current = await api(pathFor(template.id) + '/preview', { query: { qty: quantity }, fresh: true });
      if (run !== sequence) return;
      if (!current || current.qty !== quantity || !Number.isInteger(current.templateRevision) || !Array.isArray(current.rows)) {
        throw new Error('Сервер не подтвердил состав закупки.');
      }
      preview = current;
      if (!hasShortage()) mode = 'all';
      result.replaceChildren(...(current.warnings || []).map(text => hint(text, 'warn')),
        current.rows.length ? templateRows(current.rows, true) : hint('Состав закупки пуст.'));
    } catch (error) {
      if (run === sequence) result.replaceChildren(failBlock(error, load, { text: 'Состав не загрузился' }));
    } finally {
      if (run === sequence) { loading = false; sync(); }
    }
  }

  async function order() {
    if (saving || !canOrder()) return;
    let command = pending(key);
    if (!command) {
      if (!usable()) return;
      const snapshot = { templateRevision: preview.templateRevision, qty: preview.qty, mode };
      const count = mode === 'shortage' ? preview.rows.filter(row => row.shortageQty > 0).length : preview.rows.length;
      if (!(await confirmDlg('Перевести в «Заказать»?', `${qty(snapshot.qty)} изд. · позиций: ${count}`, { okText: 'Перевести' }))) return;
      if (saving) return;
      command = pending(key) || { ...snapshot, operationId: basketCommandId(), ...(salesOrderLineId ? { salesOrderLineId } : {}) };
    }
    try { localStorage.setItem(key, JSON.stringify(command)); }
    catch { toast('Браузер не смог сохранить команду заказа. Освободите место и повторите.', { error: true }); return; }
    saving = true;
    sync();
    confirmButton.classList.add('is-busy');
    let receipt;
    try {
      receipt = await api(pathFor(template.id) + '/order', { method: 'POST', body: command, noWait: true });
      if (receipt?.operationId !== command.operationId || !receipt.basketId || !Array.isArray(receipt.requestIds)) {
        throw new Error('Сервер не подтвердил заказ.');
      }
      localStorage.removeItem(key);
    } catch (error) {
      if (error.status > 0 && error.status < 500 && ![408, 429].includes(error.status)) localStorage.removeItem(key);
      if (error.status === 409) { preview = null; result.replaceChildren(); }
      toastError(error, 'заказать по сохранённой корзине');
      return;
    } finally {
      saving = false;
      confirmButton.classList.remove('is-busy');
      sync();
    }
    toast('Позиции переведены в «Заказать»');
    if (afterOrder) {
      close();
      try { await afterOrder(receipt); }
      catch (error) { toastError(error, 'обновить карточку'); }
    } else toOrderColumn();
  }

  sync();
  if (!pending(key)) void load();
  return el;
}

export function productBasketBlock(product, { initialQty = 1, salesOrderLineId, afterOrder } = {}) {
  const id = typeof product === 'string' ? product : product?.id;
  if (!id || !session.sees('requests')) return null;
  const list = h('div');
  const preview = h('div');
  const close = () => preview.replaceChildren();
  async function load() {
    list.replaceChildren(busyBlock('сохранённые корзины'));
    try {
      const { items = [] } = await api(basketTemplatesPath, { query: { productId: id }, fresh: true });
      list.replaceChildren(items.length ? stack(...items.map(template => card({
        title: template.name,
        meta: `На ${qty(template.baseQty)} изд. · позиций: ${template.rows?.length || 0}`, variant: 'table',
        body: template.rows?.length ? section({ title: 'Состав', plain: true, body: templateRows(template.rows) }) : null,
        actions: canOrder() ? [button({
          label: pending(attemptKey(template, salesOrderLineId)) ? 'Проверить заказ' : 'Заказать по сохранённой корзине',
          size: 'S', onClick: () => {
            preview.replaceChildren(orderPreview(template, { initialQty, salesOrderLineId, afterOrder: afterOrder ? async receipt => { close(); void load(); await afterOrder(receipt); } : undefined, close }));
            preview.scrollIntoView({ block: 'nearest' });
          },
        })] : [],
      }))) : hint('Для изделия ещё нет сохранённых корзин.'));
    } catch (error) {
      list.replaceChildren(error.status === 403 ? hint('Сохранённые корзины недоступны вашей роли.') : failBlock(error, load, { text: 'Сохранённые корзины не загрузились' }));
    }
  }
  void load();
  return section({ title: 'Сохранённые корзины', fixed: true, tone: 'neutral', body: stack(list, preview) });
}
