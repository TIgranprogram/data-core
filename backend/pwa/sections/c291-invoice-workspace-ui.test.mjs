// node --experimental-vm-modules --test backend/pwa/sections/c291-invoice-workspace-ui.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const source = (file) => fs.readFileSync(new URL(file, root), 'utf8');
const downloads = [];
const toasts = [];

class Element {
  constructor(tag, attrs = {}, ...children) {
    this.tag = tag; this.attrs = attrs || {}; this.dataset = { ...(attrs?.dataset || {}) }; this.listeners = {}; this.value = attrs?.value ?? ''; this.disabled = !!attrs?.disabled; this.hidden = !!attrs?.hidden; this.children = []; this.parentNode = null;
    for (const [key, value] of Object.entries(attrs || {})) if (key.startsWith('data-')) this.dataset[key.slice(5)] = value;
    const classes = new Set((attrs?.class || '').split(/\s+/).filter(Boolean));
    this.classList = { contains: (key) => classes.has(key), add: (...keys) => keys.forEach((key) => classes.add(key)), remove: (...keys) => keys.forEach((key) => classes.delete(key)), toggle: (key, force) => { const on = force ?? !classes.has(key); if (on) classes.add(key); else classes.delete(key); return on; } };
    for (const [key, value] of Object.entries(attrs || {})) if (key.startsWith('on') && typeof value === 'function') { this[key] = value; this.listeners[key.slice(2)] = value; }
    this.append(...children);
  }
  get textContent() { return this.children.map((child) => child instanceof Element ? child.textContent : String(child)).join(' '); }
  set textContent(value) { this.children = [String(value)]; }
  append(...nodes) { for (const node of nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false)) { this.children.push(node); if (node instanceof Element) node.parentNode = this; } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((node) => node !== this); this.parentNode = null; }
  addEventListener(key, fn) { this.listeners[key] = fn; }
  removeEventListener() {}
  setAttribute(key, value) { this.attrs[key] = value; }
  removeAttribute(key) { delete this.attrs[key]; }
  contains(node) { return node === this || this.children.some((child) => child instanceof Element && child.contains(node)); }
  focus() { this.focused = true; }
  matches(selector) { if (selector.startsWith('.')) return this.classList.contains(selector.slice(1)); if (selector.startsWith('[name=')) return this.attrs.name === selector.slice(6, -1).replaceAll('"', ''); return this.tag === selector; }
  querySelectorAll(selector) { return this.children.filter((node) => node instanceof Element).flatMap((node) => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const h = (tag, attrs, ...children) => new Element(tag, attrs, ...children);
const excelButtons = (el) => el.querySelectorAll('button').filter((button) => button.textContent.trim() === 'Скачать Excel для поставщика');

function buildForm(fields, initial = {}) {
  const widgets = new Map();
  const el = h('div');
  for (const field of fields.filter(Boolean)) {
    if (!field.key) continue;
    const widget = { el: h('input', { name: field.key, value: initial[field.key] || '' }) };
    Object.defineProperty(widget, 'value', { get: () => widget.el.value });
    widgets.set(field.key, widget); el.append(widget.el);
  }
  const values = () => Object.fromEntries([...widgets].map(([key, widget]) => [key, widget.value]));
  return { el, read: () => ({ values: values() }), dirty: () => false };
}

function positionsTable({ label, columns = [], groups = [], empty }) {
  const rows = groups.flatMap((group) => group.rows || []);
  return h('table', { 'aria-label': label },
    columns.map((column) => h('th', null, column.label)),
    rows.length ? rows.map((row) => h('tr', { 'data-id': row.data }, ...(row.cells || []))) : h('p', null, empty?.title, empty?.hint));
}

async function modules() {
  const session = { canEdit: true, canMoney: true, role: 'admin', isAdmin: true, sees: () => true, name: 'Проверка' };
  const api = async () => ({ items: [], total: 0 });
  const kit = {
    buildForm, h, positionsTable,
    stack: (...children) => h('div', null, ...children),
    section: ({ title, body }) => h('details', null, title, body),
    table: positionsTable,
    button: ({ label, onClick, disabled, kind }) => h('button', { onclick: onClick, disabled: !!disabled, 'data-kind': kind || '' }, label),
    actions: (...children) => h('div', { class: 'actions' }, children),
    textInput: ({ label, value = '', type = 'text' }) => {
      const input = h('input', { type, value });
      return { input, el: h('label', null, label, input), get value() { return input.value; }, focus: () => input.focus() };
    },
    link: ({ label, href, title }) => h('a', { href, title }, label),
    badge: (map, key) => h('span', null, typeof map === 'string' ? map : (map?.[key]?.label || key || '')),
    nextCard: ({ text, primary }) => h('div', { class: 'next-card' }, text || '', primary ? h('button', { onclick: () => primary.run(), 'data-kind': 'primary' }, primary.label) : null),
    INVOICE_STATUS: { draft: { label: 'Запрос поставщику', tone: 'dim' }, issued: { label: 'Получен счёт', tone: 'info' }, paid: { label: 'Оплачен', tone: 'ok' } },
    SUPPLY_STATUS: { ordered: { label: 'В работе' }, paid: { label: 'Оплачено' }, requested: { label: 'Заказать' } },
    exportInvoiceForSupplier: (invoice) => downloads.push(invoice),
    liveSupplierLines: (invoice) => (invoice.requests || []).filter(line => !line.deletedAt && line.status !== 'cancelled'),
    failBlock: (error) => h('fail', null, error?.message || ''),
    confirmDlg: async () => true, toast: (message) => toasts.push(message), toastError() {}, photoField: () => ({ el: h('div'), ids: () => [] }), attachCombo() {},
  };
  const body = h('body');
  const document = { body, activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: (selector) => body.querySelector(selector), dispatchEvent() {} };
  const context = vm.createContext({ console, Node: Element, window: { innerWidth: 1800, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }, document, Promise, setTimeout, clearTimeout, URLSearchParams, Event: class {}, CustomEvent: class {}, KeyboardEvent: class {}, localStorage: { getItem: () => null, setItem() {} } });
  const common = { ...kit, mark: (el) => el, markEl: (res) => res, api, session, PREFIX: '', h, canEditSection: () => session.canEdit, current: () => ({ section: 'requests', params: { view: 'board' } }), date: (v) => String(v || ''), dateTime: (v) => String(v || ''), money: (v) => `${v} ₽`, qty: (v) => String(v ?? ''), getPref: () => null, DOCK_MIN: 1400, setPref() {}, makeResizable() {}, errText: (e) => e.message, isFailure: () => false, actionText: (_, e) => e.message, busyBtn: (button) => { button.disabled = true; return () => { button.disabled = false; }; } };
  const cache = new Map();
  async function load(file) {
    if (cache.has(file)) return cache.get(file);
    const text = source(file);
    const mod = new vm.SourceTextModule(text, { context, identifier: file }); cache.set(file, mod);
    await mod.link(async (specifier) => {
      const url = new URL(specifier, new URL(file, root)); const rel = url.pathname.slice(root.pathname.length);
      if (['sections/basket-line-details.js', 'sections/basket-line-facts.js', 'ui/kit/stock-pic.js', 'ui/kit/pos-pic.js', 'core/photo-url.js'].includes(rel)) return load(rel);
      if (rel === 'ui/kit/index.js' && file === 'sections/basket-line-details.js') { const mod = await load('ui/kit/pos-pic.js'); await mod.evaluate(); common.posPic = mod.namespace.posPic; }
      if (rel.includes('invoice-workspace') || rel === 'sections/invoice-attachment-extra.js' || rel.includes('financial-articles') || rel === 'sections/expense-article-options.js' || rel === 'ui/kit/card-parent.js' || rel === 'ui/kit/readonly.js' || rel === 'ui/kit/auto-more.js' || rel === 'ui/op-row.js' || rel === 'ui/kit/screens/card.js' || rel.endsWith('money-operations-state.js')) return load(rel);
      const match = [...text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)].find((item) => item[2] === specifier);
      const names = match[1].split(',').map((name) => name.trim().split(/\s+as\s+/)[0]);
      return new vm.SyntheticModule(names, function () { for (const name of names) this.setExport(name, common[name] ?? (() => {})); }, { context });
    });
    return mod;
  }
  const readonly = await load('ui/kit/readonly.js'); await readonly.evaluate(); common.readonlyGroup = readonly.namespace.readonlyGroup;
  const workspace = await load('sections/invoice-workspace.js'); await workspace.evaluate();
  return { workspace: workspace.namespace };
}

const ctx = { edit() {}, reload() {}, changed() {}, async run(fn) { return fn(); }, async setRow() {} };
const draft = (requests) => ({ id: 'inv-prommetiz', status: 'draft', version: 1, amount: 0, supplierName: 'ПРОММЕТИЗ', requests });
const liveLine = { id: 'req-1133', num: 1133, title: 'Фартук брезентовый', qty: 10, unit: 'шт', status: 'ordered', photoThumb: '/uploads/c291-apron.webp' };
const harness = await modules();

test('C291: карточка запроса — одна кнопка Excel у состава и ссылка позиции на заявку', async () => {
  downloads.length = 0; toasts.length = 0;
  const invoice = draft([liveLine]);
  const view = harness.workspace.invoiceCard.card.top(invoice, ctx);
  assert.equal(harness.workspace.invoiceCard.card.heading(invoice), 'Запрос поставщику');
  const buttons = excelButtons(view);
  const ghost = buttons.find((button) => button.dataset.kind === 'ghost');
  const primary = buttons.find((button) => button.dataset.kind === 'primary');
  assert.ok(ghost); assert.equal(ghost.disabled, false);
  assert.equal(primary, undefined);
  const link = view.querySelectorAll('a').find((node) => node.attrs.href === '#requests?open=req-1133');
  assert.ok(link); assert.match(link.textContent, /№1133/); assert.match(link.textContent, /Фартук брезентовый/);
  assert.equal(link.attrs.title, 'Открыть исходную заявку');
  assert.equal(view.querySelector('img')?.attrs.src, '/uploads/c291-apron.webp');
  await ghost.attrs.onclick();
  const menu = harness.workspace.invoiceCard.card.actions(invoice, ctx).find((action) => action.label === 'Скачать Excel для поставщика');
  assert.ok(menu); await menu.run();
  assert.equal(downloads.length, 2);
  assert.equal(downloads.every((row) => row.id === 'inv-prommetiz'), true);
  assert.equal(toasts.filter((message) => message === 'Файл для поставщика скачан').length, 2);
});

test('C335: без действующих строк нет выгрузки под таблицей, в меню и следующем шаге', () => {
  for (const lines of [[], [{ ...liveLine, deletedAt: '2026-12-11' }], [{ ...liveLine, status: 'cancelled' }]]) {
    const invoice = draft(lines);
    const view = harness.workspace.invoiceCard.card.top(invoice, ctx);
    assert.equal(excelButtons(view).length, 0);
    assert.doesNotMatch(view.textContent, /Excel/);
    assert.ok(!harness.workspace.invoiceCard.card.actions(invoice, ctx).some(action => action.label.includes('Excel')));
  }
});

test('C291: отменённая позиция по-прежнему ведёт к заявке', () => {
  const invoice = draft([{ id: 'req-dead', num: 1145, title: 'Отменённая', qty: 1, unit: 'шт', status: 'cancelled' }]);
  const view = harness.workspace.invoiceCard.card.top(invoice, ctx);
  const link = view.querySelectorAll('a').find((node) => node.attrs.href === '#requests?open=req-dead');
  assert.ok(link);
});
