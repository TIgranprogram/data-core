import test from 'node:test';
import assert from 'node:assert/strict';
import { scanTables } from './table-inventory.mjs';

const scan = text => scanTables('backend/pwa/sections/example.js', text);

test('Таблицы: пространство имён, ссылки на него и деструктуризация', () => {
  const rows = scan(`import * as kit from '../ui/kit/index.js';
    kit.table({ label: 'Заказы' });
    const ui = kit;
    ui.treeTable({});
    const { table: draw } = ui;
    draw({ mode: 'input' });
    const byKey = ui['table'];
    byKey({});
  `);
  assert.deepEqual(rows.map(r => [r.kind, r.line, r.note]), [
    ['table', 2, 'Заказы'], ['treeTable', 4, ''], ['input', 6, ''], ['table', 8, ''],
  ]);
});

test('Таблицы: прямой импорт, переименование и цепочка локальных констант', () => {
  const rows = scan(`import { table, treeTable as tree } from '../ui/kit/index.js';
    import { rowsTable } from '../ui/rows-table.js';
    const alias = table;
    const second = alias;
    alias({});
    second({});
    tree({});
    rowsTable({});
  `);
  assert.deepEqual(rows.map(r => r.kind), ['table', 'table', 'treeTable', 'rowsTable']);
});

test('Таблицы: чужой модуль, поле объекта, тень в функции, комментарий, текст и цикл ссылок не дают точек', () => {
  assert.deepEqual(scan(`import * as kit from '../ui/kit/index.js';
    import { table } from '../ui/kit/index.js';
    import * as other from './other.js';
    import { table as custom } from './report.js';
    const ref = table;
    other.table({}); custom({}); console.table([]);
    const unrelated = { table() {} };
    unrelated.table({});
    function shadow(kit, table, ref) { kit.table({}); table({}); ref({}); }
    { const ref = unrelated.table; ref({}); }
    const a = b, b = a; a({});
    const text = 'kit.table({})';
    // kit.table({});
    kit.button({});
    const dynamic = 'table'; kit[dynamic]({});
  `), []);
});
