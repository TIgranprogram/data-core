import { boardCheckbox } from '../ui/kit/board-partition.js';
import { api, captureRequestSession, session } from '../core/api.js';
import { patch } from '../core/router.js';
import { supplierFilter } from './request-supplier-pick.js';
import { h } from '../core/dom.js';
import { date, dateTime } from '../core/format.js';
import { button, confirmDlg, field as kitField, select, table as kitTable, textInput, toast, toastError } from '../ui/kit/index.js';
import { importActions, amountText, actionButton } from './request-import-actions.js';

const views = { all: 'Все', review: 'На сверку', duplicates: 'Возможные дубли', log: 'Журнал импорта' };
const base = '/supply/imports';
const get = (q, signal) => api(base + '?' + new URLSearchParams(q), { signal, quiet: true, noWait: true });
const opt = (value, label) => [value, label];
const row = (...nodes) => h('div', { class: 'im-row' }, nodes.map(x => typeof x === 'string' ? h('span', null, x) : x));
const cell = (...nodes) => h('td', null, nodes);
const href = id => '#requests?view=board&of=invoicecard&open=' + encodeURIComponent(id);
const ref = r => ({ id: r.id, version: r.version });
const missing = v => v == null || v === '' ? '—' : v;
const num = r => r.number ? '№ ' + r.number : r.fileName || 'Без номера';
const open = (id, label) => id ? h('a', { href: href(id) }, label) : label;
function table(head, rows) {
  return kitTable({ columns: head.map(label => ({ label })), rows, label: head[0] });
}
const kinds = { goods: 'Товар', service: 'Услуга', advance: 'Аванс', rent: 'Аренда', delivery: 'Доставка' };
const kindLabel = x => Object.hasOwn(kinds, x.kind) ? kinds[x.kind] : '';

function maxOrderAction(r, view, signal, done) {
  // Запрашиваем подтверждение только по квитанции самого счёта, а не по строке источника.
  const invoiceId = r.invoiceId;
  if (!['all', 'review'].includes(view) || !invoiceId || r.id !== invoiceId || !r.version ||
      (r.existingInvoiceId && r.existingInvoiceId !== invoiceId) ||
      r.pendingMaxOrder !== true || r.maxHistory || !session.canEdit || !session.canMoney ||
      !session.sees('requests') || !r.number || !r.supplierName || !Number.isFinite(r.amount)) return null;
  const send = actionButton('В «Заказать»', async () => {
    const request = captureRequestSession('POST');
    const message = [r.supplierName, amountText(r.amount, r.currency), r.reason,
      'Все позиции счёта появятся в «Заказать». Оплата и приёмка не проводятся.']
      .filter(Boolean).join('\n');
    if (!await confirmDlg('Перенести счёт ' + num(r) + ' в «Заказать»?', message, { okText: 'Перенести', signal })) return;
    if (!send.isConnected || signal.aborted) return;
    try {
      request.check();
      const saved = await api(base + '/' + encodeURIComponent(invoiceId) + '/confirm-order', {
        method: 'POST', noWait: true, signal: request.signal, body: { version: r.version } });
      request.check();
      if (saved?.confirmed !== true || saved.invoiceId !== invoiceId) {
        toast('Сервер не подтвердил перенос. Проверьте счёт в реестре.', { error: true });
      } else toast('Счёт ' + num(r) + ' перенесён в «Заказать»');
      done();
    } catch (e) {
      if (e.sessionCancelled) return;
      toastError(e, 'перенести счёт в «Заказать»');
      if (e.writeOutcomeUnknown || e.status === 409) done();
    }
  });
  return send;
}

function historyAction(r, done) {
  const panel = h('div', { class: 'im-stage' });
  const start = () => panel.replaceChildren(row(actionButton('Отметить оплату и приёмку в прошлом', edit)));
  function edit() {
    const basis = textInput({ label: 'Основание подтверждения' });
    basis.input.maxLength = 500;
    const status = h('div', { role: 'status' });
    basis.input.addEventListener('input', () => { status.textContent = ''; });
    const back = actionButton('Назад', start);
    const save = actionButton('Подтвердить отметку', async () => {
      const value = basis.input.value.trim();
      if (!value) { status.textContent = 'Укажите, чем подтверждены оплата и приёмка.'; basis.input.focus(); return; }
      back.disabled = basis.input.disabled = true;
      try {
        await api(base + '/' + encodeURIComponent(r.id) + '/confirm-history', {
          method: 'POST', noWait: true, body: { version: r.version, confirmHistory: true, basis: value },
        });
        done();
      } catch (e) {
        status.textContent = e.message || 'Проверьте результат в журнале импорта.';
        if (e.writeOutcomeUnknown || e.status === 409) panel.replaceChildren(status, actionButton('Обновить реестр', done));
        else back.disabled = basis.input.disabled = false;
      }
    });
    panel.replaceChildren(row(h('strong', null, num(r) + ' · ' + r.supplierName), r.companyName, amountText(r.amount, r.currency)),
      row('Подтвердите, что счёт полностью оплачен и принят ранее. Счёт будет доступен только для чтения и исчезнет из ожидаемых оплат и поставок. Платёж и движение по складу не создаются.'),
      basis.el, status, row(save, back));
    basis.input.focus();
  }
  start();
  return panel;
}

function originalActions(r, done, summary) {
  if (!session.canEdit || session.user?.role !== 'admin' || r.archivedOriginal || !r.lines?.length ||
      (!r.canClassify && !r.canArchiveOriginal)) return null;
  const panel = h('div', { class: 'im-stage' });
  const choose = () => panel.replaceChildren(row(
    r.canClassify && actionButton('Указать виды строк', classify),
    r.canArchiveOriginal && actionButton('В историю без счёта', archive)));
  const showReview = (action, label, content, payload) => {
    const status = h('div', { role: 'status' });
    const back = actionButton('Назад', () => { summary.hidden = false; choose(); });
    content.addEventListener('change', () => { status.textContent = ''; });
    const save = actionButton(label, async () => {
      const fields = payload();
      if (!fields) { status.textContent = 'Укажите вид каждой строки оригинала.'; return; }
      back.disabled = true;
      content.inert = true;
      try {
        await api(base + '/' + encodeURIComponent(r.id) + '/' + action, {
          method: 'POST', noWait: true, body: { version: r.version, ...fields },
        });
        if (panel.isConnected) done();
      } catch (e) {
        status.textContent = e.message || 'Проверьте результат в журнале импорта.';
        if (e.writeOutcomeUnknown || e.status === 409) {
          panel.replaceChildren(status, actionButton('Обновить реестр', done));
          return;
        }
        back.disabled = false;
        content.inert = false;
      }
    });
    panel.replaceChildren(content, status, row(save, back));
  };
  function classify() {
    const controls = r.lines.map((x, i) => select({ label: 'Вид строки ' + (i + 1), value: x.kind || '',
      options: [opt('', 'Выберите вид'), ...Object.entries(kinds)] }));
    summary.hidden = true;
    showReview('classify', 'Подтвердить виды строк', h('div', null,
      row('Сверьте каждую строку с оригиналом. Для товара нужна карточка номенклатуры.'),
      r.existing ? compare(r, controls) : details(r, 'original', controls)), () => {
      const kinds = controls.map(el => el.value);
      return kinds.every(Boolean) ? { kinds } : null;
    });
  }
  function archive() {
    showReview('archive-original', 'Подтвердить запись в историю', h('div', null,
      row('Сохранить оригинал ' + num(r) + ' только в журнале импорта? Рабочий счёт, заявки, оплата и складские движения не создаются.'),
      r.date && r.date <= '2026-11-15' && row('В журнале появится историческая пометка «Получено».')),
    () => ({ confirmOriginal: true }));
  }
  choose();
  return panel;
}
function compare(r, controls) {
  const other = r.existing;
  const left = r.lines || [], remaining = [...(other.lines || [])];
  const normal = value => String(value || '').trim().toLowerCase().replace(/\s+/gu, ' ');
  // После сверки сервер различает даже одинаковые строки оригинала.
  const aligned = left.map((x, index) => {
    const confirmed = remaining.findIndex(y => y.sourceLine === index + 1);
    if (confirmed >= 0) return [x, remaining.splice(confirmed, 1)[0]];
    const matches = y => y.sourceLine == null && normal(x.title) === normal(y.title) && normal(x.unit) === normal(y.unit)
      && (!x.article || normal(x.article) === normal(y.article));
    let i = remaining.findIndex(y => matches(y) && x.quantity === y.quantity && x.amount === y.amount);
    if (i < 0 && remaining.filter(matches).length === 1) i = remaining.findIndex(matches);
    return [x, i < 0 ? null : remaining.splice(i, 1)[0]];
  });
  const position = (x, doc, kind) => {
    if (!x) return cell('Нет соответствующей строки');
    const rate = x.vatRate ?? (x.vat != null ? doc.vatRate : null);
    return cell(h('strong', null, x.title),
      row(kind || kindLabel(x), x.materialName && 'Номенклатура · ' + x.materialName, x.article && 'Арт. ' + x.article, x.color),
      row(missing(x.quantity) + ' ' + (x.unit || ''), '×', amountText(x.price, doc.currency),
        h('strong', null, amountText(x.amount, doc.currency))),
      row('НДС', rate != null && rate + '%', amountText(x.vat, doc.currency)));
  };
  return h('div', { class: 'im-compare' },
    h('div', { class: 'im-grid' }, details({ ...r, lines: [] }, 'original'), details({ ...other, lines: [] }, 'account')),
    table(['В оригинале', 'На сайте'], [...aligned, ...remaining.map(y => [null, y])]
      .map(([x,y], i) => h('tr', null, position(x, r, controls?.[i]), position(y, other)))));
}

function originalTax(r) {
  const vat = r.originalVat ?? { mode: r.vatMode, rate: r.vatRate, amount: r.vatAmount };
  const mode = { included: 'включён', excluded: 'сверх суммы', none: 'без НДС' }[vat.mode];
  return row(h('strong', null, 'НДС оригинала'), mode, vat.mode !== 'none' && vat.rate != null && vat.rate + '%', amountText(vat.amount, r.currency));
}

function details(r, side, controls) {
  const lines = r.lines || [];
  const tax = r.vatAmount ?? r.calculatedVatAmount;
  return h('div', { class: 'im-stage' },
    row(h('strong', null, open(r.invoiceId, num(r))), r.companyName, r.supplierName, amountText(r.amount, r.currency)),
    row(r.source, r.group, r.fileName, r.periodFrom && date(r.periodFrom), r.periodTo && date(r.periodTo), r.importedAt && dateTime(r.importedAt), r.reason || r.result),
    (side === 'original' || r.originalVat) && originalTax(r),
    side !== 'original' && (side === 'account' || r.originalVat || tax != null) && row('НДС в учёте', amountText(tax, r.currency)),
    r.historicalReceived && row('Историческая пометка «Получено» без движения по складу'),
    lines.length ? table(['В оригинале', 'Номенклатура / вид', 'Артикул', 'Ед.', 'Кол-во', 'Цена', 'НДС', 'Сумма'],
      lines.map((x, i) => h('tr', null, [x.title, controls?.[i] || x.materialName || kindLabel(x), x.article, x.unit, x.quantity, amountText(x.price,r.currency), x.vatRate != null ? x.vatRate + '% · ' + amountText(x.vat,r.currency) : x.vat, amountText(x.amount,r.currency)].map(v => cell(missing(v)))))) : null,
    (r.history || []).map(x => row(x.date && dateTime(x.date), x.result, x.actorName)));
}

export function importRail(initialQuery = {}) {
  if (!session.canEdit || !session.canMoney || !session.sees('requests')) return null;
  const key = 'dc-import-view-' + session.user?.id;
  let previous, active = 'all', tab;
  try { previous = sessionStorage.getItem(key); } catch { /* хранилище отключено */ }
  if (Object.hasOwn(views, previous)) active = previous;
  let abort, badgeSupplier;
  function updateBadge({ supplierId = '' }, fromList = false) {
    if (badgeSupplier === supplierId && !fromList) return;
    badgeSupplier = supplierId;
    abort?.abort();
    badge(null);
    if (fromList) return;
    abort = new AbortController(); const { signal } = abort;
    get(supplierId ? { supplierId, limit: 1 } : { badge: 1 }, signal)
      .then(r => { if (!signal.aborted) badge(r.counts.all); }).catch(() => { if (!signal.aborted) badge(null); });
  }
  const badge = count => { tab.textContent = 'Импортированные счета · ' + (count ?? '—'); };
  function remember(on) {
    try { if (on) sessionStorage.setItem(key, active); else sessionStorage.removeItem(key); } catch { /* без памяти вкладки */ }
  }
  return {
    key: 'imports', label: 'Импортированные счета', restore: Object.hasOwn(views, previous), remember,
    attach(button) {
      tab = button;
      tab.classList.add('import-tab');
      updateBadge(initialQuery);
    },
    updateBadge,
    stop() { abort?.abort(); },
    mount(refresh, query = {}) {
      let page = 1, filters = query.supplierId ? { supplierId: query.supplierId } : {}, seq = 0, pending;
      let picking, visible, editing = false;
      const limit = 25, selection = new Map();
      const el = h('div', { class: 'import-view' });
      const tabs = row(), form = h('form'), controls = row(), result = h('div'), pager = row();
      const status = h('div', { role: 'status', class: 'muted small' });
      const suppliers = supplierFilter(form, () => filters.supplierId);
      el.append(tabs, form, status, controls, result, pager);
      const error = e => { status.textContent = e.message || 'Не удалось прочитать реестр'; };
      function clear() { picking?.abort(); selection.clear(); }
      function change() { editing = false; page = 1; clear(); return load(); }
      function invalidate() {
        clear(); ++seq; pending?.abort();
        result.replaceChildren(); controls.replaceChildren(); pager.replaceChildren();
      }
      function apply(next) {
        if (filters.supplierId === next.supplierId) { filters = next; return change(); }
        filters = { ...next, supplierId: filters.supplierId };
        editing = false; invalidate();
        // Один и тот же параметр адреса управляет воронкой заявок и реестром.
        patch({ supplierId: next.supplierId, page: undefined });
      }
      function setQuery({ supplierId }) {
        if (supplierId === filters.supplierId) return load();
        if (editing) filters = readForm();
        if (supplierId) filters.supplierId = supplierId;
        else delete filters.supplierId;
        suppliers.refresh();
        tabs.replaceChildren();
        updateBadge({ supplierId }, onlySupplier());
        return change();
      }
      const onlySupplier = () => Object.keys(filters).every(key => key === 'supplierId');
      const readForm = () => Object.fromEntries([...new FormData(form)].filter(([,v]) => v));
      function fields(r) {
        const choices = values => values.map(v => Array.isArray(v) ? opt(...v) : opt(v, v));
        const field = (name, title, values, type = 'text') => {
          const value = filters[name] || '';
          if (values) return kitField(title, Object.assign(select({ label: title, value,
            options: [opt('', 'Все'), ...choices(values)] }), { name }));
          const item = textInput({ label: title, type, value, onEnter: () => form.requestSubmit() });
          item.input.name = name;
          return item.el;
        };
        form.replaceChildren(h('div', { class: 'im-grid' },
          field('companyId', 'Наша компания', (r.companies || []).map(x => [x.id, x.name])),
          field('source', 'Источник', r.sources || []), field('group', 'Группа', r.groups || []),
          field('from', 'С', null, 'date'), field('to', 'По', null, 'date'),
          suppliers.field(), field('number', 'Номер'),
          field('payment', 'Оплата', [['paid', 'Оплачен'], ['partial', 'Частично'], ['unpaid', 'Не оплачен'], ['historical', 'Оплачено ранее']]),
          field('receipt', 'Приёмка', [['received', 'Принято'], ['partial', 'Частично'], ['pending', 'Ожидается'], ['historical', 'Принято ранее']]),
          row(button({ label: 'Применить', type: 'submit', size: 'S' }), actionButton('Сбросить', () => apply({})))));
        form.oninput = e => {
          if (!e.target.name) return; // Строка поиска внутри списка не меняет выбранный ID.
          editing = true; invalidate(); status.textContent = 'Примените фильтры';
        };
        form.onsubmit = e => { e.preventDefault(); apply(readForm()); };
      }
      function resolveRecord(r, action, label, historical = false) {
        const prompt = historical
          ? 'Привязать оригинал к счёту ' + num(r) + '? НДС сохранится отдельно в источнике. Учёт, оплата и приёмка не изменятся.'
          : action === 'link' ? 'Привязать источник к этому счёту без изменения оплаты и приёмки?' : 'Повторить только эту неудачную операцию?';
        const run = async () => {
          try {
            const body = { version: r.version, ...(action === 'link' ? { invoiceId: r.existingInvoiceId } : {}) };
            if (historical) body.historicalVat = true;
            await api(base + '/' + encodeURIComponent(r.id) + '/' + action, { method: 'POST', body, noWait: true });
            clear(); refresh();
          } catch (e) { error(e); }
        };
        return actionButton(label, e => {
          const box = e.currentTarget.parentElement;
          const back = actionButton('Назад', () => box.replaceChildren(resolveRecord(r, action, label, historical)));
          box.replaceChildren(prompt, actionButton('Подтвердить', async () => {
            back.disabled = true;
            try { await run(); } finally { back.disabled = false; }
          }), back);
        });
      }
      function sourceDetails(x, showLink) {
        const summary = h('div', null, x.existing ? compare(x) : details(x, x.invoiceId ? undefined : 'original'));
        return h('div', null, summary,
          active === 'all' && x.canConfirmHistory && !x.maxHistory && session.user?.role === 'admin' && session.canEdit &&
            historyAction(x, () => { clear(); refresh(); }),
          active !== 'all' && originalActions(x, () => { clear(); return load(); }, summary),
          row(showLink && open(x.existingInvoiceId || x.invoiceId, x.existingInvoiceId ? 'Открыть существующий счёт' : x.invoiceId ? 'Открыть счёт' : ''),
            x.historicalLinkable === true && active === 'review' && x.existingInvoiceId && session.canEdit
              && row(resolveRecord(x, 'link', 'Привязать оригинал', true)),
            x.linkable && !x.historicalLinkable && session.canEdit && row(resolveRecord(x, 'link', 'Привязать')),
            x.retryable && session.canEdit && row(resolveRecord(x, 'retry', 'Повторить'))));
      }
      function paint(r) {
        const all = active === 'all';
        const paintSelection = () => {
          controls.replaceChildren();
          if (!all || !session.canEdit) return;
          const choose = list => {
            picking?.abort();
            for (const x of list) if (!x.maxHistory) selection.set(x.id, ref(x));
            if (visible) paint(visible);
          };
          controls.append(actionButton('Выбрать страницу', () => choose(r.items)), actionButton('Выбрать все по фильтру', async () => {
            // Обновление страницы после привязки не отменяет выбор по фильтру.
            picking?.abort();
            picking = new AbortController();
            const { signal } = picking;
            try {
              const data = await get({ ...filters, view: active, selection: 1 }, signal);
              if (signal.aborted) return;
              if (data.items.length !== data.total) throw new Error('Список получен не полностью. Обновите выбор.');
              selection.clear(); choose(data.items);
            } catch (e) { if (!signal.aborted) error(e); }
          }), actionButton('Снять выделение', () => { clear(); paint(r); }), h('b', null, 'Выбрано · ' + selection.size));
          if (selection.size) controls.append(importActions([...selection.values()], {
            onBegin: () => picking?.abort(), onComplete: () => { clear(); refresh(); },
          }));
        };
        paintSelection();
        result.replaceChildren(r.items.length ? table(['Счёт и дата', 'Поставщик / компания', 'Сумма', 'Оплачено / остаток', 'Принято / осталось', 'Сверка и источник'],
          r.items.flatMap(x => {
            const check = all && session.canEdit && !x.maxHistory ? boardCheckbox({ label: 'Выбрать ' + num(x), checked: selection.has(x.id) }) : null;
            check?.addEventListener('change', () => {
              picking?.abort();
              if (check.checked) selection.set(x.id, ref(x)); else selection.delete(x.id);
              paintSelection();
            });
            const extra = h('tr', { hidden: true, class: 'im-detail' });
            const toggle = actionButton(num(x), () => {
              extra.hidden = !extra.hidden; toggle.setAttribute('aria-expanded', String(!extra.hidden));
              if (extra.hidden || extra.childElementCount) return;
              // Слева — источник со своим id и версией, справа — квитанция того же счёта.
              const sources = active === 'review' && x.reviewSources?.length ? x.reviewSources : null;
              extra.append(h('td', { colSpan: 6 },
                sources ? sources.map((source, i) => sourceDetails({
                  ...source, existing: { ...x, ...source.existing },
                }, i === 0)) : sourceDetails(x, true)));
            });
            toggle.setAttribute('aria-expanded','false');
            return [h('tr', null, cell(row(check, toggle), x.date && date(x.date)),
              cell(missing(x.supplierName), h('div', { class: 'muted' }, x.companyName)),
              h('td', { class: 'im-money' }, amountText(x.amount, x.currency)),
              x.maxHistory ? cell('Оплачено ранее') : h('td', { class: 'im-money' }, amountText(x.paidAmount, x.currency), h('div', null, amountText(x.balance, x.currency))),
              x.maxHistory ? cell('Принято ранее') : cell(missing(x.receivedQty), ' / ', missing(x.remainingQty)),
              cell(x.reason || x.result, h('div', { class: 'muted' }, [x.source, x.group].filter(Boolean).join(' · ')),
                maxOrderAction(x, active, pending.signal, () => { clear(); refresh(); }))), extra];
          })) : h('p', { class: 'muted' }, 'Нет документов по этим условиям'));
        pager.replaceChildren();
        if (page > 1) pager.append(actionButton('Назад', () => { page--; return load(); }));
        pager.append('Страница ' + page + ' · всего ' + r.total);
        if (page * limit < r.total) pager.append(actionButton('Дальше', () => { page++; return load(); }));
      }
      async function load() {
        if (editing) return;
        visible = null;
        const current = ++seq;
        pending?.abort(); pending = new AbortController();
        status.textContent = 'Загрузка…';
        result.replaceChildren(); controls.replaceChildren(); pager.replaceChildren();
        try {
          const r = await get({ ...filters, view: active, page, limit }, pending.signal);
          if (current !== seq) return;
          tabs.replaceChildren(...Object.entries(views).map(([v, label]) => button({ label: label + ' · ' + r.counts[v],
            kind: v === active ? 'primary' : 'ghost', size: 'S', onClick: () => { active = v; remember(true); return change(); } })));
          if (onlySupplier() && (filters.supplierId || '') === badgeSupplier) { abort?.abort(); badge(r.counts.all); }
          visible = r; fields(r); status.textContent = ''; paint(r);
        } catch(e) { if (current === seq) { error(e); controls.replaceChildren(actionButton('Повторить загрузку', load)); } }
      }
      load();
      return { el, reload: load, reloadFor: load, setQuery, destroy: () => { seq++; suppliers.destroy(); pending?.abort(); clear(); } };
    },
  };
}
