const fs = require('node:fs');
const path = require('node:path');

const planFile = 'starozhil/PLAN.md';
const states = ['готово к работе', 'в работе', 'на проверке', 'заблокировано', 'принято', 'не в работе', 'отложено'];
const defaultState = { ' ': states[0], '~': states[1], x: states[4] };

function parsePlan(text) {
  const rows = [];
  const seen = new Set();
  let category, direction;
  for (const [i, line] of text.split(/\r?\n/u).entries()) {
    if (line.startsWith('## ')) {
      category = line.slice(3).trim();
      direction = undefined;
    } else if (line.startsWith('### ')) {
      direction = line.slice(4).trim();
    } else {
      const match = /^- \[([ ~x])\] \*\*([^*]+)\*\*\s*·\s*(.+)$/u.exec(line);
      if (!match) continue;
      const [, mark, id, detail] = match;
      if (!category || !direction || seen.has(id)) throw Error(`Проверьте раздел и уникальность ${id} в ${planFile}:${i + 1}`);
      const fields = detail.split(' · ').map(s => s.trim().toLocaleLowerCase('ru').replace(/[.]$/u, ''));
      const state = states.find(s => fields.includes(s)) ?? defaultState[mark];
      if ((mark === 'x') !== (state === 'принято')) throw Error(`Отметка и состояние ${id} расходятся в ${planFile}:${i + 1}`);
      rows.push({ id, mark, category, direction, detail, state, line: i + 1 });
      seen.add(id);
    }
  }
  return rows;
}

function readPlan(root) {
  return parsePlan(fs.readFileSync(path.join(root, planFile), 'utf8'));
}

module.exports = { planFile, parsePlan, readPlan };
