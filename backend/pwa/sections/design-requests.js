import { productClassification } from './products/data.js';
import { api, session } from '../core/api.js';
import { pic } from '../ui/kit/stock-pic.js';
import { h } from '../core/dom.js';
import { date, qty } from '../core/format.js';
import { current, go } from '../core/router.js';
import { attachCombo, tabs, table, empty, autoMore, sideNote, stack, tabs as kitTabs } from '../ui/kit/index.js';
import { modal } from '../ui/kit/dialog.js';
import { funnel } from '../ui/kit/funnel.js';
import { carousel } from '../ui/kit/gallery.js';
import { toastError } from '../ui/kit/toast.js';
import { screenCard } from '../ui/kit/screens/card.js';
import { positionsTable } from '../ui/kit/screens/blocks.js';

/**
 * «Заявки на создание изделия» в разделе «Проектирование» (ORDER-LINES шаг 7): менеджер в заказе добавил «новое изделие»,
 * проектировщик подтверждает его (создаётся изделие в «Продукции») или отмечает дублем существующего.
 * Вкладка: `#design?tab=requests`; панель справа: `?of=prodreq&open=<id заявки>`.
 * Сервер: GET /product-requests/count, GET /product-requests, GET /product-requests/:id, POST …/confirm, POST …/reject {productId}.
 */
const clean = (v) => { const s = v === null || v === undefined ? '' : String(v).trim(); return s === 'null' || s === 'undefined' ? '' : s; };
const STATUS = { open: 'Ждёт решения', confirmed: 'Изделие создано', rejected: 'Дубль существующего' };
const FILTERS = [['open', 'Ждут решения'], ['confirmed', 'Создано'], ['rejected', 'Дубли'], ['all', 'Все']];

export const requestsCount = () => api('/product-requests/count').then((r) => r?.open || 0).catch(() => 0);

const openCard = (id) => { const P = current().params; go('design', { ...P, of: 'prodreq', open: id, new: undefined }, { replace: !!P.open, kind: 'card' }); };

// ---------- вкладка со списком ----------
/** Тело вкладки: поиск, фильтр по состоянию, таблица. */
function requestsView(onCount) {
  const S = { status: 'open', search: '' };
  const box = h('div', { class: 'state' });
  const search = h('input', { type: 'search', placeholder: 'Поиск по названию…', 'aria-label': 'Поиск заявок', maxlength: 100 });
  let timer = 0;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { S.search = search.value.trim(); load(); }, 300); });
  const statusTabs = tabs({ items: FILTERS.map(([key, label]) => ({ key, label })), value: S.status, label: 'Состояние заявок', onChange: (k) => { S.status = k; load(); } });
  const chips = statusTabs.el;
  const paintChips = () => statusTabs.set(S.status);

  // ПГ-1c: порции при прокрутке вниз — kit.autoMore
  const more = autoMore({
    root: box, skeleton: true, limit: 30, text: { fail: 'Заявки не загрузились', moreFail: 'Не удалось подгрузить заявки' },
    load: (page, { limit }) => api('/product-requests', { query: { status: S.status, ...(S.search ? { search: S.search } : {}), page, limit } }),
    onError: (e) => toastError(e, 'загрузить заявки'),
    render: (items) => {
      if (!items.length) {
        box.replaceChildren(S.status === 'open' && !S.search
          ? empty({ title: 'Заявок на новые изделия нет', hint: 'Появятся, когда менеджер добавит в заказ позицию «Новое изделие».' })
          : empty({ title: 'Ничего не найдено', hint: 'Смените состояние или поисковый запрос.' }));
        return;
      }
      const rows = items.map((x) => h('tr', { tabindex: '0', class: 'clickable', onclick: () => openCard(x.id), onkeydown: (e) => { if (e.key === 'Enter') openCard(x.id); } },
        h('td', { class: 'pic-cell' }, pic(x.photo)),
        h('td', { class: 'clip' }, h('b', null, clean(x.title) || 'Без названия'), x.status && x.status !== 'open' ? h('small', { class: 'muted' }, ' ' + (STATUS[x.status] || '')) : null),
        h('td', { class: 'num nowrap' }, qty(x.qtyTotal || 0)),
        h('td', { class: 'nowrap' }, `${x.lineCount || 0} поз.`),
        h('td', { class: 'clip md-hide' }, (x.orderNos || []).filter(Boolean).map((n) => '№ ' + n).join(', ') || `${x.orderCount || 0} зак.`),
        h('td', { class: 'nowrap md-hide' }, x.createdAt ? date(x.createdAt) : '')));
      box.replaceChildren(table({ clickable: true, columns: [{ label: '' }, { label: 'Изделие' }, { label: 'Кол-во', num: true }, { label: 'Позиций' }, { label: 'Заказы', hide: true }, { label: 'Создана', hide: true }], rows }));
    },
  });
  const el = h('div', { class: 'dr-view' }, h('div', { class: 'dr-bar' }, search, chips), box, more.el);
  const load = async () => { await more.reload(); requestsCount().then(onCount); };
  paintChips();
  load();
  return { el, reload: load };
}

/**
 * Обёртка над доской: полоса вкладок «Задачи | Заявки на создание изделия (N)». Открывается по ссылке `#design?tab=requests`.
 * mountInner — прежняя доска (mountDesignBoard / mountBoard).
 */
export function withRequestsTab(mountInner) {
  return (b, path, q, o) => {
    const inner = mountInner(b, path, q, o);
    const tabs = h('div');
    const holder = h('div', { class: 'dr-holder', hidden: true });
    const el = h('div', { class: 'dr-wrap' }, tabs, inner.el, holder);
    let n = 0, view = null;
    const isReq = () => current().params.tab === 'requests';
    const pick = (req) => { const P = current().params; go('design', { ...P, tab: req ? 'requests' : undefined, of: undefined, open: undefined, new: undefined }, { replace: true }); };
    function paintTabs() {
      const req = isReq();
      tabs.hidden = n === 0 && !req;
      if (tabs.hidden) { tabs.replaceChildren(); return; }
      tabs.replaceChildren(kitTabs({ label: 'Раздел проектирования', items: [{ key: 'tasks', label: 'Задачи' }, { key: 'requests', label: `Заявки на создание изделия (${n})` }], value: req ? 'requests' : 'tasks', onChange: (k) => pick(k === 'requests') }).el);
    }
    function show() {
      const req = isReq();
      inner.el.hidden = req; holder.hidden = !req;
      if (req && !view) { view = requestsView((c) => { n = c; paintTabs(); }); holder.append(view.el); }
      paintTabs();
    }
    requestsCount().then((c) => { n = c; paintTabs(); });
    show();
    return {
      ...inner, el,
      reload: () => { inner.reload?.(); view?.reload(); requestsCount().then((c) => { n = c; paintTabs(); }); },
      setQuery: (qq) => { inner.setQuery?.(qq); show(); },
    };
  };
}

// ---------- панель заявки ----------
/** Окно «Это дубль»: выбор изделия из списка (поиск по названию и артикулу) → id или null. */
function askProduct() {
  let picked = null;
  const inp = h('input', { placeholder: 'Начните вводить название или артикул', 'aria-label': 'Изделие', maxlength: 200 });
  let items = [];
  let timer, sequence = 0;
  let status = 'Введите название или артикул';
  inp.addEventListener('input', () => {
    clearTimeout(timer);
    picked = null;
    items = [];
    const request = ++sequence;
    const search = inp.value.trim();
    status = search ? 'Ищем изделия…' : 'Введите название или артикул';
    if (search) timer = setTimeout(() => findProducts(search, request), 200);
  });
  const combo = attachCombo(inp, {
    options: () => items,
    empty: () => status,
    onPick: (o) => {
      // attachCombo отправляет input перед onPick, а выбор повторного поиска не требует.
      clearTimeout(timer);
      picked = o.value;
      status = 'Измените название или артикул для нового поиска';
    },
  });
  async function findProducts(search, request) {
    try {
      const r = await api('/showcase', { query: { search, page: 1, limit: 30 }, quiet: true });
      if (request !== sequence || !inp.isConnected) return;
      items = (r.items || []).filter((p) => p.id).map((p) => {
        const label = clean(p.name) || clean(p.fullName) || 'Без названия';
        const sub = [...new Set([p.sku, p.fullName, p.orderName, p.series].map(clean))].filter((s) => s && s !== label).join(' · ');
        return { value: p.id, label, sub };
      });
      status = 'Изделий не найдено. Уточните название или артикул.';
    } catch (error) {
      if (request !== sequence || !inp.isConnected) return;
      status = error?.status === 403 ? 'Каталог изделий недоступен вашей роли.' : 'Поиск изделий не загрузился. Измените запрос, чтобы повторить.';
    }
    combo.refresh();
  }
  return modal({ title: 'Это дубль существующего', body: h('div', null, h('label', { class: 'field' }, h('span', null, 'Какое изделие уже есть?'), inp),
    h('p', { class: 'hint' }, 'Все позиции заявки привяжутся к выбранному изделию. Новое изделие не создаётся.')), okText: 'Привязать',
  onOk: () => { if (!picked) throw new Error('Выберите изделие из списка.'); return picked; } }).finally(() => clearTimeout(timer));
}

const norm = (x) => (x === null || x === undefined ? '' : String(x).trim());
const sameName = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();

/** «Раздел → Группа» воронкой (kit.funnel, П-1): группы — только выбранного раздела, с числом изделий. value поля = JSON {type, group}. */
function typeGroupWidget(fv) {
  const types = (fv.sections || []).map((x) => ({ name: norm(x?.value ?? x), n: x?.n })).filter((x) => x.name);
  return () => {
    const onlyType = types.length === 1 ? types[0].name : '';
    let type = onlyType, group = '';
    const groupsOf = (t) => (fv.groups || []).filter((g) => sameName(g.section, t) && norm(g.value)).map((g) => ({ name: norm(g.value), n: g.n }));
    const steps = () => {
      const gs = type ? groupsOf(type) : [];
      return [
        { key: 'type', label: 'Раздел', ask: 'выберите раздел продукции', skip: types.length < 2, value: type ? String(types.findIndex((x) => x.name === type)) : '', values: types.map((x, i) => ({ id: String(i), label: x.name, count: x.n })) },
        { key: 'group', label: 'Группа', ask: 'выберите группу или оставьте без группы', optional: true, skip: !gs.length, value: group ? String(gs.findIndex((x) => x.name === group)) : '', values: [...gs.map((x, i) => ({ id: String(i), label: x.name, count: x.n })), { id: '', label: 'Без группы' }] },
      ];
    };
    const f = funnel({ steps: steps(), onChange: (key, id) => {
      if (key === 'type') { type = onlyType || (id === '' ? '' : types[Number(id)]?.name || ''); group = ''; }
      else { const gs = groupsOf(type); group = id === '' ? '' : gs[Number(id)]?.name || ''; }
      f.update({ steps: steps() });
    } });
    const note = onlyType ? sideNote('Раздел: ' + onlyType) : !types.length ? sideNote('В справочнике нет разделов продукции.') : null;
    return { el: note ? stack(note, f.el) : f.el, get value() { return JSON.stringify({ type, group }); }, set value(_) { /* только показ */ } };
  };
}

export const designRequest = {
  id: 'prodreq',
  title: 'Заявка на создание изделия',
  get: (id) => api(`/product-requests/${id}`),
  // C119 шаг 3: эталон «карточка заказа» — шапка (заявка + статус) → «Что дальше» (одна кнопка) → сведения → таблица «Где нужно» сразу; «дубль» — в «⋯»
  card: {
    ...screenCard({
      noHistory: true,
      title: (r) => clean(r.title) || 'Заявка на создание изделия',
      sub: (r) => (r.productId ? h('a', { href: '#products?open=' + r.productId }, 'Изделие в «Продукции»') : ''),
      stage: (r) => h('span', null, STATUS[r.status] || ''),
      side: (r) => [r.createdAt ? 'создана ' + date(r.createdAt) : '', r.qtyTotal != null ? `Всего нужно ${qty(r.qtyTotal)} шт.` : ''],
      next: (r, ctx) => (r.status === 'open' && session.canEdit
        ? { text: 'Название, описание и фото уже подставлены в форму изделия.', primary: { label: 'Создать изделие', title: 'Откроется форма изделия', run: () => ctx.edit() } } : null),
      facts: (r) => [['Описание', clean(r.description)]],
      body: (r) => stack(
        r.photos?.length ? h('div', { class: 'dc-top' }, carousel(r.photos.map((p) => ({ url: p.url || p.thumb, thumb: p.thumb || p.url })), {}).el) : null,
        positionsTable({
          label: 'Где нужно изделие',
          columns: [{ label: 'Заказ', nowrap: true }, { label: 'Заказчик', wrap: true }, { label: 'Позиция', wrap: true }, { label: 'Кол-во', nowrap: true }],
          groups: [{ rows: (r.lines || []).map((l) => ({
            onOpen: l.orderId ? () => go('salesorders', { open: l.orderId }) : undefined,
            cells: [`№ ${l.orderNo || '—'}`, clean(l.customer) || '—', clean(l.title) || '—', l.qty != null ? `${qty(l.qty)} ${clean(l.unit) || 'шт'}` : '—'],
          })) }],
          empty: 'Позиций нет.',
        })),
      menu: (r) => (r.status === 'open' && session.canEdit ? [
        { label: 'Это дубль существующего', title: 'Изделие уже есть — привязать позиции к нему', run: async (row, ctx) => {
          const pid = await askProduct();
          if (!pid) return;
          try { ctx.setRow(await api(`/product-requests/${row.id}/reject`, { method: 'POST', body: { productId: pid } })); } catch (e) { toastError(e, 'привязать к изделию'); }
        } },
      ] : []),
    }),
  },
  form: {
    saveLabel: 'Создать изделие',
    fields: async () => {
      const fv = await productClassification();
      return [
        { section: 'Новое изделие', tone: 'main', fixed: true },
        { key: 'name', label: 'Название', wide: true, required: true, max: 300 },
        { key: 'tg', label: 'Раздел и группа', type: 'widget', wide: true, required: true, hint: 'Сначала раздел продукции, затем группа этого раздела. Число — сколько изделий уже есть', widget: typeGroupWidget(fv), summary: () => '' },
        { key: 'sku', label: 'Артикул', max: 64, hint: 'Оставьте пустым — будет присвоен автоматически' },
        { key: 'price', money: true, label: 'Цена', type: 'number', hint: 'Пусто — возьмётся из позиций заказов' },
        { key: 'description', label: 'Описание', type: 'textarea', wide: true, rows: 3, max: 2000 },
        { note: 'Фото из заявки перейдут в изделие. Паспорт, размеры и сертификацию можно дополнить в «Продукции».' },
      ];
    },
    initial: () => ({}),
    toInitial: (r) => ({ name: clean(r.title), description: clean(r.description), tg: null, sku: '', price: '' }),
    toBody: (v) => {
      if (!norm(v.name)) throw new Error('Впишите название изделия.');
      const tg = v.tg || {};
      if (!norm(tg.type)) throw new Error('Выберите раздел продукции.');
      const b = { name: norm(v.name), type: norm(tg.type) };
      if (norm(tg.group)) b.group = norm(tg.group);
      for (const k of ['sku', 'description']) if (norm(v[k])) b[k] = norm(v[k]);
      if (v.price !== '' && v.price !== null && v.price !== undefined && Number(v.price) > 0) b.price = Number(v.price);
      return b;
    },
    update: (id, body) => api(`/product-requests/${id}/confirm`, { method: 'POST', body }),
  },
};
