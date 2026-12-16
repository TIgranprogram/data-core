import { boardCheckbox } from '../ui/kit/board-partition.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, dateTime } from '../core/format.js';
import { button, field as kitField, select, table as kitTable, textInput } from '../ui/kit/index.js';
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
function compare(r) {
  const other = r.existing;
  const left = r.lines || [], remaining = [...(other.lines || [])];
  const normal = value => String(value || '').trim().toLowerCase().replace(/\s+/gu, ' ');
  const aligned = left.map(x => {
    const matches = y => normal(x.title) === normal(y.title) && normal(x.unit) === normal(y.unit)
      && (!x.article || normal(x.article) === normal(y.article));
    let i = remaining.findIndex(y => matches(y) && x.quantity === y.quantity && x.amount === y.amount);
    if (i < 0 && remaining.filter(matches).length === 1) i = remaining.findIndex(matches);
    return [x, i < 0 ? null : remaining.splice(i, 1)[0]];
  });
  const position = (x, doc) => {
    if (!x) return cell('Нет соответствующей строки');
    const rate = x.vatRate ?? (x.vat != null ? doc.vatRate : null);
    return cell(h('strong', null, x.title),
      row(x.materialName && 'Номенклатура · ' + x.materialName, x.article && 'Арт. ' + x.article, x.color),
      row(missing(x.quantity) + ' ' + (x.unit || ''), '×', amountText(x.price, doc.currency),
        h('strong', null, amountText(x.amount, doc.currency))),
      row('НДС', rate != null && rate + '%', amountText(x.vat, doc.currency)));
  };
  return h('div', { class: 'im-compare' },
    h('div', { class: 'im-grid' }, details({ ...r, lines: [] }, 'original'), details({ ...other, lines: [] }, 'account')),
    table(['В оригинале', 'На сайте'], [...aligned, ...remaining.map(y => [null, y])]
      .map(([x,y]) => h('tr', null, position(x, r), position(y, other)))));
}

function originalTax(r) {
  const vat = r.originalVat ?? { mode: r.vatMode, rate: r.vatRate, amount: r.vatAmount };
  const mode = { included: 'включён', excluded: 'сверх суммы', none: 'без НДС' }[vat.mode];
  return row(h('strong', null, 'НДС оригинала'), mode, vat.rate != null && vat.rate + '%', amountText(vat.amount, r.currency));
}

function details(r, side) {
  const lines = r.lines || [];
  const tax = r.vatAmount ?? r.calculatedVatAmount;
  return h('div', { class: 'im-stage' },
    row(h('strong', null, open(r.invoiceId, num(r))), r.companyName, r.supplierName, amountText(r.amount, r.currency)),
    row(r.source, r.group, r.fileName, r.periodFrom && date(r.periodFrom), r.periodTo && date(r.periodTo), r.importedAt && dateTime(r.importedAt), r.reason || r.result),
    (side === 'original' || r.originalVat) && originalTax(r),
    side !== 'original' && (side === 'account' || r.originalVat || tax != null) && row('НДС в учёте', amountText(tax, r.currency)),
    lines.length ? table(['В оригинале', 'Номенклатура', 'Артикул', 'Ед.', 'Кол-во', 'Цена', 'НДС', 'Сумма'],
      lines.map(x => h('tr', null, [x.title, x.materialName, x.article, x.unit, x.quantity, amountText(x.price,r.currency), x.vatRate != null ? x.vatRate + '% · ' + amountText(x.vat,r.currency) : x.vat, amountText(x.amount,r.currency)].map(v => cell(missing(v)))))) : null,
    (r.history || []).map(x => row(x.date && dateTime(x.date), x.result, x.actorName)));
}

export function importRail() {
  if (!session.canEdit || !session.canMoney || !session.sees('requests')) return null;
  const key = 'dc-import-view-' + session.user?.id;
  let previous, active = 'all', tab;
  try { previous = sessionStorage.getItem(key); } catch { /* хранилище отключено */ }
  if (Object.hasOwn(views, previous)) active = previous;
  const abort = new AbortController();
  const badge = count => { tab.textContent = 'Импортированные счета · ' + (count ?? '—'); };
  function remember(on) {
    try { if (on) sessionStorage.setItem(key, active); else sessionStorage.removeItem(key); } catch { /* без памяти вкладки */ }
  }
  return {
    key: 'imports', label: 'Импортированные счета', restore: Object.hasOwn(views, previous), remember,
    attach(button) {
      tab = button;
      tab.classList.add('import-tab');
      get({ badge: 1 }, abort.signal).then(r => badge(r.counts.all)).catch(() => badge(null));
    },
    stop() { abort.abort(); },
    mount(refresh) {
      abort.abort();
      let page = 1, filters = {}, seq = 0, pending;
      let picking, visible, editing = false;
      const limit = 25, selection = new Map();
      const el = h('div', { class: 'import-view' });
      const tabs = row(), form = h('form'), controls = row(), result = h('div'), pager = row();
      const status = h('div', { role: 'status', class: 'muted small' });
      el.append(tabs, form, status, controls, result, pager);
      const error = e => { status.textContent = e.message || 'Не удалось прочитать реестр'; };
      function clear() { picking?.abort(); selection.clear(); }
      function change() { editing = false; page = 1; clear(); return load(); }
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
          field('supplier', 'Поставщик'), field('number', 'Номер'),
          field('payment', 'Оплата', [['paid', 'Оплачен'], ['partial', 'Частично'], ['unpaid', 'Не оплачен']]),
          field('receipt', 'Приёмка', [['received', 'Принято'], ['partial', 'Частично'], ['pending', 'Ожидается']]),
          row(button({ label: 'Применить', type: 'submit', size: 'S' }), actionButton('Сбросить', () => { filters = {}; return change(); }))));
        form.oninput = () => { editing = true; ++seq; pending?.abort(); clear(); controls.replaceChildren(); result.replaceChildren(); pager.replaceChildren(); status.textContent = 'Примените фильтры'; };
        form.onsubmit = e => {
          e.preventDefault();
          filters = Object.fromEntries([...new FormData(form)].filter(([,v]) => v));
          change();
        };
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
      function paint(r) {
        const all = active === 'all';
        const paintSelection = () => {
          controls.replaceChildren();
          if (!all || !session.canEdit) return;
          const choose = list => {
            picking?.abort();
            for (const x of list) selection.set(x.id, ref(x));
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
            const check = all && session.canEdit ? boardCheckbox({ label: 'Выбрать ' + num(x), checked: selection.has(x.id) }) : null;
            check?.addEventListener('change', () => {
              picking?.abort();
              if (check.checked) selection.set(x.id, ref(x)); else selection.delete(x.id);
              paintSelection();
            });
            const extra = h('tr', { hidden: true, class: 'im-detail' });
            const toggle = actionButton(num(x), () => {
              extra.hidden = !extra.hidden; toggle.setAttribute('aria-expanded', String(!extra.hidden));
              if (!extra.hidden && !extra.childElementCount) extra.append(h('td', { colSpan: 6 },
                x.existing ? compare(x) : details(x, x.invoiceId ? undefined : 'original'),
                row(open(x.existingInvoiceId || x.invoiceId, x.existingInvoiceId ? 'Открыть существующий счёт' : x.invoiceId ? 'Открыть счёт' : ''),
                  x.historicalLinkable === true && active === 'review' && x.existingInvoiceId && session.canEdit
                    && row(resolveRecord(x, 'link', 'Привязать оригинал', true)),
                  x.linkable && !x.historicalLinkable && session.canEdit && row(resolveRecord(x, 'link', 'Привязать')),
                  x.retryable && session.canEdit && row(resolveRecord(x, 'retry', 'Повторить')))));
            });
            toggle.setAttribute('aria-expanded','false');
            return [h('tr', null, cell(row(check, toggle), x.date && date(x.date)),
              cell(missing(x.supplierName), h('div', { class: 'muted' }, x.companyName)),
              h('td', { class: 'im-money' }, amountText(x.amount, x.currency)),
              h('td', { class: 'im-money' }, amountText(x.paidAmount, x.currency), h('div', null, amountText(x.balance, x.currency))),
              cell(missing(x.receivedQty), ' / ', missing(x.remainingQty)),
              cell(x.reason || x.result, h('div', { class: 'muted' }, [x.source, x.group].filter(Boolean).join(' · ')))), extra];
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
          if (!Object.keys(filters).length) badge(r.counts.all);
          visible = r; fields(r); status.textContent = ''; paint(r);
        } catch(e) { if (current === seq) { error(e); controls.replaceChildren(actionButton('Повторить загрузку', load)); } }
      }
      load();
      return { el, reload: load, reloadFor: load, setQuery: load, destroy: () => { seq++; pending?.abort(); clear(); } };
    },
  };
}
