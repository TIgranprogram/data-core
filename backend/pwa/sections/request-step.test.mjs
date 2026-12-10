// node --experimental-vm-modules --test backend/pwa/sections/request-step.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import { invoiceMergeData } from '../fixtures/invoice-merge-data.mjs';

// Лёгкий DOM-адаптер: тестируем настоящий компонент и его onOk, не копируем бизнес-сценарий.
function h(tag, attrs = {}, ...children) {
  return { tag, attrs: attrs || {}, children: children.flat().filter((x) => x != null && x !== false), value: attrs?.value || '', dataset: attrs?.dataset || {}, listeners: {},
    addEventListener(k, fn) { this.listeners[k] = fn; }, closest() { return null; },
    replaceChildren(...kids) { this.children = kids.flat().filter((x) => x != null && x !== false); }, replaceWith(node) { this.replacement = node; } };
}
const text = (node) => node == null ? '' : typeof node !== 'object' ? String(node) : node.children.map(text).join(' ');
const find = (node, predicate) => { if (!node || typeof node !== 'object') return null; if (predicate(node)) return node; for (const x of node.children) { const got = find(x, predicate); if (got) return got; } return null; };
const tick = () => new Promise((r) => setImmediate(r));

async function component({ failPost = false, canMoney = true, paid = false, received = false, failLoad = false, normalSave = false, adminOnlyDuplicates = false, requestRow } = {}) {
  const data = invoiceMergeData(), calls = [], dialogs = [], routes = [], failures = [];
  if (adminOnlyDuplicates) data.preview.strategies = ['append', 'replaceLines'];
  if (paid) { data.source.status = 'paid'; data.source.paymentSnapshot = { amount: 250, paidAt: '2026-10-30' }; data.source.paymentAdjustments = [{ at: '2026-11-01', reason: 'Уточнение цены', delta: 50 }]; }
  if (received) data.source.requests[0].status = 'received';
  const api = async (path, opts = {}) => {
    calls.push({ path, ...opts, method: opts.method || 'GET' });
    if (path === '/incomes/lookups') return { companies: [{ id: 'payer', name: 'Тестовая компания' }] };
    if (opts.method === 'PATCH') {
      if (opts.body.duplicateReason || normalSave || path.includes('/lines/') || (opts.body.issue && !opts.body.no)) return { ...data.source, ...opts.body };
      throw Object.assign(new Error('Такой счёт уже есть'), { status: 409, data: { existingInvoiceId: 'target', existingNo: '102', existingStatus: 'issued' } });
    }
    if (opts.method === 'POST') { if (failPost) throw Object.assign(new Error('Нет связи с сервером'), { status: 0 }); return { targetInvoiceId: 'target' }; }
    if (failLoad) throw Object.assign(new Error('Нет связи с сервером'), { status: 0 });
    if (path === '/supply/requests/a') return requestRow || data.source.requests[0];
    if (path.endsWith('/merge-preview')) return data.preview;
    return path.endsWith('/source') ? data.source : data.target;
  };
  const lk = () => Promise.resolve({}); lk.reset = () => {};
  const modal = cfg => new Promise(resolve => dialogs.push({ cfg, resolve }));
  const kit = {
    attachCombo() {}, modal, confirmDlg: (title, body, { okText }) => modal({ title, body, okText }),
    toast() {}, toastError(e) { failures.push(e); },
    button: ({ label, onClick }) => h('button', { onclick: onClick }, label), actions: (...kids) => h('actions', {}, ...kids),
    row: ({ title, meta, side }) => h('row', {}, title, meta, side), section: ({ title, count, body }) => h('section', {}, title, count, body), stack: (...kids) => h('stack', {}, ...kids),
    select: ({ label, value, options }) => h('select', { 'aria-label': label, value }, options.map(([key, text]) => h('option', { value: key }, text))),
    badge: (_map, key) => h('badge', {}, key), enhanceSelect: (el) => el, INVOICE_STATUS: {}, busyBlock: (what) => h('busy', {}, what), failBlock: (e, retry) => h('fail', { retry }, e.message),
  };
  const mocks = {
    '../core/api.js': { api, PREFIX: '', session: { canEdit: true, canMoney } }, '../core/dom.js': { h },
    '../core/format.js': { isoDay: () => '2026-11-01', money: (n) => String(n ?? 0), date: (v) => String(v || '') },
    '../ui/kit/photos.js': { photoField: () => ({ el: h('files'), ids: () => [] }) }, '../core/router.js': { current: () => ({ section: 'requests', params: { q: 'болт', page: '2' } }), patch: (route) => routes.push(route) },
    '../ui/kit/badges.js': { SUPPLY_STATUS: {}, supplyKey: (r) => r.status }, '../ui/kit/index.js': kit,
    './invoice-workspace-state.js': { requestInvoiceOperation() {} },
    './lookups.js': { lookups: lk, unitList: () => [] }, './contracts.js': { canContract: () => false, contractField() {}, contractView: () => h('contract'), showWarnings() {} },
  };
  const root = new SourceTextModule(readFileSync(new URL('./request-step.js', import.meta.url), 'utf8'));
  await root.link(async (specifier) => {
    if (['../core/invoice-merge.js', './invoice-merge-preview.js', './request-supplier-groups.js'].includes(specifier)) return new SourceTextModule(readFileSync(new URL(specifier, import.meta.url), 'utf8'));
    const exports = mocks[specifier]; assert.ok(exports, `Неизвестный импорт: ${specifier}`);
    return new SyntheticModule(Object.keys(exports), function () { for (const [key, value] of Object.entries(exports)) this.setExport(key, value); });
  });
  await root.evaluate();
  const nextDialog = async () => { for (let i = 0; i < 20; i++) { if (dialogs.length) return dialogs.shift(); await tick(); } assert.fail('Окно не показано'); };
  return { ...data, ui: root.namespace, calls, routes, failures, nextDialog, posts: () => calls.filter((x) => x.method === 'POST') };
}

test('409 сам не мутирует: выбор → GET → видимый preview → один явный POST', async () => {
  const c = await component(), run = c.ui.patchInvoiceWithDuplicate(c.source, { no: '102' });
  const choose = await c.nextDialog();
  assert.match(text(choose.cfg.body), /Тестовый поставщик/); assert.match(text(choose.cfg.body), /issued/);
  assert.equal(c.posts().length, 0); choose.resolve('merge');
  const preview = await c.nextDialog();
  assert.match(text(preview.cfg.body), /Источник/); assert.match(text(preview.cfg.body), /Цель/);
  assert.match(text(preview.cfg.body), /Гайка М8/); assert.match(text(preview.cfg.body), /800/);
  assert.equal(c.posts().length, 0); assert.ok(c.calls.some((x) => x.path.endsWith('/merge-preview')));
  const strategy = find(preview.cfg.body, (x) => x.tag === 'select'); strategy.value = 'replaceLines'; strategy.listeners.change();
  assert.match(text(preview.cfg.body), /Будут убраны из целевого счёта/); assert.match(text(preview.cfg.body), /Шайба М8/);
  const selected = preview.cfg.onOk(); preview.resolve(selected); preview.resolve(selected); // двойное подтверждение одного Promise
  assert.equal(await run, null); assert.equal(c.posts().length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(c.posts()[0].body)), { targetId: 'target', strategy: 'replaceLines' });
  assert.equal(c.posts()[0].noWait, true); assert.equal(c.routes[0].open, 'target');
});

test('предпросмотр объясняет, что удалить дубли может администратор, и оставляет другие способы', async () => {
  const c = await component({ adminOnlyDuplicates: true });
  const run = c.ui.previewInvoiceMerge('source', 'target');
  const preview = await c.nextDialog();
  const strategy = find(preview.cfg.body, (x) => x.tag === 'select');
  assert.deepEqual(strategy.children.map((option) => option.value), ['append', 'replaceLines']);
  assert.match(text(preview.cfg.body), /переносит одинаковые заявки в корзину.*может выбрать администратор/);
  preview.resolve(null);
  assert.equal(await run, null);
  assert.deepEqual(c.posts(), []);
});

for (const phase of ['choice', 'preview']) test(`отмена ${phase}: ни merge, ни duplicateReason`, async () => {
  const c = await component(), run = c.ui.patchInvoiceWithDuplicate(c.source, { no: '102' });
  const choose = await c.nextDialog();
  if (phase === 'choice') choose.resolve(null);
  else { choose.resolve('merge'); (await c.nextDialog()).resolve(null); }
  assert.equal(await run, null); assert.equal(c.posts().length, 0); assert.equal(c.routes.length, 0);
  assert.equal(c.calls.filter((x) => x.method === 'PATCH').length, 1); // только исходный отвергнутый PATCH
});

test('POST network error: retry перечитывает preview, не повторяет merge до нового подтверждения', async () => {
  const c = await component({ failPost: true }), run = c.ui.patchInvoiceWithDuplicate(c.source, { no: '102' });
  (await c.nextDialog()).resolve('merge'); (await c.nextDialog()).resolve('append');
  const error = await c.nextDialog(); assert.match(text(error.cfg.body), /результат неизвестен/); assert.equal(c.posts().length, 1);
  error.resolve(true); const again = await c.nextDialog(); assert.equal(c.posts().length, 1);
  again.resolve(null); await run; assert.equal(c.posts().length, 1); assert.equal(c.routes.length, 0);
});

test('duplicateReason остаётся доступным и сохраняется точным PATCH без merge', async () => {
  const c = await component(), run = c.ui.patchInvoiceWithDuplicate(c.source, { no: '102', date: '2026-11-01' });
  (await c.nextDialog()).resolve('new'); const why = await c.nextDialog();
  assert.throws(() => why.cfg.onOk(), /Укажите причину/);
  find(why.cfg.body, (x) => x.tag === 'input').value = '  Отдельная поставка  ';
  why.resolve(why.cfg.onOk()); assert.equal((await run).duplicateReason, 'Отдельная поставка');
  assert.equal(c.posts().length, 0); assert.equal(c.calls.filter((x) => x.method === 'PATCH')[1].body.duplicateReason, 'Отдельная поставка');
});

test('выбор «открыть» остаётся read-only', async () => {
  const c = await component(), run = c.ui.patchInvoiceWithDuplicate(c.source, { no: '102' });
  const choose = await c.nextDialog(); choose.resolve(choose.cfg.onOk({ dataset: {} })); await run;
  assert.equal(c.posts().length, 0); assert.equal(c.routes[0].open, 'target');
});

test('обычное сохранение с причиной — один PATCH, без merge-сценария', async () => {
  const c = await component();
  assert.equal((await c.ui.patchInvoiceWithDuplicate(c.source, { no: '102', duplicateReason: 'Одобренный отдельный счёт' })).no, '102');
  assert.equal(c.calls.length, 1); assert.equal(c.posts().length, 0);
});

test('шаг оплаты привязанной заявки — только invoicecard route, без writes', async () => {
  const c = await component();
  c.ui.openStep({ id: 'a', invoiceId: 'source' }, 'paid');
  assert.equal(c.routes[0].of, 'invoicecard'); assert.equal(c.routes[0].open, 'source'); assert.equal(c.calls.length, 0);
});

test('старая многоendpoint оплата не исполняется: _inv отвергается без writes', async () => {
  const c = await component({ normalSave: true });
  await assert.rejects(c.ui.reqStep.form.update('a', { _inv: 'source', _line: 400, no: '102' }), /только в панели счёта/);
  assert.equal(c.calls.length, 0);
});

test('invoiceBlock — summary + router-only link, не загружает и не рисует финансы/формы', async () => {
  const c = await component({ paid: true }), box = c.ui.invoiceBlock({ invoiceId: 'source', invoiceNo: '102', invoiceDate: '2026-11-01', supplierName: 'Поставщик' }, {});
  const a = find(box, (x) => x.tag === 'a'); assert.ok(a); assert.match(a.attrs.href, /of=invoicecard/); assert.match(a.attrs.href, /open=source/); assert.match(a.attrs.href, /page=2/);
  assert.match(text(box), /единой панели счёта/); assert.equal(find(box, (x) => x.tag === 'input' || x.tag === 'button'), null); assert.equal(c.calls.length, 0);
});

test('ссылка блока доступна без money и при receipt; snapshot остаётся только в workspace', async () => {
  const c = await component({ paid: true, received: true, canMoney: false });
  const box = c.ui.invoiceBlock({ invoiceId: 'source' }, {});
  assert.ok(find(box, (x) => x.tag === 'a')); assert.doesNotMatch(text(box), /Фактически оплачено|250|300/); assert.equal(c.calls.length, 0);
});

test('групповой заказ сохраняет выбор строк, которым не хватило количества или единицы', async () => {
  const c = await component({ normalSave: true });
  const run = c.ui.bulkOrder([
    { id: 'a', title: 'Профиль', qty: 5, unit: 'м' },
    { id: 'b', title: 'Краска', qty: 0, unit: 'л' },
  ]);
  const dialog = await c.nextDialog();
  dialog.resolve('Металлснаб');
  assert.deepEqual([...(await run).succeededIds], ['a']);
  assert.deepEqual(c.posts().map(({ path, body }) => [path, [...body.requestIds]]), [['/supply/invoices', ['a']]]);
});

test('C303: заявка в «Заказать» без счёта сначала просит поставщика, затем оформляет черновик', async () => {
  const request = { id: 'a', title: 'Профиль без поставщика', qty: 6, unit: 'м', status: 'ordered' };
  const c = await component({ normalSave: true, requestRow: request });
  const next = c.ui.nextStep(request);
  assert.equal(next.verb, 'Оформить счёт');
  assert.equal(next.to, 'ordered');
  assert.equal(c.ui.nextStep({ ...request, invoiceId: 'old-invoice' }), null);
  assert.equal(c.ui.linkedInvoiceNext({ ...request, invoiceId: 'old-invoice' }).primary.label, 'Открыть счёт');
  assert.equal(c.ui.nextStep({ ...request, invoiceNo: 'Старый №10' }).verb, 'Счёт оплачен');
  assert.equal(c.ui.nextStep({ ...request, invoiceDate: '2026-10-10' }).verb, 'Счёт оплачен');
  assert.equal(c.ui.nextStep({ ...request, paidAt: '2026-10-12' }).verb, 'Счёт оплачен');
  assert.equal(c.ui.nextStep({ ...request, receivedQty: 1 }), null);
  assert.equal(c.ui.nextStep({ ...request, receivedAt: '2026-10-12' }), null);
  assert.equal(c.ui.nextStep({ ...request, receivedTo: 'stock' }), null);

  assert.equal(await c.ui.advance(request, next.to, () => assert.fail('Статус изменился до выбора поставщика')), false);
  assert.deepEqual(c.routes, [{ of: 'reqstep', open: 'a', new: undefined }]);
  assert.deepEqual(c.calls, []);
  const step = await c.ui.reqStep.get('a');
  const fields = await c.ui.reqStep.form.fields(step);
  assert.deepEqual(Array.from(fields, field => field.key), ['_next', 'supplierName']);
  assert.equal(fields[1].required, true);
  assert.match(c.ui.reqStep.card.editTitle(step), /Оформить счёт/);
  assert.equal(c.posts().length, 0);

  const body = c.ui.reqStep.form.toBody({ supplierName: 'Выбранный поставщик' }, step);
  await c.ui.reqStep.form.update('a', body);
  assert.deepEqual(c.calls.filter(call => call.method !== 'GET').map(call => [call.method, call.path, JSON.parse(JSON.stringify(call.body))]), [
    ['PATCH', '/supply/requests/a', { supplierName: 'Выбранный поставщик' }],
    ['POST', '/supply/invoices', { requestIds: ['a'] }],
  ]);
});

test('C303: оформляет счёт для готовой заказанной заявки с поставщиком без PATCH', async () => {
  const request = { id: 'a', title: 'Профиль', qty: 6, unit: 'м', status: 'ordered', supplierId: 'supplier-a' };
  const c = await component();
  assert.equal(c.ui.nextStep(request).verb, 'Оформить счёт');
  assert.equal(await c.ui.advance(request, 'ordered', () => assert.fail('Изменение статуса не требуется')), true);
  assert.deepEqual(c.calls.map(call => [call.method, call.path, JSON.parse(JSON.stringify(call.body))]), [
    ['POST', '/supply/invoices', { requestIds: ['a'] }],
  ]);
  assert.deepEqual(c.routes, []);
});
