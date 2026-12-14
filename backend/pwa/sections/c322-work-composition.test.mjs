import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./work-composition.js', import.meta.url), 'utf8')
  .replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '');

function fixture() {
  const calls = [];
  const failWriteControl = () => assert.fail('В просмотре состава появился элемент записи');
  const { plan, editor } = vm.runInNewContext(source + '\n({ plan: workPlan, editor: compositionEditor });', {
    sideForm: config => ({ ...config, card: {} }),
    api: async (path, options) => { calls.push({ path, ...options }); return { diff: { changed: false } }; },
    h: (tag, props, ...children) => ({ tag, props, children }),
    actions: (...children) => children,
    badge: label => label,
    stack: () => ({ replaceChildren(...children) { this.children = children; } }),
    section: config => config,
    table: config => config,
    funnel: () => ({}),
    button: failWriteControl,
    iconButton: failWriteControl,
    qtyInput: failWriteControl,
    costBlock: failWriteControl,
    toast() {},
    qty: value => String(value).replace('.', ','),
  });
  return { plan, editor, calls };
}

const composition = {
  parts: [{ id: 'a', name: 'Учебная рама', qty: 4, checked: true }],
  steps: [{ id: 'b', partRowId: 'a', workTypeId: 'cut', hours: 2 }],
};
const row = { id: 'line', incomeId: 'line', info: { title: 'Позиция заказа' }, plan: { id: 'plan', rev: 7 }, types: [{ value: 'cut', label: 'Учебная резка' }] };

test('сохранение передаёт распакованный виджет с текущей ревизией плана', async () => {
  const { plan, calls } = fixture();
  const saved = await plan.save({ compo: composition }, row);
  assert.equal(saved.id, 'line');
  assert.equal(saved.info, row.info);
  assert.equal(saved.types, row.types);
  assert.equal(saved.plan.diff.changed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].path, '/orderline-plans/plan');
  assert.equal(calls[0].body.rev, 7);
  assert.equal(calls[0].body.parts, composition.parts);
  assert.equal(calls[0].body.steps, composition.steps);
  await assert.rejects(() => plan.save({ compo: null }, row), /Состав позиции не загружен/);
  assert.equal(calls.length, 1);
});

test('режим чтения показывает количество, норму и проверку без команд записи', () => {
  const { plan, calls } = fixture();
  const view = plan.card.extra({ ...row, plan: { ...row.plan, ...composition } });
  const [, parts, work] = view.children;
  assert.equal(JSON.stringify(parts.body[0].rows[0].cells), JSON.stringify(['Учебная рама', '4 шт.', 'Проверено', '']));
  const [partName, workName, hours, checked] = work.body[2].rows[0].cells;
  assert.equal(partName, 'Учебная рама');
  assert.equal(workName, 'Учебная резка');
  assert.equal(hours.children[0], '2 ч/шт.');
  assert.equal(checked, 'Не проверено');
  assert.equal(calls.length, 0);
});

test('в режиме чтения пропуск нормы не превращается в ноль, заданный ноль сохраняется', () => {
  const { plan, editor } = fixture();
  const steps = [{ ...composition.steps[0], hours: null }, { ...composition.steps[0], id: 'zero', hours: 0 },
    { ...composition.steps[0], id: 'decimal', hours: 1.5 }];
  const options = { ...composition, steps, types: row.types };
  const rendered = plan.card.extra({ ...row, plan: { ...row.plan, ...options } });
  const labels = view => Array.from(view.children[2].body[2].rows, line => line.cells[2].children[0]);
  assert.deepEqual(labels(rendered), ['—', '0 ч/шт.', '1,5 ч/шт.']);
  assert.deepEqual(labels(editor({ ...options, canEdit: false }).el), ['', '0', '1.5']);
});
