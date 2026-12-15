import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import { applyRequestRows } from './request-bulk-result.js';
const badges = new SourceTextModule(await readFile(new URL('../ui/kit/badges.js', import.meta.url), 'utf8'));
await badges.link(() => new SyntheticModule(['h'], function () { this.setExport('h', () => {}); }));
await badges.evaluate();
const { PRIORITY, supplyKey } = badges.namespace;

const requested = [{ id: '1', num: 100, status: 'requested' }, { id: '2', num: 101, status: 'requested' }];
const paid = { id: '3', status: 'ordered', paid: true, invoiceId: 'invoice' };

test('смена сеанса останавливает пакет до следующей заявки', async () => {
  const processed = [];
  const cancelled = Object.assign(new Error('Сеанс изменился'), { sessionCancelled: true });
  await assert.rejects(applyRequestRows(requested, async row => {
    processed.push(row.id);
    throw cancelled;
  }), error => error === cancelled);
  assert.deepEqual(processed, ['1']);
});

async function selection({ admin = false, edit = true, requestsAllowed = true, confirm = true, failId } = {}) {
  const writes = [], notifications = [], dialogs = [];
  const api = async (path, options) => {
    writes.push({ path, ...options });
    if (path.endsWith('/' + failId)) throw new Error('Заявка уже в счёте');
  };
  const exports = {
    '../core/api.js': { api, session: { isAdmin: admin, canEdit: edit, sees: () => requestsAllowed } },
    '../core/write-retry.js': { newKey: () => 'synthetic-key' },
    '../ui/kit/drag.js': { draggable: () => {} },
    '../core/dom.js': { h: (tag, attrs, ...children) => ({ tag, children }) },
    '../ui/kit/badges.js': { supplyKey, PRIORITY },
    '../ui/kit/index.js': {
      withConfirm: (fn) => fn(),
      confirmDlg: (...args) => { dialogs.push(args); return confirm; },
      modal: ({ onOk }) => confirm ? onOk() : null, field: () => ({}), select: () => ({ value: 'urgent' }),
      enhanceSelect: () => {}, toastError: () => {},
      toast: (title, opts) => notifications.push({ title, ...opts }),
    },
    './request-step.js': { bulkOrder: () => {} },
    './request-bulk-result.js': { applyRequestRows },
  };
  const root = new SourceTextModule(await readFile(new URL('./request-bulk.js', import.meta.url), 'utf8'));
  await root.link(async (key) => {
    if (key === './request-basket-moves.js' || key === './request-drag-frame.js') {
      return new SourceTextModule(await readFile(new URL(key, import.meta.url), 'utf8'));
    }
    const names = exports[key];
    assert.ok(names, 'Неизвестный импорт: ' + key);
    return new SyntheticModule(Object.keys(names), function () {
      for (const [name, value] of Object.entries(names)) this.setExport(name, value);
    });
  });
  await root.evaluate();
  const config = root.namespace.requestBulk;
  return { config, writes, notifications, dialogs, visible: (rows) => config.actions.filter(action => action.visible(rows)).map(action => typeof action.label === 'function' ? action.label(rows) : action.label) };
}

test('права и статус определяют доступные массовые действия', async () => {
  const manager = await selection();
  assert.deepEqual([...manager.visible(requested)], ['Заказал у поставщика', 'Собрать в корзину (2)', 'Сменить приоритет']);
  assert.deepEqual([...manager.visible([paid])], ['Принять на склад']);
  assert.deepEqual([...manager.visible([paid, requested[0]])], []);
  for (const row of [{ ...requested[0], paid: true }, { ...requested[0], invoiceId: 'i' }, { status: 'received' }]) {
    assert.equal(manager.config.can(row), false);
  }
  const hasMove = (ui, rows) => ui.visible(rows).some(label => label.startsWith('Собрать в корзину'));
  assert.ok(!hasMove(manager, [{ ...requested[0], receivedQty: 1 }]));
  assert.ok(!hasMove(manager, [{ ...requested[0], paidAt: '2026-12-10' }]));
  const otherSection = await selection({ requestsAllowed: false });
  assert.ok(!hasMove(otherSection, requested));
  const viewer = await selection({ edit: false });
  assert.equal(viewer.config.can(requested[0]), false);
  assert.deepEqual([...viewer.visible(requested)], []);
});

test('в корзину после подтверждения с количеством, только успешные ID снимаются с выбора', async () => {
  const admin = await selection({ admin: true, failId: '1' });
  const remove = admin.config.actions.find(a => a.danger);
  assert.equal(remove.visible(requested), true);
  assert.equal(remove.visible([paid]), false);
  const result = await remove.run(requested);
  assert.deepEqual(result.succeededIds, ['2']);
  assert.match(admin.dialogs[0][1], /2/);
  assert.match(admin.notifications[0].sub, /№100.+уже в счёте/);
  assert.equal(typeof admin.notifications[0].undo, 'function');
  const cancelled = await selection({ admin: true, confirm: false });
  await cancelled.config.actions.find(a => a.danger).run(requested);
  assert.equal(cancelled.writes.length, 0);
});

test('смена приоритета отправляет только priorityLabel и возвращает точные ID', async () => {
  const ui = await selection({ failId: '2' });
  const result = await ui.config.actions.find(a => a.label === 'Сменить приоритет').run(requested);
  assert.deepEqual(result.succeededIds, ['1']);
  assert.deepEqual(ui.writes.map(w => [w.path, w.method, { ...w.body }]), requested.map(r => ['/supply/requests/' + r.id, 'PATCH', { priorityLabel: 'Срочно' }]));
});
