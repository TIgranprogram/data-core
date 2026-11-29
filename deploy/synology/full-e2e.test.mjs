import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fromJest, verifyFullE2e } from './lib/full-e2e.mjs';

const reportFile = 'docs/crew/C123-fixture/evidence/full-e2e.json';
const journal = '| сегодня | полный E2E | [Итог](crew/C123-fixture/evidence/full-e2e.json) |';
const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dc-full-proof-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=.no-hooks', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const commit = message => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD').trim(); };
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  write('deploy/synology/preflight.sh', source('preflight.sh'));
  write('deploy/synology/lib/full-e2e.mjs', source('lib/full-e2e.mjs'));
  write('backend/scripts/review-scope.mjs', '');
  write('backend/scripts/check-map.mjs', '');
  write('tools/dc.mjs', '');
  write('bin/npx', '#!/usr/bin/env bash\necho "Tests: 1 passed"\n');
  chmodSync(path.join(dir, 'bin/npx'), 0o755);
  write('backend/test/jest-e2e.json', source('../../backend/test/jest-e2e.json'));
  write('backend/test/e2e/sample.e2e-spec.ts', '/* набор */');
  write('.gitignore', 'node_modules/\n');
  write('backend/node_modules/jest/bin/jest.js', "console.log(JSON.stringify([require('path').resolve('test/e2e/sample.e2e-spec.ts')]));");
  write('docs/TEST-LOG.md', '');
  commit('Подготовка');
  git('tag', 'release-fixture');
  git('remote', 'add', 'origin', '.');
  write('backend/src/sample.ts', '// Дельта');
  const tested = commit('fix: изменить сервер\n\nКласс: L');
  const jest = { success: true, numTotalTests: 2, numPassedTests: 2, numRuntimeErrorTestSuites: 0,
    numFailedTestSuites: 0, numPendingTestSuites: 0, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
    numTotalTestSuites: 1, numPassedTestSuites: 1, testResults: [{ name: path.join(dir, 'backend/test/e2e/sample.e2e-spec.ts') }] };
  const report = fromJest(dir, tested, jest);
  const publish = (data = report) => {
    write(reportFile, JSON.stringify(data));
    write('docs/TEST-LOG.md', journal);
    commit('docs: записать результат');
  };
  const run = () => {
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
    const bin = path.join(dir, 'bin');
    return spawnSync(bash, ['deploy/synology/preflight.sh'], { cwd: dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } });
  };
  return { dir, git, write, commit, tested, jest, report, publish, run };
}

test('preflight останавливает выпуск с новой текстовой отметкой о старом E2E', t => {
  const f = fixture(t);
  f.write('docs/TEST-LOG.md', '| сегодня | e2e ✅ для другой версии |');
  f.commit('docs: обновить журнал');
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /нет ссылки на crew/);
});

test('тот же preflight допускает документацию о прогоне при совпадении входов', t => {
  const f = fixture(t);
  f.publish();
  const result = f.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /E2E [a-f0-9]{12}: 1 наборов, 2 тестов/);
  assert.match(result.stdout, /ВОРОТА: ОК/);
});

test('изменённый эталон в документации, тест, lockfile, сценарий и новая фикстура делают отчёт неактуальным', t => {
  const f = fixture(t);
  f.publish();
  for (const file of ['docs/PASSPORTS-STANDARD.md', 'backend/pnpm-lock.yaml', 'backend/test/e2e/sample.e2e-spec.ts', 'tools/night.mjs', 'new-fixture.json']) {
    f.write(file, 'новый вход');
    assert.throws(() => verifyFullE2e(f.dir), /незакоммиченные входы/);
    f.commit('test: изменить вход');
    assert.throws(() => verifyFullE2e(f.dir), /После прогона изменился вход/);
    f.git('revert', '--no-edit', 'HEAD');
    assert.match(verifyFullE2e(f.dir), /E2E/);
  }
});

test('пустые, частичные, повторные и упавшие группы отвергаются по сохранённому JSON', t => {
  const f = fixture(t);
  for (const change of [{ groups: [] }, { expectedSuites: 0 }, { skippedTests: 1 }, { missingSuites: 1 },
    { unexpectedSuites: 1 }, { duplicateSuites: 1 }, { failedTests: 1 }, { passedTests: 3 },
    { groups: [{ ...f.report.groups[0], exitCode: 1 }] }, { groups: [...f.report.groups, ...f.report.groups] }]) {
    f.publish({ ...f.report, ...change });
    assert.throws(() => verifyFullE2e(f.dir), /E2E/);
  }
});

test('формирование отчёта сверяет имена наборов Jest и отбрасывает пропуски и ошибки', t => {
  const f = fixture(t);
  for (const change of [{ success: false }, { numTodoTests: 1 }, { numPendingTests: 1 }, { numRuntimeErrorTestSuites: 1 },
    { testResults: [] }, { testResults: [{ name: 'чужой набор' }] }, { testResults: [...f.jest.testResults, ...f.jest.testResults] }]) {
    assert.throws(() => fromJest(f.dir, f.tested, { ...f.jest, ...change }));
  }
});
