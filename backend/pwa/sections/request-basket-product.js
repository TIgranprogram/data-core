import { api, session } from '../core/api.js';
import { parseNum } from '../core/format.js';
import { attachCombo, hint, modal, stack, textInput, toast } from '../ui/kit/index.js';
import { basketCommandId } from './request-basket-moves.js';

export const basketsPath = '/supply/baskets';
export const basketTemplatesPath = '/supply/basket-templates';
export const basketPath = id => `${basketsPath}/${encodeURIComponent(id)}`;
export const validProductQty = value => Number.isFinite(value) && value >= 0.000001 && value <= 1000000;
export const productLabel = (sku, name) => [sku, name].filter(Boolean).join(' — ');

export function basketMetadataDialog(basket = {}, { creating = false } = {}) {
  const name = textInput({ label: 'Название корзины', value: basket.name || '', max: 200, placeholder: 'Необязательно' });
  if (!session.sees('products')) return modal({
    title: creating ? 'Сохранить корзину' : 'Название корзины', body: name.el, okText: 'Сохранить',
    onOk: () => ({ name: name.value.trim() || null }),
  });
  const selectedLabel = basket.productDisplay || productLabel(basket.productSku, basket.productName) || (basket.productId ? 'Привязанное изделие' : '');
  const input = textInput({ label: 'Изделие', value: selectedLabel, max: 200, placeholder: 'Артикул или название' });
  const clear = { value: null, label: 'Без изделия' };
  const error = hint('', 'warn');
  error.hidden = true;
  let chosen = { value: basket.productId || null, label: selectedLabel };
  let options = [clear];
  let debounce, sequence = 0, closed = false;
  const combo = attachCombo(input.input, {
    options: () => options,
    selectedValue: () => chosen.value,
    empty: () => error.hidden ? 'Изделий не найдено' : error.textContent,
    onPick: item => {
      clearTimeout(debounce);
      sequence++;
      chosen = { value: item.value, label: item.value ? item.label : '' };
      input.value = chosen.label;
    },
  });
  async function search(search) {
    const current = ++sequence;
    try {
      const result = await api(basketTemplatesPath + '/products', { query: { search, limit: 30 }, quiet: true });
      if (closed || current !== sequence) return;
      options = [clear, ...(result.items || []).filter(item => item.id && (item.name || item.sku))
        .map(item => ({ value: item.id, label: productLabel(item.sku, item.name) }))];
      error.hidden = true;
    } catch (failure) {
      if (closed || current !== sequence) return;
      options = [clear];
      error.textContent = failure.status === 403 ? 'Поиск изделий недоступен вашей роли.' : 'Список изделий не загрузился. Повторите поиск.';
      error.hidden = false;
    }
    combo.refresh();
  }
  input.input.addEventListener('input', () => {
    clearTimeout(debounce);
    sequence++;
    debounce = setTimeout(() => search(input.value.trim()), 180);
  });
  void search('');
  return modal({ title: creating ? 'Сохранить корзину' : 'Название и изделие', body: stack(name.el, input.el, error),
    okText: 'Сохранить',
    onOk: () => {
      if (input.value.trim() && input.value.trim() !== chosen.label) throw new Error('Выберите изделие из списка.');
      return { name: name.value.trim() || null, productId: input.value.trim() ? chosen.value : null, productDisplay: chosen.label };
    },
  }).finally(() => { closed = true; clearTimeout(debounce); });
}

export async function saveCatalogBasket(draft, rows, persist) {
  const metadata = await basketMetadataDialog(draft.shareAttempt?.metadata, { creating: true });
  if (!metadata) return undefined;
  const { productDisplay: _display, ...fields } = metadata;
  const snapshot = JSON.stringify({ rows, ...fields });
  if (draft.shareAttempt?.snapshot !== snapshot) {
    draft.shareAttempt = { snapshot, metadata, clientUid: basketCommandId() };
    persist();
  }
  return api(basketsPath, { method: 'POST', body: { rows, ...fields, clientUid: draft.shareAttempt.clientUid } });
}

export async function editBasketMetadata(basket, ctx) {
  const metadata = await basketMetadataDialog(basket);
  if (!metadata) return;
  const { productDisplay: _display, ...fields } = metadata;
  if (fields.name === (basket.name || null) &&
      (fields.productId === undefined || fields.productId === (basket.productId || null))) return;
  let saved;
  const done = await ctx.run(async () => {
    saved = await api(basketPath(basket.id), { method: 'PATCH', body: { revision: basket.revision, ...fields } });
  });
  if (done) await ctx.setRow(saved);
}

export async function saveBasketForProduct(basket, ctx) {
  const input = textInput({ label: 'Базовое количество изделий', value: 1, inputmode: 'decimal', short: true });
  const baseQty = await modal({ title: 'Сохранить состав для изделия', body: input.el, okText: 'Сохранить',
    onOk: () => {
      const value = parseNum(input.value);
      if (!validProductQty(value)) throw new Error('Введите количество от 0,000001 до 1 000 000.');
      return value;
    },
  });
  if (baseQty == null) return;
  const done = await ctx.run(async () => {
    const saved = await api(basketPath(basket.id) + '/save-template', { method: 'POST', body: { revision: basket.revision, baseQty } });
    if (!saved?.id || saved.productId !== basket.productId) throw new Error('Сервер не подтвердил сохранение состава.');
  });
  if (done) toast('Состав сохранён в карточке изделия');
}
