// Сверка первичного переноса по неизменяемым файлам Git, без сетевых запросов.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import projectPlan from '../../../../tools/starozhil/project-plan.cjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const base = '44a0e18ee0a738374198f09b40d2e4781b5c0a53';
const crew = 'docs/crew/C283-project-reliability/';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const plan = projectPlan.readPlan(root);
const planText = read(projectPlan.planFile);
const ids = new Set(plan.map(row => row.id));
assert.equal(ids.size, plan.length);
assert.equal(plan.length, [...planText.matchAll(/^- \[[ x~]\] /gm)].length, 'Некоторые строки не прочитаны');
const sections = new Map();
for (const row of plan) {
  if (!sections.has(row.category)) sections.set(row.category, new Set());
  sections.get(row.category).add(row.direction);
  assert.ok(row.detail.includes('Приёмка'), row.id);
  assert.ok(planText.includes('<a id="task-' + row.id + '"></a>'), row.id);
}
assert.ok(sections.size >= 6);
for (const directions of sections.values()) assert.ok(directions.size > 0);

let source;
const accounted = new Set();
const sourcedIds = new Set();
for (const line of read(crew + 'SOURCES.md').split(/\r?\n/)) {
  if (line.startsWith('### ')) source = line.slice(4);
  if (!line.startsWith('| [')) continue;
  const [cell, destinations] = line.split(' | ');
  const labels = cell.match(/^\| \[([^\]]+)\]\(/u);
  assert.ok(labels && source, line);
  for (const label of labels[1].split(', ')) {
    const key = source + ':' + label;
    assert.ok(!accounted.has(key), 'Два решения для ' + key);
    accounted.add(key);
  }
  for (const match of (destinations || '').matchAll(/#task-([^)]*)\)/gu)) {
    const id = match[1];
    assert.ok(ids.has(id), 'Отсутствует главный ID ' + id);
    sourcedIds.add(id);
  }
}
// После первой сверки появляются новые ID. Их собственное ТЗ служит источником,
// а таблица переноса по-прежнему относится к старому снимку Git.
for (const row of plan) {
  if (!sourcedIds.has(row.id)) assert.match(row.detail, /\]\(\.\.\/docs\/crew\/[^)]+\)/u, 'Нет ТЗ ' + row.id);
}

// git grep читает точные версии отслеживаемых файлов. Регулярное выражение включает
// вложенные списки и нумерованные пункты. Подробные исторические случаи остаются в SOURCES.
const matches = git('-c','core.quotepath=false','grep','-n','-I','-E',
  '^[[:space:]]*([-+*]|[0-9]+\\.)[[:space:]]+\\[[ ~]\\]',base,'--','*.md');
let checkboxes = 0;
for (const line of matches.trimEnd().split('\n')) {
  const match = line.slice(base.length + 1).match(/^(.*?):(\d+):/u);
  assert.ok(match, line);
  assert.ok(accounted.has(match[1] + ':' + match[2]), 'Пропущена строка ' + match[0]);
  checkboxes++;
}
const board = 'docs/crew/BOARD.md';
for (const [i,l] of git('show', base + ':' + board).split('\n').entries()) {
  if (/^\|\s*C[^ |]*\s*\|/u.test(l)) assert.ok(accounted.has(board + ':' + (i+1)), l);
}
for (const todo of JSON.parse(git('show', base + ':pult/todo.json'))) {
  assert.ok(accounted.has('pult/todo.json:' + todo.id), todo.id);
}
for (const file of [projectPlan.planFile, crew+'SOURCES.md', crew+'REPORT.md']) {
  for (const [,href] of read(file).matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/gu)) {
    if (/^https?:|^#/u.test(href)) continue;
    const [target, anchor] = href.split('#');
    const real = path.resolve(root, path.dirname(file), decodeURI(target));
    assert.ok(fs.existsSync(real), file + ' → ' + href);
    if (anchor?.startsWith('task-')) assert.ok(ids.has(anchor.slice(5)), href);
  }
}
console.log('PASS. Работ ' + ids.size + ', исходных соответствий ' + accounted.size +
  ', строк списков с открытой отметкой ' + checkboxes + ', категорий ' + sections.size + '.');
