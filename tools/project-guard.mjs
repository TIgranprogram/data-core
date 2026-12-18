import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { instructionMirrors } from './instruction-mirrors.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const checks = [
  ['Ответственные за таблицы', ['tools/table-inventory.mjs', '--check', '--summary']],
  ['Зоны ответственности', ['backend/scripts/review-scope.mjs', 'owners', '--all']],
  ['Карта модулей', ['backend/scripts/check-map.mjs']],
  ['Импорты PWA и админки', ['backend/scripts/pwa-import-check.mjs']],
  ['Ограничения дизайна', ['backend/scripts/design-lint.mjs']],
  ['Циклы модулей', ['backend/scripts/audit-cycles.js']],
  ['Границы доменов', ['backend/scripts/audit-domain-boundaries.js']],
  ['Тесты проверок', ['--test',
    'tools/instruction-mirrors.test.mjs',
    'tools/table-inventory.test.mjs',
    'backend/scripts/review-scope.test.mjs',
    'backend/scripts/design-lint.l3.test.mjs',
    'backend/scripts/audit-cycles.test.mjs',
    'backend/scripts/audit-domain-boundaries.test.mjs',
    'backend/pwa/sections/passports/book-etalon-gate.test.mjs',
    'tools/etalon-gate.test.mjs']],
];

const args = process.argv.slice(2);
const instructionMode = args.length === 1 && ['--check-instructions', '--sync-instructions'].includes(args[0]);
function checkInstructions(sync = false) {
  try {
    const { issues, updated, counts } = instructionMirrors(root, { sync });
    for (const issue of issues) console.error(issue);
    for (const file of updated) console.log('Обновлено: ' + file);
    if (issues.length) return false;
    console.log(`Инструкции: ${counts.roles} ролей, ${counts.skills} навыков, зеркала согласованы`);
    return true;
  } catch (error) {
    console.error('Инструкции: ' + error.message);
    return false;
  }
}
if (instructionMode) process.exit(checkInstructions(args[0] === '--sync-instructions') ? 0 : 1);

if (args.length && (args[0] !== '--range' || args.length !== 2)) {
  console.error('Запуск: node tools/project-guard.mjs [--range FROM..TO | --check-instructions | --sync-instructions]');
  process.exit(2);
}
if (args.length) {
  checks.push(['Подтверждения зон в коммитах', ['backend/scripts/review-scope.mjs', 'owners', '--verify-range', args[1]]]);
}

const instructionsOk = checkInstructions();
let failed = instructionsOk ? 0 : 1;
for (const [label, command] of checks) {
  const result = spawnSync(process.execPath, command, { cwd: root, encoding: 'utf8' });
  if (result.status === 0 && !result.error) continue;
  failed++;
  const reason = result.error?.message || (result.signal ? `сигнал ${result.signal}` : `код ${result.status}`);
  console.error(`FAIL · ${label} · ${reason}\nnode ${command.join(' ')}`);
  for (const output of [result.stdout, result.stderr]) {
    if (output?.trim()) console.error(output.trimEnd());
  }
}

const count = checks.length + 1;
if (failed) {
  console.error(`Проверки проекта FAIL (${failed} из ${count})`);
  process.exitCode = 1;
} else {
  console.log(`Проверки проекта PASS (${count})`);
}
