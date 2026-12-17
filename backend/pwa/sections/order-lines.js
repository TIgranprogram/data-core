import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { patch } from '../core/router.js';
import { qty } from '../core/format.js';
import { modal } from '../ui/kit/dialog.js';
import { toast } from '../ui/kit/toast.js';
import { actions, badge, button, enhanceSelect, field, link, select, stack, toastError } from '../ui/kit/index.js';
import { openProductPicker } from './order-product-picker.js';
import { isService, needsChoice, waitingDesign } from './salesorders-next.js';

/**
 * Позиции заказа трёх видов: изделие / новое изделие (ждёт проектировщика) / услуга (справочник «Услуги»).
 * Форма позиции (orders.js) берёт отсюда поля и правила; карточка заказа (salesorders.js) — метки и «Распределение».
 */

export const LINE_TYPES = [
  { value: 'product', label: 'Изделие из «Продукции»' },
  { value: 'new_product', label: 'Новое изделие (нет в «Продукции»)' },
  { value: 'service', label: 'Услуга' },
];

let typesP = null;
/** Услуги из справочника «Услуги». Создавать отсюда нельзя — только Справочники → Услуги. */
export const serviceTypes = () => (typesP ??= api('/dicts/services')
  .then((r) => (r.items || []).map((x) => ({ value: String(x.id), label: x.name })))
  .catch(() => { typesP = null; return []; }));

export const NO_TYPES = 'Нет услуг в справочнике. Добавьте их в Справочники → Услуги.';

/**
 * «Есть варианты» (ВР) под выбором изделия: у выбранного изделия есть основное или варианты — ссылки «арт. … · размеры · цвет»;
 * нажатие ставит этот вариант. `load(id)` — показать для изделия, `onPick(id, label)` — выбрать.
 */
export function variantsHint(onPick) {
  const box = h('div', { class: 'hint', hidden: true });
  let seq = 0;
  const load = (id) => {
    const my = ++seq; box.hidden = true; box.replaceChildren();
    if (!id) return;
    api(`/showcase/${id}/variants`).then((r) => {
      const items = r?.items || [];
      if (my !== seq || !items.length) return;
      const label = (v) => [`арт. ${v.sku}`, v.isBase ? 'основное' : '', v.dimensions ? ['length', 'width', 'height'].map((k) => v.dimensions[k] || '—').join('×') : '', (v.colors || []).join(', ')].filter(Boolean).join(' · ');
      box.append('Есть варианты: ', ...items.flatMap((v, i) => [i ? ', ' : '', h('a', { href: '#', onclick: (e) => { e.preventDefault(); onPick(v.id, `${v.name} (${v.sku})`); } }, label(v))]));
      box.hidden = false;
    }).catch(() => {});
  };
  return { box, load };
}

const PRICE_HINT = {
  product: '',
  new_product: 'Цена обязательна: без неё новое изделие не сохранится.',
  service: 'Цена услуги обязательна.',
};

/** Поля «что добавляем» для новой позиции (вставляются первыми в раздел «Позиция заказа»). */
export async function lineTypeFields() {
  const types = await serviceTypes();
  return [
    { key: 'lineType', label: 'Что добавляем', type: 'select', required: true, wide: true, options: LINE_TYPES,
      hint: 'Сначала поищите изделие в «Продукции». Не нашли — «Новое изделие»: проектировщик получит заявку.',
      mount: (f) => {
        const priceBox = h('div', { class: 'hint' });
        f.field('unitPrice')?.append(priceBox);
        const noTypes = h('div', { class: 'hint', hidden: true }, NO_TYPES);
        f.field('serviceId')?.append(noTypes);
        const apply = () => {
          const t = f.get('lineType') || 'product';
          const show = (k, on) => { const el = f.field(k); if (el) el.hidden = !on; };
          show('productId', t === 'product');
          show('serviceId', t === 'service');
          noTypes.hidden = t !== 'service' || types.length > 0;
          priceBox.textContent = PRICE_HINT[t] || '';
          priceBox.hidden = !PRICE_HINT[t];
        };
        f.on('lineType', apply); apply();
      } },
    { key: 'serviceId', label: 'Услуга', type: 'select', wide: true, options: types,
      mount: (f) => {
        f.on('serviceId', () => {
          const t = types.find((x) => x.value === f.get('serviceId'));
          if (t && (!String(f.get('title')).trim() || types.some((x) => x.label === f.get('title')))) f.set('title', t.label);
        });
      } },
  ];
}

/** Поля формы → тело POST /incomes: тип, услуга; лишнее убирается. Возвращает тело или бросает понятную ошибку. */
export function lineBody(body, v) {
  const t = v.lineType;
  if (!t) return body;
  const price = Number(body.unitPrice) || 0;
  if (t === 'product') {
    if (body.productId) body.lineType = 'product';
    delete body.serviceId; return body;
  }
  delete body.productId;
  if (t === 'new_product') {
    if (!String(body.title || '').trim()) throw new Error('Впишите название нового изделия');
    if (!(price > 0)) throw new Error('Впишите цену нового изделия — без неё позиция не сохранится');
    body.lineType = 'new_product';
    delete body.serviceId;
  } else {
    if (!v.serviceId) throw new Error('Выберите услугу из справочника');
    if (!(price > 0)) throw new Error('Впишите цену услуги — без неё позиция не сохранится');
    body.lineType = 'service'; body.serviceId = v.serviceId;
  }
  return body;
}

/** Состояние позиции словами менеджера (null — обычная распределённая). */
export function lineMark(l) {
  if (isService(l)) return badge(l.lineType === 'service' || ['service', 'work'].includes(l.product?.kind) ? 'Услуга' : 'Не изделие', 'info');
  if (waitingDesign(l)) return l.productRequestId && session.sees('design')
    ? link({ href: '#design?of=prodreq&open=' + encodeURIComponent(l.productRequestId), label: 'Ждёт проектировщика', title: 'Открыть заявку на новое изделие' })
    : badge('Ждёт проектировщика', 'warn');
  if (needsChoice(l)) return badge('Не распределена', 'warn');
  return null;
}

/** Плашка-счётчик «не распределено: N». */
export const countBadge = (n) => (n > 0 ? h('span', { class: 'badge warn', title: 'Позиции без изделия и не услуги. Пока они есть, «В производство» недоступно.' }, 'Без изделия: ' + qty(n)) : null);

/** «Это услуга»: 2 поля в окне — услуга и цена. */
async function serviceDialog(l, owner) {
  const types = await serviceTypes();
  if (!owner.isConnected) return;
  const sel = select({ label: 'Услуга', options: [['', 'Выберите…'], ...types] });
  const service = field('Услуга', sel);
  enhanceSelect(sel);
  const price = h('input', { type: 'number', min: '0', step: 'any', placeholder: 'Цена за единицу, ₽', value: l.unitPrice ? String(l.unitPrice) : '' });
  const note = h('p', { class: 'hint' }, 'Услуга не идёт в производство и не требует изделия. Список — из Справочники → Услуги.');
  if (!types.length) note.textContent = NO_TYPES;
  return modal({
    title: 'Это услуга', okText: 'Сохранить',
    body: stack(h('b', null, l.title), note, service, field('Цена за единицу, ₽', price)),
    onOk: async () => {
      if (!sel.value) throw new Error('Выберите услугу из справочника');
      if (!(Number(price.value) > 0)) throw new Error('Впишите цену услуги');
      return api(`/incomes/${l.id}`, { method: 'PATCH', body: {
        version: Number(l.version ?? 0), lineType: 'service', serviceId: sel.value, unitPrice: Number(price.value),
      } });
    },
  });
}

export function focusDistribution(root) {
  const first = root.querySelector('[data-order-distribution] button');
  if (!first) return;
  first.focus({ preventScroll: true });
  first.closest('tr').scrollIntoView({ block: 'center' });
}

/** Эти действия относятся к одной строке, в том числе при одинаковых названиях в разных договорах. */
export function distributionRow(l, editable, reload) {
  if (!editable || !needsChoice(l)) {
    const mark = lineMark(l);
    return mark ? h('div', null, mark) : null;
  }
  const refresh = () => { if (controls.isConnected) return reload(); };
  const pick = e => openProductPicker(l, {
    allowCurrent: l.matchStatus === 'auto',
    save: productId => api('/matching/confirm', { method: 'POST', body: { lineId: l.id, productId, expectedVersion: Number(l.version ?? 0) } }),
    onSaved: () => { toast('Изделие привязано'); refresh(); },
    onConflict: refresh,
  }, e.currentTarget);
  const run = fn => async e => {
    const btn = e.currentTarget;
    if (controls.inert) return;
    controls.inert = true;
    btn.classList.add('is-busy');
    try { if (await fn(btn)) await refresh(); }
    catch (error) { toastError(error); if (error.status === 409) await refresh(); }
    finally { controls.inert = false; btn.classList.remove('is-busy'); }
  };
  const request = async () => {
    if (!(Number(l.qty) > 0) || !(Number(l.unitPrice) > 0)) {
      const open = await modal({ title: 'Уточните позицию', okText: 'Открыть позицию',
        body: h('p', null, `«${l.title}». Укажите количество и цену за единицу через «Изменить», затем отправьте заявку.`) });
      if (open && controls.isConnected) patch({ of: 'orders', open: l.id, new: undefined }, { kind: 'card' });
      return false;
    }
    await api('/product-requests', { method: 'POST', body: { incomeId: l.id, expectedVersion: Number(l.version ?? 0) } });
    toast('Заявка ушла проектировщику');
    return true;
  };
  const controls = actions(
    button({ label: 'Подобрать изделие', size: 'S', onClick: pick }),
    !l.productId && l.matchingMode !== 'manual' && button({ label: 'Новое изделие', size: 'S', title: 'Отправить заявку проектировщику', onClick: run(request) }),
    !l.productId && session.canMoney && button({ label: 'Это услуга', size: 'S', onClick: run(btn => serviceDialog(l, btn)) }));
  controls.dataset.orderDistribution = l.id;
  controls.addEventListener('click', e => e.stopPropagation());
  return controls;
}
