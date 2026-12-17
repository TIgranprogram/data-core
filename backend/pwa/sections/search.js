import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { normSearch, searchTokens } from '../core/facets.js';
import { date } from '../core/format.js';
import { go } from '../core/router.js';
import { requests } from './requests.js';
import { orders } from './orders.js';
import { salesorder as salesorders } from './salesorders.js';
import { stock } from './stock.js';
import { passports } from './passports.js';
import { partners } from './partners.js';
import { products } from './products.js';
import { design } from './design.js';
import { failBlock } from '../ui/kit/busy.js';

async function loadStaff(q) {
  const { items } = await api('/dicts/persons', { query: { search: q } });
  const terms = searchTokens(q);
  const matching = items.filter(({ name }) => {
    const haystack = normSearch(name);
    return terms.every(word => haystack.includes(word));
  });
  return { items: matching, total: matching.length };
}

/** Поиск по всему (PRODUCT §6): номер / название / поставщик → совпадения во всех разделах. Раздел без прав (403) не показывается. */
const SOURCES = [
  { id: 'requests', section: requests, title: 'Заявки', path: '/supply/requests' },
  { id: 'invoices', access: 'requests', title: 'Счета', route: 'requests?tab=invoices&',
    load: q => api('/supply/invoices', { query: { q, limit: 10 } }),
    section: {
      searchRow: row => ({
        title: row.no ? 'Счёт № ' + row.no : 'Счёт без номера',
        sub: [row.supplierName, row.date && date(row.date), row.partial && 'Часть строк скрыта'].filter(Boolean).join(' · '),
      }),
      open: (id, q) => go('requests', { tab: 'invoices', q, of: 'invoicecard', open: id }),
    } },
  { id: 'stock', section: stock, title: 'Склад', path: '/stock/items', query: () => stock.list.query({}) },
  { id: 'salesorders', section: salesorders, title: 'Заказы', path: '/salesorders' },
  { id: 'orders', section: orders, title: 'Позиции заказов', path: '/incomes' },
  { id: 'passports', section: passports, title: 'Паспорта', path: '/passports' },
  { id: 'partners', section: partners, title: 'Контрагенты', path: '/partners' },
  { id: 'products', section: products, title: 'Каталог', path: '/showcase' },
  { id: 'design', section: design, title: 'Проектирование', path: '/design-tasks' },
  { id: 'staff', title: 'Сотрудники', load: loadStaff, section: {
    searchRow: (row) => ({ title: row.name, sub: row.position }),
    open: (id) => go('staff', { of: 'staffcard', open: id }),
  } },
];

export function mountSearch(params) {
  const q = (params.q || '').trim();
  const el = h('div', null, h('div', { class: 'page-head' }, h('h1', null, q ? `Поиск: «${q}»` : 'Поиск')));
  if (!q) { el.append(h('div', { class: 'panel state' }, 'Введите номер заявки или счёта, название товара, поставщика или заказ в строке поиска сверху.')); return { el }; }
  const box = h('div', { class: 'results' });
  const none = h('div', { class: 'panel state', hidden: true },
    h('div', null, `По «${q}» ничего не найдено ни в одном разделе.`),
    h('p', { class: 'muted' }, 'Проверьте написание или введите часть слова: «двойн кач» найдёт «Качели двойные»; номер — цифрами.'));
  el.append(none, box);
  // SK-8d: только разделы, открытые роли (закрытые сервер отдаёт 403 — не спрашиваем)
  const sources = SOURCES.filter((s) => session.sees(s.access || s.id));
  let pending = sources.length; let found = 0;
  const done = () => { if (--pending === 0 && !found) { none.hidden = false; box.hidden = true; } };
  if (!pending) { none.hidden = false; box.hidden = true; }
  for (const src of sources) {
    const list = h('ul', { class: 'cards', style: { display: 'block' } }, h('li', { class: 'muted' }, 'Ищу…'));
    const more = h('div', { class: 'list-foot' });
    const panel = h('div', { class: 'panel' }, h('h3', null, src.title), list, more);
    box.append(panel);
    const result = src.load ? src.load(q) : Promise.resolve(src.query?.()).then((query) => api(src.path, { query: { ...query, search: q, limit: 10 } }));
    result.then((r) => {
      // пустой раздел не показываем; если пусто везде — одна строка сверху
      if (!r.items.length) {
        const product = src.id === 'invoices' && q.match(/^(.{2,}?)\s+для\s+\S/iu)?.[1];
        if (!product) { panel.remove(); return; }
        found++;
        list.replaceChildren(h('li', null, 'По всей фразе счетов нет. ',
          h('a', { href: '#requests?tab=invoices&q=' + encodeURIComponent(product) }, 'Искать счета по «' + product + '»')));
        return;
      }
      found++;
      list.replaceChildren(...r.items.map((row) => {
        const v = src.section.searchRow(row);
        return h('li', { onclick: () => src.id === 'invoices' ? src.section.open(row.id, q) : src.section.open(row.id) }, h('div', { class: 'c-main' }, h('div', { class: 'c-title' }, v.title), h('div', { class: 'c-sub' }, v.sub)), h('div', { class: 'c-side' }, v.side));
      }));
      if (r.total > r.items.length) {
        const route = src.route || { orders: 'money?tab=debts&', passports: 'docs?tab=archive&' }[src.id] || src.id + '?';
        more.append(h('a', { href: `#${route}q=${encodeURIComponent(q)}` }, `Все результаты в разделе «${src.title}» (${r.total}) →`));
      }
    }).catch((e) => { found += e.status === 403 ? 0 : 1; e.status === 403 ? panel.remove() : list.replaceChildren(h('li', null, failBlock(e, null, { text: 'Не удалось выполнить поиск' }))); }).finally(done);
  }
  return { el };
}
