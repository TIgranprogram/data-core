import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { button, guide } from '../ui/kit/index.js';
import { withReason } from './admin-override.js';

const nameKey = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const unitKey = value => nameKey(value).replace(/ё/g, 'е').replace(/[.\s]/g, '');

export const receiptHref = row => '#requests?of=reqreceive&open=' + encodeURIComponent(row.id);
export const receiptCommandId = () => globalThis.crypto?.randomUUID?.() || String(Date.now()) + '-' + Math.random().toString(36).slice(2);

export function receiptBody(values, row) {
  const qty = Number(values.qty);
  if (!(qty > 0)) throw new Error('Укажите количество больше нуля');
  const toStock = values.toStock === '1';
  if (toStock && !row.materialId && !values.receiptMaterial) throw new Error('Выберите складскую позицию или подтвердите создание новой.');
  const costObject = values.costCenter === 'smr' ? String(values.costObject || '').trim() : '';
  return { qty, toStock, costCenter: values.costCenter, clientUid: values.clientUid,
    ...(toStock && qty < Number(row.qty) ? { partial: true } : {}), ...(costObject ? { costObject } : {}) };
}

export function receiptReviewLink(row) {
  return h('a', { href: receiptHref(row), target: '_blank', rel: 'noopener' },
    'Проверить позицию: ' + (row.title || 'заявка №' + row.num));
}

/** Выбор в форме приёмки. Открытие и поиск ничего не записывают на склад. */
export function receiptStockField(row) {
  if (row.materialId) return null;
  let loaded = false;
  let linked = false;
  let holder;
  async function bind(item) {
    const status = holder.querySelector('[role=status]');
    try {
      const path = '/supply/requests/' + row.id;
      const saved = await withReason(reason => api(path, { method: 'PATCH', body: {
        materialId: item.materialId, ...(reason ? { reason } : {}),
      } }), 'Привязать складскую позицию к заявке');
      if (!saved) return;
      const fresh = await api(path);
      if (fresh.materialId !== item.materialId) throw new Error('Связь изменилась. Откройте заявку заново.');
      linked = true;
      holder.replaceChildren(h('span', { role: 'status' }, 'Заявка связана с позицией «' + item.name + '». Теперь можно принять на склад.'));
    } catch (err) {
      status.textContent = err.message || 'Не удалось подтвердить связь. Откройте заявку заново.';
    }
  }
  async function load() {
    loaded = true;
    holder.replaceChildren(h('span', { class: 'hint', role: 'status' }, 'Ищем позицию по названию заявки…'));
    try {
      const { items } = await api('/stock/lookup');
      const matches = items.filter(item => item.materialId && nameKey(item.name) === nameKey(row.title));
      if (!matches.length) {
        holder.replaceChildren(guide.toggle({ label: 'Создать позицию «' + row.title + '» (' + (row.unit || 'шт') + ') при приёмке' }),
        h('span', { class: 'hint' }, 'В доступном складе нет позиции с таким названием.'));
        return;
      }
      const unit = unitKey(row.unit);
      const options = matches.map(item => {
        const text = [item.name, item.article, item.categoryName, item.unit || 'без единицы'].filter(Boolean).join(' · ');
        return h('div', { class: 'field' },
          h('span', null, text),
          session.sees('stock') && h('a', { href: '#stock?open=' + encodeURIComponent(item.materialId), target: '_blank', rel: 'noopener' }, 'Открыть карточку позиции'));
      });
      const unique = matches.length === 1;
      const materialUnit = unitKey(matches[0].unit);
      const confirm = unique && materialUnit && (!unit || materialUnit === unit);
      holder.replaceChildren(...options, confirm
        ? button({ label: 'Привязать к заявке', size: 'S', onClick: () => bind(matches[0]) })
        : h('span', { class: 'hint' }, unique
          ? (materialUnit ? 'Единица отличается от заявки. Уточните единицы перед приёмкой.' : 'Заполните единицу измерения в карточке склада перед приёмкой.')
          : 'Найдено несколько позиций. В карточке заявки нажмите «Изменить», выберите позицию склада и сохраните. Затем повторите приёмку.'), h('span', { role: 'status' }));
    } catch {
      holder.replaceChildren(h('span', { role: 'status' }, 'Не удалось проверить складские позиции.'),
        button({ label: 'Повторить поиск', size: 'S', onClick: load }));
    }
  }
  return {
    key: 'receiptMaterial', type: 'widget', label: 'Позиция для приёмки', wide: true,
    widget: () => {
      holder = h('div', { class: 'rq-stock-ref' });
      return { el: holder, get value() { return JSON.stringify(linked || (holder.querySelector('input:checked') ? 'create' : null)); } };
    },
    mount: form => {
      const sync = () => {
        const show = form.get('toStock') === '1';
        form.field('receiptMaterial').hidden = !show;
        if (show && !loaded) void load();
      };
      form.on('toStock', sync);
      sync();
    },
  };
}
