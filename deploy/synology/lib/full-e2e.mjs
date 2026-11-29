// Выпуск использует сохранённый результат QA. Журнал указывает файл, Git фиксирует его содержимое.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const link = /\]\((crew\/C[\w.-]+\/evidence\/full-e2e\.json)\)/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const git = (cwd, args) => execFileSync('git', ['--no-optional-locks', ...args], {
  cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
});

export function checkInputs(root, commit, reportPath) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('В отчёте нужен полный SHA проверенного коммита');
  if (git(root, ['rev-parse', '--verify', commit + '^{commit}']).trim() !== commit) {
    throw new Error('SHA отчёта не указывает на коммит');
  }
  // Журнал и опубликованный результат добавляются после проверки. Документы с
  // эталонами, настройки, фикстуры, сценарии и ранее неизвестные пути участвуют в сравнении.
  const paths = ['.', ':(exclude)docs/TEST-LOG.md'];
  if (reportPath) paths.push(':(exclude)' + reportPath);
  const changed = git(root, ['diff', '--name-only', '--no-renames', commit, 'HEAD', '--', ...paths]).trim();
  if (changed) throw new Error('После прогона изменился вход: ' + changed.split('\n')[0]);
  if (git(root, ['status', '--porcelain', '--untracked-files=all', '--', ...paths]).trim()) {
    throw new Error('В рабочей копии есть незакоммиченные входы прогона');
  }
}

export function suitePaths(root) {
  const backend = path.join(root, 'backend');
  const output = execFileSync(process.execPath, [path.join(backend, 'node_modules/jest/bin/jest.js'),
    '--config', './test/jest-e2e.json', '--listTests', '--json', '--runInBand'],
  { cwd: backend, encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(output).map(file => path.relative(root, file).split(path.sep).join('/'));
}

export function checkGroups(report, expected) {
  if (!positive(expected) || report.expectedSuites !== expected || report.passedSuites !== expected ||
      !positive(report.passedTests) || !['missingSuites', 'unexpectedSuites', 'duplicateSuites', 'skippedTests', 'failedTests'].every(k => report[k] === 0)) {
    throw new Error('Количество наборов E2E, пропусков или ошибок не подтверждает полный прогон');
  }
  if (!Array.isArray(report.groups) || !report.groups.length) throw new Error('Нет результатов групп E2E');
  const names = new Set();
  let suites = 0;
  let tests = 0;
  for (const group of report.groups) {
    if (!group || typeof group.name !== 'string' || !group.name.trim() || names.has(group.name) ||
        group.exitCode !== 0 || group.failed !== 0 || group.skipped !== 0 || !positive(group.suites) || !positive(group.passed)) {
      throw new Error('Группа E2E неполна, повторена или закончилась ошибкой');
    }
    names.add(group.name);
    suites += group.suites;
    tests += group.passed;
  }
  if (suites !== expected || tests !== report.passedTests) throw new Error('Суммы групп E2E не совпадают с общим итогом');
}

export function fromJest(root, commit, result, name = 'jest', files = suitePaths(root)) {
  const expected = new Set(files);
  const paths = result.testResults.map(suite => path.relative(root, suite.name).split(path.sep).join('/'));
  const actual = new Set(paths);
  if (!result.success || result.numRuntimeErrorTestSuites !== 0 || result.numPendingTestSuites !== 0 ||
      result.numFailedTestSuites !== 0 || result.numTodoTests !== 0 || result.numTotalTests !== result.numPassedTests ||
      result.numTotalTestSuites !== expected.size) throw new Error('Jest сообщил о провале или неполном прогоне');
  const group = { name, exitCode: 0, suites: result.numPassedTestSuites, passed: result.numPassedTests,
    skipped: result.numPendingTests, failed: result.numFailedTests };
  const report = { commit, expectedSuites: expected.size, passedSuites: group.suites, passedTests: group.passed,
    skippedTests: group.skipped, failedTests: group.failed, missingSuites: [...expected].filter(f => !actual.has(f)).length,
    unexpectedSuites: [...actual].filter(f => !expected.has(f)).length, duplicateSuites: paths.length - actual.size, groups: [group] };
  checkGroups(report, expected.size);
  return report;
}

export function verifyFullE2e(root) {
  const journal = git(root, ['show', 'HEAD:docs/TEST-LOG.md']);
  const row = journal.split(/\r?\n/).filter(line => /^\|/.test(line) && /e2e/i.test(line)).at(-1);
  const last = row?.match(link);
  if (!last) throw new Error('В TEST-LOG нет ссылки на crew/C…/evidence/full-e2e.json');
  const file = 'docs/' + last[1];
  const report = JSON.parse(git(root, ['show', 'HEAD:' + file]));
  checkInputs(root, report.commit, file);
  const files = suitePaths(root);
  checkGroups(report, files.length);
  if (report.groups.some(group => 'files' in group || 'DC_NIGHT_E2E' in group)) {
    if (report.groups.some(group => !Array.isArray(group.files) || group.files.length !== group.suites || group.DC_NIGHT_E2E !== '1')) {
      throw new Error('Неполный перечень файлов или признак изоляции группы E2E');
    }
    const actual = new Set(report.groups.flatMap(group => group.files));
    if (actual.size !== files.length || files.some(file => !actual.has(file))) throw new Error('Имена наборов E2E отличаются от Jest');
  }
  return `E2E ${report.commit.slice(0, 12)}: ${report.passedSuites} наборов, ${report.passedTests} тестов · ${file}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(verifyFullE2e(process.cwd())); }
  catch (error) { console.error(error.message.split('\n')[0]); process.exitCode = 1; }
}
