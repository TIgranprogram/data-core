import { invoicePaymentDisplay, invoicePaymentGroups } from './invoice-payment-groups.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { current, patch } from '../core/router.js';
import { date, money } from '../core/format.js';
import { INVOICE_STATUS, badge, enhanceSelect, empty, table, link, autoMore, button, field, searchBox, actions, segmented } from '../ui/kit/index.js';
import { filterPanel } from '../ui/kit/filter-panel.js';
import { lookups } from './lookups.js';
import { articleTree, articleFilterOptions } from './expense-article-options.js';

/** Вкладка — только список/фильтры. Все операции и позиции находятся в routable invoicecard. */
const LIMIT = 30;
const STATUS_OPTS = [['', 'Все статусы'], ['draft', 'Запрос поставщику'], ['issued', 'Получен счёт'], ['paid', 'Оплачен']]; // «Отменён» не показываем: такие счета (после объединения) уходят в корзину, фильтр всегда пуст
const invoiceHref = (id) => {
  const route = current();
  const params = { ...route.params, tab: 'invoices', of: 'invoicecard', open: id, new: undefined, fill: undefined };
  return '#' + (route.section || 'requests') + '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '')).toString();
};
// Группы относятся только к уже загруженным счетам. Общая сумма приходит с сервера.
function invoiceTable(items, total, grouped, folded, invoiceLink, foldAll) {
  const canMoney = session.canMoney;
  const showCompany = items.some(r => r.payerName);
  const columns = [{ label: 'Счёт' }, { label: 'Дата' }, { label: 'Поставщик', cls: 'clip' },
    ...(showCompany ? [{ label: 'Наша компания', cls: 'clip' }] : []),
    ...(canMoney ? [{ label: 'Валюта' }, { label: 'Сумма счёта', num: true }, { label: 'Оплачено, ₽', num: true }, { label: 'Остаток к оплате', num: true }] : []),
    { label: 'Статус' }, { label: 'Договор' }, { label: 'Позиций', num: true }];
  const record = invoice => {
    const payment = invoicePaymentDisplay(invoice, canMoney);
    const ambiguous = canMoney && invoice.status === 'paid' && payment.key !== 'paid';
    const showPayment = canMoney && !grouped && !ambiguous && invoice.status !== 'paid';
    return { data: invoice.id, cells: [invoiceLink(invoice), date(invoice.date) || '—', invoice.supplierName || '—',
      ...(showCompany ? [invoice.payerName || '—'] : []),
      ...(canMoney ? [payment.currency, payment.amount, payment.paid, payment.balance] : []),
      h('span', null, ambiguous ? badge(payment.label, 'warn') : badge(INVOICE_STATUS, invoice.status),
        showPayment
          ? h('span', { title: invoice.reconciliationReason || '' }, ' · ' + payment.label) : null,
        invoice.partial ? badge('Часть строк скрыта', 'warn') : null),
      invoice.contractNo ? '№ ' + invoice.contractNo : 'Без договора', invoice.requestsCount ?? 0] };
  };
  const display = rows => table({ label: 'Счета поставщиков', cls: grouped ? 'k-registry-groups' : '', columns, rows });
  if (!grouped) return display(items.map(record));
  const rows = [], controls = [];
  const heading = (path, label, count) => {
    const key = JSON.stringify(path);
    const toggle = button({ label, kind: 'ghost', size: 'S', onClick: () => {
      if (folded.has(key)) folded.delete(key); else folded.add(key);
      update();
    } });
    toggle.append(h('span', { class: 'muted' }, count + (total > items.length ? ' из загруженных' : '')));
    const tr = h('tr', { class: 'group-row registry-group' + (path.length > 1 ? ' registry-subgroup' : '') },
      h('td', { colspan: columns.length }, toggle));
    rows.push(tr);
    controls.push({ key, toggle, tr });
  };
  for (const supplier of invoicePaymentGroups(items, canMoney)) {
    heading([supplier.key], supplier.label, supplier.groups.reduce((n, g) => n + g.items.length, 0));
    for (const group of supplier.groups) {
      if (canMoney) heading([supplier.key, group.key], group.label, group.items.length);
      rows.push(...group.items.map(record));
    }
  }
  const el = display(rows);
  const anyOpen = () => controls.some(c => !folded.has(c.key) && !c.tr.hidden);
  function update() {
    let parentClosed = false, childClosed = false, index = 0;
    for (const tr of el.querySelectorAll('tbody > tr')) {
      if (tr === controls[index]?.tr) {
        const { key, toggle } = controls[index++];
        const closed = folded.has(key);
        toggle.setAttribute('aria-expanded', String(!closed));
        if (tr.classList.contains('registry-subgroup')) { tr.hidden = parentClosed; childClosed = closed; }
        else { parentClosed = closed; childClosed = false; }
      } else tr.hidden = parentClosed || childClosed;
    }
    foldAll.textContent = anyOpen() ? 'Свернуть группы' : 'Раскрыть группы';
  }
  foldAll.onclick = () => {
    if (anyOpen()) controls.forEach(c => folded.add(c.key)); else folded.clear();
    update();
  };
  update();
  return el;
}

export function mountInvoicesTab(params = {}) {
  const F = { status: '', supplierId: '', q: params.q || '', from: '', to: '', contract: '', articleId: params.articleId || '', needsPaymentDate: params.needsPaymentDate === '1' ? '1' : '' };
  const sel = (opts, key, title) => {
    const select = h('select', { class: 'invl-f', 'aria-label': title, onchange: () => { F[key] = select.value; if (key === 'articleId') patch({ articleId: F.articleId || undefined, page: undefined }); if (key === 'needsPaymentDate') patch({ needsPaymentDate: F.needsPaymentDate || undefined, page: undefined }); reload(); } }, ...opts.map(([value, label]) => h('option', { value }, label)));
    return enhanceSelect(select);
  };
  const dateSel = sel([['', 'Дата оплаты: все'], ['1', 'Нужно заполнить дату оплаты']], 'needsPaymentDate', 'Дата оплаты');
  dateSel.value = F.needsPaymentDate; enhanceSelect(dateSel);
  const statusSel = sel(STATUS_OPTS, 'status', 'Статус');
  const supSel = sel([['', 'Все поставщики']], 'supplierId', 'Поставщик');
  lookups().then((lk) => {
    supSel.append(...(lk.suppliers || []).map((supplier) => {
      const value = typeof supplier === 'string' ? supplier : String(supplier.value ?? supplier.id);
      const label = typeof supplier === 'string' ? supplier : supplier.label ?? supplier.name;
      return h('option', { value }, label);
    })); enhanceSelect(supSel);
  }).catch(() => {});
  const articleSel = sel([['', 'Все статьи'], ['none', 'Без статьи']], 'articleId', 'Статья расходов');
  const fillArticles = () => articleTree(true).then(tree => { articleSel.replaceChildren(h('option', { value: '' }, 'Все статьи'), ...articleFilterOptions(tree).map(({ value, label }) => h('option', { value }, label))); articleSel.value = F.articleId; enhanceSelect(articleSel); }).catch(() => { articleSel.title = 'Статьи не загрузились; нажмите фильтр, чтобы повторить'; });
  articleSel.value = F.articleId; articleSel.addEventListener('focus', fillArticles); fillArticles();
  const ctrSel = sel([['', 'Договор поставщика: все'], ['has', 'Договор есть'], ['none', 'Без договора']], 'contract', 'Договор поставщика');
  const q = searchBox({ value: F.q, placeholder: '№ счёта, поставщик, товар, артикул…', onSearch: (value) => {
    F.q = value;
    patch({ q: value || undefined, page: undefined });
    reload();
  } });
  const from = h('input', { type: 'date', class: 'invl-f', 'aria-label': 'С даты', onchange: () => { F.from = from.value; reload(); } });
  const to = h('input', { type: 'date', class: 'invl-f', 'aria-label': 'По дату', onchange: () => { F.to = to.value; reload(); } });
  const rows = h('div', { class: 'invl-list' });
  // Ответ следующей страницы может прийти до или после закрытия карточки.
  // Оболочка возвращает фокус на исходный узел. Переиспользуем его только для того же счёта.
  let opener = null;
  // Если список обновился под карточкой, оболочка запросит замену ссылки после закрытия.
  const removedLinks = new WeakSet();
  function restoreLink(focused) {
    if (opener && !opener.isConnected) {
      removedLinks.add(opener);
      opener = null;
    }
    if (focused?.isConnected) focused.focus({ preventScroll: true });
    else if (focused) q.focus();
  }
  rows.addEventListener('focusin', e => { opener = e.target.closest('a'); });
  const invoiceLink = invoice => {
    const label = invoice.no ? `Счёт № ${invoice.no}` : 'Счёт без номера';
    const href = invoiceHref(invoice.id);
    if (!opener || opener.closest('tr')?.dataset.id !== invoice.id) return link({ label, href });
    opener.textContent = label;
    opener.href = href;
    return opener;
  };
  const F_ = () => Object.fromEntries(Object.entries(F).filter(([, value]) => value));
  let grouped = true;
  const folded = new Set();
  const foldAll = button({ label: 'Свернуть группы', size: 'S' });
  foldAll.hidden = true;
  const mode = segmented({ label: 'Группировка таблицы', fit: true, value: 'groups',
    items: [{ key: 'list', label: 'Список' }, { key: 'groups', label: session.canMoney ? 'По поставщику и оплате' : 'По поставщику' }],
    onChange: key => { grouped = key === 'groups'; more.repaint(); },
  });
  // ПГ-1c: порции при прокрутке вниз — kit.autoMore; «Итого» — из ответа сервера
  const more = autoMore({
    root: rows, cls: 'invl-foot', limit: LIMIT, text: { fail: 'Счета не загрузились', moreFail: 'Не удалось подгрузить счета' },
    load: (p, { limit }) => api('/supply/invoices', { query: { page: p, limit, ...F_() } }),
    summary: (shown, total, r) => h('div', { class: 'invl-sum' }, 'Показано ' + shown + ' из ' + total,
      session.canMoney && Number.isFinite(r?.sum) ? [F.articleId ? ' · Сумма целых отобранных счетов: ' : ' · Учётная сумма по фильтру: ', h('b', null, money(r.sum))] : null),
    render: (items, response) => {
      foldAll.hidden = !grouped || !items.length;
      foldAll.onclick = null;
      const focused = rows.querySelector('a:focus');
      if (!items.length) {
        rows.replaceChildren(empty({ title: Object.values(F).some(Boolean) ? 'По этим условиям счетов нет' : 'Счетов пока нет', hint: 'Измените фильтры или создайте счёт на вкладке «Заявки».' }));
        restoreLink(focused);
        return;
      }
      rows.replaceChildren(invoiceTable(items, response.total, grouped, folded, invoiceLink, foldAll));
      restoreLink(focused);
    },
  });
  const load = (opt) => more.reload(opt);
  const reset = button({ label: 'Сбросить всё', kind: 'ghost', cls: 'ls-reset', onClick: () => {
    for (const key of Object.keys(F)) F[key] = '';
    for (const control of [statusSel, supSel, articleSel, ctrSel, dateSel, from, to]) {
      control.value = '';
      if (control.tagName === 'SELECT') enhanceSelect(control);
    }
    q.set('', true);
    patch({ q: undefined, articleId: undefined, needsPaymentDate: undefined, page: undefined });
    reload();
  } });
  const filters = filterPanel({
    key: 'requests-invoices',
    search: q.el, quickApplied: actions(mode.el, foldAll),
    reset,
    fields: [field('Статус', statusSel), field('Поставщик', supSel), field('Статья расходов', articleSel),
      field('Договор поставщика', ctrSel), field('Дата оплаты', dateSel), field('С даты', from), field('По дату', to)],
    content: [rows, more.el],
  });
  const el = h('div', { class: 'invl-tab' }, filters.el);
  function reload() {
    folded.clear();
    foldAll.hidden = true;
    const count = Object.entries(F).filter(([key, value]) => key !== 'q' && value).length;
    filters.setCount(count);
    reset.hidden = !count && !F.q;
    reset.classList.toggle('is-on', !reset.hidden);
    return load();
  }
  reload();
  function update(next = {}) {
    const pending = next.needsPaymentDate === '1' ? '1' : '';
    const articleId = next.articleId || '', term = next.q || '';
    if (pending === F.needsPaymentDate && articleId === F.articleId && term === F.q) return;
    if (pending !== F.needsPaymentDate) { F.needsPaymentDate = pending; dateSel.value = pending; enhanceSelect(dateSel); }
    if (articleId !== F.articleId) { F.articleId = articleId; articleSel.value = articleId; enhanceSelect(articleSel); }
    if (term !== F.q) { F.q = term; q.set(term, true); }
    reload();
  }
  const focusAfterRemoval = link => { if (removedLinks.has(link)) q.focus(); };
  return { el, focusAfterRemoval, reload: () => load({ keep: true }), update, focusSearch: q.focus, destroy: () => { q.destroy(); more.destroy(); } };
}
